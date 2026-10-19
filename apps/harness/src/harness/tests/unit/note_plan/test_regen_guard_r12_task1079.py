"""TASK-1079 round 12 — a lost statement the one repair did not bring back is restored.

e2e r12b: v2 dropped "Sugars are high [S16 E2]" from New Findings and v3 dropped the dated clinic
record "Earlier record (2025-11-14): Chief Complaints: occasional palpitations" from Treatment
History. The guard raised both gaps and the ONE repair ran for both (worker log: a second
``/generate`` per regenerate, ``finish_reason: stop``), but the small model's repair answer still
left them out, so the stored notes lost them and went to review.

After the repair, a deterministic step re-inserts the previous version's statement — with its own
citations and its dated label — into the same section, when every term and value it states is still
grounded in the sources (never draft-only, never a superseded value) and a history-only statement
carries its dated label. Two false gaps of the same run are closed too: "medications" (a generic
label word, the content moved to the Plan) and "Allergy" read as lost beside "Allergies".

Hermetic: the plans are the pinned contract fixture edited in memory, every text call is a mock.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.regen_guard import (
    is_regression_gap,
    regression_gaps,
    restore_lost_statements,
)
from harness.tests.unit.note_plan.test_coverage_task1045 import SINGLE, _answer
from harness.tests.unit.note_plan.test_regen_guard_review_task1079 import E1, E2, _edit
from harness.tests.unit.note_plan.test_regen_guard_task1079 import KEYS, V1

E2_SUGARS = E2 + "\n[S6 E2 Doctor 01:00] Your sugars are high."
CLINIC = (
    "Clinic record 2025-11-14. Chief Complaints: occasional palpitations. "
    "Known hypertension, on amlodipine 5 mg once daily. Known type 2 diabetes."
)
CLINIC_LINE = (
    "Earlier record (2025-11-14): Chief Complaints: occasional palpitations; "
    "Known hypertension, was on amlodipine 5 mg once daily."
)


def _sugars_plan() -> NotePlanV1:
    """The fixture with today's "Your sugars are high." as segment S6 of encounter 2."""
    raw = _edit(SINGLE, encounter_1=E1, encounter_2=E2_SUGARS).model_dump(by_alias=True)
    raw["coverage"]["sourceIds"]["S6"] = {
        "id": "0199a000-0000-7000-8000-000000000056",
        "v": 1,
        "kind": "segment",
    }
    return NotePlanV1.model_validate(raw)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


# --- false gaps ---------------------------------------------------------------------------------


def test_a_generic_medications_label_is_not_a_lost_term() -> None:
    # The metformin moved to the Plan; only the label word "medications" is gone.
    plan = _edit(SINGLE, pre_summary="Current medications: metformin for type 2 diabetes.")
    previous = {**V1, "subjective": "Current medications: metformin [S5 E2]. Chest tightness [S2]."}
    current = {**V1, "subjective": "Chest tightness [S2 E1]."}

    assert regression_gaps(plan, previous, current, KEYS) == []


def test_an_allergy_written_as_allergies_is_not_a_lost_term() -> None:
    plan = _edit(SINGLE, pre_summary="Allergy: penicillin (rash).")
    previous = {**V1, "subjective": V1["subjective"] + " Allergy to penicillin."}
    current = {**V1, "subjective": V1["subjective"] + " Allergies: penicillin."}

    assert regression_gaps(plan, previous, current, KEYS) == []


# --- the deterministic restore ------------------------------------------------------------------


def test_a_lost_current_statement_is_restored_with_its_citation() -> None:
    plan = _sugars_plan()
    previous = {**V1, "assessment": V1["assessment"] + " Sugars are high [S6 E2]."}

    restored = restore_lost_statements(plan, previous, V1, KEYS)

    assert restored == {"assessment": V1["assessment"] + " Sugars are high [S6 E2]."}
    assert regression_gaps(plan, previous, {**V1, **restored}, KEYS) == []


def test_a_lost_dated_clinic_record_is_restored_with_its_label_only_for_what_was_lost() -> None:
    plan = _edit(SINGLE, pre_summary=CLINIC, encounter_1=E1, encounter_2=E2)
    previous = {**V1, "subjective": V1["subjective"] + " " + CLINIC_LINE}
    current = {
        **V1,
        "subjective": V1["subjective"]
        + " Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily.",
    }

    restored = restore_lost_statements(plan, previous, current, KEYS)

    assert restored == {
        "subjective": current["subjective"]
        + " Earlier record (2025-11-14): Chief Complaints: occasional palpitations."
    }
    assert regression_gaps(plan, previous, {**current, **restored}, KEYS) == []


def test_an_emptied_section_is_replaced_by_the_restored_statement() -> None:
    plan = _sugars_plan()
    previous = {**V1, "assessment": "Sugars are high [S6 E2]."}
    current = {**V1, "assessment": "Not discussed"}

    assert restore_lost_statements(plan, previous, current, KEYS) == {
        "assessment": "Sugars are high [S6 E2]."
    }


def test_a_statement_no_source_grounds_is_never_restored() -> None:
    # Only the previous AI note said it: a regenerate that drops it is a correction.
    previous = {**V1, "assessment": V1["assessment"] + " Sugars are high [S4 E2]."}

    assert restore_lost_statements(_edit(SINGLE), previous, V1, KEYS) == {}


def test_a_statement_carrying_a_superseded_value_is_never_restored() -> None:
    # Diabetes is grounded (pre-summary), but the clause also states the 500 mg dose today changed.
    plan = _edit(
        SINGLE,
        encounter_1=E1 + "\n[S6 E1 Doctor 01:30] Continue metformin 500 mg for your diabetes.",
    )
    previous = {
        **V1,
        "subjective": V1["subjective"]
        + " Encounter 1 (2026-10-19 08:29 UTC): Metformin 500 mg for diabetes [S6 E1].",
    }

    assert restore_lost_statements(plan, previous, V1, KEYS) == {}


def test_a_history_only_statement_without_its_dated_label_is_never_restored() -> None:
    plan = _edit(SINGLE, pre_summary=CLINIC, encounter_1=E1, encounter_2=E2)
    previous = {**V1, "subjective": V1["subjective"] + " Occasional palpitations."}

    assert restore_lost_statements(plan, previous, V1, KEYS) == {}


def test_a_statement_with_an_unknown_citation_is_never_restored() -> None:
    plan = _sugars_plan()
    previous = {**V1, "assessment": V1["assessment"] + " Sugars are high [S99 E2]."}

    assert restore_lost_statements(plan, previous, V1, KEYS) == {}


# --- the executor: after the one repair ---------------------------------------------------------


class _Scripted:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.requests: list[NoteCallRequest] = []

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.requests.append(request)
        return NoteCallResult(content=self.answers.pop(0))


async def test_what_the_repair_did_not_bring_back_is_restored_in_the_stored_note() -> None:
    plan = _sugars_plan()
    previous = {**V1, "assessment": V1["assessment"] + " Sugars are high [S6 E2]."}
    # The first pass and the repair both leave the sugars out (e2e r12b v2).
    generate = _Scripted(_answer(V1, {}), _answer({"assessment": V1["assessment"]}, {}))

    execution = await execute_plan(
        plan, system=None, user_prefix="P", generate=generate, previous_sections=previous
    )

    assert [r.kind for r in generate.requests] == ["call", "repair"]
    assert "Sugars are high [S6 E2]." in execution.document["case_note"]
    assert not [g for g in execution.coverage.gaps if is_regression_gap(g)]
