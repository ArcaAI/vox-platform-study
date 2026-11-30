"""TASK-1184 W1 — the Dramatiq broker client comes from the shared Redis connection spec.

Only the CLIENT construction changes (lane L-W1); batch dispatch is lane L-W5's. With
``REDIS_MODE`` unset the broker connects to the same URL as before; with
``REDIS_MODE=sentinel`` it is a ``Sentinel.master_for`` client carrying the redis-py#3874
re-resolve, so a failover does not strand the worker on the demoted primary.
"""

from __future__ import annotations

from collections.abc import Iterator
from unittest.mock import MagicMock, patch

import pytest
from hope_env.redis_connection import ReResolvingSyncSentinelConnection
from redis.sentinel import SentinelConnectionPool


@pytest.fixture
def fresh_broker_module() -> Iterator[object]:
    from stt.core.messaging import broker as broker_module

    original = broker_module._broker
    broker_module._broker = None
    try:
        yield broker_module
    finally:
        broker_module._broker = original


def _configure(broker_module: object, url: str) -> tuple[MagicMock, MagicMock]:
    with (
        patch("stt.core.messaging.broker.RedisBroker") as broker_cls,
        patch("stt.core.messaging.broker.RedisBackend") as backend_cls,
        patch("stt.core.messaging.broker.dramatiq"),
        patch("stt.core.messaging.broker.settings") as settings,
    ):
        settings.transcription_timeout_seconds = 300
        settings.worker_max_retries = 3
        broker_module.configure_broker(url)  # type: ignore[attr-defined]
    return broker_cls, backend_cls


def test_standalone_broker_and_backend_share_one_client_on_the_same_url(
    fresh_broker_module: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("REDIS_MODE", raising=False)
    broker_cls, backend_cls = _configure(fresh_broker_module, "redis://:pw@hope-redis:6390/5")

    client = broker_cls.call_args.kwargs["client"]
    assert "url" not in broker_cls.call_args.kwargs
    assert backend_cls.call_args.kwargs["client"] is client
    kwargs = client.connection_pool.connection_kwargs
    assert (kwargs["host"], kwargs["port"], kwargs["db"], kwargs["password"]) == (
        "hope-redis",
        6390,
        5,
        "pw",
    )


def test_sentinel_broker_is_master_for_with_the_3874_workaround(
    fresh_broker_module: object, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("REDIS_MODE", "sentinel")
    monkeypatch.setenv("REDIS_ENDPOINTS", "s0:26379,s1:26379")
    monkeypatch.setenv("REDIS_SENTINEL_NAME", "hope")
    broker_cls, _ = _configure(fresh_broker_module, "redis://hope-redis:6379/0")

    pool = broker_cls.call_args.kwargs["client"].connection_pool
    assert isinstance(pool, SentinelConnectionPool)
    assert pool.service_name == "hope"
    assert pool.connection_class is ReResolvingSyncSentinelConnection
