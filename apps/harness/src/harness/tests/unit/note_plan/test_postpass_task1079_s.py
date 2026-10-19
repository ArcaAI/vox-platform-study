"""The final note's deterministic post-pass, TASK-1079 lane S (owner-approved step-2 decisions).

The note STRUCTURE (the document template's sections, headings and order) is owner-frozen and is
never changed here. Drafts are fixtures; no model is called.

* Decision 10 — "come back with the ECG/troponin results", said in an earlier encounter, is not
  restored into the plan when a LATER encounter of the visit already states a result for those
  tests: the instruction was carried out, and restoring it re-opens a closed loop. A return for a
  test no later encounter resulted is still restored.
* Decision 12 — an earlier record under the consent / education section moves to a past or
  treatment-history section, never to the Family, Social or Personal History (the bare "history"
  fallback used to pick whichever "… History" heading came first).
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

TITLES = [
    "Presenting Complaints",
    "Investigations",
    "Plan of Care",
    "Follow-Up",
]


def _visit(first: str, second: str) -> list[dict[str, str]]:
    return [
        {
            "key": "encounter_1",
            "role": "encounter_transcript",
            "label": "Encounter 1 transcript (new-visit, 2026-10-19 09:10 UTC)",
            "content": "[S2 E1 Patient 00:02] I have chest tightness for two days\n"
            f"[S10 E1 Doctor 00:31] {first}\n"
            "[S12 E1 Doctor 00:40] Review in four weeks",
        },
        {
            "key": "encounter_2",
            "role": "encounter_transcript",
            "label": "Encounter 2 transcript (re-visit, 2026-10-19 13:30 UTC) — the CURRENT visit",
            "content": f"[S4 E2 Doctor 00:05] {second}\n"
            "[S6 E2 Doctor 00:20] Continue the same medicines",
        },
    ]


SECTIONS = {
    "plan_of_care": "Continue the same medicines [S6 E2].",
    "follow_up": "Review in four weeks [S12 E1].",
}


def _restore(first: str, second: str) -> dict[str, str]:
    plan = _plan(_visit(first, second), TITLES)
    out, _ = restore_missing_facts(plan, dict(SECTIONS), list(SECTIONS))
    return out


# --- decision 10 -------------------------------------------------------------------------------


def test_an_earlier_return_for_tests_a_later_encounter_resulted_is_not_restored() -> None:
    out = _restore(
        "We will do an ECG and troponin, come back with the ECG and troponin results",
        "Your ECG and troponin are normal",
    )
    assert "come back" not in out["plan_of_care"].lower()


def test_an_earlier_generic_return_with_the_results_is_not_restored_once_a_later_one_states_them() -> (
    None
):
    out = _restore(
        "We will do an ECG and troponin, come back with the results",
        "Your ECG and troponin are normal",
    )
    assert "come back" not in out["plan_of_care"].lower()


def test_an_earlier_return_with_the_reports_is_not_restored_once_a_later_one_states_a_result() -> (
    None
):
    out = _restore("Come back with the reports", "Your ECG is normal")
    assert "come back" not in out["plan_of_care"].lower()


def test_a_return_for_a_test_no_later_encounter_resulted_is_still_restored() -> None:
    out = _restore(
        "Come back with the ECG and troponin",
        "Your ECG is normal",
    )
    assert "Come back with the ECG and troponin [S10 E1]" in out["plan_of_care"]


def test_a_return_with_no_later_result_is_still_restored() -> None:
    out = _restore(
        "We will do an ECG and troponin, come back with the results",
        "How is the chest tightness today",
    )
    assert "come back with the results [S10 E1]" in out["plan_of_care"]


# --- decision 12 -------------------------------------------------------------------------------


def _post(titles: list[str], sections: dict[str, str]) -> dict[str, str]:
    plan = _plan(_visit("Review in four weeks", "Continue the same medicines"), titles)
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


RECORD = "Earlier record (2025-07-08): Total thyroidectomy."


def test_an_earlier_record_under_consent_never_moves_to_the_family_history() -> None:
    out = _post(
        ["Family History", "Plan of Care", "Patient Education & Consent"],
        {
            "Family History": "Father had diabetes [S2 E1].",
            "Plan of Care": "Continue the same medicines [S6 E2].",
            "Patient Education & Consent": f"Reduce salt [S6 E2]. {RECORD}",
        },
    )
    assert "thyroidectomy" not in out["Family History"].lower()


def test_an_earlier_record_under_consent_never_moves_to_social_or_personal_history() -> None:
    out = _post(
        ["Social History", "Personal History", "Patient Education & Consent"],
        {
            "Social History": "Non-smoker [S2 E1].",
            "Personal History": "Lives with family [S2 E1].",
            "Patient Education & Consent": f"Reduce salt [S6 E2]. {RECORD}",
        },
    )
    assert "thyroidectomy" not in out["Social History"].lower()
    assert "thyroidectomy" not in out["Personal History"].lower()


def test_an_earlier_record_under_consent_still_moves_to_a_medical_history() -> None:
    out = _post(
        ["Family History", "Medical History", "Patient Education & Consent"],
        {
            "Family History": "Father had diabetes [S2 E1].",
            "Medical History": "Hypertension [S2 E1].",
            "Patient Education & Consent": f"Reduce salt [S6 E2]. {RECORD}",
        },
    )
    assert "thyroidectomy" not in out["Family History"].lower()
    assert "Total thyroidectomy" in out["Medical History"]
    assert "thyroidectomy" not in out["Patient Education & Consent"].lower()
