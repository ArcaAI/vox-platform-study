"""TASK-1079 round 11 — regenerate-guard false gaps from rephrasing and misplaced symptoms.

e2e r11 v2: "Sending" (an action verb v2 rephrased as "ordered"), a symptom v1 had misplaced in the
exam that v2 moved (the section-emptied rule ignored the whole note), and "Complaints" (a label
word) beside a history-only clinic complaint.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.regen_guard import regression_gaps
from harness.tests.unit.note_plan.test_coverage_task1045 import SINGLE
from harness.tests.unit.note_plan.test_regen_guard_review_task1079 import E1, E2, _edit
from harness.tests.unit.note_plan.test_regen_guard_task1079 import KEYS, V1


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def test_an_action_verb_rephrased_is_not_a_lost_term() -> None:
    plan = _edit(SINGLE, encounter_1=E1, encounter_2=E2)
    previous = {**V1, "plan": "Sending for ECG and troponin [S3 E1]."}
    current = {**V1, "plan": "ECG and troponin were ordered [S3]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_a_symptom_moved_out_of_a_section_emptied_there_is_no_gap() -> None:
    plan = _edit(
        SINGLE,
        encounter_2=E2 + "\n[S6 E2 Patient 01:00] The tightness is a bit better today.",
    )
    previous = {**V1, "objective": "Examination noted tightness is better today [S6 E2]."}
    current = {**V1, "objective": "Not discussed", "subjective": "Tightness is better [S6]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_an_emptied_section_whose_terms_are_gone_everywhere_is_still_a_gap() -> None:
    plan = _edit(
        SINGLE,
        encounter_2=E2 + "\n[S6 E2 Patient 01:00] The tightness is a bit better today.",
    )
    previous = {**V1, "objective": "Examination noted tightness is better today [S6 E2]."}
    current = {
        **V1,
        "objective": "Not discussed",
        "subjective": "Nothing new [S6].",
        "assessment": "Cardiac causes excluded [S4 E2].",
    }

    [gap] = [
        g for g in regression_gaps(plan, previous, current, KEYS) if g.section_key == "objective"
    ]
    assert "tightness" in gap.detail.lower()
    assert "examination" not in gap.detail.lower()


def test_a_history_only_complaint_is_check_wording_and_a_label_is_no_term() -> None:
    plan = _edit(
        SINGLE,
        pre_summary="Cardiology clinic. Complaints: palpitations on exertion.",
        encounter_1=E1,
        encounter_2=E2,
    )
    previous = {**V1, "subjective": "Complaints: palpitations [R2]. Chest tightness [S2 E1]."}
    current = {**V1, "subjective": "Chest tightness [S2 E1]."}

    [gap] = regression_gaps(plan, previous, current, KEYS)
    assert "palpitations" in gap.detail
    assert "complaints" not in gap.detail.lower()
    assert "Check it against the earlier records" in gap.detail
