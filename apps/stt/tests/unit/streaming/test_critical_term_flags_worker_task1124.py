"""TASK-1124 AC-5, AC-6 — flags ride a final beside its text, which stays byte-identical.

The decode strings are TASK-1118 output on synthetic audio. Not real patients.
"""

from __future__ import annotations

import numpy as np
import pytest

from stt.pipeline.dto import PostprocessingConfig
from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.preprocessor import AudioUtterance
from stt.streaming.schemas import SegmentResult

CONFIG = {
    "quantityBands": [{"id": "weight_kg", "units": ["kg"], "min": 2, "max": 300}],
    "numberShape": {"splitGroups": ["000"], "adjacentAfterTerms": ["weight"]},
    "script": {"minRunLetters": 2},
}
BAD_ENGLISH = "Weight 75 4 and abouts 366kg, Vitamin D6 000 IU"
MALAYALAM = "ലക്ഷണങ്ങൾ എന്തൊക്കെയാണ് എന്ന് പറയൂ രോഗിക്ക് വേദന ഉണ്ട്"
MIXED = "plan stop ലൻസ്റ്റെലാക്സ്റ്റെ takes 6 50mg"


class _Publisher:
    def __init__(self) -> None:
        self.results: list[SegmentResult] = []
        self.statuses: list[dict[str, object]] = []

    async def publish(self, result: SegmentResult) -> str:
        self.results.append(result)
        return "1-1"

    async def publish_degraded(self, *, reason: str, utterance_index: int | None = None) -> str:
        self.statuses.append({"reason": reason, "utterance_index": utterance_index})
        return "1-2"


def _utt(*, is_final: bool = True) -> AudioUtterance:
    return AudioUtterance(
        samples=(np.random.randn(16000) * 0.1).astype(np.float32),
        sample_rate=16000,
        start_time=0.0,
        end_time=1.0,
        utterance_index=0,
        is_final=is_final,
    )


async def _final(text: str, *, config: dict | None, language: str | None = "en") -> _Publisher:
    publisher = _Publisher()
    worker = StreamingInferenceWorker(
        result_publisher=publisher,
        asr_pipeline=lambda samples, rate: {"text": text, "word_timestamps": []},
        language=language,
        postprocessing_config=PostprocessingConfig(critical_term_flags=config),
    )
    await worker.process_utterance("s1", _utt())
    return publisher


class TestFinalFrame:
    @pytest.mark.parametrize("text", [BAD_ENGLISH, MALAYALAM, MIXED])
    async def test_published_text_is_byte_identical_with_the_feature_on_and_off(
        self, text: str
    ) -> None:
        off = await _final(text, config=None)
        on = await _final(text, config=CONFIG)
        assert on.results[0].text.encode() == off.results[0].text.encode()

    async def test_a_final_carries_the_flags_for_its_own_text(self) -> None:
        result = (await _final(BAD_ENGLISH, config=CONFIG)).results[0]
        kinds = [flag["kind"] for flag in result.critical_term_flags]
        assert kinds == ["fragmented_number", "quantity_out_of_band", "fragmented_number"]
        for flag in result.critical_term_flags:
            assert result.text[flag["start"] : flag["end"]] == flag["text"]

    async def test_no_config_means_no_flags(self) -> None:
        result = (await _final(BAD_ENGLISH, config=None)).results[0]
        assert result.critical_term_flags == []

    async def test_a_bad_row_never_fails_the_session(self) -> None:
        publisher = await _final(BAD_ENGLISH, config={"quantityBands": "not-a-list"})
        assert publisher.results[0].text == BAD_ENGLISH
        assert publisher.results[0].critical_term_flags == []

    async def test_an_unpinned_session_gets_no_script_flag(self) -> None:
        result = (await _final(MALAYALAM, config=CONFIG, language=None)).results[0]
        assert result.critical_term_flags == []


class TestScriptNotice:
    async def test_the_notice_and_the_flag_both_fire_and_the_text_still_publishes(self) -> None:
        publisher = await _final(MALAYALAM, config=CONFIG)
        assert publisher.statuses == [{"reason": "script_mismatch", "utterance_index": 0}]
        assert publisher.results[0].text == MALAYALAM
        assert {flag["kind"] for flag in publisher.results[0].critical_term_flags} == {
            "script_run"
        }

    async def test_the_notice_does_not_depend_on_flag_config(self) -> None:
        publisher = await _final(MALAYALAM, config=None)
        assert publisher.statuses == [{"reason": "script_mismatch", "utterance_index": 0}]


class TestWire:
    def test_flags_round_trip_through_the_result_stream(self) -> None:
        flag = {"kind": "script_run", "reason": "latin_pin", "start": 0, "end": 2, "text": "ലൻ"}
        result = SegmentResult(text="ലൻ", is_final=True, critical_term_flags=[flag])
        wire = result.to_redis_dict()
        assert SegmentResult.from_redis_dict(wire).critical_term_flags == [flag]

    def test_no_flags_leaves_the_wire_unchanged(self) -> None:
        assert "critical_term_flags_json" not in SegmentResult(text="x").to_redis_dict()

    def test_a_malformed_field_reads_as_no_flags(self) -> None:
        wire = SegmentResult(text="x").to_redis_dict() | {"critical_term_flags_json": "{"}
        assert SegmentResult.from_redis_dict(wire).critical_term_flags == []
