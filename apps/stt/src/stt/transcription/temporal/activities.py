"""Activities for `BatchTranscriptionWorkflow` (TASK-1184 W5).

``transcribe_audio`` wraps the SAME job body the Dramatiq actor runs
(``workers/transcribe_file._transcribe_file_impl``), through ``BatchRunHooks``:

- **Claim-check.** The input is ids only. The activity pulls the dispatch bundle from
  the gateway (``GET /internal/stt/jobs/{id}/dispatch``) at execution time.
- **Heartbeat checkpoints.** ``{stage, chunk_offset, attempt}``, sent at every stage and
  decode chunk and at least every ``HEARTBEAT_INTERVAL_S`` (≤ 10 s) by a background
  loop, so a silent stage (diarization emits no progress) still beats. The worker sets
  ``max_heartbeat_throttle_interval`` to the same bound, so the server sees them.
- **Resume.** A retry reads the previous attempt's last checkpoint. ``completed`` means
  `/complete` already succeeded, so nothing runs again. Otherwise every decode chunk below
  the checkpoint's ``chunk_offset`` is read back from its saved result (``decode_memo``),
  never decoded twice, and its chunk event is not published again. Inline diarization
  re-runs on the read-back chunks, so the speaker-tracker state rebuilds exactly.
- **Cancellation.** A cancelled activity tells the job body to stop. The decode loop
  stops at the next chunk boundary, and the job ends ``CANCELLED`` (never retried). On
  worker SHUTDOWN the attempt stops the same way but stays retryable, so another worker
  resumes it.
- **Errors.** Non-retryable job errors become ``ApplicationError(non_retryable=True)``
  typed by class name. Messages carry the class and error code only, never input text.
- **Terminal failure report.** ``report_batch_job_failed`` runs from the workflow's failure
  path and marks the job FAILED through the same ``/fail`` contract (lab E-17 T0: a job
  whose workflow failed before the claim stayed QUEUED). See ``report_job_failed``.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import socket
from typing import Any

from hope_obs import get_logger, redact_id
from temporalio import activity
from temporalio.exceptions import ApplicationError

from ...core.api_client.gateway import get_api_client
from ...core.config.settings import get_settings
from ...core.exceptions import NON_RETRYABLE_EXCEPTIONS
from ...storage.blob_service import get_blob_service
from ..decode_memo import BlobDecodeCheckpointStore, DecodeMemo
from ..workers.run_hooks import STOP_CANCELLED, STOP_SHUTDOWN, AttemptInterrupted, BatchRunHooks
from ..workers.transcribe_file import _transcribe_file_async, report_job_failed
from .models import (
    ACTIVITY_NAME,
    REPORT_FAILURE_ACTIVITY_NAME,
    TIMEOUTS_ACTIVITY_NAME,
    BatchActivityTimeouts,
    BatchCheckpoint,
    ReportBatchJobFailedInput,
    TranscribeAudioInput,
    TranscribeAudioResult,
)

logger = get_logger(__name__)

#: How often the background loop re-sends the latest checkpoint. ≤ 10 s by contract.
HEARTBEAT_INTERVAL_S = 5.0
#: How long a cancelled or shutting-down attempt may take to reach a chunk boundary.
STOP_GRACE_S = 30.0

#: The bundle keys the job body accepts. Anything else the gateway sends is ignored.
_BUNDLE_KWARGS = frozenset(
    {
        "audio_uri",
        "consultation_id",
        "media_id",
        "language",
        "audio_bucket_name",
        "user_id",
        "storage",
        "resolved_spec",
        "voice_profiles",
        "language_mode",
        "language_mode_source",
    }
)


@activity.defn(name=TIMEOUTS_ACTIVITY_NAME)
async def resolve_batch_activity_timeouts() -> BatchActivityTimeouts:
    """The worker's ``transcription_timeout_seconds``, recorded in history (local activity)."""
    return BatchActivityTimeouts(
        start_to_close_seconds=get_settings().transcription_timeout_seconds
    )


def _skip_error(skip_type: str, exc: BaseException) -> BaseException:
    return ApplicationError(
        f"batch job ended without retry ({skip_type})", type=skip_type, non_retryable=True
    )


def _classified(exc: Exception) -> BaseException:
    """The error Temporal records. Never carries the exception's own text."""
    code = getattr(exc, "error_code", None)
    message = f"{type(exc).__name__}" + (f" ({code})" if code else "")
    return ApplicationError(
        message,
        type=type(exc).__name__,
        non_retryable=isinstance(exc, NON_RETRYABLE_EXCEPTIONS),
    )


def bundle_kwargs(bundle: dict[str, Any]) -> dict[str, Any]:
    """The job body's kwargs from the gateway's dispatch bundle."""
    if not isinstance(bundle.get("audio_uri"), str) or not bundle["audio_uri"]:
        raise ApplicationError(
            "dispatch bundle carries no audio_uri",
            type="DISPATCH_BUNDLE_INVALID",
            non_retryable=True,
        )
    kwargs = {key: value for key, value in bundle.items() if key in _BUNDLE_KWARGS}
    kwargs["platform_defaults_off"] = bundle.get("platform_defaults_off") is True
    return kwargs


class _Checkpointer:
    """Holds the latest checkpoint and heartbeats it."""

    def __init__(self, attempt: int, previous: BatchCheckpoint | None) -> None:
        self.current = BatchCheckpoint(
            stage="claimed",
            chunk_offset=previous.chunk_offset if previous else 0,
            attempt=attempt,
        )

    def record(self, stage: str, chunk_offset: int) -> None:
        self.current = BatchCheckpoint(
            stage=stage,
            chunk_offset=max(chunk_offset, self.current.chunk_offset),
            attempt=self.current.attempt,
        )
        self.beat()

    def beat(self) -> None:
        activity.heartbeat(self.current.to_details())

    async def loop(self) -> None:
        while True:
            await asyncio.sleep(HEARTBEAT_INTERVAL_S)
            self.beat()


def _previous_checkpoint(info: activity.Info) -> BatchCheckpoint | None:
    details = info.heartbeat_details
    return BatchCheckpoint.from_details(details[0]) if details else None


@activity.defn(name=ACTIVITY_NAME)
async def transcribe_audio(inp: TranscribeAudioInput) -> TranscribeAudioResult:
    info = activity.info()
    previous = _previous_checkpoint(info)
    job = redact_id(inp.job_id)
    if previous is not None:
        logger.info(
            "stt.batch.temporal.resumed",
            job=job,
            attempt=info.attempt,
            stage=previous.stage,
            chunk_offset=previous.chunk_offset,
        )
        if previous.stage == "completed":
            # `/complete` succeeded; only the activity's own completion was lost.
            return TranscribeAudioResult(job_id=inp.job_id, outcome="completed")

    checkpointer = _Checkpointer(info.attempt, previous)
    # Chunk-level resume: chunks below the previous attempt's checkpoint are read back from
    # object storage, never decoded again. Idempotent by job id + engine + chunk + span.
    memo = DecodeMemo(
        BlobDecodeCheckpointStore(get_blob_service(), tenant_id=inp.tenant_id, job_id=inp.job_id),
        resume_before=previous.chunk_offset if previous else 0,
        # A retry also reads past the heartbeat's offset: a killed attempt saved chunks after
        # its last heartbeat reached the server.
        probe=info.attempt > 1,
    )
    hooks = BatchRunHooks(
        worker_id=f"{socket.gethostname()}-{os.getpid()}-a{info.attempt}",
        decode_memo=memo,
        on_checkpoint=checkpointer.record,
        skip=_skip_error,
    )
    memo.set_progress_listener(lambda _completed: hooks.checkpoint("decoding"))
    checkpointer.beat()

    bundle = await get_api_client().get_job_dispatch(inp.job_id, inp.tenant_id)
    kwargs = bundle_kwargs(bundle)

    run = asyncio.create_task(
        _transcribe_file_async(
            job_id=inp.job_id,
            tenant_id=inp.tenant_id,
            trace_carrier=inp.trace_carrier(),
            hooks=hooks,
            **kwargs,
        )
    )
    beat = asyncio.create_task(checkpointer.loop())
    try:
        try:
            await asyncio.shield(run)
        except asyncio.CancelledError:
            reason = STOP_SHUTDOWN if activity.is_worker_shutdown() else STOP_CANCELLED
            logger.info("stt.batch.temporal.stopping", job=job, reason=reason)
            hooks.request_stop(reason)
            with contextlib.suppress(BaseException):
                await asyncio.wait_for(asyncio.shield(run), timeout=STOP_GRACE_S)
            if not run.done():
                run.cancel()
            raise
    except ApplicationError:
        raise
    except AttemptInterrupted as exc:
        raise ApplicationError("worker shut down mid-attempt", type="WORKER_SHUTDOWN") from exc
    except Exception as exc:  # noqa: BLE001 — classified for Temporal, original chained
        raise _classified(exc) from exc
    finally:
        beat.cancel()
        with contextlib.suppress(BaseException):
            await beat

    outcome = "duplicate" if hooks.duplicate else "completed"
    return TranscribeAudioResult(job_id=inp.job_id, outcome=outcome)


@activity.defn(name=REPORT_FAILURE_ACTIVITY_NAME)
async def report_batch_job_failed(inp: ReportBatchJobFailedInput) -> bool:
    """Mark the job FAILED once the workflow has failed (lab E-17 T0, 2026-11-25).

    ``True`` when this report ended the job, ``False`` when the job already had its
    outcome. A gateway error is raised as a RETRYABLE error that carries no response text.
    """
    try:
        return await report_job_failed(inp.job_id, inp.tenant_id, inp.error_code)
    except Exception as exc:  # noqa: BLE001 — classified for Temporal, original chained
        raise ApplicationError(
            f"failure report not delivered ({type(exc).__name__})",
            type=type(exc).__name__,
        ) from exc


BATCH_ACTIVITIES = (transcribe_audio, resolve_batch_activity_timeouts, report_batch_job_failed)
