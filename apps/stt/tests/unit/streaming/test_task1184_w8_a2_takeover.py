"""TASK-1184 W8 lane A2 — correctness of session ownership and takeover.

* F1 — the orphan fair share counts the sessions held fleet-wide (this worker's own included), so
  a survivor takes a dead peer's sessions; the last live worker takes every orphan.
* F2 — a recovered session holds its lease through the whole rebuild (it is ``_creating`` until
  it enters ``_sessions``), and the claimed lease object is the one its writers are fenced with.
* F3 — a duplicate create on the worker that already serves (or is building) the session never
  re-claims the lease under it: it answers with the live session.
* F4 — an expired lease nobody else claimed is re-claimed at the same epoch, not torn down; a
  final refused for a stale epoch is handed to the shared outbox, not dropped.
* F5 — the resume watermark (utterance index, audio position) is written with the final it
  describes, read AFTER the claim, and a takeover resumes there — duplex engines included.
* F6 — 409 ``STT_SESSION_OWNED`` only for an owner-routed create (C-W8-3).
"""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis
import pytest
from test_task1184_w8_session_ownership import (
    _create,
    _hash,
    _manager,
    _recover,
    _recovery_manager,
)

from stt.streaming import session_manager as sm
from stt.streaming.redis_streams import result_stream_key, session_meta_key, worker_key
from stt.streaming.session_manager import SessionManager
from stt.streaming.worker_lease import (
    FencedSessionRedis,
    SessionFencedError,
    SessionLease,
    SessionOwnedError,
    claim_session_lease,
    lease_key,
    renew_session_leases,
)

# ------------------------------------------------------------------------------------------ F1


async def _orphans(redis: Any, owner: str, count: int, prefix: str) -> None:
    for i in range(count):
        sid = f"{prefix}-{i}"
        await redis.hset(session_meta_key(sid), mapping=_hash(sid, owner))


async def test_f1_the_last_live_worker_takes_every_orphan() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    # Workers A and B held 10 sessions each; B died. A is the only live worker.
    await _orphans(redis, "w-dead", 10, "b")
    mgr = _recovery_manager(redis, "w-a")
    mgr._sessions = {f"a-{i}": MagicMock(session_id=f"a-{i}") for i in range(10)}
    mgr._fleet_admission = MagicMock(live_workers=AsyncMock(return_value=1))

    await _recover(mgr)

    assert mgr._assemble_session_runtime.await_count == 10


async def test_f1_the_fair_share_counts_this_workers_own_sessions() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    # A, B and C held 10 each; C died. 30 sessions over 2 live workers = 15 each.
    await _orphans(redis, "w-dead", 10, "c")
    await _orphans(redis, "w-b", 10, "b")
    await redis.hset(worker_key("w-b"), "active_sessions", "10")
    mgr = _recovery_manager(redis, "w-a")
    mgr._sessions = {f"a-{i}": MagicMock(session_id=f"a-{i}") for i in range(10)}
    mgr._fleet_admission = MagicMock(live_workers=AsyncMock(return_value=2))

    await _recover(mgr)

    assert mgr._assemble_session_runtime.await_count == 5


async def _settle() -> None:
    for _ in range(10):
        await asyncio.sleep(0)


# ------------------------------------------------------------------------------------------ F2


async def test_f2_a_recovered_session_keeps_its_lease_through_the_rebuild() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(session_meta_key("s-o"), mapping=_hash("s-o", "w-dead"))
    mgr = _recovery_manager(redis)
    seen: dict[str, Any] = {}

    async def _slow_assembly(**_kw: Any) -> Any:
        # The cold model load (4.6-16 s): the heartbeat beats meanwhile.
        seen["creating"] = "s-o" in mgr._creating
        await redis.pexpire(lease_key("s-o"), 1000)
        await SessionManager._renew_session_leases(mgr)
        seen["held"] = "s-o" in sm._held_leases_of(mgr)
        seen["pttl"] = await redis.pttl(lease_key("s-o"))
        return MagicMock(target_sr=16000)

    mgr._assemble_session_runtime = AsyncMock(side_effect=_slow_assembly)

    built = await _recover(mgr)

    assert (seen["creating"], seen["held"]) == (True, True)
    assert seen["pttl"] > 1000  # renewed back to the full TTL
    lease = sm._held_leases_of(mgr)["s-o"]
    assert built["consumers"][0]["lease"] is lease
    assert built["sessions"][0]["redis"]._lease() is lease
    assert "s-o" not in mgr._creating
    assert "s-o" in mgr._sessions


async def test_f2_the_creator_lease_survives_a_heartbeat_during_admission() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)

    async def _admit(*_a: Any, **_k: Any) -> None:
        await SessionManager._renew_session_leases(mgr)

    with patch.object(sm, "admit_session", side_effect=_admit):
        seen = await _create(mgr)

    lease = sm._held_leases_of(mgr)["s1"]
    assert seen["consumer_kwargs"]["lease"] is lease


# ------------------------------------------------------------------------------------------ F3


async def test_f3_a_duplicate_create_on_the_same_worker_answers_with_the_live_session() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    live = mgr._sessions["s1"]

    again = await SessionManager.create_session(
        mgr, session_id="s1", tenant_id="t1", resolved_spec={"any": "spec"}
    )

    assert again is live
    assert await redis.get(lease_key("s1")) == "w-a|1"  # no new epoch under the live session
    assert sm._held_leases_of(mgr)["s1"].epoch == 1
    mgr._assemble_session_runtime.assert_awaited_once()
    mgr.remove_session.assert_not_awaited()


async def test_f3_a_create_racing_one_in_flight_waits_for_it() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    release = asyncio.Event()
    assembled = MagicMock()

    async def _slow(**_kw: Any) -> Any:
        await release.wait()  # the cold model load
        return assembled

    mgr._assemble_session_runtime = AsyncMock(side_effect=_slow)
    first = asyncio.create_task(_create(mgr))
    await _settle()
    second = asyncio.create_task(
        SessionManager.create_session(
            mgr, session_id="s1", tenant_id="t1", resolved_spec={"any": "spec"}
        )
    )
    await _settle()
    release.set()
    await first

    assert await second is mgr._sessions["s1"]
    assert await redis.get(lease_key("s1")) == "w-a|1"
    mgr._assemble_session_runtime.assert_awaited_once()


# ------------------------------------------------------------------------------------------ F6


async def test_f6_an_unmarked_create_of_a_session_held_elsewhere_gets_the_legacy_answer() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _create(_manager(redis, "w-a"))
    other = _manager(redis, "w-b")

    seen = await _create(other)  # no X-Hope-Owner-Routed: created, unfenced, as before W8

    other._assemble_session_runtime.assert_awaited_once()
    assert seen["consumer_kwargs"]["lease"] is None
    assert await redis.get(lease_key("s1")) == "w-a|1"
    # The unfenced duplicate keeps no watermark of its own: it cannot move the holder's.
    assert sm._watermarks_of(other) == {}


async def test_f5_the_creator_persists_the_initial_watermark() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)

    assert await redis.hget(session_meta_key("s1"), "pub_stream_id") == "0-0"
    assert await redis.hget(session_meta_key("s1"), "pub_utterance_count") == "0"
    assert "s1" in sm._watermarks_of(mgr)


async def test_f6_an_owner_routed_create_of_a_session_held_elsewhere_is_refused() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await _create(_manager(redis, "w-a"))
    other = _manager(redis, "w-b")

    with pytest.raises(SessionOwnedError) as refused:
        await _create(other, owner_routed=True)

    assert refused.value.owner_worker_id == "w-a"
    other._assemble_session_runtime.assert_not_awaited()


# ---------------------------------------------------------------- F4: an expired lease is re-held


def _held(epoch: int, sid: str = "s-1", wid: str = "w-a") -> SessionLease:
    return SessionLease(session_id=sid, worker_id=wid, epoch=epoch, ttl_s=15, interval_s=5)


async def test_f4_a_renewal_re_claims_an_expired_lease_nobody_else_took() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    epoch = await claim_session_lease(redis, "s-1", "w-a", 15_000)
    await redis.delete(lease_key("s-1"))  # it lapsed: the heartbeat was late, nobody claimed it

    _sent, results = await renew_session_leases(redis, [_held(epoch or 0)])

    assert [int(r) for r in results] == [1]
    assert await redis.get(lease_key("s-1")) == "w-a|1"
    assert 0 < await redis.pttl(lease_key("s-1")) <= 15_000


async def test_f4_a_lease_a_peer_claimed_in_between_is_not_re_claimed() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    first = await claim_session_lease(redis, "s-1", "w-a", 15_000)
    await redis.delete(lease_key("s-1"))
    await claim_session_lease(redis, "s-1", "w-b", 15_000)
    await redis.delete(lease_key("s-1"))  # the peer's lapsed too: the epoch moved on regardless

    _sent, results = await renew_session_leases(redis, [_held(first or 0)])
    fenced = FencedSessionRedis(redis, "s-1", lambda: _held(first or 0))

    assert [int(r) for r in results] == [0]
    with pytest.raises(SessionFencedError):
        await fenced.xadd(result_stream_key("s-1"), {"type": "segment"}, maxlen=100)
    assert await redis.get(lease_key("s-1")) is None


async def test_f4_a_fenced_write_and_the_get_check_re_claim_an_expired_lease() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    epoch = await claim_session_lease(redis, "s-1", "w-a", 15_000)
    lease = _held(epoch or 0)
    fenced = FencedSessionRedis(redis, "s-1", lambda: lease)

    await redis.delete(lease_key("s-1"))
    assert await fenced.xadd(result_stream_key("s-1"), {"type": "segment"}, maxlen=100)
    await redis.delete(lease_key("s-1"))
    await fenced.hset(session_meta_key("s-1"), mapping={"status": "active"})
    await redis.delete(lease_key("s-1"))
    assert await lease.confirm(redis) is True

    assert not lease.lost
    assert await redis.get(lease_key("s-1")) == "w-a|1"


async def test_f4_an_expired_lease_does_not_tear_the_session_down() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    mgr._sessions = {"s1": MagicMock(session_id="s1")}
    mgr.remove_session = AsyncMock()
    await redis.delete(lease_key("s1"))

    await SessionManager._renew_session_leases(mgr)
    await _settle()

    mgr.remove_session.assert_not_awaited()
    assert not sm._held_leases_of(mgr)["s1"].lost
    assert await redis.get(lease_key("s1")) == "w-a|1"


async def test_f4_a_final_refused_for_a_stale_epoch_is_handed_to_the_shared_outbox() -> None:
    # The old owner PUBLISHED this final while it held the lease (the result XADD is fenced), then
    # lost the session before its outbox posted it. The gateway answers 409 STT_EPOCH_STALE; the
    # new owner resumes after the published watermark and never re-decodes it — so dropping it
    # lost it. It is parked instead, and any worker's re-drive (no epoch) delivers it.
    from stt.core.exceptions import APIGatewayError
    from stt.streaming.schemas import SegmentResult
    from stt.streaming.segment_outbox import SEGMENT_OUTBOX_KEY, drain_segment_outbox

    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = MagicMock(spec=SessionManager)
    mgr._redis = redis
    mgr._worker_id = "w-a"
    mgr._segment_outboxes = {}
    mgr._audio_offset_ms = MagicMock(return_value=0)
    posted: list[dict[str, Any]] = []

    async def _post(body: dict[str, Any], *, session_epoch: int | None = None) -> Any:
        if session_epoch is not None:
            raise APIGatewayError("409", details={"status_code": 409, "path": "/x"})
        posted.append(body)
        return {}

    mgr._get_api_client = MagicMock(return_value=MagicMock(post_stt_segments=_post))
    sm._held_leases_of(mgr)["s1"] = _held(3, sid="s1")
    session = MagicMock(session_id="s1", consultation_id="c1", tenant_id="t1")
    SessionManager._attach_segment_outbox(mgr, session)
    outbox = mgr._segment_outboxes["s1"]

    outbox.add(SegmentResult(text="hello", is_final=True, utterance_index=4))
    await outbox.close()

    assert await redis.hlen(SEGMENT_OUTBOX_KEY) == 1
    await drain_segment_outbox(redis, _post, worker_id="w-b", max_attempts=5)
    assert [s["utteranceIndex"] for b in posted for s in b["segments"]] == [4]


# ------------------------------------------------- F5 / F4: the published watermark and the resume


def _frame(seq: int, *, final: bool = False) -> dict[str, Any]:
    from stt.streaming.schemas import AudioEncoding, AudioFrame

    return AudioFrame(
        seq=seq,
        sr=16000,
        enc=AudioEncoding.PCM_S16LE,
        ch=1,
        data=b"\x00\x00" * 320,  # 20 ms
        final=final,
        ts=0.0,
    ).to_redis_dict()


def test_f5_the_watermark_is_the_last_frame_wholly_before_the_final_end() -> None:
    from stt.streaming.redis_streams import AudioWatermark

    wm = AudioWatermark(stream_id="0-0", seq=-1, audio_s=0.0, utterance_count=0)
    for seq in range(5):
        wm.note(round(0.02 * (seq + 1), 4), seq, f"{seq + 1}-0")

    fields = wm.advance(0.05, utterance_count=1)

    # Frames end at 0.02, 0.04, 0.06...: everything up to 0.04 is decoded and published.
    assert fields == {
        "pub_stream_id": "2-0",
        "pub_seq": "1",
        "pub_audio_s": "0.04",
        "pub_utterance_count": "1",
    }
    # Never backwards: an earlier final (a correction) keeps the mark and the count.
    assert wm.advance(0.01, utterance_count=0)["pub_stream_id"] == "2-0"
    assert wm.advance(0.01, utterance_count=0)["pub_utterance_count"] == "1"
    assert wm.stream_id == "2-0"


async def test_f5_the_watermark_is_written_with_the_final_in_one_fenced_script() -> None:
    from stt.streaming.redis_streams import ResultPublisher
    from stt.streaming.schemas import SegmentResult

    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    epoch = await claim_session_lease(redis, "s-1", "w-a", 15_000)
    lease = _held(epoch or 0)
    marks = iter([{"pub_audio_s": "1.5", "pub_utterance_count": "4"}, {"pub_audio_s": "0.5"}])
    publisher = ResultPublisher(
        FencedSessionRedis(redis, "s-1", lambda: lease),
        "s-1",
        maxlen=100,
        watermark=lambda _r: next(marks),
    )

    await publisher.publish(SegmentResult(text="a", is_final=True, utterance_index=3))
    await publisher.publish(SegmentResult(text="b", is_final=True, utterance_index=1))

    assert await redis.xlen(result_stream_key("s-1")) == 2
    # The second (older) mark did not move the watermark back.
    assert await redis.hget(session_meta_key("s-1"), "pub_audio_s") == "1.5"
    assert await redis.hget(session_meta_key("s-1"), "pub_utterance_count") == "4"

    # A worker that lost the session writes neither the final nor the watermark.
    await redis.set(lease_key("s-1"), "w-b|9", px=15_000)
    stale = ResultPublisher(
        FencedSessionRedis(redis, "s-1", lambda: _held(epoch or 0)),
        "s-1",
        maxlen=100,
        watermark=lambda _r: {"pub_audio_s": "9.0"},
    )
    with pytest.raises(SessionFencedError):
        await stale.publish(SegmentResult(text="c", is_final=True, utterance_index=5))
    assert await redis.xlen(result_stream_key("s-1")) == 2
    assert await redis.hget(session_meta_key("s-1"), "pub_audio_s") == "1.5"


async def test_f4_the_new_owner_re_decodes_acked_audio_after_the_published_watermark() -> None:
    from stt.streaming.redis_streams import (
        AUDIO_CONSUMER_GROUP,
        IngestionConsumer,
        audio_stream_key,
    )

    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    sid = "s-r"
    key = audio_stream_key(sid)
    await redis.xgroup_create(key, AUDIO_CONSUMER_GROUP, id="0", mkstream=True)
    ids = [await redis.xadd(key, _frame(seq)) for seq in range(1, 9)]
    # The old owner dispatched and ACKED 1-6 (finals published only up to seq 3), and fetched
    # 7-8 without dispatching them before it lost the lease.
    got = await redis.xreadgroup(AUDIO_CONSUMER_GROUP, "w-a", {key: ">"}, count=6)
    await redis.xack(key, AUDIO_CONSUMER_GROUP, *[eid for eid, _f in got[0][1]])
    await redis.xreadgroup(AUDIO_CONSUMER_GROUP, "w-a", {key: ">"}, count=2)

    epoch = await claim_session_lease(redis, sid, "w-b", 15_000)
    seen: list[int] = []

    async def _on_frame(frame: Any) -> None:
        seen.append(frame.seq)

    consumer = IngestionConsumer(
        redis=redis,
        session_id=sid,
        on_frame=_on_frame,
        consumer_name="w-b",
        lease=_held(epoch or 0, sid=sid, wid="w-b"),
        block_ms=20,
        replay_from=ids[2],  # the watermark: seq 3
    )
    await consumer.start()
    await redis.xadd(key, _frame(9))
    for _ in range(200):
        if len(seen) >= 6:
            break
        await asyncio.sleep(0.01)
    await consumer.stop()

    assert seen == [4, 5, 6, 7, 8, 9]
    pending = await redis.xpending(key, AUDIO_CONSUMER_GROUP)
    assert pending["pending"] == 0


def _published_hash(sid: str, owner: str) -> dict[str, str]:
    return _hash(
        sid,
        owner,
        # The batch-cadence fields lag the finals already published...
        utterance_count="1",
        total_duration_seconds="1.0",
        last_seq="90",
        last_stream_id="90-0",
        # ...the watermark written WITH the last final does not.
        pub_stream_id="50-0",
        pub_seq="49",
        pub_audio_s="2.5",
        pub_utterance_count="3",
    )


async def test_f5_a_takeover_resumes_at_the_watermark_read_after_the_claim() -> None:
    from stt.streaming.preprocessor import StreamingPreprocessor

    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(session_meta_key("s-o"), mapping=_hash("s-o", "w-dead"))
    mgr = _recovery_manager(redis)
    claim = mgr._claim_session_lease

    async def _claim_while_the_last_final_lands(session_id: str) -> Any:
        # The previous owner's last publish lands between the sweep's scan and its claim.
        await redis.hset(session_meta_key("s-o"), mapping=_published_hash("s-o", "w-dead"))
        return await claim(session_id)

    mgr._claim_session_lease = _claim_while_the_last_final_lands
    preprocessor = MagicMock(spec=StreamingPreprocessor)
    mgr._assemble_session_runtime = AsyncMock(
        return_value=MagicMock(target_sr=16000, preprocessor=preprocessor)
    )

    built = await _recover(mgr)

    preprocessor.resume_at.assert_called_once_with(elapsed_s=2.5, utterance_count=3)
    meta = built["sessions"][0]["metadata"]
    assert (meta.last_seq, meta.utterance_count, meta.total_duration_seconds) == (49, 3, 2.5)
    assert built["consumers"][0]["replay_from"] == "50-0"


async def test_f5_a_takeover_resumes_a_duplex_engine_too() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(session_meta_key("s-d"), mapping=_published_hash("s-d", "w-dead"))
    mgr = _recovery_manager(redis)
    for name in (
        "_duplex_sessions",
        "_duplex_audio_seconds",
        "_duplex_span_starts",
        "_duplex_utterance_indices",
    ):
        setattr(mgr, name, {})

    async def _assemble(**_kw: Any) -> Any:
        # What `_assemble_session_runtime` does for a duplex engine: a fresh vendor socket at 0.
        sm._duplex_sessions_of(mgr)["s-d"] = MagicMock()
        mgr._duplex_audio_seconds["s-d"] = 0.0
        mgr._duplex_span_starts["s-d"] = 0.0
        mgr._duplex_utterance_indices["s-d"] = 0
        return MagicMock(target_sr=16000)

    mgr._assemble_session_runtime = AsyncMock(side_effect=_assemble)

    await _recover(mgr)

    assert mgr._duplex_utterance_indices["s-d"] == 3
    assert mgr._duplex_audio_seconds["s-d"] == 2.5
    assert mgr._duplex_span_starts["s-d"] == 2.5


async def test_f4_the_audio_stream_is_trimmed_no_further_than_the_watermark() -> None:
    from stt.streaming.redis_streams import AudioWatermark

    redis = MagicMock()
    redis.xtrim = AsyncMock()
    mgr = MagicMock(spec=SessionManager)
    mgr._redis = redis
    mgr._audio_trim_interval_s = 30.0
    mgr._last_audio_trim_at = {}
    mgr._signal_ingest_progress = MagicMock()
    sm._watermarks_of(mgr)["s1"] = AudioWatermark(
        stream_id="40-0", seq=39, audio_s=1.0, utterance_count=2
    )
    session = MagicMock(session_id="s1", last_seq=99, total_duration_seconds=2.0)
    session.utterance_count = 2

    await SessionManager._make_batch_handler(mgr, session)("99-0")

    assert redis.xtrim.await_args.kwargs["minid"] == "40-0"


def test_f5_the_manager_notes_new_frames_and_marks_each_final() -> None:
    from stt.streaming.redis_streams import AudioWatermark
    from stt.streaming.schemas import AudioEncoding, AudioFrame, SegmentResult

    mgr = MagicMock(spec=SessionManager)
    sm._watermarks_of(mgr)["s1"] = AudioWatermark(
        stream_id="0-0", seq=-1, audio_s=0.0, utterance_count=0
    )
    session = MagicMock(session_id="s1", last_seq=0, total_duration_seconds=0.02)
    note = sm._watermark_noter(mgr, session)

    def _f(seq: int) -> AudioFrame:
        return AudioFrame(
            seq=seq, sr=16000, enc=AudioEncoding.PCM_S16LE, ch=1, data=b"", final=False, ts=0.0
        )

    note("1-0", _f(0))
    session.last_seq, session.total_duration_seconds = 1, 0.04
    note("2-0", _f(1))
    note("1-0", _f(0))  # a redelivery the seq guard refused: not noted
    fields = sm._watermark_fields(mgr, "s1")(
        SegmentResult(text="x", is_final=True, end_time=0.05, utterance_index=0)
    )

    assert fields is not None
    assert (fields["pub_stream_id"], fields["pub_utterance_count"]) == ("2-0", "1")
