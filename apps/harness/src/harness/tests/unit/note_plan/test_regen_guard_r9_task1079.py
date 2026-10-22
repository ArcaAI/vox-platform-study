"""TASK-1079 round 9 — the regenerate guard compares stems and digits, not raw words.

e2e r9 false gaps: "Increasing" in v1 vs "increased" in v2 (inflection), and "five hundred" in v1
vs "500" in v3 (a dose superseded today) — the bare number word "hundred" was reported as lost.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.regen_guard import regression_gaps
from harness.tests.unit.note_plan.test_coverage_task1045 import SINGLE, _plan
from harness.tests.unit.note_plan.test_regen_guard_review_task1079 import E1, E2, _edit
from harness.tests.unit.note_plan.test_regen_guard_task1079 import KEYS, V1


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def test_an_inflected_word_is_not_a_lost_term() -> None:
    plan = _edit(SINGLE, encounter_2=E2 + "\n[S6 E2 Doctor 01:00] Increasing the dose helps.")
    previous = {**V1, "plan": "Increasing metformin to 1000 mg twice daily [S5 E2]."}
    current = {**V1, "plan": "Metformin increased to 1000 mg twice daily [S5]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_a_genuinely_dropped_word_is_still_a_gap() -> None:
    previous = {**V1, "plan": "Increasing metformin to 1000 mg twice daily [S5 E2]."}
    current = {**V1, "plan": "Twice daily dosing [S5]."}

    gaps = regression_gaps(_plan(SINGLE), previous, current, KEYS)
    assert any("metformin" in gap.detail.lower() for gap in gaps)
    # TASK-1092 w3b N2 — a dosed order the plan dropped is also its medication ("with a dose") gap.
    assert any("with a dose" in gap.detail for gap in gaps), [gap.detail for gap in gaps]


def test_a_number_word_dose_superseded_today_is_no_gap() -> None:
    plan = _edit(
        SINGLE, pre_summary="Known type 2 diabetes on metformin five hundred mg twice daily."
    )
    previous = {
        **V1,
        "subjective": "On metformin five hundred mg twice daily. Chest tightness [S2 E1].",
    }
    current = {**V1, "subjective": "On metformin 500 mg twice daily. Chest tightness [S2 E1]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_a_bare_number_word_is_never_a_lost_term() -> None:
    plan = _edit(
        SINGLE,
        pre_summary="On metformin five hundred mg twice daily.",
        encounter_1=E1,
        encounter_2=E2,
    )
    previous = {**V1, "subjective": "On metformin five hundred mg twice daily [S2 E1]."}
    current = {**V1, "subjective": "On metformin twice daily [S2 E1]."}

    for gap in regression_gaps(plan, previous, current, KEYS):
        assert "hundred" not in gap.detail.lower()


def test_five_hundred_and_500_are_the_same_value() -> None:
    plan = _edit(
        SINGLE, encounter_1=E1 + "\n[S6 E1 Doctor 01:30] Continue metformin five hundred mg."
    )
    previous = {**V1, "subjective": "Chest tightness [S2 E1]. Metformin 500 mg [S6 E1]."}
    current = {**V1, "subjective": "Chest tightness [S2 E1]. Metformin five hundred mg [S6 E1]."}

    assert regression_gaps(plan, previous, current, KEYS) == []
