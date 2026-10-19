"""TASK-1079 review fixes to the regenerate regression guard (lane R).

H1 — a section that lost several terms is only a regression for the terms gone from the WHOLE
note: the post-pass moves sentences between sections (rehome, earlier-out-of-exam, plan/follow-up
and illness/complaint dedupe), and counting a moved term as lost made a false gap whose repair
recreated the duplicate.

H2 — a term or number counts as grounded "for restoring" only from the CURRENT encounter (its
transcript and ledger, this consultation's results and uploads). Grounded only in history (the
pre-summary / clinic record, an earlier encounter) it is a gap the repair is asked to CHECK, never
to restore; a value a later encounter superseded (metformin 500 mg → 1000 mg, a stale clinic HbA1c)
is no gap at all; and a term the sources state only negated ("No hypertension") is not grounded.

M2 — the executor's pre-repair check reads the run's note as it will be STORED (post-pass and ledger
restore applied), because the previous version it compares with is a stored note; known clinic
misspellings are normalised on both sides.

Kill switch — ``notePlan.regenerate.regressionGuard`` (default ON) turns the guard off.

Hermetic: the plans are the pinned contract fixture edited in memory, every text call is a mock.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_guard, regen_sampling
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.regen_guard import (
    REGRESSION_GUARD_KEY,
    is_regression_gap,
    regression_gaps,
    regression_guard_enabled,
)
from harness.tests.unit.note_plan.test_coverage_task1045 import LEDGER, SINGLE, _answer, _plan
from harness.tests.unit.note_plan.test_regen_guard_task1079 import KEYS, V1, V2


def _edit(name: str, **content: str) -> NotePlanV1:
    """The fixture plan ``name`` with the named blocks' content replaced."""
    plan = _plan(name)
    raw = plan.model_dump(by_alias=True)
    for block in raw["blocks"]:
        if block["key"] in content:
            block["content"] = content[block["key"]]
    return NotePlanV1.model_validate(raw)


E1 = (
    "[S1 E1 Doctor 00:04] What brings you in today?\n"
    "[S2 E1 Patient 00:09] Chest tightness for two days.\n"
    "[S3 E1 Doctor 01:12] I am sending you for an ECG and troponin."
)
E2 = (
    "[S4 E2 Doctor 00:02] Your ECG and troponin are normal.\n"
    "[S5 E2 Doctor 00:40] Increase metformin to 1000 mg twice daily and review in four weeks."
)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


# --- H1: only what is gone from the whole note -------------------------------------------------


def test_terms_that_moved_to_another_section_are_not_a_regression() -> None:
    # The plan line's ECG and troponin are still stated (Objective, Assessment): a move, not a loss.
    previous = {
        **V1,
        "plan": (
            "Increase metformin to 1000 mg twice daily [S5 E2]. "
            "Come back with the ECG and troponin results [S3 E1]."
        ),
    }
    current = {**V1, "plan": "Increase metformin to 1000 mg twice daily [S5]."}

    assert regression_gaps(_plan(SINGLE), previous, current, KEYS) == []


def test_a_term_and_a_value_moved_together_are_not_a_regression() -> None:
    # The post-pass moved the troponin result out of Objective into Plan: two "lost" items, both
    # still in the note.
    current = {
        **V1,
        "objective": "ECG normal [S4 E2].",
        "plan": "Troponin 12 ng/L, normal [R1]. " + V1["plan"],
    }

    assert regression_gaps(_plan(SINGLE), V1, current, KEYS) == []


# --- H2: grounded in the current encounter, superseded values, negation ------------------------


def test_a_dose_a_later_encounter_changed_is_not_restored() -> None:
    plan = _edit(SINGLE, pre_summary="Known type 2 diabetes on metformin 500 mg twice daily.")
    previous = {
        **V1,
        "subjective": "Known type 2 diabetes on metformin 500 mg twice daily. Chest tightness [S2].",
    }
    current = {**V1, "subjective": "Known type 2 diabetes on metformin. Chest tightness [S2]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_a_dose_an_earlier_encounter_stated_and_a_later_one_changed_is_not_restored() -> None:
    plan = _edit(SINGLE, encounter_1=E1 + "\n[S6 E1 Doctor 01:30] Continue metformin 500 mg.")
    previous = {**V1, "subjective": "Chest tightness [S2 E1]. On metformin 500 mg [S6 E1]."}
    current = {**V1, "subjective": "Chest tightness [S2 E1]. On metformin [S6 E1]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_a_stale_clinic_value_today_corrected_is_not_restored() -> None:
    plan = _edit(
        SINGLE,
        pre_summary="Known type 2 diabetes on metformin. HbA1c 9.1 % in March.",
        encounter_2=E2 + "\n[S6 E2 Doctor 01:00] Your HbA1c today is 7.2 %.",
    )
    previous = {**V1, "objective": V1["objective"] + " HbA1c 9.1 % in March; HbA1c 7.2 % [S6 E2]."}
    current = {**V1, "objective": V1["objective"] + " HbA1c 7.2 % [S6]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_content_grounded_only_in_history_is_a_gap_to_check_not_to_restore() -> None:
    plan = _edit(SINGLE, pre_summary="Known type 2 diabetes. On amlodipine 5 mg daily.")
    previous = {**V1, "subjective": "Chest tightness [S2 E1]. On amlodipine 5 mg daily."}
    current = {**V1, "subjective": "Chest tightness [S2 E1]."}

    [gap] = regression_gaps(plan, previous, current, KEYS)

    assert gap.section_key == "subjective"
    assert is_regression_gap(gap)
    assert "amlodipine" in gap.detail
    assert "Check" in gap.detail
    assert "Restore" not in gap.detail


def test_content_the_current_encounter_states_is_still_restored() -> None:
    [gap] = [
        g for g in regression_gaps(_plan(SINGLE), V1, V2, KEYS) if g.section_key == "objective"
    ]

    assert "ECG" in gap.detail
    assert "Restore" in gap.detail


def test_a_term_the_sources_state_only_negated_is_not_grounded() -> None:
    plan = _edit(SINGLE, pre_summary="Known type 2 diabetes on metformin. No hypertension.")
    previous = {**V1, "subjective": "Chest tightness for two days [S2 E1]. Hypertension."}
    current = {**V1, "subjective": "Chest tightness for two days [S2 E1]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_a_term_the_sources_also_state_affirmed_stays_grounded() -> None:
    plan = _edit(
        SINGLE,
        pre_summary="No hypertension in 2019.",
        encounter_2=E2 + "\n[S6 E2 Doctor 01:00] You now have hypertension, start amlodipine.",
    )
    previous = {**V1, "assessment": V1["assessment"] + " New hypertension [S6 E2]."}
    current = {**V1}

    [gap] = regression_gaps(plan, previous, current, KEYS)

    assert gap.section_key == "assessment"
    assert "hypertension" in gap.detail.lower()


# --- M2: compare like with like ----------------------------------------------------------------


def test_a_clinic_misspelling_the_post_pass_corrected_is_not_a_loss() -> None:
    plan = _edit(SINGLE, pre_summary="Ocassional palpitations. Known type 2 diabetes.")
    previous = {**V1, "subjective": V1["subjective"] + " Ocassional palpitations."}
    current = {**V1, "subjective": V1["subjective"] + " Occasional palpitations."}

    assert regression_gaps(plan, previous, current, KEYS) == []


class _Scripted:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.requests: list[NoteCallRequest] = []

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.requests.append(request)
        return NoteCallResult(content=self.answers.pop(0))


async def test_the_pre_repair_check_reads_the_note_as_the_post_pass_stores_it() -> None:
    # The stored v1 carries the ledger allergy the post-pass restored; this run's raw answer leaves
    # it out, and the post-pass restores it again. The coverage repair still runs for the missing
    # fact, but it is never told the note lost what the previous version stated.
    plan = _plan(LEDGER)
    previous = {
        "subjective": "Home readings reviewed [A1].\nAllergic to penicillin [S7 E1].",
        "objective": "Home blood pressure 150/95 [A1].",
        "assessment": "Hypertension [S420].",
        "plan": "Start amlodipine 5 mg once daily [S420].",
    }
    raw = {**previous, "subjective": "Home readings reviewed [A1]."}
    answer = _answer(raw, {})
    generate = _Scripted(answer, answer, _answer({"subjective": raw["subjective"]}, {}))

    execution = await execute_plan(
        plan, system=None, user_prefix="P", generate=generate, previous_sections=previous
    )

    repairs = [r for r in generate.requests if r.kind == "repair"]
    assert all("previous version of this note" not in r.user for r in repairs)
    assert not [g for g in execution.coverage.gaps if is_regression_gap(g)]


# --- the kill switch ---------------------------------------------------------------------------


async def test_the_kill_switch_turns_the_guard_off(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(key: str) -> Any:
        return False if key == REGRESSION_GUARD_KEY else None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)
    generate = _Scripted(_answer(V2, {}))

    execution = await execute_plan(
        _plan(SINGLE), system=None, user_prefix="P", generate=generate, previous_sections=V1
    )

    assert len(generate.requests) == 1
    assert not [g for g in execution.coverage.gaps if is_regression_gap(g)]


@pytest.mark.parametrize("value", [None, True, "false", 0, 1.5])
async def test_the_guard_is_on_unless_the_switch_is_explicitly_false(
    monkeypatch: pytest.MonkeyPatch, value: Any
) -> None:
    async def _setting(_key: str) -> Any:
        return value

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)

    assert await regression_guard_enabled() is True


async def test_an_unreadable_control_plane_leaves_the_guard_on(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _setting(_key: str) -> Any:
        raise RuntimeError("gateway down")

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)

    assert await regression_guard_enabled() is True


def test_the_switch_key_sits_with_the_other_regenerate_keys() -> None:
    assert regen_guard.REGRESSION_GUARD_KEY == "notePlan.regenerate.regressionGuard"
    assert REGRESSION_GUARD_KEY.startswith("notePlan.regenerate.")
