"""STT batch (Dramatiq) worker heartbeat in Redis (TASK-1170, AC-6..AC-8).

The worker's liveness heartbeat (TASK-990 F10, ``stt.worker.WorkerHeartbeat``) is a FILE
inside the container: the kubelet can see it, the gateway cannot. Each successful tick of
that heartbeat now also writes, on the Dramatiq broker's own (synchronous) Redis client:

* key ``stt:batch-worker:<hostname>:<pid>`` — one per worker PROCESS (the dramatiq CLI
  forks several). ``stt:worker:<id>`` is already the STREAMING worker's key, hence the
  ``batch-worker`` prefix;
* value ``{schemaVersion: 1, service: "stt-worker", version, instanceId, writtenAt}``;
* TTL 3 x ``WorkerHeartbeatSettings.interval_s`` — no setting of its own.

A tick that withholds the file (dead thread, every thread stalled) withholds this too, so
the key expires and the gateway's readiness sweep stops counting the process. A clean
shutdown deletes the key. A Redis failure never raises; it is logged on the transition
from healthy to failing, not every tick.

The shape is frozen by ``tests/contracts/stt-batch-worker-heartbeat.fixture.json`` and read
by the gateway (``packages/applications/src/services/ai-readiness/stt-batch.reader.ts``).
Precedent: ``apps/vllm/src/hope_vllm/core/residency_heartbeat.py``.
"""

from __future__ import annotations

import json
import math
import os
import socket
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any

from hope_env import BuildInfoReader

from stt.core.logging import get_logger

logger = get_logger(__name__)

KEY_PREFIX = "stt:batch-worker"
SERVICE = "stt-worker"
SCHEMA_VERSION = 1
TTL_INTERVALS = 3


def current_instance_id() -> str:
    """``<hostname>:<pid>`` — the hostname is the pod name in Kubernetes."""
    return f"{socket.gethostname()}:{os.getpid()}"


def read_build_version(reader_factory: Callable[[], Any] | None = None) -> str | None:
    """The running image's version from the baked build-info (the same source as
    ``/health``). ``None`` only when it cannot be read."""
    factory = reader_factory if reader_factory is not None else BuildInfoReader
    try:
        version = factory().get_build_info().version
    except Exception as exc:  # noqa: BLE001 — a missing version must not stop the worker
        logger.warning("stt.worker.batch_heartbeat_version_unreadable", error=str(exc))
        return None
    return version if isinstance(version, str) and version else None


def _utc_now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class BatchWorkerHeartbeat:
    """Writes this worker process's TTL'd heartbeat key. Never raises."""

    def __init__(
        self,
        *,
        redis: Any,
        version: str | None,
        interval_s: float,
        instance_id: str | None = None,
    ) -> None:
        self._redis = redis
        self._version = version
        self.instance_id = instance_id if instance_id is not None else current_instance_id()
        self.key = f"{KEY_PREFIX}:{self.instance_id}"
        self.ttl_s = math.ceil(TTL_INTERVALS * interval_s)
        self._healthy = True

    def value(self) -> dict[str, Any]:
        return {
            "schemaVersion": SCHEMA_VERSION,
            "service": SERVICE,
            "version": self._version,
            "instanceId": self.instance_id,
            "writtenAt": _utc_now_iso(),
        }

    def publish(self) -> bool:
        """``SET key value EX ttl``. ``False`` when Redis failed."""
        try:
            value = json.dumps(self.value(), separators=(",", ":"))
            self._redis.set(self.key, value, ex=self.ttl_s)
        except Exception as exc:  # noqa: BLE001 — a heartbeat may never fail the worker
            if self._healthy:
                logger.warning(
                    "stt.worker.batch_heartbeat_publish_failed",
                    key=self.key,
                    error_type=type(exc).__name__,
                )
            self._healthy = False
            return False
        if not self._healthy:
            logger.info("stt.worker.batch_heartbeat_recovered", key=self.key)
        self._healthy = True
        return True

    def withdraw(self) -> None:
        """Delete the key (the process is leaving). The TTL removes it anyway."""
        try:
            self._redis.delete(self.key)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "stt.worker.batch_heartbeat_withdraw_failed",
                key=self.key,
                error_type=type(exc).__name__,
            )
