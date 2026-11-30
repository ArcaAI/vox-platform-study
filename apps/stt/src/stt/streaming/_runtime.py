"""Streaming runtime singleton accessors.

Provides module-level singletons for the ``SessionManager`` and
``ExecutionProfile`` that are initialized once during application startup
and shared across the streaming module.

These accessors are intentionally kept in a separate module (rather than
in ``__init__.py`` or ``session_manager.py``) to break import cycles and
to make it explicit that runtime state is mutable global state.
"""

from __future__ import annotations

import asyncio
import math
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import structlog

from stt.core.metrics import STREAMING_MODULE_UP
from stt.streaming.execution_profile import ExecutionProfile
from stt.streaming.session_manager import SessionManager
from stt.streaming.worker_lease import stable_worker_id

logger = structlog.get_logger(__name__)

#: Each session parks two blocking readers on the shared client (audio XREADGROUP, control
#: XREAD). The other two cover its short commands: XACK, persistence, result publishing.
_REDIS_CONNECTIONS_PER_SESSION = 4

# Module-level singletons — set during ``initialize_streaming()``
_session_manager: SessionManager | None = None
_execution_profile: ExecutionProfile | None = None
_redis_client: Any | None = None  # redis.asyncio.Redis

# Start-up bookkeeping. ``_start_lock`` makes the lifespan's one shot and the retry task a
# single-flight pair; ``_ever_started`` is what the readiness probe reads (it must not flip
# back when the module is later stopped); the other two feed ``/health``.
_start_lock = asyncio.Lock()
_ever_started: bool = False
_init_attempts: int = 0
_last_init_error_type: str | None = None

#: Floor on the retry delay, a guard against a served 0 turning the loop into a busy spin.
#: It is never the intended operating value; that is ``stt.streaming.initRetryIntervalS``.
_MIN_RETRY_INTERVAL_S = 1.0


@dataclass(frozen=True)
class StreamingInitStatus:
    """What ``/health`` and ``/health/ready`` need to know about the streaming module."""

    started: bool
    ever_started: bool
    attempts: int
    last_error_type: str | None


def streaming_init_status() -> StreamingInitStatus:
    """Snapshot of the module's start-up state (never raises)."""
    return StreamingInitStatus(
        started=_session_manager is not None,
        ever_started=_ever_started,
        attempts=_init_attempts,
        last_error_type=_last_init_error_type,
    )


def get_session_manager() -> SessionManager | None:
    """Return the global ``SessionManager``, or ``None`` if not yet initialized."""
    return _session_manager


def get_execution_profile() -> ExecutionProfile | None:
    """Return the global ``ExecutionProfile``, or ``None`` if not yet initialized."""
    return _execution_profile


def get_redis_client() -> Any | None:
    """Return the global async Redis client, or ``None`` if not initialized."""
    return _redis_client


def set_session_manager(mgr: SessionManager) -> None:
    """Set the global ``SessionManager`` (called during startup)."""
    global _session_manager, _ever_started
    _session_manager = mgr
    _ever_started = True
    STREAMING_MODULE_UP.set(1)


def set_execution_profile(profile: ExecutionProfile) -> None:
    """Set the global ``ExecutionProfile`` (called during startup)."""
    global _execution_profile
    _execution_profile = profile


def clear_runtime() -> None:
    """Reset all runtime singletons (used in tests and shutdown)."""
    global _session_manager, _execution_profile, _redis_client
    global _ever_started, _init_attempts, _last_init_error_type, _start_lock
    _start_lock = asyncio.Lock()  # a lock that has been contended is bound to that loop
    _session_manager = None
    _execution_profile = None
    _redis_client = None
    _ever_started = False
    _init_attempts = 0
    _last_init_error_type = None
    STREAMING_MODULE_UP.set(0)


async def initialize_streaming() -> None:
    """Initialize the streaming module: Redis client, ExecutionProfile, SessionManager.

    Called during application startup (FastAPI lifespan) and again by
    :func:`run_streaming_init_retry` until it has worked once. Creates an
    ``redis.asyncio`` connection dedicated to the streaming module,
    detects the hardware execution profile, and starts the
    ``SessionManager`` (which launches heartbeat, reaper, and recovery
    background tasks).

    Single-flight and idempotent: callers racing here build exactly one
    ``SessionManager``, and calling it when already initialized is a no-op with a
    warning. An unreachable Redis is recorded (see :func:`streaming_init_status`)
    and returns without raising; any other failure is recorded, undone, and raised.
    The ``SessionManager`` is published only after its ``start()`` has returned, so
    a failed start never leaves a manager that looks started.
    """
    async with _start_lock:
        await _initialize_streaming_locked()


async def _initialize_streaming_locked() -> None:
    global _session_manager, _execution_profile, _redis_client
    global _ever_started, _init_attempts, _last_init_error_type

    if _session_manager is not None:
        logger.warning("Streaming module already initialized, skipping")
        return

    from stt.core.config.settings import get_settings

    settings = get_settings()
    _init_attempts += 1

    # 1. Create a dedicated redis.asyncio client for the streaming module.
    #    This is separate from the Dramatiq broker (which uses sync redis).
    try:
        from hope_env.redis_connection import create_redis, redis_spec_from_env

        # NOTE on timeouts: the blocking XREADGROUP/XREAD readers in
        # redis_streams.py use BLOCK windows (default 5s). We deliberately do
        # NOT force a socket_timeout here — a socket_timeout shorter than BLOCK
        # would raise on every silence gap. Any socket_timeout supplied via
        # REDIS_URL is now tolerated gracefully by those readers (they treat a
        # read TimeoutError as an empty read and re-issue), so operator/env
        # config is respected without breaking the blocking reads.
        # health_check_interval lets redis-py detect a silently-dropped
        # connection on the next idle command rather than hanging indefinitely.
        # TASK-1184 W1 — the `blocking-reader` role of the shared connection spec carries
        # exactly that posture (no forced socket_timeout, health_check_interval=30).
        _redis_client = create_redis(
            redis_spec_from_env(settings.redis_url),
            "blocking-reader",
            decode_responses=False,  # Streams use binary data
            health_check_interval=30,
        )
        # Verify connectivity
        await _redis_client.ping()
        logger.info(
            "Streaming Redis client connected",
            redis_url=settings.redis_url[:30] + "...",
        )
    except Exception as exc:
        _last_init_error_type = type(exc).__name__
        logger.error(
            "Failed to connect streaming Redis client — streaming not started, will retry",
            error=str(exc),
            error_type=_last_init_error_type,
            attempt=_init_attempts,
        )
        await _discard_redis_client()
        return

    try:
        mgr = await _build_session_manager()
    except Exception as exc:
        _last_init_error_type = type(exc).__name__
        _execution_profile = None
        await _discard_redis_client()
        raise

    _session_manager = mgr
    _ever_started = True
    _last_init_error_type = None
    STREAMING_MODULE_UP.set(1)

    logger.info(
        "Streaming module initialized",
        worker_id=mgr.worker_id,
        max_concurrent_streams=(
            _execution_profile.max_concurrent_streams if _execution_profile else None
        ),
    )


async def _discard_redis_client() -> None:
    """Close and forget a streaming Redis client that did not lead to a started module."""
    global _redis_client
    client, _redis_client = _redis_client, None
    if client is not None:
        try:
            await client.aclose()
        except Exception as exc:  # noqa: BLE001 - closing a dead client must not mask the cause
            logger.debug("Closing streaming Redis client failed", error=str(exc))


async def _build_session_manager() -> SessionManager:
    """Steps 2 and 3 of start-up: execution profile, then a started ``SessionManager``."""
    global _execution_profile

    from stt.streaming.execution_profile import detect_execution_profile

    # 2. Detect hardware and build execution profile
    _execution_profile = detect_execution_profile()

    # The control plane may cap concurrent streams above what the
    # hardware auto-detect chose. Resolved AFTER detection so an unserved value
    # (or an unreachable gateway) leaves the auto-detected profile untouched;
    # `settings.streaming_max_concurrent` keeps its 0 = auto-detect meaning.
    import dataclasses

    from stt.core.runtime_limits import resolve_streaming_max_concurrent

    served_max_concurrent = await resolve_streaming_max_concurrent(0)
    if (
        served_max_concurrent > 0
        and served_max_concurrent != _execution_profile.max_concurrent_streams
    ):
        logger.info(
            "Execution profile max_concurrent_streams overridden by control plane",
            detected=_execution_profile.max_concurrent_streams,
            effective=served_max_concurrent,
        )
        _execution_profile = dataclasses.replace(
            _execution_profile, max_concurrent_streams=served_max_concurrent
        )

    logger.info(
        "Execution profile detected",
        platform=getattr(_execution_profile.platform, "value", _execution_profile.platform),
        asr_device=_execution_profile.asr_device,
        max_concurrent=_execution_profile.max_concurrent_streams,
    )

    # redis-py caps a pool at 100 by default and raises when it is full. Sized from the
    # final capacity, so it runs after the control-plane override above. Only ever raised:
    # non-session work shares this client, so a small capacity keeps the default.
    # TASK-1184 W1 — standalone and Sentinel clients have ONE pool (a SentinelConnectionPool
    # is one too). A Cluster client (REDIS_MODE=cluster, lab-only per OD-22) has a pool per
    # node and no `connection_pool`; its per-node cap is a construction argument (W5b).
    pool = getattr(_redis_client, "connection_pool", None)
    if pool is not None:
        pool.max_connections = max(
            pool.max_connections,
            _execution_profile.max_concurrent_streams * _REDIS_CONNECTIONS_PER_SESSION,
        )

    # 3. Create and start SessionManager
    # TASK-1184 W3 (G-1) — the POD NAME, not a random id per start: a container restarting in the
    # same pod recognises the sessions it was serving instead of waiting out its old heartbeat.
    worker_id = stable_worker_id()
    mgr = SessionManager(
        redis=_redis_client,
        profile=_execution_profile,
        worker_id=worker_id,
    )
    try:
        await mgr.start()
    except Exception:
        # start() registers the worker and its heartbeat first; a retry must not leave those behind.
        try:
            await mgr.stop()
        except Exception as stop_exc:
            logger.warning("stt.streaming.failed_start_cleanup_error", error=str(stop_exc))
        raise
    _wire_vllm_live_worker_counter(_redis_client)
    return mgr


def _wire_vllm_live_worker_counter(redis: Any) -> None:
    """TASK-1184 W8 — the vLLM ASR in-flight cap divides by the live STT workers.

    The counter reads ``{stt:admission}:workers`` through the streaming client, which is bound to
    this event loop, so it is built here. Guarded: a ``vllm_asr`` without the hook keeps the
    undivided cap.
    """
    from stt.streaming import vllm_asr

    configure = getattr(vllm_asr, "configure_live_worker_counter", None)
    build_counter = getattr(vllm_asr, "redis_live_worker_counter", None)
    if configure is None or build_counter is None:
        return
    try:
        configure(build_counter(redis))
    except Exception as exc:  # noqa: BLE001 — an undivided cap is the safe fallback
        logger.warning("stt.streaming.vllm_worker_counter_unwired", error=str(exc))


def _retry_timing() -> tuple[float, float]:
    """``(first delay, ceiling)`` in seconds, as currently served, with the spin floor applied."""
    from stt.core.config.settings import get_settings

    settings = get_settings()
    base = max(float(settings.streaming_init_retry_interval_s), _MIN_RETRY_INTERVAL_S)
    cap = max(float(settings.streaming_init_retry_max_interval_s), base)
    return base, cap


def streaming_retry_after_seconds() -> int:
    """The ``Retry-After`` a caller refused because the module is not started should honour."""
    return math.ceil(_retry_timing()[0])


async def run_streaming_init_retry(
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> None:
    """Retry :func:`initialize_streaming` until the module is started.

    Owned by the lifespan, which runs it as a task only when the boot-time start did
    not work and cancels it on shutdown. The delay starts at the served
    ``stt.streaming.initRetryIntervalS``, doubles after every failed retry and stops
    at ``stt.streaming.initRetryMaxIntervalS``; both are re-read each round, so a
    control-plane change applies to a retry already in progress. Returns once the
    module is up (this task or a racing caller started it).
    """
    delay: float | None = None
    while _session_manager is None:
        base, cap = _retry_timing()
        delay = base if delay is None else min(delay * 2, cap)
        delay = min(delay, cap)

        await sleep(delay)
        if _session_manager is not None:
            return

        logger.warning(
            "stt.streaming.init_retry",
            attempt=_init_attempts + 1,
            last_error_type=_last_init_error_type,
            next_delay_s=delay,
        )
        try:
            await initialize_streaming()
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - one failed round must not end the retry
            logger.error(
                "stt.streaming.init_retry_failed",
                attempt=_init_attempts,
                error_type=type(exc).__name__,
            )


async def shutdown_streaming() -> None:
    """Shut down the streaming module gracefully.

    Stops the ``SessionManager`` (which persists all active sessions,
    cancels background tasks, and unregisters the worker), then closes
    the dedicated Redis connection.
    """
    global _session_manager, _execution_profile, _redis_client

    if _session_manager is not None:
        logger.info("Stopping streaming SessionManager...")
        try:
            await _session_manager.stop()
        except Exception as exc:
            logger.error("Error stopping SessionManager", error=str(exc))
        _session_manager = None
        STREAMING_MODULE_UP.set(0)

    _execution_profile = None

    if _redis_client is not None:
        try:
            await _redis_client.aclose()
        except Exception as exc:
            logger.error("Error closing streaming Redis client", error=str(exc))
        _redis_client = None

    logger.info("Streaming module shut down")
