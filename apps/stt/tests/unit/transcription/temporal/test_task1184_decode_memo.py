"""TASK-1184 W5 — chunk-level decode resume: no chunk is decoded twice across attempts.

`DecodeMemo` wraps every ASR decode call of a batch job. Each finished chunk's raw result is
saved, idempotent by job id + engine + chunk index + the chunk's sample bounds. A retried
attempt that resumes from the heartbeat's `chunk_offset` reads chunks below it back instead of
decoding them again. These tests run the REAL per-segment decode loop
(`BatchTranscriptionService._run_per_segment_inference`) with only the engine call faked.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
import pytest

from stt.pipeline.dto import InferenceConfig, SegmentMergeConfig
from stt.transcription.batch_service import BatchTranscriptionService
from stt.transcription.decode_memo import DecodeMemo, raw_from_dict, raw_to_dict
from stt.transcription.dto import AudioSegment, RawTranscription
from stt.transcription.workers.run_hooks import AttemptInterrupted

SAMPLE_RATE = 16_000


class MemoryStore:
    def __init__(self, *, broken: bool = False) -> None:
        self.objects: dict[str, dict[str, Any]] = {}
        self.broken = broken
        self.discarded = False

    async def load(self, name: str) -> dict[str, Any] | None:
        if self.broken:
            raise OSError("storage down")
        return self.objects.get(name)

    async def save(self, name: str, payload: dict[str, Any]) -> None:
        if self.broken:
            raise OSError("storage down")
        self.objects[name] = payload

    async def discard(self) -> None:
        self.discarded = True
        self.objects.clear()


def _service() -> BatchTranscriptionService:
    return BatchTranscriptionService()


# Four speech segments; the third is longer than the chunk window, so it is sub-split.
SEGMENTS = [(0.5, 2.0), (3.0, 5.0), (6.0, 42.0), (44.0, 46.0)]


async def _decode_job(
    memo: DecodeMemo | None, decoded: list[tuple[int, int]], fail_after: int = -1
):
    """One attempt of the per-segment loop. Engine calls are recorded by the audio they got."""
    service = _service()
    samples = np.arange(int(48 * SAMPLE_RATE), dtype=np.float32) / SAMPLE_RATE

    async def engine(audio: Any, *_a: Any, **_k: Any) -> RawTranscription:
        if 0 <= fail_after <= len(decoded):
            raise AttemptInterrupted("worker died")
        key = (int(round(float(audio[0]) * SAMPLE_RATE)), len(audio))
        decoded.append(key)
        return RawTranscription(
            text=f"t{key[0]}",
            language="en",
            segments=[{"text": f"t{key[0]}", "start": 0.0, "end": 1.0}],
        )

    with patch.object(service, "_run_inference", new=AsyncMock(side_effect=engine)):
        return await service._run_per_segment_inference(
            samples,
            SAMPLE_RATE,
            [AudioSegment(start_time=s, end_time=e) for s, e in SEGMENTS],
            MagicMock(),
            InferenceConfig(),
            job_id="job-1184",
            segment_merge_config=SegmentMergeConfig(enabled=False),
            decode_memo=memo.for_engine("agent-v1") if memo else None,
        )


class TestResume:
    async def test_a_killed_attempt_resumes_without_decoding_any_chunk_twice(self):
        baseline_calls: list[tuple[int, int]] = []
        baseline = await _decode_job(None, baseline_calls)
        total = len(baseline_calls)
        assert total > len(
            SEGMENTS
        ), "the long segment must be sub-split for this test to mean anything"

        store = MemoryStore()
        first_calls: list[tuple[int, int]] = []
        attempt_one = DecodeMemo(store)
        with pytest.raises(AttemptInterrupted):
            await _decode_job(attempt_one, first_calls, fail_after=3)
        assert attempt_one.completed == 3

        # Attempt 2 resumes from the heartbeat's chunk_offset (= attempt 1's completed count).
        second_calls: list[tuple[int, int]] = []
        attempt_two = DecodeMemo(store, resume_before=attempt_one.completed)
        resumed = await _decode_job(attempt_two, second_calls)

        assert not set(first_calls) & set(second_calls), "a chunk was decoded twice"
        assert sorted(first_calls + second_calls) == sorted(baseline_calls)
        assert attempt_two.reused == 3
        assert attempt_two.completed == total
        # The output is complete and identical to an uninterrupted run.
        assert resumed.text == baseline.text
        assert resumed.segments == baseline.segments

    async def test_chunks_saved_after_the_last_heartbeat_are_not_decoded_again(self):
        # The heartbeat that reached the server lags the kill: it says 1, attempt 1 finished 3.
        store = MemoryStore()
        first_calls: list[tuple[int, int]] = []
        with pytest.raises(AttemptInterrupted):
            await _decode_job(DecodeMemo(store), first_calls, fail_after=3)

        second_calls: list[tuple[int, int]] = []
        attempt_two = DecodeMemo(store, resume_before=1, probe=True)
        await _decode_job(attempt_two, second_calls)

        assert not set(first_calls) & set(second_calls), "a chunk was decoded twice"
        assert attempt_two.reused == 3

    async def test_a_first_attempt_never_reads_storage(self):
        store = MemoryStore(broken=True)  # any read would raise and be logged as unreadable
        memo = DecodeMemo(store)
        await memo.for_engine("agent-v1").run(
            (0, 1), AsyncMock(return_value=RawTranscription(text="x"))
        )
        assert memo.reused == 0 and memo.decoded == 1

    async def test_progress_reports_the_completed_chunk_count(self):
        seen: list[int] = []
        await _decode_job(DecodeMemo(MemoryStore(), on_progress=seen.append), [])
        assert seen == sorted(seen) and seen[-1] == len(seen)

    async def test_a_resumed_chunk_is_marked_as_a_replay(self):
        store = MemoryStore()
        await _decode_job(DecodeMemo(store), [])
        memo = DecodeMemo(store, resume_before=10_000)
        replays: list[bool] = []
        engine = memo.for_engine("agent-v1")
        original = engine.run

        async def spy(bounds: Any, decode: Any) -> RawTranscription:
            result = await original(bounds, decode)
            replays.append(memo.replaying)
            return result

        engine.run = spy  # type: ignore[method-assign]
        service_calls: list[tuple[int, int]] = []
        service = _service()
        samples = np.arange(int(48 * SAMPLE_RATE), dtype=np.float32) / SAMPLE_RATE
        with patch.object(service, "_run_inference", new=AsyncMock(side_effect=AssertionError)):
            await service._run_per_segment_inference(
                samples,
                SAMPLE_RATE,
                [AudioSegment(start_time=s, end_time=e) for s, e in SEGMENTS],
                MagicMock(),
                InferenceConfig(),
                job_id="job-1184",
                segment_merge_config=SegmentMergeConfig(enabled=False),
                decode_memo=engine,
            )
        assert replays and all(replays)
        assert service_calls == []


class TestIdempotence:
    async def test_another_engine_never_reads_this_engines_chunks(self):
        store = MemoryStore()
        await _decode_job(DecodeMemo(store), [])
        memo = DecodeMemo(store, resume_before=10_000)
        engine = memo.for_engine("fallback-v2")
        calls = 0

        async def decode() -> RawTranscription:
            nonlocal calls
            calls += 1
            return RawTranscription(text="x")

        await engine.run((8_000, 32_000), decode)
        assert calls == 1 and memo.reused == 0

    async def test_different_chunk_bounds_are_a_miss_not_a_wrong_answer(self):
        store = MemoryStore()
        first = DecodeMemo(store).for_engine("agent-v1")
        await first.run((0, 100), AsyncMock(return_value=RawTranscription(text="first")))
        second_memo = DecodeMemo(store, resume_before=1)
        decode = AsyncMock(return_value=RawTranscription(text="re-decoded"))
        result = await second_memo.for_engine("agent-v1").run((0, 200), decode)

        assert result.text == "re-decoded"
        decode.assert_awaited_once()

    async def test_storage_down_degrades_to_decoding(self):
        memo = DecodeMemo(MemoryStore(broken=True), resume_before=5)
        decode = AsyncMock(return_value=RawTranscription(text="ok"))
        result = await memo.for_engine("agent-v1").run((0, 100), decode)

        assert result.text == "ok"
        assert memo.completed == 1

    def test_raw_round_trip_keeps_every_field_and_drops_a_non_json_model_output(self):
        raw = RawTranscription(
            text="hello",
            language="en",
            language_probability=0.9,
            segments=[{"text": "hello", "start": 0.0, "end": 1.0}],
            word_timestamps=[{"word": "hello", "start": 0.0, "end": 1.0}],
            model_output=object(),
            request_bytes=10,
            response_bytes=20,
            byte_source="wire",
        )
        back = raw_from_dict(raw_to_dict(raw))
        assert back.model_output is None
        raw.model_output = None
        assert back == raw
