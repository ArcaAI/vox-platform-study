"""Residency heartbeat — each replica reports what it holds (TASK-1164 C-2, OD-2).

Residency is PER POD: N replicas of a pool sit behind one Service, so a question asked
through the Service ("is model X loaded?") lands on one random pod. Instead every replica
writes its own report, and the gateway aggregates the keys of a pool:

* key ``vllm:residency:<pool>:<pod>`` — ``<pool>`` is ``VLLM_POOL``; ``<pod>`` is this
  host's name (Kubernetes sets a pod's hostname to the pod name, i.e. ``$HOSTNAME``);
* value — the ``GET /api/v1/engines`` snapshot as JSON, wrapped as heartbeat v2 (TASK-1165
  C-3): ``schema_version: 2``, ``gpu`` (``core/gpu_inventory.py``, ``null`` without NVML) and
  ``reloading`` (``[]`` unless the snapshot carries it; ``loaded[].shape`` passes through);
* TTL :data:`HEARTBEAT_TTL_S` (30 s), rewritten every :data:`HEARTBEAT_INTERVAL_S` (10 s)
  and AT ONCE after any engine load or unload (:meth:`ResidencyHeartbeat.kick`). A key that
  expired means the replica is gone or cannot reach Redis; a draining replica deletes its
  own key on the way out.

The shape is pinned by ``tests/contracts/vllm-residency-heartbeat.v2.fixture.json``
(v1: ``vllm-residency-heartbeat.fixture.json``, a subset of it).

The same tick also schedules a control-plane pull (``on_tick``). Without it an IDLE replica
— one no request reaches — would never refresh ``vllm.pools``, because the pull is
otherwise triggered only by a request or a build; with it, a replica converges on a new
``pins`` / ``evict`` within one tick of the TTL expiring or an ``arca:config:invalidate``.
That is why the loop runs even when the heartbeat itself is disabled.

Redis is the existing optional ``REDIS_URL`` (no new variable). Blank, or the ``redis``
package not installed, disables the heartbeat — said ONCE, at startup. A Redis failure
never raises: it is logged when the heartbeat goes from healthy to failing, not on every tick.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import socket
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from hope_obs import get_logger

if TYPE_CHECKING:  # pragma: no cover - typing only
    from hope_vllm.core.config import Settings

logger = get_logger(__name__)

KEY_PREFIX = "vllm:residency"
HEARTBEAT_INTERVAL_S = 10
HEARTBEAT_TTL_S = 30


def heartbeat_key(pool: str, pod: str) -> str:
    return f"{KEY_PREFIX}:{pool}:{pod}"


def pod_name() -> str:
    """This replica's identity in the key: the host name (= the pod name in Kubernetes)."""
    return socket.gethostname()


class ResidencyHeartbeat:
    """Writes the pool snapshot to Redis on a tick, and on demand. Never raises."""

    def __init__(
        self,
        *,
        snapshot: Callable[[], dict[str, Any]],
        pool: str,
        pod: str,
        redis: Any | None,
        interval_s: float = HEARTBEAT_INTERVAL_S,
        ttl_s: int = HEARTBEAT_TTL_S,
        on_tick: Callable[[], None] | None = None,
        gpu: Callable[[], dict[str, Any] | None] | None = None,
        disabled_reason: str | None = None,
    ) -> None:
        self._snapshot = snapshot
        self._gpu = gpu
        self._redis = redis
        self._interval_s = interval_s
        self._ttl_s = ttl_s
        self._on_tick = on_tick
        self._wake = asyncio.Event()
        self._healthy = True
        self.key = heartbeat_key(pool, pod)
        self.disabled_reason = disabled_reason if redis is None else None

    @property
    def enabled(self) -> bool:
        return self._redis is not None

    def kick(self) -> None:
        """Report now (an engine was loaded or unloaded), not on the next tick."""
        self._wake.set()

    def value(self) -> dict[str, Any]:
        """The heartbeat v2 value: the snapshot, additively wrapped (every v1 key kept)."""
        snapshot = self._snapshot()
        return {
            "schema_version": 2,
            **snapshot,
            "gpu": self._gpu() if self._gpu is not None else None,
            "reloading": snapshot.get("reloading", []),
        }

    async def publish(self) -> bool:
        """Write the snapshot with its TTL. ``False`` when disabled or Redis failed."""
        if self._redis is None:
            return False
        try:
            value = json.dumps(self.value(), separators=(",", ":"))
            await self._redis.set(self.key, value, ex=self._ttl_s)
        except Exception as exc:  # noqa: BLE001 — a heartbeat may never fail the replica
            if self._healthy:
                logger.warning(
                    "vllm.residency_heartbeat.publish_failed",
                    key=self.key,
                    error_type=type(exc).__name__,
                )
            self._healthy = False
            return False
        if not self._healthy:
            logger.info("vllm.residency_heartbeat.recovered", key=self.key)
        self._healthy = True
        return True

    async def run(self) -> None:
        """Tick until cancelled: pull the control plane if due, then publish."""
        while True:
            self._wake.clear()
            if self._on_tick is not None:
                try:
                    self._on_tick()
                except Exception as exc:  # noqa: BLE001 — the loop must survive its hook
                    logger.warning(
                        "vllm.residency_heartbeat.tick_failed", error_type=type(exc).__name__
                    )
            await self.publish()
            # `asyncio.timeout`, not `wait_for`: on 3.11 `wait_for` swallows a cancellation
            # that lands as the wake fires (a kick during shutdown), and the loop never ends.
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(self._interval_s):
                    await self._wake.wait()

    async def withdraw(self) -> None:
        """Delete this replica's key (it is leaving). Never raises."""
        if self._redis is None:
            return
        try:
            await self._redis.delete(self.key)
        except Exception as exc:  # noqa: BLE001 — the TTL removes it anyway
            logger.warning(
                "vllm.residency_heartbeat.withdraw_failed",
                key=self.key,
                error_type=type(exc).__name__,
            )

    async def aclose(self) -> None:
        if self._redis is None:
            return
        with contextlib.suppress(Exception):
            await self._redis.aclose()


def build_residency_heartbeat(
    settings: Settings,
    *,
    snapshot: Callable[[], dict[str, Any]],
    on_tick: Callable[[], None] | None = None,
    redis: Any | None = None,
    gpu: Callable[[], dict[str, Any] | None] | None = None,
    interval_s: float = HEARTBEAT_INTERVAL_S,
) -> ResidencyHeartbeat:
    """The heartbeat for this process's pool. ``redis`` injects a client (tests).

    Opens no connection: ``redis.asyncio.from_url`` is lazy, so the first write connects.
    """
    reason: str | None = None
    if redis is None:
        url = str(settings.redis_url).strip()
        if not url:
            reason = "REDIS_URL is blank"
        else:
            try:
                import redis.asyncio  # noqa: F401 — the availability probe
                from hope_env.redis_connection import create_redis, redis_spec_from_env
            except ImportError:
                reason = "the redis package is not installed"
            else:
                # Bounded and non-retrying: a missed beat is covered by the next one.
                # TASK-1184 W1 — the `command` role of the shared connection spec.
                redis = create_redis(
                    redis_spec_from_env(url),
                    "command",
                    socket_connect_timeout=2.0,
                    socket_timeout=5.0,
                    retry_on_timeout=False,
                )
    heartbeat = ResidencyHeartbeat(
        snapshot=snapshot,
        pool=settings.pool,
        pod=pod_name(),
        redis=redis,
        interval_s=interval_s,
        on_tick=on_tick,
        gpu=gpu,
        disabled_reason=reason,
    )
    if reason is not None:
        logger.warning(
            "vllm.residency_heartbeat.disabled",
            reason=reason,
            detail="the gateway cannot see this replica's residency",
        )
    else:
        logger.info("vllm.residency_heartbeat.enabled", key=heartbeat.key)
    return heartbeat
