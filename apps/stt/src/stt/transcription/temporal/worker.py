"""The batch-STT Temporal worker: a SEPARATE process (TASK-1184 W5).

    conda run -n arcaenv python -m stt.temporal_batch_worker

(``stt/temporal_batch_worker.py`` is the entrypoint. It installs a stub Dramatiq broker
before anything under ``stt.transcription`` is imported. This process hosts no Dramatiq
consumer, and the job body's module still declares the Dramatiq actor.)

- Polls ``stt-batch-<pool>`` (``STT_BATCH_TEMPORAL_POOL``) for the workflow and its
  activities.
- **Slot supplier:** a fixed number of activity slots, the MEASURED job capacity from the
  control plane (``resolve_worker_concurrency``, the value the Dramatiq gate uses),
  bootstrapped by ``worker_threads``. One slot is one transcription. The process never
  takes more jobs than it can decode, so the rest wait in Temporal, visible as backlog
  (the KEDA signal in §5.7).
- **Heartbeats** reach the server at most ``HEARTBEAT_FLUSH`` (10 s) apart. The SDK
  otherwise throttles them to 80 % of the 60 s heartbeat timeout.
- **Graceful shutdown:** SIGTERM/SIGINT stop polling. Running jobs get
  ``stt.batch.temporal.gracefulShutdownSeconds`` (governed) to finish. After that they stop at a chunk boundary and
  are retried, from their checkpoint, by another worker.
"""

from __future__ import annotations

import asyncio
import signal
from datetime import timedelta

from hope_obs import configure_worker_observability, get_logger
from temporalio.client import Client
from temporalio.worker import Worker, WorkerTuner

from ...core import inference_attempts
from ...core.config.settings import get_settings
from ...core.effective_config import get_effective_config_client
from ...core.runtime_limits import resolve_worker_concurrency
from ...core.telemetry import build_observability_config
from .activities import BATCH_ACTIVITIES
from .client import (
    PayloadEncryptionConfigError,
    TemporalBatchSettings,
    build_data_converter,
    connect,
    graceful_shutdown_seconds_from,
    transit_config_from,
)
from .models import task_queue_for_pool
from .sandbox import batch_workflow_runner
from .workflows import BatchTranscriptionWorkflow

logger = get_logger(__name__)

#: Upper bound on how long a heartbeat may sit in the SDK before reaching the server.
HEARTBEAT_FLUSH = timedelta(seconds=10)
#: The `stt.batch.temporal.gracefulShutdownSeconds` descriptor default, used only when the
#: control plane cannot be reached at start (a tuning value fails safe; rule 06).
DEFAULT_GRACEFUL_SHUTDOWN_SECONDS = 120
#: One workflow task per job is tiny; a few slots are plenty for any activity capacity.
_WORKFLOW_SLOTS = 8
_LOCAL_ACTIVITY_SLOTS = 8

__all__ = [
    "PayloadEncryptionConfigError",
    "build_data_converter",
    "build_worker",
    "main",
    "request_shutdown",
    "resolve_job_capacity",
    "run_until_signalled",
]


async def resolve_job_capacity(bootstrap: int) -> int:
    """Concurrent transcriptions this process runs: control plane first, never below 1."""
    return max(1, int(await resolve_worker_concurrency(max(1, bootstrap))))


def build_worker(
    client: Client,
    settings: TemporalBatchSettings,
    *,
    capacity: int,
    graceful_shutdown_seconds: int = DEFAULT_GRACEFUL_SHUTDOWN_SECONDS,
) -> Worker:
    return Worker(
        client,
        task_queue=task_queue_for_pool(settings.pool),
        workflows=[BatchTranscriptionWorkflow],
        activities=list(BATCH_ACTIVITIES),
        workflow_runner=batch_workflow_runner(),
        tuner=WorkerTuner.create_fixed(
            workflow_slots=_WORKFLOW_SLOTS,
            activity_slots=capacity,
            local_activity_slots=_LOCAL_ACTIVITY_SLOTS,
        ),
        max_heartbeat_throttle_interval=HEARTBEAT_FLUSH,
        default_heartbeat_throttle_interval=HEARTBEAT_FLUSH,
        graceful_shutdown_timeout=timedelta(seconds=graceful_shutdown_seconds),
    )


def request_shutdown(stop: asyncio.Event, signum: int) -> None:
    logger.info("stt.batch.temporal.worker_stopping", signal=signal.Signals(signum).name)
    stop.set()


async def run_until_signalled(worker: Worker, stop: asyncio.Event) -> None:
    """Run until ``stop`` is set, then shut down gracefully."""
    run = asyncio.create_task(worker.run())
    waiter = asyncio.create_task(stop.wait())
    done, _ = await asyncio.wait({run, waiter}, return_when=asyncio.FIRST_COMPLETED)
    if waiter in done:
        await worker.shutdown()
    else:
        waiter.cancel()
    await run


async def _initialize_services() -> None:
    """What the job body needs in this process (the Dramatiq worker's init, minus the broker)."""
    from hope_env import real_secret

    from ...core.storage.minio_client import initialize_minio

    settings = get_settings()
    await initialize_minio()
    inference_attempts.start_attempt_emitter(
        gateway_url=settings.api_gateway_url,
        service_token=real_secret(settings.internal_access_token)
        or settings.api_gateway_key.get_secret_value(),
    )
    try:
        from ...vad.silero_service import get_vad_service

        await get_vad_service().initialize()
    except Exception as exc:  # noqa: BLE001 — VAD loads lazily per job when this fails
        logger.warning("stt.batch.temporal.vad_init_failed", error_type=type(exc).__name__)


async def _cleanup_services() -> None:
    from ...core.storage.minio_client import close_minio

    await asyncio.to_thread(inference_attempts.shutdown_attempt_emitter)
    try:
        await close_minio()
    except Exception as exc:  # noqa: BLE001 — shutdown never raises
        logger.warning("stt.batch.temporal.minio_close_failed", error_type=type(exc).__name__)


async def _main() -> None:
    configure_worker_observability(build_observability_config(get_settings()))
    settings = TemporalBatchSettings()
    snapshot = await get_effective_config_client().get()
    # Fails fast, before any connection: unencrypted in a deployed env, an incomplete Vault
    # bootstrap, or a Transit mount/key the control plane did not resolve.
    converter = build_data_converter(settings, transit_config_from(snapshot))
    graceful_shutdown_seconds = graceful_shutdown_seconds_from(
        snapshot, DEFAULT_GRACEFUL_SHUTDOWN_SECONDS
    )
    await _initialize_services()
    try:
        capacity = await resolve_job_capacity(get_settings().worker_threads)
        client = await connect(settings, converter)
        worker = build_worker(
            client, settings, capacity=capacity, graceful_shutdown_seconds=graceful_shutdown_seconds
        )
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for signum in (signal.SIGINT, signal.SIGTERM):
            loop.add_signal_handler(signum, request_shutdown, stop, signum)
        logger.info(
            "stt.batch.temporal.worker_started",
            task_queue=worker.task_queue,
            activity_slots=capacity,
            graceful_shutdown_s=graceful_shutdown_seconds,
        )
        await run_until_signalled(worker, stop)
    finally:
        await _cleanup_services()
    logger.info("stt.batch.temporal.worker_stopped")


def main() -> None:
    asyncio.run(_main())
