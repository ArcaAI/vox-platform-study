"""TASK-1124 AC-6 — every path that publishes a final flags it, and persistence keeps no PHI span.

The decode strings are TASK-1118 output on synthetic audio. Not real patients.
"""

from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock

import pytest

from stt.pipeline.dto import PostprocessingConfig
from stt.postprocessing.critical_term_flags import compile_critical_term_flags
from stt.streaming.duplex_asr import DuplexTranscript
from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.schemas import SegmentResult
from tests.unit.streaming.test_engine_switch_state_rederivation import (
    _apply_of,
    _fake_worker,
    _fallback_binding,
    _make_manager,
)
from tests.unit.streaming.test_session_manager_segments import _build_session
from tests.unit.streaming.test_task1045_segment_outbox import _final, _outbox

RULES = {"quantityBands": [{"id": "weight_kg", "units": ["kg"], "min": 2, "max": 300}]}
TEXT = "now abouts 366kg"


def _worker(rules: dict | None, language: str | None = "en") -> StreamingInferenceWorker:
    return StreamingInferenceWorker(
        result_publisher=AsyncMock(),
        asr_pipeline=lambda samples, rate: {"text": "", "word_timestamps": []},
        language=language,
        postprocessing_config=PostprocessingConfig(critical_term_flags=rules),
    )


async def _duplex(event: DuplexTranscript, worker) -> SegmentResult:
    mgr = _make_manager()
    publisher = AsyncMock()
    await mgr._publish_duplex_transcript(_build_session(), event, publisher, worker)
    return publisher.publish.await_args.args[0]


class TestVendorDuplexFinals:
    @pytest.mark.asyncio
    async def test_a_final_carries_the_flag_and_the_vendors_text_byte_for_byte(self) -> None:
        result = await _duplex(DuplexTranscript(text=TEXT, is_final=True), _worker(RULES))
        assert result.text == TEXT
        assert [(f["kind"], f["text"]) for f in result.critical_term_flags] == [
            ("quantity_out_of_band", "366kg")
        ]

    @pytest.mark.asyncio
    async def test_a_partial_is_not_flagged(self) -> None:
        result = await _duplex(DuplexTranscript(text=TEXT, is_final=False), _worker(RULES))
        assert result.critical_term_flags == []

    @pytest.mark.asyncio
    async def test_a_row_with_no_rules_flags_nothing(self) -> None:
        result = await _duplex(DuplexTranscript(text=TEXT, is_final=True), _worker(None))
        assert result.text == TEXT
        assert result.critical_term_flags == []

    @pytest.mark.asyncio
    async def test_a_session_with_no_worker_still_publishes(self) -> None:
        result = await _duplex(DuplexTranscript(text=TEXT, is_final=True), None)
        assert result.text == TEXT
        assert result.critical_term_flags == []


class TestEngineSwitch:
    """The rules belong to the model row, so a switched engine brings its own."""

    def test_the_fallback_rows_rules_replace_the_primarys(self) -> None:
        mgr = _make_manager()
        worker = _fake_worker()
        worker._critical_term_flags = compile_critical_term_flags(RULES)
        worker._build_critical_term_flags = StreamingInferenceWorker._build_critical_term_flags
        mgr._inference_workers["s1"] = worker

        binding = _fallback_binding()
        binding.postprocessing_config.critical_term_flags = None
        _apply_of(mgr)(binding, "fallback")

        assert worker._critical_term_flags is None

    def test_a_failed_rebuild_never_fails_the_swap(self) -> None:
        mgr = _make_manager()
        worker = _fake_worker()
        worker._build_critical_term_flags = lambda cfg: (_ for _ in ()).throw(ValueError("bad row"))
        mgr._inference_workers["s1"] = worker

        _apply_of(mgr)(_fallback_binding(), "fallback")

        assert worker._asr_pipeline == "fallback-callable"


def _sent(result: SegmentResult) -> dict:
    async def run() -> dict:
        post = AsyncMock()
        outbox = _outbox(post)
        outbox.add(result)
        await outbox.flush()
        await outbox.close()
        return post.await_args.args[0]["segments"][0]

    return asyncio.run(run())


class TestSegmentOutbox:
    def test_a_flag_travels_without_the_span_text(self) -> None:
        flag = {
            "kind": "quantity_out_of_band",
            "reason": "weight_kg",
            "start": 11,
            "end": 16,
            "text": "366kg",
        }
        segment = _sent(_final(0, critical_term_flags=[flag]))
        assert segment["criticalTermFlags"] == [
            {"kind": "quantity_out_of_band", "reason": "weight_kg", "start": 11, "end": 16}
        ]

    def test_no_flags_means_no_key(self) -> None:
        assert "criticalTermFlags" not in _sent(_final(1))


def test_outbox_text_is_the_published_text() -> None:
    assert _sent(SegmentResult(text=TEXT, is_final=True, utterance_index=0))["text"] == TEXT


