"""TASK-1150: a connection saved after the worker's last pull must not fail a job until the TTL expires."""

from __future__ import annotations

import httpx
import pytest

from stt.core.effective_config import EffectiveConfigClient


def _client(answers: list[dict]) -> tuple[EffectiveConfigClient, list[int]]:
    calls: list[int] = []

    def handler(_request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(200, json=answers[min(len(calls) - 1, len(answers) - 1)])

    client = EffectiveConfigClient(
        base_url="http://gateway.test",
        api_key="k",
        transport=httpx.MockTransport(handler),
        time_func=lambda: 0.0,
    )
    return client, calls


@pytest.mark.asyncio
async def test_a_declared_key_missing_from_the_cached_map_refetches_once() -> None:
    client, calls = _client([{"a": {}}, {"a": {}, "b": {}}])
    await client.get_provider_overrides("t1")

    overrides = await client.get_provider_overrides("t1", required_keys=("b",))

    assert "b" in overrides
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_a_present_key_uses_the_cache() -> None:
    client, calls = _client([{"a": {}}])
    await client.get_provider_overrides("t1")

    await client.get_provider_overrides("t1", required_keys=("a",))

    assert len(calls) == 1
