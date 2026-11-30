"""TASK-1184 W3 (§5.5) — G-4: a DRAINING worker hands its sessions over at the next utterance
boundary, instead of holding them until they end (or until SIGKILL orphans them).

Before: ``begin_drain`` only refused NEW sessions and ``wait_for_drain`` waited for the live ones
to finish on their own — a 30-minute consultation outlives any termination grace, so a rollout
ended in SIGKILL and the sessions sat orphaned until a peer's sweep noticed the dead heartbeat.

Now, at the first point where VAD is NOT inside an utterance:

1. the ingestion consumer stops, acknowledging only the frames it processed — the rest of its
   batch stays PENDING, so the peer that takes over claims them (XAUTOCLAIM) and nothing is lost;
2. utterances already cut are transcribed (the inference queue drains);
3. the session is persisted UNASSIGNED (``worker_id`` empty), with its raw/processed chunk
   counters, so a peer's sweep takes it at once and continues the chunk numbering;
4. it is removed locally WITHOUT finalizing and without a terminal outcome — it has not ended.
"""

from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

from stt.streaming.redis_streams import AUDIO_CONSUMER_GROUP, IngestionConsumer
from stt.streaming.schemas import SessionMetadata, SessionStatus
from stt.streaming.session_manager import SessionManager


def _frame_fields(seq: int) -> dict[bytes, bytes]:
    return {
        b"seq": str(seq).encode(),
        b"sr": b"16000",
        b"enc": b"pcm_s16le",
        b"ch": b"1",
        b"data": b"\x00\x01" * 160,
        b"final": b"0",
        b"ts": b"0",
    }


def _consumer(
    batch_seqs: list[int], *, reads: int = 1
) -> tuple[IngestionConsumer, MagicMock, list[int]]:
    redis = MagicMock()
    redis.xgroup_create = AsyncMock()
    redis.xautoclaim = AsyncMock(return_value=["0-0", [], []])
    batch = [[b"stt:{s}:audio", [(f"{seq}-0".encode(), _frame_fields(seq)) for seq in batch_seqs]]]
    redis.xreadgroup = AsyncMock(side_effect=[batch] * reads + [None] * 50)
    redis.xack = AsyncMock()
    seen: list[int] = []

    async def on_frame(frame: Any) -> None:
        seen.append(frame.seq)

    consumer = IngestionConsumer(
        redis=redis, session_id="s", on_frame=on_frame, block_ms=1, consumer_name="stt-a"
    )
    return consumer, redis, seen


# ------------------------------------------------------------------------- the consumer's half


async def test_g4_the_consumer_stops_at_the_boundary_and_leaves_the_rest_of_its_batch_pending() -> (
    None
):
    consumer, redis, seen = _consumer([1, 2, 3, 4, 5])
    stopped = asyncio.Event()
    stopped_at: list[str] = []

    async def on_stopped(last_id: str) -> None:
        stopped_at.append(last_id)
        stopped.set()

    consumer.stop_at_boundary(lambda: len(seen) >= 3, on_stopped)
    await consumer.start()
    await asyncio.wait_for(stopped.wait(), timeout=2)

    assert seen == [1, 2, 3]
    redis.xack.assert_awaited_once_with("stt:{s}:audio", AUDIO_CONSUMER_GROUP, "1-0", "2-0", "3-0")
    assert stopped_at == ["3-0"]
    await consumer.stop()


async def test_g4_an_idle_consumer_already_at_a_boundary_stops_before_reading() -> None:
    consumer, redis, seen = _consumer([1, 2])
    stopped = asyncio.Event()

    async def on_stopped(last_id: str) -> None:
        stopped.set()

    consumer.stop_at_boundary(lambda: True, on_stopped)
    await consumer.start()
    await asyncio.wait_for(stopped.wait(), timeout=2)
    assert seen == []
    redis.xack.assert_not_awaited()
    await consumer.stop()


# ------------------------------------------------------------------------- the manager's half


def _bare_manager() -> Any:
    mgr = MagicMock(spec=SessionManager)
    mgr._worker_id = "stt-a"
    mgr._draining = False
    mgr._sessions = {}
    mgr._consumers = {}
    mgr._preprocessors = {}
    return mgr


def test_g4_begin_drain_asks_every_live_consumer_to_stop_at_its_next_boundary() -> None:
    mgr = _bare_manager()
    consumer = MagicMock()
    mgr._consumers = {"s1": consumer}
    SessionManager.begin_drain(mgr)
    consumer.stop_at_boundary.assert_called_once()


def test_g4_the_boundary_is_where_vad_is_not_inside_an_utterance() -> None:
    mgr = _bare_manager()
    mgr._preprocessors = {"talking": MagicMock(in_speech=True), "quiet": MagicMock(in_speech=False)}
    at_boundary = SessionManager._at_utterance_boundary.__get__(mgr)
    assert at_boundary("talking") is False
    assert at_boundary("quiet") is True
    # A duplex engine (no local VAD) is at a boundary between any two frames.
    assert at_boundary("no-preprocessor") is True


async def test_g4_the_hand_off_drains_inference_persists_unassigned_and_never_finalizes() -> None:
    mgr = _bare_manager()
    session = MagicMock()
    session.session_id = "s1"
    session.metadata = MagicMock(worker_id="stt-a")
    session.force_persist = AsyncMock()
    mgr._sessions = {"s1": session}
    mgr._chunk_indices = {"s1": 4}
    mgr._processed_chunk_indices = {"s1": 2}
    mgr._redis = MagicMock(hset=AsyncMock())
    mgr._drain_inference_queue = AsyncMock()
    mgr._upload_snapshot = AsyncMock()
    mgr.remove_session = AsyncMock()
    mgr._finalize_session_locked = AsyncMock()

    await SessionManager._handoff_session.__get__(mgr)("s1")

    mgr._drain_inference_queue.assert_awaited_once_with("s1")
    mgr._upload_snapshot.assert_awaited_once_with(session)
    assert session.metadata.worker_id == ""
    session.force_persist.assert_awaited_once()
    mgr._redis.hset.assert_awaited_once()
    mapping = mgr._redis.hset.await_args.kwargs["mapping"]
    assert mapping == {
        "worker_id": "",
        "handoff_raw_chunk_index": "4",
        "handoff_processed_chunk_index": "2",
    }
    mgr.remove_session.assert_awaited_once_with("s1", outcome=None)
    mgr._finalize_session_locked.assert_not_awaited()


async def test_g4_removal_without_an_outcome_records_no_terminal_session_status() -> None:
    from stt.streaming.execution_profile import ExecutionProfile, PlatformType

    profile = ExecutionProfile(
        platform=PlatformType.CPU,
        device_name="cpu-test",
        gpu_count=0,
        total_vram_gb=0,
        total_ram_gb=16,
        cpu_cores=4,
        asr_device="cpu",
        asr_compute_type="float32",
        asr_max_batch_size=2,
        asr_model_quantization="fp16",
        embedding_device="cpu",
        embedding_batch_size=2,
        preprocess_pool_size=2,
        max_concurrent_streams=10,
        batch_scheduler_max_wait_ms=500,
        multi_gpu_strategy="none",
    )
    redis = AsyncMock()
    mgr = SessionManager(redis=redis, profile=profile, worker_id="stt-a")
    mgr._sessions["s1"] = MagicMock()
    with patch("stt.streaming.session_manager.streaming_session_finished") as finished:
        await mgr.remove_session("s1", outcome=None)
    finished.assert_not_called()
    assert "s1" not in mgr._sessions


# ------------------------------------------------------------------------- the peer's half


def _spec() -> dict[str, Any]:
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "tests" / "contracts" / "resolved-asr-spec.fixture.json"
        if candidate.is_file():
            fixture = json.loads(candidate.read_text(encoding="utf-8"))
            return copy.deepcopy(fixture["platformDefault"]["expected"])
    raise AssertionError("shared ResolvedAsrSpec contract fixture not found")


async def test_g4_the_peer_continues_the_chunk_numbering_of_a_handed_off_session() -> None:
    spec = _spec()
    data = dict(
        SessionMetadata(
            session_id="s1",
            tenant_id="t1",
            pipeline_id=spec["runtimeKey"],
            status=SessionStatus.ACTIVE,
            worker_id="",
            resolved_spec_json=json.dumps(spec),
        ).to_redis_dict()
    )
    data["handoff_raw_chunk_index"] = "4"
    data["handoff_processed_chunk_index"] = "2"

    mgr = MagicMock(spec=SessionManager)
    mgr._register_resolved_spec = SessionManager._register_resolved_spec.__get__(mgr)
    mgr._session_specs = {}
    mgr._session_language_modes = {}
    mgr._sessions = {}
    mgr._creating = set()
    mgr._chunk_indices = {}
    mgr._processed_chunk_indices = {}
    mgr._redis = MagicMock()
    mgr._redis.scan = AsyncMock(return_value=(0, ["stt:{s1}:session"]))
    mgr._redis.hgetall = AsyncMock(return_value=data)
    mgr._redis.exists = AsyncMock(return_value=0)
    mgr._worker_id = "stt-b"
    mgr._capacity_guard = MagicMock(try_acquire=AsyncMock(return_value=True))
    mgr._load_pipeline_config = AsyncMock(return_value=MagicMock())
    mgr._assemble_session_runtime = AsyncMock(return_value=MagicMock())
    mgr._register_inference_runtime = MagicMock()
    mgr._make_frame_handler = MagicMock(return_value=lambda x: None)
    mgr._make_batch_handler = MagicMock(return_value=lambda x: None)
    mgr._make_control_handler = MagicMock(return_value=lambda x: None)
    mgr._make_commit_policy = MagicMock(return_value=None)
    mgr._resolve_dual_capture = MagicMock(return_value=False)
    mgr._claim_session_lease = AsyncMock(return_value=1)

    with (
        patch("stt.streaming.session_manager.IngestionConsumer"),
        patch("stt.streaming.session_manager.ControlListener"),
    ):
        await SessionManager._recover_sessions.__get__(mgr)()

    assert mgr._chunk_indices["s1"] == 4
    assert mgr._processed_chunk_indices["s1"] == 2
