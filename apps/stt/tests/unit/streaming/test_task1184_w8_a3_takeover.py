"""TASK-1184 W8 lane A3 — the second review of the takeover path.

* I1 — a final published but still waiting in the segment outbox when its pod dies reaches the
  gateway anyway: the outbox records how far it has settled (``seg_posted_through``), and a
  takeover re-posts the result-stream finals between that and the watermark.
* I2 — a lease this worker released is never revived by a late fenced write or GET check.
* I3 — a recovered session's result publisher is fenced with the CLAIMED lease, and a lease lost
  during the rebuild aborts the rebuild.
* I4 — through a long silence (VAD idle, nothing queued to decode) the watermark keeps moving, so
  the audio stream is trimmed and a takeover does not re-decode minutes of silence.
* I5 — recording chunk numbers are persisted as chunks upload, so a takeover after a crash numbers
  its chunks after them instead of overwriting chunk 0.
* The gateway's owner-routed retry of a create, arriving at the pod that serves the session,
  gets the live session (same answer as a fresh create) and the epoch does not move.
"""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import AsyncMock, MagicMock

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
from stt.streaming.redis_streams import (
    AudioWatermark,
    result_stream_key,
    session_meta_key,
)
from stt.streaming.schemas import SegmentResult
from stt.streaming.segment_outbox import SegmentOutbox
from stt.streaming.session_manager import SessionManager
from stt.streaming.worker_lease import (
    FencedSessionRedis,
    SessionFencedError,
    SessionLease,
    claim_session_lease,
    lease_key,
)


async def _settle() -> None:
    for _ in range(10):
        await asyncio.sleep(0)


# ------------------------------------------------------------------------------------------ I1


async def test_i1_the_outbox_records_how_far_its_batches_have_settled() -> None:
    settled: list[int] = []

    async def _on_settled(index: int) -> None:
        settled.append(index)

    outbox = SegmentOutbox(
        redis=fakeredis.FakeAsyncRedis(decode_responses=True),
        session_id="s1",
        tenant_id="t1",
        consultation_id="c1",
        post=AsyncMock(return_value={}),
        audio_offset_ms=lambda: 0,
        on_settled=_on_settled,
    )
    for index in (0, 1, 2):
        outbox.add(SegmentResult(text=f"u{index}", is_final=True, utterance_index=index))
    await outbox.close()

    assert settled == [2]


async def test_i1_the_manager_persists_the_settled_index_through_the_fence() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = MagicMock(spec=SessionManager)
    mgr._redis = redis
    mgr._segment_outboxes = {}
    mgr._audio_offset_ms = MagicMock(return_value=0)
    mgr._get_api_client = MagicMock(
        return_value=MagicMock(post_stt_segments=AsyncMock(return_value={}))
    )
    epoch = await claim_session_lease(redis, "s1", "w-a", 15_000)
    sm._held_leases_of(mgr)["s1"] = SessionLease(
        session_id="s1", worker_id="w-a", epoch=epoch or 0, ttl_s=15, interval_s=5
    )
    session = MagicMock(session_id="s1", consultation_id="c1", tenant_id="t1")
    SessionManager._attach_segment_outbox(mgr, session)
    outbox = mgr._segment_outboxes["s1"]

    outbox.add(SegmentResult(text="hi", is_final=True, utterance_index=4))
    await outbox.close()

    assert await redis.hget(session_meta_key("s1"), "seg_posted_through") == "4"


async def test_i1_a_takeover_re_posts_the_finals_its_predecessor_never_posted() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    for index, text in enumerate(["zero", "one", "two", "three"]):
        await redis.xadd(
            result_stream_key("s-o"),
            SegmentResult(text=text, is_final=True, utterance_index=index).to_redis_dict(),
        )
        await redis.xadd(  # a partial in between: never a segment
            result_stream_key("s-o"),
            SegmentResult(
                text=text + "...", is_final=False, utterance_index=index + 1
            ).to_redis_dict(),
        )
    await redis.hset(
        session_meta_key("s-o"),
        mapping=_hash(
            "s-o",
            "w-dead",
            consultation_id="c1",
            pub_stream_id="9-0",
            pub_seq="9",
            pub_audio_s="4.0",
            pub_utterance_count="4",
            # The dead owner's outbox had posted 0 and 1; 2 and 3 were waiting when it died.
            seg_posted_through="1",
        ),
    )
    mgr = _recovery_manager(redis)
    outbox = MagicMock()

    def _attach(session: Any) -> None:
        mgr._segment_outboxes["s-o"] = outbox  # `session` is the patched StreamSession

    mgr._segment_outboxes = {}
    mgr._attach_segment_outbox = MagicMock(side_effect=_attach)

    await _recover(mgr)

    added = [c.args[0] for c in outbox.add.call_args_list]
    assert [(r.utterance_index, r.text) for r in added] == [(2, "two"), (3, "three")]


# ------------------------------------------------------------------------------------------ I2


async def test_i2_a_released_lease_is_not_revived_by_a_late_write_or_get_check() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    lease = sm._held_leases_of(mgr)["s1"]
    late_writer = FencedSessionRedis(redis, "s1", lambda: lease)

    await SessionManager._release_session_lease(mgr, "s1")  # a hand-off, or a teardown

    with pytest.raises(SessionFencedError):
        await late_writer.xadd(result_stream_key("s1"), {"type": "segment"}, maxlen=100)
    with pytest.raises(SessionFencedError):
        await late_writer.hset(session_meta_key("s1"), mapping={"status": "active"})
    assert await lease.confirm(redis) is False
    assert await redis.get(lease_key("s1")) is None  # a peer can claim it at once
    assert await claim_session_lease(redis, "s1", "w-b", 15_000) == 2


# ------------------------------------------------------------------------------------------ I3


async def test_i3_the_result_publisher_is_fenced_with_the_lease_it_is_given() -> None:
    # The `MagicMock(spec=SessionManager)` shape test_task977_per_agent_front_end.py assembles on.
    mgr = MagicMock(spec=SessionManager)
    mgr._profile = MagicMock()
    mgr._redis = AsyncMock()
    mgr._load_vad_service = AsyncMock(return_value=MagicMock())
    mgr._load_asr_pipeline = AsyncMock(return_value=(MagicMock(), None))
    mgr._load_gloss_pipeline = AsyncMock(return_value=None)
    lease = SessionLease(session_id="s-977", worker_id="w-a", epoch=3, ttl_s=15, interval_s=5)

    runtime = await SessionManager._assemble_session_runtime(
        mgr,
        session_id="s-977",
        tenant_id="t-977",
        consultation_id=None,
        user_id=None,
        sample_rate=16000,
        pipeline_config=None,
        build_speaker_identifier=False,
        lease=lease,
    )

    assert runtime.publisher._redis._lease() is lease


async def test_i3_recovery_assembles_with_the_claimed_lease_and_aborts_when_it_is_lost() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(session_meta_key("s-o"), mapping=_hash("s-o", "w-dead"))
    mgr = _recovery_manager(redis)
    mgr.remove_session = AsyncMock()
    seen: dict[str, Any] = {}

    async def _assemble(**kw: Any) -> Any:
        seen["lease"] = kw.get("lease")
        kw["lease"].mark_lost()  # a peer took the session over during the cold load
        return MagicMock(target_sr=16000)

    mgr._assemble_session_runtime = AsyncMock(side_effect=_assemble)

    await _recover(mgr)

    assert isinstance(seen["lease"], SessionLease)
    assert "s-o" not in mgr._sessions
    mgr.remove_session.assert_awaited_once()


# ------------------------------------------------------------------------------------------ I4


async def test_i4_through_a_silence_the_watermark_moves_and_the_stream_is_trimmed() -> None:
    from stt.streaming.preprocessor import StreamingPreprocessor

    redis = MagicMock()
    redis.xtrim = AsyncMock()
    mgr = MagicMock(spec=SessionManager)
    mgr._redis = redis
    mgr._audio_trim_interval_s = 30.0
    mgr._last_audio_trim_at = {}
    mgr._signal_ingest_progress = MagicMock()
    preprocessor = MagicMock(spec=StreamingPreprocessor, in_speech=False, passthrough=False)
    mgr._preprocessors = {"s1": preprocessor}
    mgr._inference_queues = {"s1": asyncio.Queue()}
    mark = AudioWatermark(stream_id="10-0", seq=9, audio_s=1.0, utterance_count=2)
    for i in range(10, 300):  # ~58 s of silence after the last final
        mark.note(round(0.2 * i, 4), i, f"{i + 1}-0")
    sm._watermarks_of(mgr)["s1"] = mark
    session = MagicMock(session_id="s1", last_seq=299, total_duration_seconds=59.8)
    session.utterance_count = 2

    await SessionManager._make_batch_handler(mgr, session)("300-0")

    minid = redis.xtrim.await_args.kwargs["minid"]
    assert minid != "10-0"
    assert mark.audio_s >= 58.0  # within the pre-speech margin of now
    assert mark.audio_s <= 59.8 - 0.9


async def test_i4_never_while_speech_is_open_or_a_decode_is_queued() -> None:
    from stt.streaming.preprocessor import StreamingPreprocessor

    for in_speech, queued in ((True, False), (False, True)):
        mgr = MagicMock(spec=SessionManager)
        mgr._redis = MagicMock(xtrim=AsyncMock())
        mgr._audio_trim_interval_s = 30.0
        mgr._last_audio_trim_at = {}
        mgr._signal_ingest_progress = MagicMock()
        preprocessor = MagicMock(spec=StreamingPreprocessor, in_speech=in_speech, passthrough=False)
        mgr._preprocessors = {"s1": preprocessor}
        queue: asyncio.Queue[Any] = asyncio.Queue()
        if queued:
            queue.put_nowait(object())
        mgr._inference_queues = {"s1": queue}
        mark = AudioWatermark(stream_id="10-0", seq=9, audio_s=1.0, utterance_count=2)
        for i in range(10, 300):
            mark.note(round(0.2 * i, 4), i, f"{i + 1}-0")
        sm._watermarks_of(mgr)["s1"] = mark
        session = MagicMock(session_id="s1", last_seq=299, total_duration_seconds=59.8)

        await SessionManager._make_batch_handler(mgr, session)("300-0")

        assert mark.stream_id == "10-0"
        assert mgr._redis.xtrim.await_args.kwargs["minid"] == "10-0"


# ------------------------------------------------------------------------------------------ I5


async def test_i5_an_uploaded_chunk_number_is_persisted_for_a_takeover() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    mgr._dual_capture = {}
    mgr._chunk_offsets = {}
    mgr._chunk_indices = {"s1": 4}
    mgr._processed_chunk_offsets = {}
    mgr._processed_chunk_indices = {}
    mgr._last_snapshot_at = {}
    mgr._get_blob_service = MagicMock(
        return_value=MagicMock(upload_streaming_raw_chunk=AsyncMock())
    )
    mgr._snapshot_source = MagicMock(return_value="raw")
    session = MagicMock(session_id="s1", tenant_id="t1", audio_buffer=bytearray(b"\x01" * 64))

    await SessionManager._upload_snapshot(mgr, session)

    assert await redis.hget(session_meta_key("s1"), "handoff_raw_chunk_index") == "5"


async def test_i5_a_takeover_after_a_crash_numbers_its_chunks_after_the_uploaded_ones() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(
        session_meta_key("s-o"),
        mapping=_hash(
            "s-o", "w-dead", handoff_raw_chunk_index="7", handoff_processed_chunk_index="3"
        ),
    )
    mgr = _recovery_manager(redis)
    mgr._chunk_indices = {}
    mgr._processed_chunk_indices = {}

    await _recover(mgr)

    assert (mgr._chunk_indices["s-o"], mgr._processed_chunk_indices["s-o"]) == (7, 3)


# -------------------------------------------------------- the gateway's owner-routed create retry


async def test_an_owner_routed_create_at_the_owner_pod_returns_the_live_session() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)
    await _create(mgr)
    live = mgr._sessions["s1"]

    again = await SessionManager.create_session(
        mgr, session_id="s1", tenant_id="t1", resolved_spec={"any": "spec"}, owner_routed=True
    )

    assert again is live
    assert await redis.get(lease_key("s1")) == "w-a|1"
    mgr._assemble_session_runtime.assert_awaited_once()


def test_the_route_answers_a_returned_live_session_like_a_fresh_create() -> None:
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from stt.streaming._runtime import clear_runtime, set_session_manager
    from stt.streaming.api.routes import router
    from tests.helpers.resolved_spec import resolved_spec

    clear_runtime()
    mgr = AsyncMock()
    mgr.create_session = AsyncMock(return_value=MagicMock(session_id="s1"))
    mgr.capacity_guard = MagicMock(max_streams=4, active_count=1)
    mgr.get_switch_controller = MagicMock(return_value=None)
    mgr.get_voice_profile_seeded = MagicMock(return_value=False)
    mgr.get_language_resolution = MagicMock(return_value=None)
    set_session_manager(mgr)
    app = FastAPI()
    app.include_router(router)
    try:
        resp = TestClient(app).post(
            "/internal/streaming/sessions",
            json={"session_id": "s1", "tenant_id": "t1", "resolved_spec": resolved_spec()},
            headers={"X-Hope-Owner-Routed": "1"},
        )
    finally:
        clear_runtime()

    assert resp.status_code == 201
    assert (resp.json()["session_id"], resp.json()["status"]) == ("s1", "active")
