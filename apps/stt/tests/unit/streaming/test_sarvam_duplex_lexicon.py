"""Verify that duplex transcripts (Sarvam) run medical-term lexicon postprocessing."""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest

from stt.pipeline.dto import LexiconConfig, PostprocessingConfig
from stt.streaming.duplex_asr import DuplexTranscript
from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.schemas import SegmentResult
from tests.unit.streaming.test_engine_switch_state_rederivation import _make_manager
from tests.unit.streaming.test_session_manager_segments import _build_session


def _worker(lexicon: LexiconConfig) -> StreamingInferenceWorker:
    return StreamingInferenceWorker(
        result_publisher=AsyncMock(),
        asr_pipeline=lambda samples, rate: {"text": "", "word_timestamps": []},
        language="en",
        postprocessing_config=PostprocessingConfig(lexicon=lexicon),
    )


async def _duplex(event: DuplexTranscript, worker: StreamingInferenceWorker | None) -> SegmentResult:
    mgr = _make_manager()
    publisher = AsyncMock()
    await mgr._publish_duplex_transcript(_build_session(), event, publisher, worker)
    return publisher.publish.await_args.args[0]


class TestDuplexLexiconPostprocessing:
    @pytest.mark.asyncio
    async def test_final_transcript_applies_lexicon_correction(self) -> None:
        worker = _worker(LexiconConfig(enabled=True, terms=["ceftriaxone"]))
        result = await _duplex(
            DuplexTranscript(text="start ceftriaxon now", is_final=True),
            worker,
        )
        assert result.text == "start ceftriaxone now"
        assert worker.lexicon_correction_count == 1

    @pytest.mark.asyncio
    async def test_partial_transcript_applies_partial_lexicon_correction(self) -> None:
        worker = _worker(LexiconConfig(enabled=True, terms=["ceftriaxone"]))
        result = await _duplex(
            DuplexTranscript(text="start ceftriaxon now", is_final=False),
            worker,
        )
        assert result.text == "start ceftriaxone now"
        assert worker.lexicon_correction_count == 1

    @pytest.mark.asyncio
    async def test_disabled_lexicon_leaves_text_unchanged(self) -> None:
        worker = _worker(LexiconConfig(enabled=False, terms=["ceftriaxone"]))
        result = await _duplex(
            DuplexTranscript(text="start ceftriaxon now", is_final=True),
            worker,
        )
        assert result.text == "start ceftriaxon now"
        assert worker.lexicon_correction_count == 0
