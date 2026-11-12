"""TASK-1180 AC-5 — an idle Dramatiq worker still picks up a live log-level change.

The worker has no HTTP probe, and its effective-config client is only read when a
job runs. Its liveness heartbeat ticks every few seconds whatever the queue holds,
so each tick also starts the TTL-cached read on the worker loop — without waiting,
failing or logging.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pytest

import stt.core.effective_config as effective_config
import stt.worker as worker_module
from stt.worker import WorkerHeartbeat


class _Thread:
    def is_alive(self) -> bool:
        return True


class _Worker:
    consumers = {"stt_batch": _Thread()}
    workers = [_Thread()]


def _heartbeat(tmp_path: Path, on_tick: Any) -> WorkerHeartbeat:
    return WorkerHeartbeat(
        _Worker(),
        directory=tmp_path / "hb",
        interval_s=15.0,
        stall_after_s=1200.0,
        on_tick=on_tick,
    )


def test_every_tick_calls_on_tick(tmp_path: Path) -> None:
    ticks: list[int] = []
    hb = _heartbeat(tmp_path, lambda: ticks.append(1))
    hb.tick()
    hb.tick()
    assert ticks == [1, 1]


def test_a_failing_on_tick_never_costs_the_heartbeat(tmp_path: Path) -> None:
    def explode() -> None:
        raise RuntimeError("gateway down")

    assert _heartbeat(tmp_path, explode).tick() is True


def test_the_tick_hook_reads_the_effective_config_on_the_worker_loop(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class Client:
        calls = 0

        async def get(self) -> object:
            Client.calls += 1
            return object()

    client = Client()
    monkeypatch.setattr(effective_config, "get_effective_config_client", lambda: client)

    worker_module.refresh_effective_config_on_worker_loop()

    deadline = time.monotonic() + 5
    while Client.calls == 0 and time.monotonic() < deadline:
        time.sleep(0.01)
    assert Client.calls == 1
