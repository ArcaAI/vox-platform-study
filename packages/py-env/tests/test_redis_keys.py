"""TASK-1184 W5b (OD-6) — Cluster key slots and the Cluster-aware keyspace walk, Python side.

The vectors are the Redis Cluster specification's and match the TypeScript
``redis-slot.ts`` (``redis-slot.task1184.test.ts``), so both runtimes agree on which keys
share a slot.
"""

from __future__ import annotations

from typing import Any

import pytest

from hope_env.redis_keys import (
    CrossSlotError,
    assert_same_slot,
    hash_tag_of,
    key_hash_slot,
    scan_keys,
)


def test_reference_vectors() -> None:
    assert key_hash_slot("123456789") == 0x31C3 % 16384
    assert key_hash_slot("foo") == 12182
    assert key_hash_slot("") == 0
    # Same values the TS test pins (cross-checked against ioredis' cluster-key-slot).
    assert key_hash_slot("stt:{abc}:audio") == 7638
    assert key_hash_slot("é") == 10180


def test_hash_tags() -> None:
    assert key_hash_slot("stt:{abc}:audio") == key_hash_slot("stt:{abc}:result")
    assert hash_tag_of("foo{}{bar}") is None
    assert hash_tag_of("foo{{bar}}zap") == "{bar"
    assert hash_tag_of("foo{bar}{zap}") == "bar"
    assert key_hash_slot(b"stt:{abc}:audio") == key_hash_slot("abc")


def test_assert_same_slot() -> None:
    assert_same_slot([])
    assert_same_slot(["a"])
    assert_same_slot(["run:{r1}:seq", "run:{r1}:events"])
    with pytest.raises(CrossSlotError, match="EVAL.*a.*b"):
        assert_same_slot(["a", "b"], "EVAL")


class _StandaloneClient:
    """A plain client: the cursor walk over ``scan`` — the shape the STT recovery tests mock."""

    def __init__(self, pages: list[tuple[int, list[Any]]]) -> None:
        self._pages = list(pages)
        self.calls: list[dict[str, Any]] = []

    async def scan(
        self, cursor: int = 0, match: str | None = None, count: int | None = None
    ) -> Any:
        self.calls.append({"cursor": cursor, "match": match, "count": count})
        return self._pages.pop(0)

    async def keys(self, *args: Any, **kwargs: Any) -> Any:  # pragma: no cover - must not run
        raise AssertionError("scan_keys must never send KEYS")


async def test_scan_keys_standalone_walks_the_cursor_decodes_and_dedupes() -> None:
    client = _StandaloneClient([(7, [b"p:1", "p:2"]), (0, [b"p:1", "p:3"])])
    assert await scan_keys(client, "p:*", count=50) == ["p:1", "p:2", "p:3"]
    assert client.calls == [
        {"cursor": 0, "match": "p:*", "count": 50},
        {"cursor": 7, "match": "p:*", "count": 50},
    ]


async def test_scan_keys_cluster_walks_every_primary_via_scan_iter() -> None:
    from redis.asyncio.cluster import RedisCluster

    class _FakeCluster(RedisCluster):  # type: ignore[misc]
        def __init__(self) -> None:  # no connection: only scan_iter is exercised
            self.calls: list[dict[str, Any]] = []

        async def scan_iter(self, match: Any = None, count: Any = None, **_: Any) -> Any:
            self.calls.append({"match": match, "count": count})
            for key in (b"n1:a", b"n2:b", b"n1:a"):
                yield key

        async def scan(self, *args: Any, **kwargs: Any) -> Any:  # pragma: no cover
            raise AssertionError("one SCAN cursor covers one node of a Cluster")

    client = _FakeCluster()
    assert await scan_keys(client, "n*", count=10) == ["n1:a", "n2:b"]
    assert client.calls == [{"match": "n*", "count": 10}]
