"""TASK-1184 W8 lane A (§1a, plan tests 3, 4, 6, 12) — the fenced creator lease at the Redis edge.

* Test 3 — the result XADD and the session-hash HSET are checked against the lease IN LUA (one
  slot): a stale epoch is refused, the current one is written.
* Test 4 — past its local validity deadline a consumer dispatches nothing it fetched, and its
  XREADGROUP BLOCK never outlasts the deadline.
* Test 6 — XAUTOCLAIM runs once, on the first pass (min-idle 0); no periodic steal of a live
  consumer's in-flight frames.
* Test 12 — two consumers of one session on one Redis, the first one stalled: exactly one
  dispatches, and the new owner's seqs are contiguous.

Lua semantics run in fakeredis (lupa); ``tests/live/test_task1184_w8_lease_live.py`` repeats the
Lua half on the real test Valkey when ``STT_LEASE_LIVE_REDIS_URL`` is set.
"""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import fakeredis
import pytest

from stt.streaming import redis_streams as rs
from stt.streaming.redis_streams import IngestionConsumer, ResultPublisher
from stt.streaming.schemas import AudioEncoding, AudioFrame, SegmentResult
from stt.streaming.worker_lease import (
    FencedSessionRedis,
    SessionFencedError,
    SessionLease,
    claim_session_lease,
    lease_key,
)


class _Clock:
    def __init__(self, now: float = 1000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


def _lease(epoch: int, *, clock: _Clock | None = None, sid: str = "s-1", wid: str = "w-a") -> Any:
    return SessionLease(
        session_id=sid,
        worker_id=wid,
        epoch=epoch,
        ttl_s=15,
        interval_s=5,
        clock=clock or _Clock(),
    )


# ------------------------------------------------------------------------------------- test 3


async def test_3_a_stale_epoch_is_refused_on_the_result_xadd_and_the_hash_hset() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    first = await claim_session_lease(redis, "s-1", "w-a", 15_000)
    stale = _lease(first or 0)
    # A peer takes the session over: the lease now names it, with a newer epoch.
    await redis.delete(lease_key("s-1"))
    assert await claim_session_lease(redis, "s-1", "w-b", 15_000) == 2

    fenced = FencedSessionRedis(redis, "s-1", lambda: stale)
    with pytest.raises(SessionFencedError):
        await fenced.xadd(rs.result_stream_key("s-1"), {"type": "segment"}, maxlen=100)
    assert await redis.xlen(rs.result_stream_key("s-1")) == 0
    assert stale.lost is True

    with pytest.raises(SessionFencedError):
        await fenced.hset(rs.session_meta_key("s-1"), mapping={"status": "finalizing"})
    assert await redis.hgetall(rs.session_meta_key("s-1")) == {}


async def test_3_the_current_epoch_writes_and_other_keys_pass_through() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    epoch = await claim_session_lease(redis, "s-1", "w-a", 15_000)
    fenced = FencedSessionRedis(redis, "s-1", lambda: _lease(epoch or 0))

    publisher = ResultPublisher(fenced, "s-1", maxlen=100)
    assert await publisher.publish(SegmentResult(text="hi", is_final=True)) is not None
    await fenced.hset(rs.session_meta_key("s-1"), mapping={"status": "active"})
    await fenced.hset("stt:segment-outbox", "f", "v")  # not the session's key: unfenced

    assert await redis.xlen(rs.result_stream_key("s-1")) == 1
    assert await redis.hget(rs.session_meta_key("s-1"), "status") == "active"
    assert await redis.hget("stt:segment-outbox", "f") == "v"


# ------------------------------------------------------------------------------------- test 4


def _frame_fields(seq: int) -> dict[str, Any]:
    return AudioFrame(
        seq=seq,
        sr=16000,
        enc=AudioEncoding.PCM_S16LE,
        ch=1,
        data=b"\x00\x00",
        final=False,
        ts=0.0,
    ).to_redis_dict()


async def test_4_past_validity_a_fetched_batch_is_not_dispatched_and_block_is_clamped() -> None:
    clock = _Clock()
    lease = _lease(1, clock=clock)  # valid until now + 10 s
    clock.now = lease.deadline - 0.3  # 300 ms of validity left
    blocks: list[int] = []
    dispatched: list[int] = []

    redis = MagicMock()
    redis.xgroup_create = AsyncMock()
    redis.xautoclaim = AsyncMock(return_value=["0-0", [], []])
    redis.xack = AsyncMock()
    # The GET check: the lease is someone else's now.
    redis.eval = AsyncMock(return_value=-1)

    async def _xreadgroup(*_a: Any, block: int, **_k: Any) -> Any:
        blocks.append(block)
        clock.now += 0.5  # the read outlived the deadline
        return [["stt:{s-1}:audio", [("1-0", _frame_fields(1)), ("2-0", _frame_fields(2))]]]

    redis.xreadgroup = AsyncMock(side_effect=_xreadgroup)

    async def _on_frame(frame: AudioFrame) -> None:
        dispatched.append(frame.seq)

    consumer = IngestionConsumer(
        redis=redis, session_id="s-1", on_frame=_on_frame, consumer_name="w-a", lease=lease
    )
    await consumer.start()
    for _ in range(50):
        if lease.lost:
            break
        await asyncio.sleep(0.01)
    await consumer.stop()

    assert blocks and blocks[0] <= 300
    assert dispatched == []
    redis.xack.assert_not_awaited()
    assert lease.lost is True


async def test_4_a_lease_lost_mid_batch_acks_only_what_was_dispatched_before() -> None:
    lease = _lease(1)
    dispatched: list[int] = []
    redis = MagicMock()
    redis.xgroup_create = AsyncMock()
    redis.xautoclaim = AsyncMock(return_value=["0-0", [], []])
    redis.xack = AsyncMock()
    calls = 0

    async def _xreadgroup(*_a: Any, **_k: Any) -> Any:
        nonlocal calls
        calls += 1
        if calls > 1:
            await asyncio.sleep(10)
        return [["k", [(f"{i}-0", _frame_fields(i)) for i in (1, 2, 3)]]]

    redis.xreadgroup = AsyncMock(side_effect=_xreadgroup)

    async def _on_frame(frame: AudioFrame) -> None:
        dispatched.append(frame.seq)
        if frame.seq == 2:
            lease.mark_lost()  # e.g. its result XADD was fenced

    consumer = IngestionConsumer(
        redis=redis, session_id="s-1", on_frame=_on_frame, consumer_name="w-a", lease=lease
    )
    await consumer.start()
    await asyncio.sleep(0.05)
    await consumer.stop()

    assert dispatched == [1, 2]
    redis.xack.assert_awaited_once()
    assert redis.xack.await_args.args[2:] == ("1-0",)


# ------------------------------------------------------------------------------------- test 6


async def test_6_xautoclaim_runs_only_on_the_first_pass() -> None:
    # RED was taken with every clock read a minute apart (so the old 15 s throttle could not hide
    # a periodic claim): it was awaited 6 times. The module no longer reads a clock at all.
    assert not hasattr(rs, "time")
    redis = MagicMock()
    redis.xgroup_create = AsyncMock()
    redis.xautoclaim = AsyncMock(return_value=["0-0", [], []])
    reads = 0

    async def _xreadgroup(*_a: Any, **_k: Any) -> Any:
        nonlocal reads
        reads += 1
        await asyncio.sleep(0)
        return []

    redis.xreadgroup = AsyncMock(side_effect=_xreadgroup)
    consumer = IngestionConsumer(redis=redis, session_id="s-1", on_frame=AsyncMock())
    await consumer.start()
    for _ in range(100):
        if reads >= 5:
            break
        await asyncio.sleep(0.001)
    await consumer.stop()

    assert reads >= 5
    redis.xautoclaim.assert_awaited_once()
    assert redis.xautoclaim.await_args.kwargs["min_idle_time"] == 0


def test_6_the_periodic_claim_constants_are_gone() -> None:
    assert not hasattr(rs, "_DEFAULT_CLAIM_MIN_IDLE_MS")
    assert not hasattr(rs, "_DEFAULT_CLAIM_INTERVAL_S")


# ------------------------------------------------------------------------------------ test 12


async def test_12_two_consumers_one_stalled_exactly_one_dispatches_contiguously() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    sid = "s-12"
    key = rs.audio_stream_key(sid)
    for seq in range(1, 6):
        await redis.xadd(key, _frame_fields(seq))

    clock_a = _Clock()
    epoch_a = await claim_session_lease(redis, sid, "w-a", 15_000)
    lease_a = SessionLease(
        session_id=sid, worker_id="w-a", epoch=epoch_a or 0, ttl_s=15, interval_s=5, clock=clock_a
    )
    seen_a: list[int] = []
    seen_b: list[int] = []

    async def _on_a(frame: AudioFrame) -> None:
        seen_a.append(frame.seq)

    async def _on_b(frame: AudioFrame) -> None:
        seen_b.append(frame.seq)

    a = IngestionConsumer(
        redis=redis, session_id=sid, on_frame=_on_a, consumer_name="w-a", lease=lease_a, block_ms=20
    )
    await a.start()
    for _ in range(100):
        if len(seen_a) == 5:
            break
        await asyncio.sleep(0.005)
    assert seen_a == [1, 2, 3, 4, 5]

    # A stalls: its heartbeat stops renewing. Its local deadline passes while its Redis lease has
    # less than one interval left (deadline = renew + ttl - interval), so A stops reading.
    await redis.pexpire(lease_key(sid), 4000)
    clock_a.now = lease_a.deadline + 0.1
    await asyncio.sleep(0.05)
    await redis.xadd(key, _frame_fields(6))
    await asyncio.sleep(0.05)
    assert seen_a == [1, 2, 3, 4, 5]  # A, past its deadline, takes nothing

    # The lease lapses in Redis; B's sweep claims the session; A learns it on its GET check.
    await redis.delete(lease_key(sid))
    epoch_b = await claim_session_lease(redis, sid, "w-b", 15_000)
    assert epoch_b and epoch_b > lease_a.epoch
    for _ in range(200):
        if lease_a.lost:
            break
        await asyncio.sleep(0.01)
    lease_b = SessionLease(session_id=sid, worker_id="w-b", epoch=epoch_b, ttl_s=15, interval_s=5)
    b = IngestionConsumer(
        redis=redis, session_id=sid, on_frame=_on_b, consumer_name="w-b", lease=lease_b, block_ms=20
    )
    await b.start()
    for seq in range(7, 11):
        await redis.xadd(key, _frame_fields(seq))
    for _ in range(200):
        if len(seen_b) == 5:
            break
        await asyncio.sleep(0.005)
    await a.stop()
    await b.stop()

    assert seen_a == [1, 2, 3, 4, 5]
    assert seen_b == [6, 7, 8, 9, 10]
    assert lease_a.lost is True
