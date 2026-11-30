"""TASK-1184 W8 (plan tests 3 and 12) — the lease fence on a REAL Valkey.

The unit tests run the scripts in fakeredis (``lupa``); this module runs the same Lua on a live
server. SAFE ON A SHARED INSTANCE, the same way as ``test_fleet_admission_valkey_task1184.py``:

* Opt-in only: skipped unless ``STT_LEASE_LIVE_REDIS_URL`` names the server (e.g. the test Valkey
  on :6380). No default.
* Every key belongs to a per-run session id ``w8-live-<uuid>``; teardown deletes exactly those keys.
  No FLUSH*, no SCAN outside the run's own keys.

Run:  STT_LEASE_LIVE_REDIS_URL=redis://:<pass>@localhost:6380/0 \\
      pytest apps/stt/tests/live/test_task1184_w8_lease_live.py -m integration
"""

from __future__ import annotations

import asyncio
import os
import uuid

import pytest

from stt.streaming import redis_streams as rs
from stt.streaming.redis_streams import IngestionConsumer
from stt.streaming.schemas import AudioEncoding, AudioFrame
from stt.streaming.worker_lease import (
    FencedSessionRedis,
    SessionFencedError,
    SessionLease,
    claim_session_lease,
    epoch_key,
    lease_key,
)

pytestmark = pytest.mark.integration

_URL = os.environ.get("STT_LEASE_LIVE_REDIS_URL")
if not _URL:
    pytest.skip(
        "set STT_LEASE_LIVE_REDIS_URL to run the live-Valkey lease tests", allow_module_level=True
    )


@pytest.fixture
async def live():
    import redis.asyncio as aioredis

    client = aioredis.Redis.from_url(_URL, decode_responses=True)
    sid = f"w8-live-{uuid.uuid4().hex[:12]}"
    keys = [
        lease_key(sid),
        epoch_key(sid),
        rs.result_stream_key(sid),
        rs.session_meta_key(sid),
        rs.audio_stream_key(sid),
    ]
    try:
        yield client, sid
    finally:
        await client.delete(*keys)
        assert await client.exists(*keys) == 0
        await client.aclose()


def _lease(sid: str, wid: str, epoch: int) -> SessionLease:
    return SessionLease(session_id=sid, worker_id=wid, epoch=epoch, ttl_s=15, interval_s=5)


async def test_3_live_a_stale_epoch_is_refused_and_the_current_one_writes(live) -> None:
    redis, sid = live
    first = await claim_session_lease(redis, sid, "w-a", 15_000)
    await redis.delete(lease_key(sid))
    second = await claim_session_lease(redis, sid, "w-b", 15_000)
    assert first and second and second > first

    stale = FencedSessionRedis(redis, sid, lambda: _lease(sid, "w-a", first))
    with pytest.raises(SessionFencedError):
        await stale.xadd(rs.result_stream_key(sid), {"type": "segment"}, maxlen=100)
    with pytest.raises(SessionFencedError):
        await stale.hset(rs.session_meta_key(sid), mapping={"status": "finalizing"})

    current = FencedSessionRedis(redis, sid, lambda: _lease(sid, "w-b", second))
    assert await current.xadd(rs.result_stream_key(sid), {"type": "segment"}, maxlen=100)
    await current.hset(rs.session_meta_key(sid), mapping={"status": "active"})

    assert await redis.xlen(rs.result_stream_key(sid)) == 1
    assert await redis.hget(rs.session_meta_key(sid), "status") == "active"


async def test_12_live_the_new_owner_takes_the_stalled_owners_pending_in_order(live) -> None:
    redis, sid = live
    key = rs.audio_stream_key(sid)
    await redis.xgroup_create(key, rs.AUDIO_CONSUMER_GROUP, id="0", mkstream=True)
    for seq in range(1, 6):
        await redis.xadd(
            key,
            AudioFrame(
                seq=seq,
                sr=16000,
                enc=AudioEncoding.PCM_S16LE,
                ch=1,
                data=b"\x00\x00",
                final=False,
                ts=0.0,
            ).to_redis_dict(),
        )
    # The stalled owner had fetched all five and dispatched none before its deadline.
    await redis.xreadgroup(rs.AUDIO_CONSUMER_GROUP, "w-a", {key: ">"}, count=100)

    epoch = await claim_session_lease(redis, sid, "w-b", 15_000)
    seen: list[int] = []

    async def _on_frame(frame: AudioFrame) -> None:
        seen.append(frame.seq)

    consumer = IngestionConsumer(
        redis=redis,
        session_id=sid,
        on_frame=_on_frame,
        consumer_name="w-b",
        lease=_lease(sid, "w-b", epoch or 0),
        block_ms=20,
    )
    await consumer.start()
    for _ in range(200):
        if len(seen) == 5:
            break
        await asyncio.sleep(0.01)
    await consumer.stop()

    assert seen == [1, 2, 3, 4, 5]


async def test_w8_a2_live_an_expired_lease_is_re_held_only_at_an_unmoved_epoch(live) -> None:
    redis, sid = live
    epoch = await claim_session_lease(redis, sid, "w-a", 15_000)
    lease = _lease(sid, "w-a", epoch or 0)
    fenced = FencedSessionRedis(redis, sid, lambda: lease)

    await redis.delete(lease_key(sid))  # lapsed, nobody claimed it
    assert await fenced.xadd(rs.result_stream_key(sid), {"type": "segment"}, maxlen=100)
    assert await redis.get(lease_key(sid)) == f"w-a|{epoch}"

    await redis.delete(lease_key(sid))
    await claim_session_lease(redis, sid, "w-b", 15_000)
    await redis.delete(lease_key(sid))  # a peer claimed it since: the epoch moved on
    assert await lease.confirm(redis) is False
    assert lease.lost is True


async def test_w8_a2_live_the_final_and_its_watermark_are_one_fenced_script(live) -> None:
    redis, sid = live
    epoch = await claim_session_lease(redis, sid, "w-a", 15_000)
    fenced = FencedSessionRedis(redis, sid, lambda: _lease(sid, "w-a", epoch or 0))
    meta = rs.session_meta_key(sid)

    for audio_s in ("2.5", "1.0"):  # the second (older) mark must not move it back
        await fenced.xadd_with_marks(
            rs.result_stream_key(sid),
            {"type": "segment"},
            maxlen=100,
            hash_key=meta,
            marks={"pub_audio_s": audio_s, "pub_seq": audio_s},
            guard_field="pub_audio_s",
        )
    assert await redis.xlen(rs.result_stream_key(sid)) == 2
    assert await redis.hget(meta, "pub_audio_s") == "2.5"

    await redis.set(lease_key(sid), "w-b|99", px=15_000)
    with pytest.raises(SessionFencedError):
        await fenced.xadd_with_marks(
            rs.result_stream_key(sid),
            {"type": "segment"},
            maxlen=100,
            hash_key=meta,
            marks={"pub_audio_s": "9.0"},
            guard_field="pub_audio_s",
        )
    assert await redis.xlen(rs.result_stream_key(sid)) == 2
    assert await redis.hget(meta, "pub_audio_s") == "2.5"


async def test_w8_a2_live_a_takeover_replays_acked_audio_after_the_watermark(live) -> None:
    redis, sid = live
    key = rs.audio_stream_key(sid)
    await redis.xgroup_create(key, rs.AUDIO_CONSUMER_GROUP, id="0", mkstream=True)
    ids = []
    for seq in range(1, 7):
        frame = AudioFrame(
            seq=seq,
            sr=16000,
            enc=AudioEncoding.PCM_S16LE,
            ch=1,
            data=b"\x00\x00",
            final=False,
            ts=0.0,
        )
        ids.append(await redis.xadd(key, frame.to_redis_dict()))
    got = await redis.xreadgroup(rs.AUDIO_CONSUMER_GROUP, "w-a", {key: ">"}, count=4)
    await redis.xack(key, rs.AUDIO_CONSUMER_GROUP, *[eid for eid, _f in got[0][1]])
    await redis.xreadgroup(rs.AUDIO_CONSUMER_GROUP, "w-a", {key: ">"}, count=2)  # 5-6 pending

    epoch = await claim_session_lease(redis, sid, "w-b", 15_000)
    seen: list[int] = []

    async def _on_frame(frame: AudioFrame) -> None:
        seen.append(frame.seq)

    consumer = IngestionConsumer(
        redis=redis,
        session_id=sid,
        on_frame=_on_frame,
        consumer_name="w-b",
        lease=_lease(sid, "w-b", epoch or 0),
        block_ms=20,
        replay_from=ids[1],  # finals published through seq 2
    )
    await consumer.start()
    for _ in range(200):
        if len(seen) >= 4:
            break
        await asyncio.sleep(0.01)
    await consumer.stop()

    assert seen == [3, 4, 5, 6]
    assert (await redis.xpending(key, rs.AUDIO_CONSUMER_GROUP))["pending"] == 0


async def test_w8_a4_live_the_settled_index_only_rises_and_only_for_the_holder(live) -> None:
    redis, sid = live
    epoch = await claim_session_lease(redis, sid, "w-a", 15_000)
    fenced = FencedSessionRedis(redis, sid, lambda: _lease(sid, "w-a", epoch or 0))
    meta = rs.session_meta_key(sid)

    await fenced.hset_max(meta, "seg_posted_through", 5)
    await fenced.hset_max(meta, "seg_posted_through", 3)
    assert await redis.hget(meta, "seg_posted_through") == "5"

    await redis.set(lease_key(sid), "w-b|99", px=15_000)
    with pytest.raises(SessionFencedError):
        await fenced.hset_max(meta, "seg_posted_through", 7)
    assert await redis.hget(meta, "seg_posted_through") == "5"
