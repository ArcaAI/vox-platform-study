"""Temporal worker entrypoint.

Run with the configured conda env:

    conda run -n arcaenv python -m harness.temporal.worker

The worker polls the configured task queue and hosts the harness workflows and
activities. It requires a reachable Temporal server (see ``infrastructure/docker``
for the dev stack, started via ``--profile temporal``).
"""

from __future__ import annotations

import asyncio
import contextlib
import functools
import signal
from collections.abc import Mapping, Sequence
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
from hope_env import BuildInfoReader
from hope_env.service_registration import start_registration, stop_registration
from hope_obs import bind_request_context, clear_request_context, configure_worker_observability
from hope_obs.propagation import valid_request_id
from temporalio import activity as temporal_activity
from temporalio.worker import (
    ActivityInboundInterceptor,
    ExecuteActivityInput,
    Interceptor,
    Worker,
)

from harness.core import inference_attempts
from harness.core.config import _DEPLOYED_ENVIRONMENTS, Settings, get_settings
from harness.core.logging import get_logger
from harness.core.observability import build_observability_config, warn_if_otel_enabled_flag_set
from harness.core.redis_client import build_invalidation_redis
from harness.temporal.activities import (
    DOCUMENT_ACTIVITIES,
    LOOP_ACTIVITIES,
    REASONING_ACTIVITIES,
    ping_activity,
)
from harness.temporal.client import assert_payload_encryption_deployable, get_temporal_client
from harness.temporal.compute_metering import (
    FLUSH_INTERVAL_S,
    ComputeMeteringInterceptor,
    ComputeSampleBuffer,
    get_compute_sample_buffer,
)
from harness.temporal.http_pool import aclose_shared_clients
from harness.temporal.interpreter.activities import INTERPRETER_ACTIVITIES
from harness.temporal.interpreter.core_loop_workflow import LoopWorkflow
from harness.temporal.interpreter.gate_workflow import ConsultationGateWorkflow
from harness.temporal.interpreter.loop_activities import (
    loop_state_checkpoint,
    loop_state_rehydrate,
)
from harness.temporal.interpreter.review_workflow import ReviewGateWorkflow
from harness.temporal.interpreter.workflow import WorkflowInterpreter
from harness.temporal.trajectory_delivery import drain_trajectory_spool
from harness.temporal.workflows import (
    ConsultationLoopWorkflow,
    HarnessDocWorkflow,
    HarnessPingWorkflow,
    SpecialistWorkflow,
)

logger = get_logger(__name__)

_SHUTDOWN_SIGNALS = (signal.SIGINT, signal.SIGTERM)

#: Longest ``tenantId`` an activity binds from its input (the access log's bound).
_MAX_TENANT_ID_CHARS = 64


def configure_temporal_loggers() -> None:
    """Stop temporalio suffixing every activity message with its details (TASK-1180 PY-9).

    ``activity.logger`` appended `` ({'activity_id': …, 'workflow_id': …})`` to the
    message, so every line of one event had a distinct message and none could be
    grouped. The same details stay on the line as the ``temporal_activity`` field
    (``activity_info_on_extra``, which hope_obs renders).
    """
    temporal_activity.logger.activity_info_on_message = False


def _input_field(args: Sequence[Any], *names: str) -> Any:
    """The first present ``names`` on the activity's FIRST argument (its one input model)."""
    if not args:
        return None
    first = args[0]
    for name in names:
        value = first.get(name) if isinstance(first, Mapping) else getattr(first, name, None)
        if value is not None:
            return value
    return None


class _ActivityLogContextInbound(ActivityInboundInterceptor):
    """Bind ``tenantId`` / ``requestId`` from the activity's input for its log lines (PY-8).

    Only what the input carries; nothing is invented. A bound ``requestId`` also
    reaches peer services as ``X-Request-Id`` through ``outbound_context_headers``,
    which every harness peer client already merges.
    """

    async def execute_activity(self, input: ExecuteActivityInput) -> Any:
        context: dict[str, str] = {}
        tenant_id = _input_field(input.args, "tenant_id", "tenantId")
        if isinstance(tenant_id, str) and tenant_id:
            context["tenantId"] = tenant_id[:_MAX_TENANT_ID_CHARS]
        request_id = valid_request_id(_input_field(input.args, "request_id", "requestId"))
        if request_id:
            context["requestId"] = request_id
        if not context:
            return await self.next.execute_activity(input)
        bind_request_context(**context)
        try:
            return await self.next.execute_activity(input)
        finally:
            clear_request_context()


class ActivityLogContextInterceptor(Interceptor):
    """Worker interceptor installing :class:`_ActivityLogContextInbound`."""

    def intercept_activity(self, next: ActivityInboundInterceptor) -> ActivityInboundInterceptor:
        return _ActivityLogContextInbound(next)

# How often the worker releases idle-expired model weights.
# The MiniCheck entailer is loaded by an ACTIVITY, so its GGUF lives in THIS
# process; the FastAPI app could never sweep it. One minute is well below the
# 60 s minimum idle TTL, so the sweep never becomes the binding constraint.
_MODEL_CACHE_SWEEP_INTERVAL_S = 60.0


async def _sweep_model_caches_once() -> int:
    """Release idle-expired model weights; returns how many. NEVER raises.

    The sweep is blocking (it runs unload hooks), so it goes to a thread — and a
    failure is logged rather than propagated: retention housekeeping must never
    take the worker down mid-poll.
    """
    from harness.sensors.inferential import minicheck_entailer

    try:
        return await asyncio.to_thread(minicheck_entailer.sweep_entailer_cache)
    except Exception as exc:  # noqa: BLE001 — housekeeping never breaks the worker
        logger.warning(
            "harness.worker.model_cache_sweep_failed",
            error=str(exc),
            error_type=type(exc).__name__,
        )
        return 0


async def _refresh_model_cache_retention_once(client: Any) -> None:
    """Pull control-plane retention and apply it to the entailer cache. NEVER raises.

    This runs HERE, in the worker, because the MiniCheck GGUF is
    loaded by an activity and is resident in THIS process. `configure`
    adopts the new limits without dropping a resident entailer, so an admin
    moving the slider never evicts a model mid-document.

    No client, or no opinion from the control plane, ⇒ the env values stay in
    force — exactly the behaviour before this control-plane retention feature.
    """
    if client is None:
        return

    from harness.sensors.inferential import minicheck_entailer

    try:
        snapshot = await client.get()
        retention = snapshot.retention()
        if retention:
            minicheck_entailer.configure_entailer_cache(retention)
    except Exception as exc:  # noqa: BLE001 — housekeeping never breaks the worker
        logger.warning(
            "harness.worker.model_cache_retention_refresh_failed",
            error=str(exc),
            error_type=type(exc).__name__,
        )


def _effective_config_client() -> Any:
    """The worker's control-plane client, or None when it cannot be built."""
    from harness.core.effective_config import get_effective_config_client

    try:
        # The PROCESS-WIDE client, not a fresh one: the invalidation listener below and
        # every activity that reads a control-plane knob must share one TTL cache, or an
        # eviction here would leave the activities' own instance stale for a full window.
        return get_effective_config_client()
    except Exception as exc:  # noqa: BLE001 — a worker must boot without the gateway
        logger.warning(
            "harness.worker.effective_config_client_unavailable",
            error=str(exc),
            error_type=type(exc).__name__,
        )
        return None


def start_config_invalidation_listener() -> asyncio.Task[None] | None:
    """Start the `arca:config:invalidate` subscriber, or return None.

    PROCESS PLACEMENT, deliberately the WORKER and not the FastAPI app: the only thing
    harness caches from the control plane is the MiniCheck entailer's retention and
    weights, and that entailer is built inside a Temporal ACTIVITY — so the GGUF is
    resident here, in the worker process. A listener in the app's lifespan would evict a
    cache that holds nothing, which is the same reason the effective-config POLL is
    driven from this module rather than from `main.py`.

    `None` means no push path, and that is a supported state: the 60s TTL remains as the
    bounded-staleness backstop, so a worker that boots while Redis is unreachable still
    starts and still converges.
    """
    client = _effective_config_client()
    if client is None:
        return None

    settings = get_settings()
    redis = build_invalidation_redis(settings.redis_url)
    if redis is None:
        logger.warning("harness.worker.config_invalidation_unavailable")
        return None

    logger.info("harness.worker.config_invalidation_listening")
    return asyncio.create_task(client.run_invalidation_listener(redis))


async def _model_cache_housekeeping_once(client: Any = None) -> int:
    """One housekeeping tick: adopt current retention, THEN sweep against it."""
    await _refresh_model_cache_retention_once(client)
    return await _sweep_model_caches_once()


async def _sweep_model_caches_forever(
    interval_s: float = _MODEL_CACHE_SWEEP_INTERVAL_S,
) -> None:
    """Periodic housekeeping loop; cancelled when the worker shuts down."""
    client = _effective_config_client()
    while True:
        await asyncio.sleep(interval_s)
        released = await _model_cache_housekeeping_once(client)
        if released:
            logger.info("harness.worker.model_cache_swept", released=released)


async def _flush_compute_metering_once(buffer: ComputeSampleBuffer) -> int:
    """One metering turn: post buffered samples, then re-drain the spool. NEVER raises.

    The two halves are one job on purpose. Samples and trajectory steps travel the same
    route, so the outage that spools one spools the other - and the drain belongs HERE, in
    the worker's own background loop, rather than in an activity's flush: making one tenant's
    phase boundary pay for a past gateway outage is exactly the latency the deliberately short
    trajectory HTTP timeout exists to prevent.
    """
    flushed = await buffer.flush()
    try:
        await drain_trajectory_spool()
    except Exception as exc:  # noqa: BLE001 - metering housekeeping never breaks the worker
        logger.warning(
            "harness.worker.trajectory_spool_drain_failed",
            error=str(exc),
            error_type=type(exc).__name__,
        )
    return flushed


async def _flush_compute_metering_forever(
    buffer: ComputeSampleBuffer, interval_s: float = FLUSH_INTERVAL_S
) -> None:
    """Flush per-activity CPU samples on a timer, or early once enough have accumulated.

    Cancelled when the worker shuts down - and the shutdown path flushes ONCE MORE after that
    cancel, because Temporal drains in-flight activities inside the worker's context manager,
    so the last samples are buffered only after that context exits.
    """
    while True:
        await buffer.wait_for_work(timeout_s=interval_s)
        flushed = await _flush_compute_metering_once(buffer)
        if flushed:
            logger.debug("harness.worker.compute_samples_flushed", samples=flushed)


# Liveness heartbeat ────────────────────────────────────────────────────────
#
# The worker serves no HTTP, so it has no endpoint for a kubelet httpGet probe.
#
# The alternative in this repo used to be stt-worker's manifest, which probes
# port 9191 — the Dramatiq Prometheus exporter, which dramatiq forks as a
# SEPARATE process from the workers. A TCP check there proves the exporter is
# listening, not that anything is consuming the queue, so a wedged worker was
# never restarted. (An earlier version of this comment said that manifest
# shipped no probes at all; it ships weak ones, which is worse, because they
# look like coverage. Corrected under TASK-990.)
#
# That gap is now closed on both workers: stt-worker grew the same
# heartbeat-file mechanism under TASK-990, modelled on this one.
#
# Instead the worker touches a file on a timer and the manifest execs
# `find <file> -mmin -1`. The file's MTIME is the signal: if the asyncio loop
# wedges, the touch stops, the file ages out, and the probe fails. A probe that
# merely checked the file EXISTS would pass forever after the first write and
# detect nothing.
#
# Interval is 15s against a 60s probe window, so three consecutive misses are
# needed before a restart — one slow tick under load does not kill the worker.
HEARTBEAT_PATH = Path("/tmp/harness-worker-heartbeat")  # noqa: S108 - container-local, not shared
_HEARTBEAT_INTERVAL_S = 15.0


async def _write_heartbeat_forever(
    path: Path = HEARTBEAT_PATH,
    interval_s: float = _HEARTBEAT_INTERVAL_S,
) -> None:
    """Touch the liveness file on a timer; cancelled when the worker shuts down.

    Writes BEFORE the first sleep so the file exists as soon as the worker is
    running — otherwise the liveness probe races the first interval and can fail
    a healthy worker during startup.

    Never raises: a heartbeat write failure must not take down a worker that is
    otherwise processing work correctly. A persistent failure ages the file out
    and the probe restarts the pod, which is the intended outcome anyway.
    """
    while True:
        try:
            path.touch()
        except OSError as exc:  # pragma: no cover - defensive
            logger.warning("harness.worker.heartbeat_write_failed", error=str(exc))
        await asyncio.sleep(interval_s)


def _assert_claim_check_store_is_deployable(settings: Settings) -> None:
    """Refuse to start a deployed worker that would offload blobs to the fake store.

    Independent defence behind the ``Settings`` model validator: a
    settings object can be constructed in code or mutated after validation, and the
    worker is the process that actually dereferences claim-check refs — a
    cross-worker retry against the per-process in-memory store raises
    ``ClaimCheckNotFound`` and loses the clinical blob.

    NOTE: this raises, unlike the housekeeping helpers above which deliberately
    log-and-continue. A misconfigured worker must never register on the task queue
    and start accepting work; degrading here would lose data silently.
    """
    if not settings.claim_check.enabled or settings.claim_check.store != "memory":
        return

    if settings.environment in _DEPLOYED_ENVIRONMENTS:
        raise RuntimeError(
            f"refusing to start: claim-check offload is enabled with the in-memory "
            f"store in '{settings.environment}'. Set HARNESS_CLAIM_CHECK_STORE=s3 "
            f"(plus the MinIO endpoint/credentials)."
        )

    # Single-process dev is the supported case for the in-memory store — but running
    # a SECOND worker against it silently breaks cross-worker retries, so say so once.
    logger.warning(
        "harness.worker.claim_check_memory_store",
        environment=settings.environment,
        detail=(
            "in-memory claim-check store: correct for single-worker local dev, but a "
            "second worker process will fail cross-worker activity retries with "
            "ClaimCheckNotFound. Set HARNESS_CLAIM_CHECK_STORE=s3 to run more than one."
        ),
    )


async def run_worker() -> None:
    """Connect to Temporal and run the harness worker until interrupted.

    Shutdown is graceful: SIGINT (Ctrl+C) and SIGTERM (``docker stop`` /
    Kubernetes) set an interrupt event that stops the worker via its async
    context manager. Temporal then drains in-flight activities for up to
    ``graceful_shutdown_timeout_s`` before cancelling them, so a worker being
    rolled is not killed mid-activity.
    """
    settings = get_settings()

    # The worker is its own process, separate from the FastAPI app, so it
    # needs its own TracerProvider installed for the TracingInterceptor wired
    # in `get_temporal_client` (below) to export workflow/activity spans
    # instead of no-oping (TASK-987 R-6 worker parity — previously this
    # process installed a logger but no tracer, so its spans never recorded
    # and its log lines never carried a traceId). No-op when tracing is off
    # (default) or the collector is unreachable. `observability.shutdown()`
    # runs in the `finally` block below so buffered spans flush on SIGTERM.
    observability = configure_worker_observability(build_observability_config(settings))
    configure_temporal_loggers()
    warn_if_otel_enabled_flag_set()

    _assert_claim_check_store_is_deployable(settings)
    # TASK-1108 OD-5 — a deployed worker never registers on the queue writing plaintext
    # payloads. (`get_temporal_client` re-checks and applies the codec; the worker inherits
    # the client's data converter, so it encrypts with the same codec as the API.)
    assert_payload_encryption_deployable(settings)

    logger.info(
        "harness.worker.connecting",
        address=settings.temporal.address,
        namespace=settings.temporal.namespace,
        task_queue=settings.temporal.task_queue,
    )
    client = await get_temporal_client(settings)

    interrupt_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in _SHUTDOWN_SIGNALS:
        try:
            loop.add_signal_handler(sig, functools.partial(_request_shutdown, sig, interrupt_event))
        except NotImplementedError:
            # add_signal_handler is unavailable on some platforms (e.g. Windows);
            # fall back to the KeyboardInterrupt path handled in main().
            pass

    # §3.4 - the worker's own CPU, metered per activity without touching any activity's code.
    # Additive to the client's interceptors (`Worker` prepends those), so the OpenTelemetry
    # `TracingInterceptor` wired in `get_temporal_client` is untouched.
    compute_samples = get_compute_sample_buffer()

    worker = Worker(
        client,
        task_queue=settings.temporal.task_queue,
        # `ConsultationLoopWorkflow` runs on the SAME task queue as
        # the document workflow it composes as a child — a child started without
        # an explicit task_queue inherits its parent's, so they must be hosted by
        # the same worker or the finalize would never be picked up.
        # `SpecialistWorkflow` is on the same queue for the same
        # reason: the loop starts it as a child WITHOUT an explicit task_queue,
        # so it inherits the parent's and must be hosted by this worker.
        workflows=[
            HarnessPingWorkflow,
            HarnessDocWorkflow,
            ConsultationLoopWorkflow,
            SpecialistWorkflow,
            WorkflowInterpreter,
            # The interpreter starts this as a child WITHOUT an explicit task_queue, so it
            # inherits the parent's and must be hosted by this same worker — the identical rule
            # ConsultationLoopWorkflow/SpecialistWorkflow are on this list for.
            ConsultationGateWorkflow,
            # TASK-864 — the `core` vocabulary's two child workflow types (a human review and a
            # sub-graph loop), started by the interpreter with no explicit task_queue and
            # therefore served here.
            ReviewGateWorkflow,
            LoopWorkflow,
        ],
        activities=[
            ping_activity,
            *DOCUMENT_ACTIVITIES,
            *LOOP_ACTIVITIES,
            *REASONING_ACTIVITIES,
            *INTERPRETER_ACTIVITIES,
            # the loop's per-iteration checkpoint. Not part of INTERPRETER_ACTIVITIES
            # because the LOOP child executes it, not the interpreter.
            loop_state_checkpoint,
            loop_state_rehydrate,
        ],
        graceful_shutdown_timeout=timedelta(seconds=settings.temporal.graceful_shutdown_timeout_s),
        # F-29 — admission cap coordinated with the LLM concurrency governor
        # (HARNESS_LLM_MAX_CONCURRENCY, core/llm_concurrency.py): without this,
        # Temporal admits unbounded concurrent activities, which just queue behind
        # that single process-wide semaphore once they reach an inferential call.
        max_concurrent_activities=settings.max_concurrent_activities,
        interceptors=[
            ComputeMeteringInterceptor(compute_samples),
            # TASK-1180 PY-8: activity lines carry the input's tenant/request ids.
            ActivityLogContextInterceptor(),
        ],
    )

    logger.info(
        "harness.worker.started",
        task_queue=settings.temporal.task_queue,
        graceful_shutdown_timeout_s=settings.temporal.graceful_shutdown_timeout_s,
        max_concurrent_activities=settings.max_concurrent_activities,
    )
    sweeper = asyncio.create_task(_sweep_model_caches_forever())
    heartbeat = asyncio.create_task(_write_heartbeat_forever())
    metering = asyncio.create_task(_flush_compute_metering_forever(compute_samples))
    # Push invalidation for the control-plane pull client.
    invalidation = start_config_invalidation_listener()

    # Self-registration: this worker has no inbound HTTP surface
    # of its own, so it registers+heartbeats independently, exactly like the
    # FastAPI app does — fire-and-forget, bounded-timeout, NEVER blocks or
    # fails boot. Registers as service "harness-worker" (distinct from the
    # FastAPI app's "harness" build-info `service` field) so the registry can
    # tell the two processes apart.
    service_release_task = None
    service_release_http_client = httpx.AsyncClient()
    # TASK-1150 — the runtime judge runs in this process's activities.
    inference_attempts.start_attempt_emitter(
        gateway_url=f"{settings.api_base_url.rstrip('/')}/api/v1",
        service_token=settings.peer_service_token(settings.service_token),
    )
    try:
        worker_build_info = _worker_build_info()
        service_release_task = start_registration(
            http_client=service_release_http_client,
            gateway_url=f"{settings.api_base_url.rstrip('/')}/api/v1",
            service_token=settings.peer_service_token(settings.service_token),
            build_info=worker_build_info,
            environment=settings.environment,
        )
    except Exception as exc:  # noqa: BLE001 - registration must never block boot
        logger.warning("harness.worker.service_release_registration_failed", error=str(exc))

    try:
        async with worker:
            await interrupt_event.wait()
    finally:
        for task in (sweeper, heartbeat, metering, invalidation):
            if task is None:
                continue
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        # Temporal drained its in-flight activities inside the context manager above, so their
        # samples were buffered AFTER the flusher's last tick. This is the flush that stops a
        # rolled worker losing the CPU of the work it had just finished.
        await _flush_compute_metering_once(compute_samples)
        await asyncio.to_thread(inference_attempts.shutdown_attempt_emitter)
        await stop_registration(service_release_task)
        await service_release_http_client.aclose()
        # TASK-1038 R-6 — the ONE pooled client every ApiClient/TextClient borrowed. Closed
        # after Temporal drained its in-flight activities (the context manager above), so no
        # activity is still holding a connection from it.
        await aclose_shared_clients()
        # Flushes any buffered spans (BatchSpanProcessor) before the process exits —
        # otherwise the window a crash-loop investigation needs is exactly the one
        # lost. Never raises; a no-op when tracing was off.
        observability.shutdown()
    logger.info("harness.worker.stopped")


def _worker_build_info() -> Any:
    """The worker's build-info, `service` renamed to `harness-worker`.

    Same baked `/app/build-info.json` as the FastAPI app (same image), so
    every field except `service` is identical; the rename is what lets the
    registry distinguish the two processes booted from that one image.
    """
    from dataclasses import replace

    base = BuildInfoReader().get_build_info()
    return replace(base, service="harness-worker")


def _request_shutdown(sig: signal.Signals, interrupt_event: asyncio.Event) -> None:
    """Signal handler: log once and trigger graceful worker shutdown."""
    if not interrupt_event.is_set():
        logger.info("harness.worker.shutdown_requested", signal=sig.name)
    interrupt_event.set()


def main() -> None:
    """Console-script / module entrypoint."""
    try:
        asyncio.run(run_worker())
    except KeyboardInterrupt:
        # Reached only when signal handlers could not be installed (e.g. running
        # off the main thread, or an unsupported platform). Exit cleanly instead
        # of dumping a traceback.
        logger.info("harness.worker.interrupted")


if __name__ == "__main__":
    main()
