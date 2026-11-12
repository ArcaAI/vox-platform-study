"""TASK-1180 AC-5 — a live log-level change reaches an IDLE service within one TTL.

Every service's effective-config client is read-triggered (TTL cache, single
flight). ``refresh_config_in_background`` lets a readiness probe — which the
kubelet calls every few seconds whatever the traffic — trigger that read without
waiting for it: the probe never blocks on the gateway, never fails, never logs.
"""

from __future__ import annotations

import asyncio
from typing import Any

from hope_obs import refresh_config_in_background


class _Client:
    def __init__(self, *, delay: float = 0.0, fail: bool = False) -> None:
        self.calls = 0
        self.delay = delay
        self.fail = fail

    async def get(self) -> object:
        self.calls += 1
        await asyncio.sleep(self.delay)
        if self.fail:
            raise RuntimeError("gateway down")
        return object()


def test_starts_the_read_without_awaiting_it() -> None:
    client = _Client(delay=0.05)

    async def probe() -> int:
        refresh_config_in_background(client)
        started_before_return = client.calls  # the task has not run yet
        await asyncio.sleep(0.1)
        return started_before_return

    assert asyncio.run(probe()) == 0
    assert client.calls == 1


def test_one_read_in_flight_per_client() -> None:
    client = _Client(delay=0.05)

    async def burst() -> None:
        for _ in range(5):
            refresh_config_in_background(client)
        await asyncio.sleep(0.1)
        refresh_config_in_background(client)  # the first finished: a new one may start
        await asyncio.sleep(0.1)

    asyncio.run(burst())
    assert client.calls == 2


def test_a_failing_read_is_swallowed(caplog: Any) -> None:
    client = _Client(fail=True)

    async def probe() -> None:
        refresh_config_in_background(client)
        await asyncio.sleep(0.01)

    asyncio.run(probe())
    assert client.calls == 1
    assert caplog.records == []


def test_no_client_or_no_loop_is_a_no_op() -> None:
    refresh_config_in_background(None)
    client = _Client()
    refresh_config_in_background(client)  # no running loop here
    assert client.calls == 0
