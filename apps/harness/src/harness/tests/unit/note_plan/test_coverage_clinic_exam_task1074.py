"""An earlier clinic exam written as this visit's is a gap even when no encounter states a vital
(TASK-1074 item 2).

e2e r3 L3 (ArcaAI BREN, consultation ``01a14d9e-a004…``): the transcript states no vital at all, and
the final note's Physical Examination read "PR 84 B/M [R1], B.P 100/80 MMHG [R1], SPO2 97 % [R1]" —
an earlier clinic case sheet's exam. Every "stated as this visit's" check keyed on the readings an
encounter states, so with none stated nothing compared, and the only gap ("R1 does not state it")
was about the citation, not about the reading being an old one. The repair kept it.
"""

from __future__ import annotations

from harness.services.note_plan.coverage import check_coverage
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

EXAM = "Physical Examination"
HISTORY = "History of Illness"

ENCOUNTER = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit)",
    "content": "[S1 E1 Doctor 00:00] Welcome back\n"
    "[S2 E1 Doctor 00:01] Your ECG is normal and the troponin is 12, which is normal",
}
RESULTS = {
    "key": "results",
    "role": "results",
    "label": "History (not this consultation) — Results",
    "content": "[R1] Measured vitals: BP 110/60 mmHg · HR 74 bpm · SpO2 98 % · recorded 2025-06-20",
}
PREVIOUS = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2025-06-20 · ANAESTHESIA · Dr. X · PATIENT CASE SHEET\nGeneral Examination\n"
    "PR 84 B/M\nB.P 100/80 MMHG\nSPO2 97 %",
}
PLAN = _plan([PREVIOUS, RESULTS, ENCOUNTER], [HISTORY, EXAM])


def _as_current(exam: str, history: str = "Not discussed") -> list[str]:
    result = check_coverage(PLAN, {_key(HISTORY): history, _key(EXAM): exam}, {})
    return [g.detail for g in result.gaps if "no encounter of this consultation states" in g.detail]


def test_the_earlier_exam_stated_as_todays_is_a_gap_per_reading() -> None:
    details = " ".join(_as_current("PR 84 B/M [R1], B.P 100/80 MMHG [R1], SPO2 97 % [R1]."))

    assert "states pulse 84 as this visit's reading" in details
    assert "states BP 100/80 as this visit's reading" in details
    assert "states SpO2 97 as this visit's reading" in details
    assert "State its date, or say it is the clinic's earlier record, or leave it out." in details


def test_uncited_too() -> None:
    assert len(_as_current("PR 84, B.P 100/80, SpO2 97.")) == 3


def test_the_same_readings_dated_as_the_clinic_record_are_not() -> None:
    assert _as_current("Clinic record (2025-06-20): PR 84, B.P 100/80, SpO2 97.") == []


def test_a_history_section_may_state_them() -> None:
    assert (
        _as_current("Not discussed", history="PR 84, B.P 100/80 at the anaesthesia review.") == []
    )
