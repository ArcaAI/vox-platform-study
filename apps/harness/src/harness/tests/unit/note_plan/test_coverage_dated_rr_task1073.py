"""A respiratory rate cited to the clinic's dated set is not this visit's either (TASK-1073 item 2).

e2e r2 L1 (ArcaAI BREN, consultation ``01a14d1c…``): the final note's Physical Examination read
"Vitals stated in this consultation: BP 150/95 mmHg [S8 E1], HR 74 bpm [R1], RR 18 /min [R1],
Temp 97.8 °F [R1], SpO2 98 % [R1]." — only the BP was spoken; the rest is the clinic's 2025-06-20
set. Coverage flagged the pulse, temperature and SpO2 as "stated as current" but not the RR, which
the dated-vital check did not read at all.
"""

from __future__ import annotations

from harness.services.note_plan.coverage import check_coverage
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import (
    ENC1_NOTE,
    ENC1_PLAN,
    EXAM1,
)

LIVE_EXAM = (
    "Vitals stated in this consultation: BP 152/94 mmHg [S17 E1], HR 74 bpm [R1], RR 18 /min [R1], "
    "Temp 97.8 °F [R1], SpO2 98 % [R1]."
)


def _dated(sections: dict[str, str]) -> list[str]:
    result = check_coverage(ENC1_PLAN, sections, {})
    return [g.detail for g in result.gaps if g.kind == "ungrounded" and "as current" in g.detail]


def test_every_clinic_value_stated_as_this_visits_is_a_gap_including_rr() -> None:
    details = " ".join(_dated({**ENC1_NOTE, EXAM1: LIVE_EXAM}))

    assert "RR 18 as current" in details
    assert "Temp 97.8 as current" in details
    assert "SpO2 98 as current" in details


def test_an_rr_the_note_dates_is_not_a_gap() -> None:
    exam = "BP 152/94 mmHg [S17 E1]. RR 18 /min, recorded 2025-06-20 [R1]."
    assert _dated({**ENC1_NOTE, EXAM1: exam}) == []
