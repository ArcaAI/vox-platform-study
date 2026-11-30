"""`BatchTranscriptionWorkflow` — one batch STT job on Temporal (TASK-1184 W5, §5.8).

DETERMINISTIC. No I/O, no settings or env reads, no clock. The one worker-side value
the workflow needs, the activity's ``start_to_close`` (``transcription_timeout_seconds``),
comes from a LOCAL activity, so it is recorded in history and replays identically.

TERMINAL FAILURE REPORT (lab E-17 T0, 2026-11-25). A run that ends failed or cancelled
calls ``report_batch_job_failed`` before it ends, so the job row is marked FAILED through
the same ``/fail`` contract the Dramatiq path uses and never strands at QUEUED. The job
state machine makes it idempotent: a job that already has its outcome refuses it. The
report never replaces the run's own failure, which still ends the workflow.

REPLAY COMPATIBILITY. ``tests/unit/transcription/temporal/fixtures/`` holds histories
recorded by this definition, and ``TestReplay`` replays them. Any change to the command
sequence below needs a ``workflow.patched`` gate and a new fixture next to the old one.
The failure report sits behind ``PATCH_REPORT_FAILURE``; the success path is unchanged.
"""

from __future__ import annotations

import asyncio
from datetime import timedelta

from temporalio import workflow
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError, ApplicationError, CancelledError, TimeoutError

with workflow.unsafe.imports_passed_through():
    from .models import (
        ACTIVITY_NAME,
        NON_RETRYABLE_ERROR_TYPES,
        REPORT_FAILURE_ACTIVITY_NAME,
        TIMEOUTS_ACTIVITY_NAME,
        BatchActivityTimeouts,
        BatchTranscriptionInput,
        ReportBatchJobFailedInput,
        TranscribeAudioInput,
        TranscribeAudioResult,
        task_queue_for_pool,
    )

#: The activity heartbeats at most every 10 s (`activities.HEARTBEAT_INTERVAL_S`), so
#: 60 s is six missed beats: a dead worker is detected within a minute.
HEARTBEAT_TIMEOUT = timedelta(seconds=60)

#: Bounded retry. Four attempts = the Dramatiq actor's 1 + ``max_retries=3``, with the
#: same 10 s → 5 min backoff window. Retries resume from the last heartbeat checkpoint.
BATCH_RETRY_POLICY = RetryPolicy(
    initial_interval=timedelta(seconds=10),
    backoff_coefficient=2.0,
    maximum_interval=timedelta(minutes=5),
    maximum_attempts=4,
    non_retryable_error_types=list(NON_RETRYABLE_ERROR_TYPES),
)

_TIMEOUTS_LOCAL_ACTIVITY_TIMEOUT = timedelta(seconds=10)

#: The ``workflow.patched`` id of the terminal failure report. Never rename it.
PATCH_REPORT_FAILURE = "stt-batch-report-job-failed-v1"

#: Bounded: a gateway outage longer than this leaves the row to the job reaper.
REPORT_FAILURE_RETRY_POLICY = RetryPolicy(
    initial_interval=timedelta(seconds=2),
    backoff_coefficient=2.0,
    maximum_interval=timedelta(seconds=30),
    maximum_attempts=5,
)
_REPORT_FAILURE_TIMEOUT = timedelta(seconds=30)

#: The codes the report sends when the failure is not an activity's own typed error.
CODE_CANCELLED = "WORKFLOW_CANCELLED"
CODE_TIMEOUT = "ACTIVITY_TIMEOUT"
CODE_UNKNOWN = "BATCH_WORKFLOW_FAILED"


def failure_code(exc: BaseException) -> str:
    """The job's error code for a run that ended with ``exc``. A type name, never error text."""
    if isinstance(exc, (asyncio.CancelledError, CancelledError)):
        return CODE_CANCELLED
    cause = exc.cause if isinstance(exc, ActivityError) else None
    if isinstance(cause, CancelledError):
        return CODE_CANCELLED
    if isinstance(cause, TimeoutError):
        return CODE_TIMEOUT
    if isinstance(cause, ApplicationError) and cause.type:
        return cause.type
    return CODE_UNKNOWN


@workflow.defn(name="BatchTranscriptionWorkflow")
class BatchTranscriptionWorkflow:
    """Runs ``transcribe_audio`` once (with bounded retry) on the pool's task queue.

    Cancelling the workflow cancels the activity and WAITS for it to stop, so the
    decode loop ends at a chunk boundary before the workflow reports cancelled.
    """

    @workflow.run
    async def run(self, inp: BatchTranscriptionInput) -> TranscribeAudioResult:
        try:
            timeouts = await workflow.execute_local_activity(
                TIMEOUTS_ACTIVITY_NAME,
                result_type=BatchActivityTimeouts,
                start_to_close_timeout=_TIMEOUTS_LOCAL_ACTIVITY_TIMEOUT,
                retry_policy=RetryPolicy(maximum_attempts=3),
            )
            result: TranscribeAudioResult = await workflow.execute_activity(
                ACTIVITY_NAME,
                TranscribeAudioInput(
                    job_id=inp.job_id,
                    tenant_id=inp.tenant_id,
                    request_id=inp.request_id,
                    traceparent=inp.traceparent,
                    tracestate=inp.tracestate,
                ),
                result_type=TranscribeAudioResult,
                task_queue=task_queue_for_pool(inp.pool),
                start_to_close_timeout=timedelta(seconds=timeouts.start_to_close_seconds),
                heartbeat_timeout=HEARTBEAT_TIMEOUT,
                retry_policy=BATCH_RETRY_POLICY,
                cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
            )
        except (ActivityError, asyncio.CancelledError) as exc:
            if workflow.patched(PATCH_REPORT_FAILURE):
                await self._report_failure(inp, failure_code(exc))
            raise
        return result

    @staticmethod
    async def _report_failure(inp: BatchTranscriptionInput, error_code: str) -> None:
        """Best effort, bounded: a report that cannot be delivered never masks the failure."""
        try:
            await workflow.execute_activity(
                REPORT_FAILURE_ACTIVITY_NAME,
                ReportBatchJobFailedInput(
                    job_id=inp.job_id, tenant_id=inp.tenant_id, error_code=error_code
                ),
                result_type=bool,
                task_queue=task_queue_for_pool(inp.pool),
                start_to_close_timeout=_REPORT_FAILURE_TIMEOUT,
                retry_policy=REPORT_FAILURE_RETRY_POLICY,
            )
        except ActivityError:
            workflow.logger.warning(
                "stt.batch.temporal.failure_report_undelivered",
                extra={"error_code": error_code},
            )
