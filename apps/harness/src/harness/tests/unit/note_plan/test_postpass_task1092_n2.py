"""TASK-1092 wave-2 lane N2 — X3 (section regenerate) and X6 (an unsupported "ruled out"), e2e r17 rerun.

Fixture: ``r17c_fixture_task1092`` (consultation ``01a16126-…``). The note texts are the run's own:
``note-R17CB-v1.md`` (v1), ``note-R17CB-section-regen.md`` (the Plan of Care – Current section
regenerate, v2) and ``note-R17CA-v1.md`` (encounter 1). Pure; no model call.

X3 — the section regenerate wrote "Continue Aspirin 75mg …, Metformin 1000 milligrams twice daily
with meals, Amlodipine 5mg once in the morning, and Atorvastatin 10 milligrams at night [S79 E2]."
though this visit RAISED metformin (S69, ledger E2-F5 dose_change) and STARTED amlodipine (S70); it
dropped v1's diet / walking advice (S75); and the regression guard reported "Plan of Care – Current no
longer states what the previous version of this note stated from the sources: increased, Referral,
ground." (``life-R17CB.jsonl`` seq 403) — "Referral" though the regenerate still wrote "referring the
patient for a treadmill stress test".

* "Continue" on a drug this visit changed or started is the change: "Metformin increased to 1000
  milligrams …", "Amlodipine started at 5mg …"; the drugs really continued keep "Continue".
* The guard's lost advice is written back: "minutes" (of "walk 30 minutes") is a duration's unit, like
  "milligrams" — it is never the term that makes a statement "already said" in its section.
* "Referral" / "referring" / "referred" are the one action, like "order" / "ordering": not a lost term.

The run's "Referral" was grounded in this visit's sources: the clinician case note of encounter 2
("Clinician case note: stress test referral to cardiology; diet counselling booked." —
``.e2e-tools/t1079/r14/script.json``), the [R2] the regenerate itself cited. :data:`CASE_NOTE` adds it
as the results row the plan carries case notes in (``r16_fixture_task1079_r17.RESULTS`` shape).

X6 — encounter 1's Diagnosis read "… heart attack ruled out at this time pending tests [S35 E1, S38 E1,
S5 E1]." The doctor said "I do not think you are having a heart attack now, but we need tests" (S38): a
heart attack is NOT SUSPECTED, pending tests; nothing ruled it out.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.postpass import postprocess_note
from harness.services.note_plan.regen_guard import regression_gaps, restore_lost_statements
from harness.tests.unit.note_plan import r17c_fixture_task1092 as r17
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


CASE_NOTE = {
    "key": "results",
    "role": "results",
    "label": "Results",
    "content": "[R2] Stress test referral to cardiology; diet counselling booked.",
}

#: ``note-R17CB-v1.md`` — Plan of Care – Current, as v1 stored it.
V1_PLAN = (
    "Metformin increased to 1,000mg twice daily with meals due to high sugars [S69 E2]. Amlodipine "
    "started at 5mg once in the morning for blood pressure [S70 E2]. Aspirin 75mg after breakfast "
    "and Atorvastatin 10 mg at night continue as before [S73 E2, S79 E2]. Referral for a treadmill "
    "stress test next week to check the heart properly [S74 E2]. Patient advised to cut down on "
    "sweets and rice and walk 30 minutes daily on flat ground, not stairs [S75 E2]. Very important "
    "if the chest pain comes at rest [S90 E2]. Lasts more than 15 minutes, or the patient feels "
    "sweaty or faint, go straight to the emergency department. Do not wait [S43 E1]."
)
#: ``note-R17CB-section-regen.md`` — the regenerated Plan of Care – Current.
REGEN_PLAN = (
    "Diet counselling booked for Type 2 diabetes [R2]. Continue Aspirin 75mg once daily after "
    "breakfast, Metformin 1000 milligrams twice daily with meals, Amlodipine 5mg once in the "
    "morning, and Atorvastatin 10 milligrams at night [S79 E2]. Very important if the chest pain "
    "comes at rest [S90 E2]. Lasts more than 15 minutes, or the patient feels sweaty or faint, go "
    "straight to the emergency department. Do not wait [S43 E1].\n"
    "The doctor is also referring the patient for a treadmill stress test next week to check the "
    "heart properly [S74 E2]."
)
#: ``note-R17CB-section-regen.md`` — the sections the section regenerate preserved.
REGEN_NOTE = {
    r17.REVIEW: r17.V1_REVIEW,
    r17.COMPLAINTS: (
        "Since this morning, the tightness has been a little better; only slight tightness occurred "
        "when walking fast from the parking area, which resolved quickly [S58 E2, S60 E2]. Patient "
        "admitted to not being careful with sweets recently [S55 E2]."
    ),
    r17.EXAM: r17.V1_EXAM,
    _key("Investigations Compared"): (
        "ECG is normal with no signs of a heart attack [S51 E2]. Troponin is 12, which is normal "
        "[S52 E2]. HbA1c is 9.2%, indicating diabetes is not well controlled [S54 E2]."
    ),
    r17.TH: r17.V1_TH,
    r17.FINDINGS: r17.V1_FINDINGS,
    _key("Follow-Up & Monitoring Strategy"): (
        "Review in 4 weeks with a fasting sugar [S89 E2]. Come earlier if the chest pain gets worse, "
        "and go to the emergency department if it comes at rest [S90 E2]."
    ),
    r17.EDUCATION: r17.V1_EDUCATION,
}


def _plan_with_case_note():  # type: ignore[no-untyped-def]
    return _plan([r17.CLINIC, r17.E1, r17.E2, r17.TODAY, r17.PREVIOUS_PLAN, CASE_NOTE], r17.TITLES)


def _whole(**sections: str) -> dict[str, str]:
    return {key: sections.get(key, REGEN_NOTE.get(key, "Not discussed")) for key in r17.KEYS}


def _post(plan_text: str) -> str:
    plan = _plan_with_case_note()
    return postprocess_note(plan, _whole(**{r17.PLAN_KEY: plan_text}), [r17.PLAN_KEY]).sections[
        r17.PLAN_KEY
    ]


# --- X3: "Continue" on a drug this visit changed or started -----------------------------------


def test_x3_the_changed_metformin_is_not_continued() -> None:
    out = _post(REGEN_PLAN)
    assert "Metformin increased" in out, out
    assert "1000 milligrams twice daily with meals" in out, out
    assert not [s for s in out.split(". ") if "Continue" in s and "Metformin" in s], out


def test_x3_the_started_amlodipine_is_not_continued() -> None:
    out = _post(REGEN_PLAN)
    assert "Amlodipine started at 5mg once in the morning" in out, out
    assert not [s for s in out.split(". ") if "Continue" in s and "Amlodipine" in s], out


def test_x3_the_drugs_really_continued_keep_continue() -> None:
    out = _post(REGEN_PLAN)
    assert (
        "Continue Aspirin 75mg once daily after breakfast and Atorvastatin 10 milligrams at night "
        "[S79 E2]." in out
    ), out


def test_x3_a_continued_dose_this_visit_did_not_change_to_is_not_called_the_change() -> None:
    # TASK-1092 gfix — this visit raised metformin TO 1000mg (S69); "Continue Metformin 500 milligrams"
    # names a different dose, and "Metformin increased to 500 milligrams" would state a change nobody
    # made. Only an item at the dose the change went to (or with no dose) is reworded.
    out = _post("Continue Metformin 500 milligrams twice daily [S79 E2].")
    assert "increased to 500" not in out, out


def test_x3_a_plan_continuing_only_unchanged_drugs_is_untouched() -> None:
    text = "Continue the aspirin and the atorvastatin as before [S73 E2]."
    assert _post(text) == text


# --- X3: the regression guard ------------------------------------------------------------------


def _stored_after_regen() -> dict[str, str]:
    return _whole(**{r17.PLAN_KEY: _post(REGEN_PLAN)})


def test_x3_referral_is_not_lost_while_the_referral_line_stands() -> None:
    gaps = regression_gaps(
        _plan_with_case_note(), {r17.PLAN_KEY: V1_PLAN}, _stored_after_regen(), [r17.PLAN_KEY]
    )
    assert not [g for g in gaps if "referral" in g.detail.lower()], gaps


def test_x3_the_reworded_change_is_not_lost() -> None:
    gaps = regression_gaps(
        _plan_with_case_note(), {r17.PLAN_KEY: V1_PLAN}, _stored_after_regen(), [r17.PLAN_KEY]
    )
    assert not [g for g in gaps if "increased" in g.detail], gaps


def test_x3_the_dropped_diet_advice_is_written_back() -> None:
    plan = _plan_with_case_note()
    stored = _stored_after_regen()
    restored = restore_lost_statements(plan, {r17.PLAN_KEY: V1_PLAN}, stored, [r17.PLAN_KEY])
    text = restored.get(r17.PLAN_KEY, "")
    assert "cut down on sweets and rice and walk 30 minutes daily on flat ground" in text, restored
    stored.update(restored)
    assert not regression_gaps(plan, {r17.PLAN_KEY: V1_PLAN}, stored, [r17.PLAN_KEY])


# --- X6: "ruled out" with only pending tests behind it ------------------------------------------

#: ``note-R17CA-v1.md`` — Diagnosis.
E1_DIAGNOSIS = (
    "Earlier record (2026-06-20): Type 2 diabetes. Tightness on exertion could be angina or "
    "something less serious; heart attack ruled out at this time pending tests [S35 E1, S38 E1, "
    "S5 E1]."
)
DIAGNOSIS = _key("Diagnosis")


def _e1_post(text: str) -> str:
    plan = r17.plan_e1()
    sections = dict.fromkeys(r17.E1_KEYS, "Not discussed")
    sections[DIAGNOSIS] = text
    return postprocess_note(plan, sections, [DIAGNOSIS]).sections[DIAGNOSIS]


def test_x6_a_heart_attack_the_doctor_only_doubts_is_not_ruled_out() -> None:
    out = _e1_post(E1_DIAGNOSIS)
    assert "ruled out" not in out, out
    assert "heart attack not suspected at this time; tests ordered" in out, out
    assert "could be angina" in out, out


def test_x6_without_pending_the_doubt_line_still_does_not_rule_it_out() -> None:
    out = _e1_post("Heart attack ruled out [S38 E1].")
    assert "ruled out" not in out, out
    assert "not suspected at this time; tests ordered" in out, out


def test_x6_a_result_that_rules_it_out_keeps_the_claim() -> None:
    plan = r17.plan()
    findings = "Heart attack ruled out: ECG normal with no signs of a heart attack [S51 E2]."
    sections = dict.fromkeys(r17.KEYS, "Not discussed")
    sections[r17.FINDINGS] = findings
    out = postprocess_note(plan, sections, [r17.FINDINGS]).sections[r17.FINDINGS]
    assert "ruled out" in out, out
