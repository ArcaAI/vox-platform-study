"""Round-10 lane C: a dose spoken in words matches the note's digits; this visit's open vitals count.

Live (e2e round 10): every encounter-2 version carried a safety-critical ``number_mismatch``
"500 mg in Treatment History & Response is not supported by the sources it cites" although the
cited source said the dose in words; and an encounter-2 note writing the open vitals "BP 142/90
[R1]" was read against encounter 1's spoken 150/95 as "this visit's BP".
"""

from __future__ import annotations

import pytest

from harness.services.note_plan.coverage import check_coverage, extract_numbers
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import (
    _encounter,
    _key,
    _plan,
)

TITLE = "Treatment History & Response"
KEY = _key(TITLE)


def _enc(spoken: str) -> dict[str, object]:
    return {
        "key": "encounter_1",
        "role": "encounter_transcript",
        "label": "Encounter 1 transcript (new-visit)",
        "content": f"[S7 E1 Patient 00:17] {spoken}",
    }


def _numbers(spoken: str, note: str) -> list[str]:
    plan = _plan([_enc(spoken)], [TITLE])
    result = check_coverage(plan, {KEY: note}, {KEY: ["S7"]})
    return [gap.detail for gap in result.gaps if gap.kind == "number_mismatch"]


@pytest.mark.parametrize(
    ("spoken", "note"),
    [
        ("Metformin five hundred milligrams twice daily", "Metformin 500 mg twice daily [S7 E1]."),
        ("Metformin five-hundred milligrams twice daily", "Metformin 500 mg twice daily [S7 E1]."),
        (
            "Metformin five hundred milligrammes twice daily",
            "Metformin 500 mg twice daily [S7 E1].",
        ),
        ("Metformin five hundred mgs twice daily", "Metformin 500 mg twice daily [S7 E1]."),
        ("Metformin one thousand milligrams daily", "Metformin 1000 mg daily [S7 E1]."),
        ("Metformin one-thousand milligrams daily", "Metformin 1000 mg daily [S7 E1]."),
        ("Metformin twelve hundred milligrams daily", "Metformin 1200 mg daily [S7 E1]."),
        ("Metformin 500 mg twice daily", "Metformin five hundred milligrams twice daily [S7 E1]."),
        (
            "Pressure one hundred and forty over ninety millimetres of mercury",
            "BP 140/90 mmHg [S7 E1].",
        ),
    ],
)
def test_a_dose_in_words_matches_its_digits(spoken: str, note: str) -> None:
    assert _numbers(spoken, note) == []


def test_a_genuinely_different_number_still_mismatches() -> None:
    gaps = _numbers("Metformin five hundred milligrams twice daily", "Metformin 850 mg [S7 E1].")
    assert len(gaps) == 1 and "850 mg" in gaps[0]
    assert _numbers("Metformin five-hundred milligrams", "Metformin 100 mg [S7 E1].") != []
    assert _numbers("Metformin one thousand milligrams", "Metformin 500 mg [S7 E1].") != []


def test_extract_numbers_reads_word_numbers_and_unit_spellings() -> None:
    assert extract_numbers("five-hundred milligrammes") == [("500", "mg")]
    assert extract_numbers("fifteen hundred mgs") == [("1500", "mg")]


# --- open vitals of the current encounter -------------------------------------------------------

SPOKEN = "[S17 E1 Doctor 01:00] Your blood pressure today is 150/95 and your pulse is 88"
OPEN = "[R1] Measured vitals: BP 142/90 mmHg · HR 78 bpm"
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative",
    "content": "Vitals measured for the current visit (Encounter 2, 2026-10-19 05:54 UTC), sent by "
    "the clinic at its start: BP 142/90 mmHg · HR 78 bpm [R1] — this visit's readings.",
}
EXAM = "Physical Examination"


def _vitals_gaps(results: str, note: str, today: bool = True) -> list[str]:
    enc1 = {**_encounter(1), "content": SPOKEN}
    blocks = [enc1, {"key": "results", "role": "results", "label": "Results", "content": results}]
    plan = _plan([*blocks, TODAY] if today else blocks, [EXAM])
    result = check_coverage(plan, {_key(EXAM): note}, {_key(EXAM): ["R1"]})
    return [g.detail for g in result.gaps if g.kind == "ungrounded"]


def test_vitals_the_today_block_marks_as_the_current_visits_are_this_visits_reading() -> None:
    assert _vitals_gaps(OPEN, "BP 142/90 mmHg, pulse 78 bpm [R1].") == []


def test_a_dated_clinic_set_is_still_not_this_visits_reading() -> None:
    dated = "[R1] Measured vitals: BP 110/60 mmHg · HR 74 bpm · recorded 2025-06-20"
    gaps = _vitals_gaps(dated, "BP 110/60 mmHg, pulse 74 bpm [R1].")
    # TASK-1079 r11 — this visit's reading is the Today block's current-visit set (142/90), which
    # replaces encounter 1's older spoken 150/95; the dated 110/60 is still not it.
    assert gaps and any("110/60" in g and "142/90" in g for g in gaps)
    assert not any("150/95" in g for g in gaps)


def test_a_reading_neither_spoken_nor_in_the_open_vitals_is_a_gap() -> None:
    assert _vitals_gaps(OPEN, "BP 131/77 mmHg [R1].") != []


def test_an_undated_results_line_without_the_current_visit_marker_is_not_this_visits() -> None:
    assert _vitals_gaps(OPEN, "BP 142/90 mmHg, pulse 78 bpm [R1].", today=False) != []
