"""TASK-1124 AC-8 — a note line's side is checked against the segments it cites, and flagged only.

The note and segment strings come from TASK-1118 runs on a synthetic ORTH script. Not real patients.
"""

from __future__ import annotations

import pytest

from harness.services.note_plan.critical_term_flags import laterality_flags

CONFIG = {
    "leftTerms": ["left", "lt"],
    "rightTerms": ["right", "rt"],
    "bodyPartTerms": ["knee", "hip", "breast", "eye"],
    "maxGapTokens": 1,
}
SEGMENTS = {
    "S234": "right knee flexion one twentyfive degrees",
    "S253": "right knee KL grade 2",
    "S8": "the knee pain is 3.5 out of 10",
    "S40": "left knee is fine, right knee hurts",
}


def _flags(note: str, config: dict | None = CONFIG) -> list[dict]:
    return laterality_flags(note, SEGMENTS, config)


class TestCatches:
    def test_a_note_side_its_cited_segment_contradicts(self) -> None:
        note = "Review of left knee KL grade 2 in 3 weeks [S253 E2]."
        [flag] = _flags(note)
        assert flag["kind"] == "laterality_conflict"
        assert flag["reason"] == "cited_segments_say_right"
        assert flag["bodyPart"] == "knee"
        assert flag["labels"] == ["S253"]
        assert note[flag["start"] : flag["end"]] == "left knee" == flag["text"]

    def test_one_side_of_two_in_a_sentence(self) -> None:
        note = "Right knee extension is 15 and left knee flexion is 135 [S234 E2; S253 E2]."
        [flag] = _flags(note)
        assert flag["text"] == "left knee"
        assert flag["labels"] == ["S234", "S253"]

    def test_a_gap_within_the_configured_tokens(self) -> None:
        assert _flags("Left medial joint knee pain [S253 E2].") == []
        [flag] = _flags("Left swollen knee [S253].")
        assert flag["text"] == "Left swollen knee"

    def test_a_cited_range_is_read_whole(self) -> None:
        segments = {"S1": "no side here", "S2": "right knee hurts", "S3": "ok"}
        assert len(laterality_flags("Left knee pain [S1-S3 E1].", segments, CONFIG)) == 1


class TestKeeps:
    @pytest.mark.parametrize(
        "note",
        [
            "Right knee flexion 125 [S234 E2].",
            "Left knee is fine [S40 E1].",
            "Left knee pain 3.5 out of 10 [S8 E1].",
            "Left knee pain with no citation.",
            "Left knee pain [S999 E1].",
            "Left hip pain [S253 E2].",
            "Turned left and the knee hurt a lot today [S253 E2].",
            "Investigations reviewed [R1].",
        ],
    )
    def test_nothing_to_contradict(self, note: str) -> None:
        assert _flags(note) == []

    def test_only_the_citation_of_its_own_sentence_counts(self) -> None:
        assert _flags("Left knee is sore. Right knee flexion 125 [S234 E2].") == []

    def test_word_boundaries_hold(self) -> None:
        assert _flags("Leftover knee pain [S253 E2].") == []


class TestConfiguration:
    @pytest.mark.parametrize("config", [None, {}])
    def test_no_config_flags_nothing(self, config: dict | None) -> None:
        assert _flags("Review of left knee [S253 E2].", config) == []

    def test_the_vocabulary_is_the_rows(self) -> None:
        config = {**CONFIG, "bodyPartTerms": ["hip"]}
        assert _flags("Review of left knee [S253 E2].", config) == []


def test_the_pass_returns_flags_and_has_no_way_to_edit_the_note() -> None:
    note = "Review of left knee KL grade 2 [S253 E2]."
    before = str(note)
    result = laterality_flags(note, SEGMENTS, CONFIG)
    assert note == before
    assert isinstance(result, list)
    assert all(isinstance(flag, dict) for flag in result)


def test_a_citation_range_is_expanded_only_up_to_the_coverage_cap() -> None:
    from harness.services.note_plan.critical_term_flags import _labels

    assert _labels("S1-S3") == ["S1", "S2", "S3"]
    assert _labels("S1-S999999999") == []
