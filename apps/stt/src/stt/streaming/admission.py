"""How one STT worker admits a streaming session (TASK-1184 W4, AC-5).

Two bounds, in this order:

1. **Local** — :class:`~stt.streaming.capacity_guard.CapacityGuard`, this
   process's ``max_concurrent_streams`` (execution profile or the
   ``stt.streaming.maxConcurrent`` override). A safety bound: no process takes
   more sessions than its own hardware holds, whatever the fleet says.
2. **Fleet** — :class:`~stt.streaming.fleet_admission.FleetAdmission`, the Redis
   leases every worker shares, with the fleet limit (``stt.capacity.maxStreams``,
   or the sum of live worker capacities when it is 0) and the per-tenant limit the
   gateway resolved (``stt.capacity.perTenantMaxStreams``, tenant → SYSTEM).

A refusal at either is :class:`StreamingCapacityExceededError`, answered 429.

Fail posture: if Redis cannot answer, the local guard alone decides. The fleet
counters are an admission control on the clinical path, and a Redis outage
already stops the audio path, so failing the create as well buys nothing. The
skip is logged and counted (``stt_admission_fleet_skipped_total``).

``Retry-After`` is the worker heartbeat interval (``stt.streaming.workerHeartbeatS``):
the cadence at which leases are renewed, released and reclaimed, so the earliest a
retry can see a different answer.
"""

from __future__ import annotations

import math
import os
import socket
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

import structlog

from stt.core.config.settings import get_settings
from stt.core.exceptions import StreamingCapacityExceededError
from stt.core.metrics import record_admission_fleet_skipped

if TYPE_CHECKING:  # pragma: no cover - typing only
    from stt.streaming.session_manager import SessionManager

logger = structlog.get_logger(__name__)


def _fleet_skipped(operation: str, exc: BaseException, **fields: Any) -> None:
    logger.warning(
        "stt.admission.fleet_skipped",
        operation=operation,
        error_type=type(exc).__name__,
        error=str(exc),
        **fields,
    )
    record_admission_fleet_skipped(operation=operation)


def retry_after_seconds(mgr: SessionManager) -> int:
    return max(1, math.ceil(float(mgr._heartbeat_interval_s)))


def _leases(mgr: Any) -> dict[str, str]:
    # Fixtures built from `MagicMock(spec=SessionManager)` predate the attribute.
    leases = getattr(mgr, "_fleet_leases", None)
    if leases is None:
        leases = {}
        mgr._fleet_leases = leases
    return leases


async def admit_session(
    mgr: SessionManager,
    *,
    session_id: str,
    tenant_id: str,
    tenant_max_streams: int | None,
) -> None:
    """Admit ``session_id`` or raise :class:`StreamingCapacityExceededError`."""
    guard = mgr._capacity_guard
    if not await guard.try_acquire(session_id):
        raise StreamingCapacityExceededError(
            scope="worker",
            used=guard.active_count,
            limit=guard.max_streams,
            retry_after_s=retry_after_seconds(mgr),
        )

    fleet = getattr(mgr, "_fleet_admission", None)
    if fleet is None:
        return
    try:
        verdict = await fleet.acquire(
            session_id=session_id,
            tenant_id=tenant_id,
            worker_id=mgr._worker_id,
            worker_capacity=mgr._profile.max_concurrent_streams,
            lease_ttl_s=mgr._heartbeat_ttl_s,
            fleet_cap=get_settings().capacity_max_streams,
            tenant_cap=tenant_max_streams,
        )
    except Exception as exc:  # noqa: BLE001 — fail open to the local bound
        _fleet_skipped("acquire", exc, session_id=session_id, tenant_id=tenant_id)
        return

    if verdict.allowed:
        _leases(mgr)[session_id] = tenant_id
        return

    await guard.release(session_id)
    logger.warning(
        "stt.admission.refused",
        session_id=session_id,
        tenant_id=tenant_id,
        scope=verdict.scope,
        used=verdict.used,
        limit=verdict.limit,
    )
    raise StreamingCapacityExceededError(
        scope=verdict.scope,
        used=verdict.used,
        limit=verdict.limit,
        retry_after_s=retry_after_seconds(mgr),
    )


async def release_session_admission(mgr: SessionManager, session_id: str) -> None:
    """Give a session's fleet slot back. Never raises: the lease TTL is the backstop."""
    if _leases(mgr).pop(session_id, None) is None:
        return
    fleet = getattr(mgr, "_fleet_admission", None)
    if fleet is None:
        return
    try:
        await fleet.release(session_id, worker_id=mgr._worker_id)
    except Exception as exc:  # noqa: BLE001
        _fleet_skipped("release", exc, session_id=session_id)


async def heartbeat_session_admission(mgr: SessionManager, *, started_at: float) -> None:
    """Re-assert every session this worker holds (renew, restore, release leaks).

    ``started_at`` is the wall-clock second the session lists were read; a lease
    taken after it is never released as a leak. Never raises.
    """
    fleet = getattr(mgr, "_fleet_admission", None)
    if fleet is None:
        return
    sessions = {
        session_id: session.tenant_id
        for session_id, session in mgr._sessions.items()
        if session.tenant_id
    }
    sessions.update(_leases(mgr))
    try:
        await fleet.heartbeat(
            worker_id=mgr._worker_id,
            worker_capacity=mgr._profile.max_concurrent_streams,
            lease_ttl_s=mgr._heartbeat_ttl_s,
            sessions=sessions,
            started_at=started_at,
        )
    except Exception as exc:  # noqa: BLE001
        _fleet_skipped("heartbeat", exc, worker_id=mgr._worker_id)
    await _beat_address(mgr, fleet)


async def _beat_address(mgr: SessionManager, fleet: Any) -> None:
    """TASK-1184 W8 (C-W8-2) — publish where the gateway reaches this worker; withdraw it on drain.

    A draining worker takes no new session, so the gateway must stop placing or routing on its
    address: its sessions then go through the Service until they move. Never raises.
    """
    try:
        if getattr(mgr, "_draining", False):
            await fleet.withdraw_address(mgr._worker_id)
            return
        addr = worker_address(mgr)
        if addr:
            await fleet.publish_address(mgr._worker_id, addr)
        # TASK-1184 W8 A8 (#78): a pod killed without a drain never withdraws its own address.
        await fleet.prune_dead_addresses()
    except Exception as exc:  # noqa: BLE001
        _fleet_skipped("address", exc, worker_id=mgr._worker_id)


async def retire_worker_admission(mgr: SessionManager) -> None:
    """A clean shutdown gives every slot this worker held back at once. Never raises."""
    fleet = getattr(mgr, "_fleet_admission", None)
    if fleet is None:
        return
    try:
        await fleet.retire_worker(mgr._worker_id)
        await fleet.withdraw_address(mgr._worker_id)
    except Exception as exc:  # noqa: BLE001
        _fleet_skipped("retire", exc, worker_id=mgr._worker_id)
    _leases(mgr).clear()


#: The STT service port the gateway calls a worker on (C-W8-2: ``http://<POD_IP>:8861``).
STT_SERVICE_PORT = 8861


def resolve_worker_address(environ: Mapping[str, str] | None = None) -> str | None:
    """``http://<POD_IP>:8861``; without ``POD_IP`` (a bootstrap transport address, set by the
    downward API), the address ``HOSTNAME`` resolves to. ``None`` when neither gives one."""
    env = os.environ if environ is None else environ
    ip = (env.get("POD_IP") or "").strip()
    if not ip:
        try:
            ip = socket.gethostbyname(env.get("HOSTNAME") or socket.gethostname())
        except OSError:
            return None
    if not ip:
        return None
    host = f"[{ip}]" if ":" in ip else ip
    return f"http://{host}:{STT_SERVICE_PORT}"


def worker_address(mgr: Any) -> str | None:
    """This worker's address, resolved once per process (start-up, not on a request path)."""
    cached = getattr(mgr, "_task1184_worker_addr", _UNRESOLVED)
    if cached is _UNRESOLVED or not (cached is None or isinstance(cached, str)):
        cached = resolve_worker_address()
        mgr._task1184_worker_addr = cached
    return cached


_UNRESOLVED = object()
