"""Keep a service's effective-config snapshot fresh on an idle pod (TASK-1180 AC-5).

Every service's effective-config client is read-triggered: a TTL cache with a
single-flight refresh, refetched only when something reads it. The platform
``logLevel`` / ``logLevels`` arrive on that refresh (``apply_log_config``), so a
pod nobody calls would never see a level change. The readiness probe is the one
caller the kubelet guarantees every few seconds, so it starts the read here —
WITHOUT awaiting it: a probe must never block on, fail over, or log about the
gateway. Within one TTL the read is a cache hit and costs one short task.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

#: The in-flight read per client, so a burst of probes starts one read, and so the
#: task is referenced until it finishes (an unreferenced task can be collected).
_IN_FLIGHT: dict[int, asyncio.Task[None]] = {}


async def _read(get: Callable[[], Awaitable[Any]]) -> None:
    try:
        await get()
    except Exception:  # noqa: BLE001, S110 - the client logs its own fetch failures
        pass


def refresh_config_in_background(client: object) -> None:
    """Start ``client.get()`` on the running loop unless one is already in flight.

    Never awaits, never raises, never logs. No client, or no running loop, is a no-op.
    """
    get = getattr(client, "get", None)
    if not callable(get):
        return
    key = id(client)
    running = _IN_FLIGHT.get(key)
    if running is not None and not running.done():
        return
    try:
        task = asyncio.get_running_loop().create_task(_read(get))
    except RuntimeError:
        return
    _IN_FLIGHT[key] = task

    def _forget(done: asyncio.Task[None]) -> None:
        if _IN_FLIGHT.get(key) is done:
            del _IN_FLIGHT[key]

    task.add_done_callback(_forget)
