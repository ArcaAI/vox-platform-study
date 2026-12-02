"""TASK-1184 W8 F2 — a final is never lost to a Redis restart (E-19 redis run, F-19.2).

E-19 killed the single Valkey (``kill -9``, AOF everysec) mid-run: 24 finals in 9 sessions never
reached the client, while every acked audio frame survived. The STT log held exactly 24
``Failed to publish result`` lines, one per lost final, session for session: the inference worker
decoded the utterance while Redis was down (or loading), the XADD raised, the error was logged and
swallowed (``inference.py`` step 4), and the session moved on. The next final then advanced the
published watermark past the lost one, so neither this worker nor a takeover ever re-decoded it.

The contract these tests pin, on the result stream the gateway reads:

* a ``segment`` final is written at least once and in order: a transient write failure (connection
  lost, Redis loading) holds it and retries until it lands — or until the session's lease is lost,
  when the new owner re-decodes it from the watermark it never advanced;
* a final the store acknowledged but then lost with its un-fsynced AOF tail is re-sent, in order,
  before the next final (and before a status), with the watermark marks it carried;
* no utteranceIndex hole and no duplicate on the stream when nothing was lost.

A re-send of a final that DID survive is byte-identical, so the gateway's re-emission guard gives
it its original ``seq`` (``stt-ws.gateway.ts`` ``tagAndBuffer``) and the client sees it once.

Data loss is simulated on fakeredis (the shared test Valkey must not be killed): an outage is a
proxy that raises ``ConnectionError``; an AOF-tail loss is ``XDEL`` of the newest entries plus the
session hash rolled back to its earlier state.
"""

from __future__ import annotations

import asyncio
from typing import Any

import fakeredis
import pytest
from redis.exceptions import BusyLoadingError
from redis.exceptions import ConnectionError as RedisConnectionError

from stt.streaming import redis_streams as rs
from stt.streaming.redis_streams import (
    PUB_AUDIO_S,
    PUB_SEQ,
    PUB_STREAM_ID,
    PUB_UTTERANCE_COUNT,
    ResultPublisher,
)
from stt.streaming.schemas import SegmentResult
from stt.streaming.worker_lease import (
    FencedSessionRedis,
    SessionFencedError,
    SessionLease,
    claim_session_lease,
    lease_key,
)

SID = "s-f2"


class _Clock:
    def __call__(self) -> float:
        return 1000.0


class _Flaky:
    """The session's Redis, which can go down (every command raises) and come back."""

    def __init__(self, redis: Any) -> None:
        self._redis = redis
        self.down: BaseException | None = None
        self.failed_calls = 0

    def __getattr__(self, name: str) -> Any:
        target = getattr(self._redis, name)
        if not callable(target):
            return target

        async def call(*args: Any, **kwargs: Any) -> Any:
            if self.down is not None:
                self.failed_calls += 1
                raise self.down
            return await target(*args, **kwargs)

        return call


def _final(index: int, text: str | None = None) -> SegmentResult:
    start = index * 4.0
    return SegmentResult(
        text=text or f"utterance {index}",
        start_time=start,
        end_time=start + 3.5,
        is_final=True,
        utterance_index=index,
    )


def _partial(index: int) -> SegmentResult:
    start = index * 4.0
    return SegmentResult(
        text=f"partial {index}",
        start_time=start,
        end_time=start + 1.0,
        is_final=False,
        utterance_index=index,
    )


def _marks(result: SegmentResult) -> dict[str, str]:
    return {
        PUB_STREAM_ID: f"{int(result.end_time * 1000)}-0",
        PUB_SEQ: str(int(result.end_time * 50)),
        PUB_AUDIO_S: str(result.end_time),
        PUB_UTTERANCE_COUNT: str(result.utterance_index + 1),
    }


async def _session(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[ResultPublisher, Any, _Flaky, SessionLease]:
    # Retries back off in milliseconds here; production backs off up to seconds.
    monkeypatch.setattr(rs, "_RESULT_RETRY_BACKOFF_S", (0.001, 0.002), raising=False)
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    epoch = await claim_session_lease(redis, SID, "w-a", 15_000)
    lease = SessionLease(
        session_id=SID, worker_id="w-a", epoch=epoch or 0, ttl_s=15, interval_s=5, clock=_Clock()
    )
    flaky = _Flaky(redis)
    fenced = FencedSessionRedis(flaky, SID, lambda: lease)
    return ResultPublisher(fenced, SID, maxlen=10_000, watermark=_marks), redis, flaky, lease


async def _stream_finals(redis: Any) -> list[int]:
    entries = await redis.xrange(rs.result_stream_key(SID))
    return [int(f["utterance_index"]) for _id, f in entries if f.get("is_final") == "1"]


async def _hash(redis: Any) -> dict[str, str]:
    return dict(await redis.hgetall(rs.session_meta_key(SID)))


# ---------------------------------------------------------------- the E-19 mechanism: outage


async def test_a_final_decoded_while_redis_is_down_is_held_and_lands_in_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pub, redis, flaky, _lease = await _session(monkeypatch)
    for i in range(3):
        await pub.publish(_final(i))

    flaky.down = RedisConnectionError("Connection reset by peer")
    pending = asyncio.create_task(pub.publish(_final(3)))
    for _ in range(20):
        await asyncio.sleep(0.005)
    # E-19: this raised, inference.py logged "Failed to publish result" and the final was gone.
    assert not pending.done(), "a final must not be given up while Redis is unreachable"
    assert flaky.failed_calls >= 2, "the write is retried"

    # Valkey back, still replaying its AOF: LOADING is transient too.
    flaky.down = BusyLoadingError("Redis is loading the dataset in memory")
    await asyncio.sleep(0.01)
    flaky.down = None
    assert await asyncio.wait_for(pending, timeout=1.0) is not None
    await pub.publish(_final(4))

    assert await _stream_finals(redis) == [0, 1, 2, 3, 4]
    assert (await _hash(redis))[PUB_UTTERANCE_COUNT] == "5"


async def test_partials_are_not_written_ahead_of_a_held_final(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pub, redis, flaky, _lease = await _session(monkeypatch)
    await pub.publish(_final(0))
    flaky.down = RedisConnectionError("down")
    pending = asyncio.create_task(pub.publish(_final(1)))
    await asyncio.sleep(0.01)

    # The next utterance's partial, from the partial task: dropped, not raised, not reordered.
    assert await pub.publish(_partial(2)) is None
    flaky.down = None
    await asyncio.wait_for(pending, timeout=1.0)
    assert await _stream_finals(redis) == [0, 1]


async def test_a_lost_lease_ends_the_retry_the_new_owner_re_decodes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pub, redis, flaky, lease = await _session(monkeypatch)
    await pub.publish(_final(0))
    flaky.down = RedisConnectionError("down")
    pending = asyncio.create_task(pub.publish(_final(1)))
    await asyncio.sleep(0.01)

    # While this worker was cut off, a peer took the session over.
    await redis.delete(lease_key(SID))
    assert await claim_session_lease(redis, SID, "w-b", 15_000) == 2
    flaky.down = None

    with pytest.raises(SessionFencedError):
        await asyncio.wait_for(pending, timeout=1.0)
    assert lease.lost is True
    assert await _stream_finals(redis) == [0]
    # The watermark stays at utterance 0, so the new owner's replay starts at utterance 1.
    assert (await _hash(redis))[PUB_UTTERANCE_COUNT] == "1"


async def test_a_non_transient_error_is_not_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    pub, _redis, flaky, _lease = await _session(monkeypatch)
    flaky.down = ValueError("a bug, not an outage")
    with pytest.raises(ValueError):
        await asyncio.wait_for(pub.publish(_final(0)), timeout=1.0)
    assert flaky.failed_calls == 1


# ------------------------------------------------- the AOF everysec tail: acked, then lost


async def _lose_tail(redis: Any, entries: int, hash_before: dict[str, str]) -> None:
    """What a kill -9 with ``appendfsync everysec`` does: the newest writes vanish, the stream
    entries and the watermark HSET of the same script together."""
    key = rs.result_stream_key(SID)
    newest = await redis.xrevrange(key, count=entries)
    await redis.xdel(key, *[entry_id for entry_id, _f in newest])
    await redis.delete(rs.session_meta_key(SID))
    await redis.hset(rs.session_meta_key(SID), mapping=hash_before)


async def test_finals_lost_with_the_aof_tail_are_re_sent_before_the_next_final(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pub, redis, _flaky, _lease = await _session(monkeypatch)
    await pub.publish(_final(0))
    await pub.publish(_final(1))
    before = await _hash(redis)
    await pub.publish(_final(2))
    await pub.publish(_final(3))

    await _lose_tail(redis, 2, before)
    assert await _stream_finals(redis) == [0, 1]

    await pub.publish(_final(4))

    assert await _stream_finals(redis) == [0, 1, 2, 3, 4]
    assert (await _hash(redis))[PUB_UTTERANCE_COUNT] == "5"
    texts = [f["text"] for _id, f in await redis.xrange(rs.result_stream_key(SID))]
    assert texts == [f"utterance {i}" for i in range(5)], "a re-send is byte-identical"


async def test_a_lost_last_final_is_re_sent_before_the_closing_status(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pub, redis, _flaky, _lease = await _session(monkeypatch)
    await pub.publish(_final(0))
    before = await _hash(redis)
    await pub.publish(_final(1))
    await _lose_tail(redis, 1, before)

    await pub.publish_status("closed")

    entries = await redis.xrange(rs.result_stream_key(SID))
    assert await _stream_finals(redis) == [0, 1]
    assert entries[-1][1]["type"] == "status", "the terminal status stays last"


async def test_nothing_lost_means_nothing_re_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    pub, redis, _flaky, _lease = await _session(monkeypatch)
    for i in range(5):
        await pub.publish(_final(i))
        await pub.publish(_partial(i + 1))
    await pub.publish_status("closed")
    assert await _stream_finals(redis) == [0, 1, 2, 3, 4]
    assert await redis.xlen(rs.result_stream_key(SID)) == 11
