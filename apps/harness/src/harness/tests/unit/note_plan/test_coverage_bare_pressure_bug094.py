"""A transcript that says "pressure" without "blood" still states this visit's BP (BUG-094).

TASK-1112 F-4 (dev cluster, ArcaAI revisit ``01a1924a-d861…``, note ``01a1924b-92e3…``): S5 said
"Your pressure today is 142 over 90" and the note's Clinical Examination Updates read "The patient's
blood pressure today is 142 over 90 mmHg [S5 E1]". The BP name matched only ``bp | b.p. | blood
pressure``, so no encounter "stated BP", and the TASK-1074 exam check called the visit's own reading
the pre-summary's ("Blood pressure today is 142/90 mmHg") — a false safety-critical gap.
"""

from __future__ import annotations

from harness.services.note_plan.coverage import _line_readings, _normalise, check_coverage
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

EXAM = "Clinical Examination Updates"
NO_ENCOUNTER = "no encounter of this consultation states"

ENCOUNTER = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (revisit)",
    "content": "[S1 E1 Doctor 00:00] Welcome back.\n"
    "[S4 E1 Patient 00:05] The dizziness is gone, but I still get a mild headache in the evenings.\n"
    "[S5 E1 Doctor 00:09] Your pressure today is 142 over 90.\n"
    "[S6 E1 Doctor 00:12] The MRI was normal.",
}
PRE_SUMMARY = {
    "key": "pre_summary",
    "role": "pre_summary",
    "label": "Pre-Summary of Medical History",
    "content": "- Diagnostics & Trends:\n    - Blood pressure today is 142/90 mmHg.",
}
PLAN = _plan([PRE_SUMMARY, ENCOUNTER], [EXAM])


def _gaps(exam: str) -> list[str]:
    return [g.detail for g in check_coverage(PLAN, {_key(EXAM): exam}, {}).gaps]


def test_the_visits_own_bare_pressure_reading_is_not_an_earlier_records() -> None:
    gaps = _gaps("The patient's blood pressure today is 142 over 90 mmHg [S5 E1].")

    assert [g for g in gaps if NO_ENCOUNTER in g] == []
    assert [g for g in gaps if "BP" in g] == []


def test_a_different_undated_bp_is_still_checked_against_it() -> None:
    # TASK-1145 — no input states 150/95, so it is a number_mismatch naming this visit's reading.
    details = " ".join(_gaps("Blood pressure today is 150/95 mmHg."))

    assert "150/95 mmhg in Clinical Examination Updates is not supported" in details
    assert "S5 states BP 142/90" in details


def test_pressure_without_a_paired_value_is_not_a_bp() -> None:
    for line in ("Pulse pressure is 40 today.", "Intraocular pressure 18 in the right eye."):
        assert "BP" not in _line_readings(_normalise(line))


def test_a_named_non_blood_pressure_with_a_pair_is_not_a_bp() -> None:
    assert "BP" not in _line_readings(_normalise("Intraocular pressure 18/16 mmHg."))
