"""TASK-1124 AC-6, AC-10 — a batch job's segments carry the flags; the text is never touched.

The decode strings are TASK-1118 output on synthetic audio. Not real patients.
"""

from __future__ import annotations

from types import SimpleNamespace

from stt.transcription.dto import SentenceTimestamp, TranscriptionResult
from stt.transcription.workers.transcribe_file import _flagged_transcript_segments

RULES = {
    "quantityBands": [{"id": "weight_kg", "units": ["kg"], "min": 2, "max": 300}],
    "script": {"minRunLetters": 1},
}
FIRST = "now abouts 366kg"
SECOND = "knee pain improving"
MALAYALAM = "plan stop ലൻസ്റ്റെലാക്സ്റ്റെ today"


def _result(*sentences: str) -> TranscriptionResult:
    return TranscriptionResult(
        text=" ".join(sentences),
        sentence_timestamps=[
            SentenceTimestamp(text=s, start_time=float(i), end_time=float(i + 1))
            for i, s in enumerate(sentences)
        ],
    )


def _config(rules: object, language: str | None = "en") -> SimpleNamespace:
    return SimpleNamespace(
        spec=SimpleNamespace(
            inference=SimpleNamespace(language=language),
            postprocessing=SimpleNamespace(critical_term_flags=rules),
        )
    )


def test_the_flagged_segment_names_span_and_reason_with_no_span_text() -> None:
    result = _result(FIRST, SECOND)
    before = result.text
    wire = _flagged_transcript_segments(result, _config(RULES))
    assert wire[0]["criticalTermFlags"] == [
        {"kind": "quantity_out_of_band", "reason": "weight_kg", "start": 11, "end": 16}
    ]
    assert "criticalTermFlags" not in wire[1]
    assert [s["text"] for s in wire] == [FIRST, SECOND]
    assert result.text == before


def test_everything_but_the_flags_matches_the_unflagged_shape() -> None:
    result = _result(FIRST)
    flagged = _flagged_transcript_segments(result, _config(RULES))
    flagged[0].pop("criticalTermFlags")
    assert flagged == result.build_transcript_segments()


def test_no_rules_means_no_flags() -> None:
    result = _result(FIRST)
    assert _flagged_transcript_segments(result, _config(None)) == result.build_transcript_segments()


def test_a_malformed_row_loses_its_flags_not_the_transcript() -> None:
    result = _result(FIRST)
    wire = _flagged_transcript_segments(result, _config({"quantityBands": "nope"}))
    assert wire == result.build_transcript_segments()


def test_the_script_rule_needs_a_latin_pin() -> None:
    pinned = _flagged_transcript_segments(_result(MALAYALAM), _config(RULES, "en"))
    unpinned = _flagged_transcript_segments(_result(MALAYALAM), _config(RULES, None))
    assert [f["kind"] for f in pinned[0]["criticalTermFlags"]] == ["script_run"]
    assert "criticalTermFlags" not in unpinned[0]
