"""TASK-1180 C-2 — the effective-config refresh applies the platform log levels live.

The gateway serves ``{"observability": {"logLevel": ..., "logLevels": {...}}}``;
the refresh hands that block to ``hope_obs.apply_log_config`` (whose behaviour is
tested in ``packages/py-obs``). An absent block is handed over as ``None``, which
changes nothing.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest

from harness.core import effective_config as module

BLOCK = {"logLevel": "info", "logLevels": {"harness.core": "debug"}}


def _client(payload: dict[str, Any]) -> module.EffectiveConfigClient:
    return module.EffectiveConfigClient(
        "http://gateway.test/api/v1",
        "token",
        transport=httpx.MockTransport(lambda _request: httpx.Response(200, json=payload)),
    )


@pytest.mark.parametrize(
    ("payload", "expected"),
    [({"observability": BLOCK}, BLOCK), ({}, None)],
    ids=["block", "absent"],
)
def test_refresh_hands_the_observability_block_to_hope_obs(
    payload: dict[str, Any], expected: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[object] = []
    monkeypatch.setattr(module, "apply_log_config", seen.append)

    asyncio.run(_client(payload).get())

    assert seen == [expected]


def test_a_failed_refresh_applies_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[object] = []
    monkeypatch.setattr(module, "apply_log_config", seen.append)
    client = module.EffectiveConfigClient(
        "http://gateway.test/api/v1",
        "token",
        transport=httpx.MockTransport(lambda _request: httpx.Response(503)),
    )

    asyncio.run(client.get())

    assert seen == []


def test_the_idle_worker_housekeeping_tick_applies_the_log_levels(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-5: the Temporal worker has no probe; its 60 s housekeeping tick is the read."""
    from harness.temporal import worker

    seen: list[object] = []
    monkeypatch.setattr(module, "apply_log_config", seen.append)

    async def no_sweep() -> int:
        return 0

    monkeypatch.setattr(worker, "_sweep_model_caches_once", no_sweep)
    asyncio.run(worker._model_cache_housekeeping_once(_client({"observability": BLOCK})))

    assert seen == [BLOCK]
