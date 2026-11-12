"""TASK-1180 AC-5 — the readiness probe keeps the effective config (and the live log
level) fresh on an idle pod: it starts the TTL-cached read without waiting for it."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any


class _Client:
    def __init__(self) -> None:
        self.calls = 0

    async def get(self) -> object:
        self.calls += 1
        return object()


class _DeadRedis:
    async def ping(self) -> None:
        raise ConnectionError("down")


def _request(client: Any) -> Any:
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(effective_config_client=client))
    )


async def _probe(call: Any) -> None:
    try:
        await call
    except Exception:  # noqa: BLE001, S110 - only the refresh side effect is under test
        pass
    await asyncio.sleep(0.01)  # let the background read run


def test_readiness_starts_the_effective_config_read() -> None:
    from text.api.endpoints.health import readiness

    client = _Client()
    registry = SimpleNamespace(list_providers=lambda: [])
    asyncio.run(
        _probe(readiness(registry=registry, redis_client=_DeadRedis(), effective_config=client))  # type: ignore[arg-type]
    )
    assert client.calls == 1
