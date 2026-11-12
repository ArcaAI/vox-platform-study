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

from hope_vllm.core import effective_config as module

BLOCK = {"logLevel": "info", "logLevels": {"hope_vllm.core": "debug"}}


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


def test_the_residency_heartbeat_refresh_applies_the_log_levels(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AC-5: an idle replica's residency-heartbeat tick schedules this refresh."""
    from types import SimpleNamespace

    seen: list[object] = []
    monkeypatch.setattr(module, "apply_log_config", seen.append)
    monkeypatch.setattr(module, "ensure_invalidation_listener", lambda _state: None)
    monkeypatch.setattr(module, "apply_control_plane", lambda *_a, **_k: None)
    state = SimpleNamespace(
        effective_config_client=_client({"observability": BLOCK}), settings=object()
    )

    asyncio.run(module.refresh_control_plane(state))

    assert seen == [BLOCK]
