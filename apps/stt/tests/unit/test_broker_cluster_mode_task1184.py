"""TASK-1184 E-13 F-E13-1 — the STT web app must start with ``REDIS_MODE=cluster``.

The app process never enqueues batch work (the gateway does), so the Dramatiq Redis
broker it built at boot only served a queue-depth gauge. The sync ``broker`` role refuses
cluster mode (Dramatiq's Lua is not slot-safe), which made startup fail whatever
``stt.batch.engine`` was. In cluster mode the app now installs an in-memory broker
instead; the Dramatiq worker process itself still refuses cluster mode by name.
"""

from __future__ import annotations

from collections.abc import Iterator

import dramatiq
import pytest
from dramatiq.brokers.stub import StubBroker
from hope_env.redis_connection import RedisSpecError


@pytest.fixture
def fresh_broker_module() -> Iterator[object]:
    from stt.core.messaging import broker as broker_module

    original = broker_module._broker
    original_global = dramatiq.get_broker()
    broker_module._broker = None
    try:
        yield broker_module
    finally:
        broker_module._broker = original
        dramatiq.set_broker(original_global)


def _cluster_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("REDIS_MODE", "cluster")
    monkeypatch.setenv("REDIS_ENDPOINTS", "v0:6379,v1:6379,v2:6379")


async def test_app_startup_in_cluster_mode_skips_the_redis_broker(
    fresh_broker_module: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    _cluster_env(monkeypatch)

    await fresh_broker_module.initialize_redis()  # type: ignore[attr-defined]

    assert fresh_broker_module._broker is None  # type: ignore[attr-defined]
    assert isinstance(dramatiq.get_broker(), StubBroker)
    await fresh_broker_module.close_redis()  # type: ignore[attr-defined]


def test_the_dramatiq_worker_broker_still_refuses_cluster_mode(
    fresh_broker_module: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    _cluster_env(monkeypatch)

    with pytest.raises(RedisSpecError, match="REDIS_MODE=cluster"):
        fresh_broker_module.configure_broker("redis://hope-valkey:6379/0")  # type: ignore[attr-defined]
