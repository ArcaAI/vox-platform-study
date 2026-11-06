"""TASK-1146 — a blood pressure no input states is a ``number_mismatch`` gap.

BUG-098 real-model notes: two runs wrote "BP 180/76" where the transcript says "BP one eighteen
over seventy-six", and neither raised a gap. The spoken reading was not read, the number check does
not read a pair, run 1's date skipped the clause check, and run 2's sentence cited nothing.
"""

from __future__ import annotations

import pytest

from harness.services.note_plan.coverage import _line_readings, _normalise, check_coverage
from harness.services.note_plan.normalise import normalise_text
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

EXAM = "General Examination"
KEY = _key(EXAM)
SPOKEN = (
    "[S49 E2 Doctor 05:43] Let me check your pulse first. Ninety-four, regular. "
    "BP one eighteen over seventy-six. Temperature normal, saturation ninety-eight."
)


def _encounter(content: str, seq: int = 2) -> dict[str, str]:
    return {
        "key": f"encounter_{seq}",
        "role": "encounter_transcript",
        "label": f"Encounter {seq} transcript",
        "content": content,
    }


def _bp_gaps(blocks: list[dict[str, str]], note: str) -> list[tuple[str, str]]:
    result = check_coverage(_plan(blocks, [EXAM]), {KEY: note}, {})
    return [(g.kind, g.detail) for g in result.gaps if "/" in g.detail or "BP" in g.detail]


# --- the two real notes ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "note",
    [
        # Run 1: dated and cited.
        "- Encounter 2 (2026-10-30): Pulse 94, BP 180/76, Temperature normal [S49 E2].",
        # Run 2: no citation.
        "Vital signs from Encounter 2: Pulse 94, BP 180/76, Temperature normal.",
        "Blood pressure 180/76 mmHg.",
        "Recorded 180/76 mmHg at rest.",
    ],
)
def test_a_miscopied_reading_is_a_number_mismatch(note: str) -> None:
    gaps = _bp_gaps([_encounter(SPOKEN)], note)

    assert gaps == [
        (
            "number_mismatch",
            f"180/76 mmhg in {EXAM} is not supported by the sources it cites; "
            "S49 states BP 118/76.",
        )
    ]


def test_with_no_reading_of_the_visit_the_gap_names_none() -> None:
    gaps = _bp_gaps([_encounter("[S49 E2 Doctor 05:43] Your chest is clear.")], "BP 180/76.")

    assert gaps == [
        ("number_mismatch", f"180/76 mmhg in {EXAM} is not supported by the sources it cites.")
    ]


def test_each_section_reports_a_value_once() -> None:
    note = "BP 180/76 [S49 E2]. Repeat BP 180/76 [S49 E2]."

    assert len(_bp_gaps([_encounter(SPOKEN)], note)) == 1


# --- correct readings --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "note",
    [
        "Pulse 94, BP 118/76, Temperature normal [S49 E2].",
        "- Encounter 2 (2026-10-30): BP 118/76 [S49 E2].",
        "BP 118/76 mmHg.",
        "Blood pressure one eighteen over seventy-six [S49 E2].",
    ],
)
def test_the_correct_reading_raises_no_gap(note: str) -> None:
    assert _bp_gaps([_encounter(SPOKEN)], note) == []


@pytest.mark.parametrize(
    ("spoken", "value"),
    [
        ("BP 118/76", "118/76"),
        ("BP one eighteen over seventy-six", "118/76"),
        ("BP one hundred eighteen over seventy-six", "118/76"),
        ("BP one twenty over seventy-eight", "120/78"),
        ("Blood pressure is one fifty two over ninety four", "152/94"),
        ("Your pressure today is one-fifty over ninety-five", "150/95"),
        ("BP one thirty by eighty", "130/80"),
        ("BP one forty six by ninety", "146/90"),
        ("BP one oh five over seventy", "105/70"),
        ("BP one zero five over seventy", "105/70"),
        ("BP two ten over one hundred", "210/100"),
        ("BP ninety over sixty", "90/60"),
    ],
)
def test_every_spoken_form_is_read_as_the_visits_reading(spoken: str, value: str) -> None:
    line = f"[S49 E2 Doctor 05:43] {spoken}."

    assert _line_readings(_normalise(spoken)) == {"BP": [value]}
    assert _bp_gaps([_encounter(line)], f"BP {value} [S49 E2].") == []


@pytest.mark.parametrize(
    "lines",
    [
        "[S48 E2 Doctor 05:40] BP one eighteen\n[S49 E2 Doctor 05:43] over seventy-six.",
        "[S48 E2 Doctor 05:40] BP\n[S49 E2 Doctor 05:43] one eighteen over seventy-six.",
    ],
)
def test_a_reading_split_across_segments_is_stated(lines: str) -> None:
    block = _encounter(lines)

    assert _bp_gaps([block], "BP 118/76.") == []
    assert [kind for kind, _ in _bp_gaps([block], "BP 180/76.")] == ["number_mismatch"]


def test_a_reading_said_with_by_supports_the_notes_slash() -> None:
    block = _encounter("[S49 E2 Doctor 05:43] It came to 130 by 80 today.")

    assert _bp_gaps([block], "BP 130/80.") == []


# --- one gap per value: an earlier record's reading stays what it was --------------------------


def test_a_reading_an_earlier_record_states_keeps_its_earlier_reading_gap() -> None:
    history = {
        "key": "pre_summary",
        "role": "pre_summary",
        "label": "Pre-Summary of Medical History",
        "content": "Examination: BP 112/72, pulse 92.",
    }
    gaps = _bp_gaps([history, _encounter(SPOKEN)], "BP 112/72.")

    assert [kind for kind, _ in gaps] == ["ungrounded"]
    assert "states BP 112/72 as this visit's reading" in gaps[0][1]


def test_a_dated_reading_an_earlier_record_states_raises_nothing() -> None:
    history = {
        "key": "pre_summary",
        "role": "pre_summary",
        "label": "Pre-Summary of Medical History",
        "content": "Examination: BP 112/72, pulse 92.",
    }
    note = "BP 118/76 [S49 E2]. Earlier record (2026-09-01): BP 112/72."

    assert _bp_gaps([history, _encounter(SPOKEN)], note) == []


# --- what the normaliser must leave alone ------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        # A combination tablet: a written slash is never rejoined.
        ("take one 10/40 tablet", "take 1 10/40 tablet"),
        # Measurements, not a reading.
        ("one 10 by 15 mm nodule", "1 10 by 15 mm nodule"),
        ("one twenty by thirty centimetre mass", "1 20 by 30 cm mass"),
        # A span of time.
        ("one twenty over thirty minutes", "1 20/30 minutes"),
        ("lost one ten over twelve weeks", "lost 1 10/12 week"),
        # Not higher than the second value.
        ("one ten over one twenty", "1 10 over 1 20"),
        # A first value that is not a split systolic.
        ("three twenty over eighty", "3 20/80"),
        ("eleven twenty over eighty", "11 20/80"),
    ],
)
def test_other_numbers_are_not_rejoined(text: str, expected: str) -> None:
    assert normalise_text(text) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("one eighteen over seventy-six mmHg", "118/76 mmhg"),
        ("one twenty over eighty millimetres of mercury", "120/80 mmhg"),
    ],
)
def test_a_reading_with_its_unit_is_rejoined(text: str, expected: str) -> None:
    assert normalise_text(text) == expected


# --- what the gateway reads ---------------------------------------------------------------------


def test_the_detail_is_the_shape_the_gateway_grades_as_a_vital() -> None:
    # packages/applications/.../note-coverage-gaps.ts: NUMBER_UNIT and VITAL_UNITS.
    _, detail = _bp_gaps([_encounter(SPOKEN)], "BP 180/76.")[0]

    assert detail.split(" in ")[0].split()[1] == "mmhg"
