"""TASK-1079 round 14 (lane C) — a dose the doctor only ASKED about is never the dose a change came from.

e2e r14 encounter 1 (script turns 13-16): "Sorry, did you say atorvastatin twenty?" — "No doctor, ten
milligrams. Only ten." A question repeats a number to check it; it states nobody's dose. When a later
dose change of that drug looks for the dose it changed from (``_dose_changes`` → "(increased from …)"),
a line that only asks about a dose must not supply it — the clarification would be written into the
note as the patient's previous dose.
"""

from __future__ import annotations

from harness.services.note_plan.models import CoverageNumber, CriticalFact
from harness.services.note_plan.postpass import postprocess_note
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

TITLES = ["Medications & Allergies", "Plan of Care"]


def _plan_with(encounter_1: str) -> object:
    blocks = [
        {
            "key": "encounter_1",
            "role": "encounter_transcript",
            "label": "Encounter 1 transcript — the PREVIOUS VISIT of this patient",
            "content": encounter_1,
        },
        {
            "key": "encounter_2",
            "role": "encounter_transcript",
            "label": "Encounter 2 transcript — the CURRENT visit",
            "content": "[S40 E2 Doctor 01:00] Your cholesterol is high, so I am increasing atorvastatin "
            "to forty milligrams at night",
        },
        {
            "key": "today",
            "role": "encounter_ledger",
            "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
            "content": "E2-F1 dose_change: Atorvastatin increased to forty milligrams at night [S40]",
        },
    ]
    plan = _plan(blocks, TITLES)
    facts = [
        CriticalFact(
            fact_id="E2-F1",
            encounter_seq=2,
            key="medication:atorvastatin",
            kind="dose_change",
            anchors=["atorvastatin"],
            numbers=[CoverageNumber(value="40", unit="mg")],
            citations=["S40"],
        )
    ]
    return plan.model_copy(
        update={"coverage": plan.coverage.model_copy(update={"critical_facts": facts})}
    )


def _medications(plan: object, text: str) -> str:
    key = _key("Medications & Allergies")
    return postprocess_note(plan, {key: text}, [key]).sections[key]  # type: ignore[arg-type]


def test_a_queried_dose_is_not_the_dose_a_change_came_from() -> None:
    plan = _plan_with(
        "[S20 E1 Doctor 01:20] Sorry, did you say atorvastatin twenty milligrams?\n"
        "[S21 E1 Patient 01:24] No doctor, ten milligrams. Only ten."
    )
    out = _medications(plan, "Atorvastatin 40 mg at night [S40 E2].")
    assert "20 mg" not in out
    assert "S20 E1" not in out


def test_a_stated_dose_is_still_the_dose_a_change_came_from() -> None:
    plan = _plan_with("[S19 E1 Patient 01:10] I take atorvastatin twenty milligrams at night.")
    out = _medications(plan, "Atorvastatin 40 mg at night [S40 E2].")
    assert "(increased from 20 mg)" in out
    assert "S19 E1" in out
