"""TASK-1079 round 17 lane H1, F6 — a drug is never written with another drug's indication.

e2e r16 scripted revisit: the doctor said "Because the sugars are high, I am increasing Metformin to
1000mg twice daily" (S68) and then "For the blood pressure, I am starting amlodipine 5mg once daily"
(S69). v1 wrote "Increasing Metformin to 1000mg twice daily [S68 E2] for the blood pressure,
starting amlodipine …" and v3 "Increasing Metformin to 1,000 milligrams twice daily for blood
pressure." — the indication of one plan item attached to the other.

A clause naming one drug with a "for <condition>" the sources tie only to a DIFFERENT drug has that
indication repaired: re-attached from the drug's own source line when that line states one in the
same form, else dropped. The condition lexicon is small and check-only; no model is called.
"""

from __future__ import annotations

import json
import re
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.indications import guard_indications
from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan import r16_fixture_task1079_r17 as r16

PLAN = r16.PLAN_KEY
METFORMIN_FOR_BP = re.compile(r"metformin[^.,;\[]*(?:\[[^\]]*\])?[^.,;]*blood pressure", re.I)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


class _Same:
    def __init__(self, answer: str) -> None:
        self.answer = answer

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(content=self.answer)


def _with_ledger_line(line: str) -> NotePlanV1:
    raw: dict[str, Any] = json.loads(json.dumps(r16.plan().model_dump(by_alias=True)))
    for block in raw["blocks"]:
        if block["key"] == r16.TODAY["key"]:
            block["content"] += f"\n{line}"
    return NotePlanV1.model_validate(raw)


# --- the round-16 notes, through the executor ----------------------------------------------------


async def test_the_r16_first_note_never_gives_metformin_the_blood_pressure() -> None:
    v1 = {**dict.fromkeys(r16.KEYS, "Not discussed"), PLAN: r16.V1_PLAN}

    execution = await execute_plan(
        r16.plan(), system=None, user_prefix="P", generate=_Same(r16.answer(v1))
    )

    note = execution.document["case_note"]
    assert not METFORMIN_FOR_BP.search(note)
    assert "starting amlodipine 5mg once daily [S69 E2]" in note


# --- the guard ------------------------------------------------------------------------------------


def test_the_v1_plan_drops_the_indication_metformin_borrowed() -> None:
    assert guard_indications(r16.plan(), {PLAN: r16.V1_PLAN}, [PLAN]) == {
        PLAN: (
            "Increasing Metformin to 1000mg twice daily [S68 E2], starting amlodipine 5mg once "
            "daily [S69 E2], continuing aspirin and atorvastatin as before [S73 E2]."
        )
    }


def test_the_v3_plan_keeps_amlodipines_own_indication() -> None:
    assert guard_indications(r16.plan(), {PLAN: r16.V3_PLAN}, [PLAN]) == {
        PLAN: (
            "Increasing Metformin to 1,000 milligrams twice daily. Starting Amlodipine 5mg once "
            "daily for blood pressure [S69 E2, S68 E2]. Continue Aspirin 75mg after breakfast and "
            "Atorvastatin at night as before [S73 E2]."
        )
    }


def test_the_drugs_own_stated_indication_is_re_attached() -> None:
    plan = _with_ledger_line("E1-F4 medication: Metformin 500 mg twice a day for diabetes [S20 E1]")

    out = guard_indications(plan, {PLAN: r16.V3_PLAN}, [PLAN])

    assert out[PLAN].startswith(
        "Increasing Metformin to 1,000 milligrams twice daily for diabetes."
    )


def test_a_drug_with_its_own_indication_is_left_alone() -> None:
    text = "Starting amlodipine 5mg once daily for the blood pressure [S69 E2]."

    assert guard_indications(r16.plan(), {PLAN: text}, [PLAN]) == {}


def test_metformin_for_the_sugars_is_its_own_indication() -> None:
    text = "Increasing Metformin to 1000mg twice daily for the high sugars [S68 E2]."

    assert guard_indications(r16.plan(), {PLAN: text}, [PLAN]) == {}


def test_an_indication_no_source_ties_to_any_drug_is_left_alone() -> None:
    text = "Increasing Metformin to 1000mg twice daily for cholesterol [S68 E2]."

    assert guard_indications(r16.plan(), {PLAN: text}, [PLAN]) == {}


def test_a_clause_naming_two_drugs_is_left_alone() -> None:
    text = "Continue aspirin and metformin for blood pressure [S73 E2]."

    assert guard_indications(r16.plan(), {PLAN: text}, [PLAN]) == {}


def test_a_negated_indication_is_left_alone() -> None:
    text = "Metformin 1000mg twice daily is not for blood pressure [S68 E2]."

    assert guard_indications(r16.plan(), {PLAN: text}, [PLAN]) == {}


def test_only_the_sections_asked_for_are_guarded() -> None:
    assert guard_indications(r16.plan(), {PLAN: r16.V1_PLAN}, [r16.TH]) == {}
