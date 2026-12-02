"""TASK-1184 W5b (OD-6) — Redis Cluster key slots and the Cluster-aware keyspace walk.

The Python half of the gateway's ``baseServices/redis/connection/redis-slot.ts`` and
``redis-scan.ts``; both runtimes compute the same slot for the same key (the reference
vectors are pinned in both test suites).

* :func:`key_hash_slot` — CRC16/XMODEM mod 16384 over the UTF-8 bytes, applied to the first
  non-empty ``{tag}`` when there is one, as the server does.
* :func:`assert_same_slot` — what a multi-key command or Lua call must satisfy on a Cluster.
  redis-py's ``RedisCluster`` already refuses such a call client-side
  (``RedisClusterException``); this helper is for tests and call sites that want the reason
  named before a request is built.
* :func:`scan_keys` — every key matching a pattern; on a ``RedisCluster`` via ``scan_iter``,
  which walks every primary (a ``scan(cursor)`` loop sees one node only); never ``KEYS``
  (O(N), blocking).

No module-level ``redis`` import, so any service may use it without the ``[redis]`` extra.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any

__all__ = [
    "CrossSlotError",
    "SLOT_COUNT",
    "assert_same_slot",
    "hash_tag_of",
    "key_hash_slot",
    "scan_keys",
]

SLOT_COUNT = 16384


def _crc16_table() -> tuple[int, ...]:
    table = []
    for i in range(256):
        crc = i << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
        table.append(crc)
    return tuple(table)


_TABLE = _crc16_table()


def _crc16(data: bytes) -> int:
    crc = 0
    for byte in data:
        crc = ((crc << 8) & 0xFFFF) ^ _TABLE[((crc >> 8) ^ byte) & 0xFF]
    return crc


def _as_bytes(key: str | bytes) -> bytes:
    return key.encode("utf-8") if isinstance(key, str) else key


def hash_tag_of(key: str) -> str | None:
    """The tag Redis hashes for ``key`` (between the FIRST ``{`` and the next ``}``), or None."""
    start = key.find("{")
    if start < 0:
        return None
    end = key.find("}", start + 1)
    if end < 0 or end == start + 1:
        return None
    return key[start + 1 : end]


def key_hash_slot(key: str | bytes) -> int:
    """The Cluster slot (0..16383) of ``key``."""
    data = _as_bytes(key)
    start = data.find(b"{")
    if start >= 0:
        end = data.find(b"}", start + 1)
        if end > start + 1:
            return _crc16(data[start + 1 : end]) % SLOT_COUNT
    return _crc16(data) % SLOT_COUNT


class CrossSlotError(ValueError):
    """Keys of one multi-key command or Lua call map to more than one Cluster slot."""

    def __init__(self, context: str, keys: Iterable[str]) -> None:
        self.context = context
        self.keys = tuple(keys)
        super().__init__(
            f"CROSSSLOT: {context} keys {', '.join(self.keys)} map to more than one Redis "
            "Cluster slot (TASK-1184 OD-6)"
        )


def assert_same_slot(keys: Iterable[str | bytes], context: str = "command") -> None:
    """Raise :class:`CrossSlotError` unless every key is in one slot."""
    listed = list(keys)
    if len(listed) < 2:
        return
    first = key_hash_slot(listed[0])
    if any(key_hash_slot(key) != first for key in listed):
        raise CrossSlotError(
            context, [k.decode("utf-8") if isinstance(k, bytes) else k for k in listed]
        )


def _is_cluster(client: Any) -> bool:
    try:
        from redis.asyncio.cluster import RedisCluster
    except ImportError:  # pragma: no cover - redis is an optional extra
        return False
    return isinstance(client, RedisCluster)


def _decode(key: str | bytes) -> str:
    return key.decode("utf-8") if isinstance(key, bytes) else key


async def scan_keys(client: Any, pattern: str, *, count: int = 200) -> list[str]:
    """Every key matching ``pattern``, decoded and de-duplicated, in first-seen order. Never KEYS.

    On a ``RedisCluster`` the walk is ``scan_iter``, which visits every primary (one SCAN cursor
    covers one node only). Elsewhere it is the plain ``scan(cursor=…)`` walk.
    """
    seen: dict[str, None] = {}
    if _is_cluster(client):
        async for key in client.scan_iter(match=pattern, count=count):
            seen[_decode(key)] = None
        return list(seen)
    cursor: int | bytes = 0
    while True:
        cursor, keys = await client.scan(cursor=cursor, match=pattern, count=count)
        for key in keys:
            seen[_decode(key)] = None
        if not cursor or cursor in (b"0", "0"):
            return list(seen)
