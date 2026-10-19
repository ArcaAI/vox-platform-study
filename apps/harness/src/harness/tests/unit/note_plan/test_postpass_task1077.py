"""The final note's deterministic post-pass, TASK-1077 (e2e r6, ArcaAI BREN).

The note STRUCTURE (the document template's sections, headings and order) is owner-approved and is
never changed here: every rule below rewrites, moves or cites text between the sections the template
already has.

* Item 1 — internal block tags ("[PRE_VISITS]") and LaTeX / HTML units ("$\\mu$IU/mL",
  "&micro;IU/mL") reached the stored note.
* Item 2 — a composed directive line was copied into the note ("— whether each was done, and its
  result or adherence as Encounter 2 states it.").
* Item 3 — enc 2 wrote "(Encounter 2)" / "(Encounter 1)" in place of citations, and an earlier
  encounter's reading as "in this consultation".
* Item 4 — "increased to 1000 mg" without the dose it was increased from.
* Item 5 — "Metformin increased to 1.5" from the last transcript line (cut off at Stop), and the
  follow-up interval missing from the plan.
* Item 6 — allergy / anaesthesia clinic items under Patient Education & Consent; ECG / troponin
  under the examination.
* Item 7 — a diagnosis copied from the transcript, and short or undated clinic items.
"""

from __future__ import annotations

from harness.services.note_plan.models import CoverageNumber, CriticalFact
from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan
from harness.tests.unit.note_plan.test_postpass_task1076 import (
    ENCOUNTER_1,
    ENCOUNTER_2,
    PLAN,
    PRE_SUMMARY,
    PREVIOUS,
    TODAY,
)

PREVIOUS_PLAN = {
    "key": "previous_plan",
    "role": "encounter_ledger",
    "label": "Previous plan (Encounter 1, 2026-10-18 11:29 UTC) — what the current visit reviews",
    "content": "E1-F2 order: I am sending you for an ECG and a troponin blood test now. [S9]\n"
    "Under Review of Previous Plan & Adherence, review exactly these items of Encounter 1 — whether "
    "each was done, and its result or adherence as Encounter 2 states it — and nothing else.\n"
    "Encounter 2's own new orders, dose changes and plan are the current plan, never the previous "
    "plan.",
}
CLINIC = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2025-07-17 · BREAST AND ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET\n"
    "17/07/2025 - Thyroglobulin Antibodies (Anti Tg)\nThyroglobulin Antibodies (Anti Tg), Serum\n"
    "488.2 IU/mL\n\n"
    "2025-07-08 · BREAST AND ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET\n"
    "Procedure : Total Thyroidectomy\n"
    "Histologic tumor type and subtype : Papillary thyroid carcinoma, Classic subtype\n\n"
    "2025-06-20 · ANAESTHESIA · Dr. Y · PATIENT CASE SHEET\nCARDIOVASCULAR\n"
    "Angina/Coronary Artery Disease,Hypertension,DLP\nPupils\n\nBERL\n\nSpine\n\nwnl\n\n"
    "Allergies\n\nALLERGIC TO ALLOPURINOL? /.....SWELLING OF LIPS , SKIN PEELING\n\n"
    "Fitness\n\nAccepted for Anesthesia\n\nTSH (Thyroid Stimulating Hormone), Serum\n"
    "2.85 &micro;IU/mL",
}
SUMMARY = {
    **PRE_SUMMARY,
    "content": PRE_SUMMARY["content"] + "\n- Confirmed Diagnoses:\n    - Hypertension.",
}
TITLES = [
    "Interval Since Last Visit",
    "Review of Previous Plan & Adherence",
    "Presenting Complaints & Updates",
    "Clinical Examination Updates",
    "Investigations Compared",
    "Treatment History & Response",
    "New Findings & Complications",
    "Plan of Care – Current",
    "Follow-Up & Monitoring Strategy",
    "Patient Education & Consent",
    "Past Medical & Surgical History",
    "Diagnosis",
]
PLAN_R6 = _plan([SUMMARY, PREVIOUS, CLINIC, ENCOUNTER_1, ENCOUNTER_2, PREVIOUS_PLAN, TODAY], TITLES)


def _post(sections: dict[str, str], plan=PLAN_R6) -> dict[str, str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    return postprocess_note(plan, keyed, list(keyed)).sections


def _one(title: str, text: str, plan=PLAN_R6) -> str:  # type: ignore[no-untyped-def]
    return _post({title: text}, plan)[_key(title)]


# --- item 1 -----------------------------------------------------------------------------------


def test_an_internal_block_tag_is_taken_out_and_a_redaction_placeholder_kept() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "History of angioplasty ten years back [PRE_VISITS]. Seen by [NAME] [PRE_SUMMARY].",
    )
    assert out == "History of angioplasty ten years back. Seen by [NAME]."


def test_latex_and_html_units_are_written_as_plain_text() -> None:
    out = _one(
        "Investigations Compared",
        "Earlier record (2025-06-20): TSH 2.85 $\\mu$IU/mL, FT4 0.64 ng/dL. Earlier record "
        "(2025-06-20): TSH 2.85 &micro;IU/mL $\\geq$ 0.38.",
    )
    # TASK-1079 item 7 — the record's label is written once per block.
    assert out == (
        "Earlier record (2025-06-20): TSH 2.85 µIU/mL, FT4 0.64 ng/dL. TSH 2.85 µIU/mL ≥ 0.38."
    )


# --- item 2 -----------------------------------------------------------------------------------


def test_a_composed_directive_copied_into_the_note_is_taken_out() -> None:
    out = _one(
        "Review of Previous Plan & Adherence",
        "Review of previous plan (Encounter 1, 2026-10-18 11:29 UTC) — whether each was done, and "
        "its result or adherence as Encounter 2 states it. ECG and troponin were ordered in "
        "Encounter 1 [S9 E1]; the ECG is normal and the troponin is 12 [S57 E2].",
    )
    assert out == (
        "ECG and troponin were ordered in Encounter 1 [S9 E1]; the ECG is normal and the troponin "
        "is 12 [S57 E2]."
    )


def test_a_note_sentence_sharing_a_few_words_with_a_directive_is_kept() -> None:
    text = "ECG and troponin blood test were done; both are normal [S57 E2]."
    assert _one("Review of Previous Plan & Adherence", text) == text


def test_a_reading_the_today_block_states_is_data_never_an_echo() -> None:
    today = {
        **TODAY,
        "content": "Vitals stated in Encounter 1 (2026-10-18 11:29 UTC), earlier in this "
        "consultation — not the current visit's: BP 150/95 mmHg [S8 E1]",
    }
    plan = _plan([ENCOUNTER_1, ENCOUNTER_2, today], ["Clinical Examination Updates"])
    text = "Encounter 1 (2026-10-18 11:29 UTC): BP 150/95 mmHg [S8 E1]."
    assert _one("Clinical Examination Updates", text, plan) == text


# --- item 3 -----------------------------------------------------------------------------------


def test_an_encounter_name_written_in_place_of_a_citation_becomes_the_citation() -> None:
    out = _post(
        {
            "Clinical Examination Updates": "ECG is normal and troponin is 12, which is normal "
            "(Encounter 2).",
            "Treatment History & Response": "Metformin five hundred milligrams twice daily for "
            "diabetes (Encounter 1).",
        }
    )
    assert out[_key("Clinical Examination Updates")] == (
        "ECG is normal and troponin is 12, which is normal [S57 E2]."
    )
    assert out[_key("Treatment History & Response")] == (
        "Encounter 1 (2026-10-18 11:29 UTC): Metformin five hundred milligrams twice daily for "
        "diabetes [S7 E1]."
    )


def test_an_uncited_earlier_encounter_reading_is_named_as_that_encounters() -> None:
    out = _one(
        "New Findings & Complications",
        "Blood pressure reading in this consultation is 150/95 mmHg. Chest tightness is better "
        "[S2 E1].",
    )
    assert out.startswith(
        "Encounter 1 (2026-10-18 11:29 UTC): Blood pressure reading is 150/95 mmHg [S8 E1]."
    )


def test_an_uncited_reading_restating_one_the_section_cites_is_written_once() -> None:
    out = _one(
        "New Findings & Complications",
        "Blood pressure today is 150/95, which is high (Encounter 1). Blood pressure reading in "
        "this consultation is 150/95 mmHg.",
    )
    assert out == (
        "Encounter 1 (2026-10-18 11:29 UTC): Blood pressure today is 150/95, which is high [S8 E1]."
    )


# --- item 4 -----------------------------------------------------------------------------------


def test_an_increase_without_its_earlier_dose_says_what_it_was_increased_from() -> None:
    out = _one(
        "Plan of Care – Current",
        "Metformin increased to one thousand milligrams twice daily [S60 E2].",
    )
    assert out == (
        "Metformin increased from 500 mg to one thousand milligrams twice daily [S60 E2, S7 E1]."
    )


def test_an_increase_that_states_its_earlier_dose_is_left_alone() -> None:
    text = "Metformin increased from 500 mg to 1000 mg twice daily [S60 E2, S7 E1]."
    assert _one("Plan of Care – Current", text) == text


# --- item 5 -----------------------------------------------------------------------------------

CUT_OFF = {
    **ENCOUNTER_2,
    "content": ENCOUNTER_2["content"]
    + "\n[S90 E2 Doctor 04:00] Your sugars are high, so I am increasing Metformin to 1.5",
}
METFORMIN_FACTS = [
    CriticalFact(
        fact_id="E2-F3",
        encounter_seq=2,
        key="dose_change:metformin",
        kind="dose_change",
        anchors=["metformin"],
        numbers=[CoverageNumber(value="1000", unit="mg")],
        citations=["S60", "S88"],
    ),
    CriticalFact(
        fact_id="E2-F9",
        encounter_seq=2,
        key="dose_change:metformin",
        kind="dose_change",
        anchors=["metformin"],
        numbers=[CoverageNumber(value="1.5")],
        citations=["S90"],
    ),
]


def _cut_plan():  # type: ignore[no-untyped-def]
    today = {
        **TODAY,
        "content": TODAY["content"] + "\nE2-F9 dose_change: metformin increased to 1.5. [S90]",
    }
    plan = _plan([PREVIOUS, ENCOUNTER_1, CUT_OFF, today], TITLES)
    return plan.model_copy(
        update={"coverage": plan.coverage.model_copy(update={"critical_facts": METFORMIN_FACTS})}
    )


def test_a_dose_read_off_the_cut_off_last_line_is_taken_out_and_flagged() -> None:
    plan = _cut_plan()
    key = _key("Plan of Care – Current")
    result = postprocess_note(
        plan, {key: "Amlodipine 5mg started [S61 E2]. Metformin increased to 1.5 [S90 E2]."}, [key]
    )
    assert result.sections[key] == "Amlodipine 5mg started [S61 E2]."
    assert any("cut off" in gap.detail for gap in result.gaps)


def test_the_cut_off_fact_is_not_restored_and_the_complete_one_is() -> None:
    plan = _cut_plan()
    sections = {_key("Plan of Care – Current"): "Amlodipine 5mg started [S61 E2]."}
    out, restored = restore_missing_facts(plan, sections, list(sections))
    assert "E2-F9" not in restored and "E2-F3" in restored
    assert "1.5" not in out[_key("Plan of Care – Current")]


def test_a_follow_up_interval_the_transcript_states_is_restored_into_the_follow_up_section() -> (
    None
):
    sections = {
        _key("Plan of Care – Current"): "Amlodipine 5mg started [S61 E2].",
        _key("Follow-Up & Monitoring Strategy"): "Not discussed",
    }
    out, _ = restore_missing_facts(PLAN_R6, sections, list(sections))
    assert out[_key("Follow-Up & Monitoring Strategy")] == (
        "Review in four weeks and come earlier if the chest pain gets worse [S72 E2]."
    )


def test_a_follow_up_the_note_states_is_not_restored_again() -> None:
    sections = {_key("Plan of Care – Current"): "Review in 4 weeks [S72 E2]."}
    out, _ = restore_missing_facts(PLAN, sections, list(sections))
    assert out[_key("Plan of Care – Current")].count("weeks") == 1


# --- item 6 -----------------------------------------------------------------------------------


def test_allergy_and_clinic_items_under_consent_move_to_their_homes() -> None:
    out = _post(
        {
            "Treatment History & Response": "Metformin 1000 mg twice daily [S60 E2].",
            "Past Medical & Surgical History": "S/p total thyroidectomy.",
            "Patient Education & Consent": "Allergy: Allergic to penicillin, causing a rash. "
            "Earlier record (2025-06-20): Fitness: Accepted for Anesthesia.",
        }
    )
    assert out[_key("Patient Education & Consent")] == "Not discussed"
    assert out[_key("Treatment History & Response")].startswith(
        "Allergy: Allergic to penicillin, causing a rash."
    )
    assert out[_key("Past Medical & Surgical History")] == (
        "S/p total thyroidectomy.\nEarlier record (2025-06-20): Fitness: Accepted for Anesthesia."
    )


def test_a_result_under_the_examination_moves_to_investigations_once() -> None:
    out = _post(
        {
            "Clinical Examination Updates": "Tightness is a bit better today [S2 E1]. ECG is "
            "normal and troponin is 12, which is normal [S57 E2].",
            "Investigations Compared": "Not discussed",
        }
    )
    assert out[_key("Investigations Compared")] == (
        "ECG is normal and troponin is 12, which is normal [S57 E2]."
    )
    assert "ECG" not in out[_key("Clinical Examination Updates")]
    already = _post(
        {
            "Clinical Examination Updates": "ECG is normal and troponin is 12 [S57 E2].",
            "Investigations Compared": "ECG is normal and troponin is 12, which is normal "
            "[S57 E2].",
        }
    )
    assert already[_key("Clinical Examination Updates")] == "Not discussed"


def test_a_spoken_result_under_the_illness_moves_to_investigations_and_a_record_stays() -> None:
    plan = _plan([CLINIC, ENCOUNTER_2], ["History of Illness", "Investigations"])
    out = _post(
        {
            "History of Illness": "Earlier record (2025-07-08): Total Thyroidectomy. ECG is normal "
            "and the troponin is 12, which is normal [S57 E2].",
            "Investigations": "Earlier record (2025-07-17): Anti Tg 488.2 IU/mL.",
        },
        plan,
    )
    assert out[_key("History of Illness")] == "Earlier record (2025-07-08): Total Thyroidectomy."
    assert out[_key("Investigations")] == (
        "Earlier record (2025-07-17): Anti Tg 488.2 IU/mL.\nECG is normal and the troponin is 12, "
        "which is normal [S57 E2]."
    )


# --- item 7 -----------------------------------------------------------------------------------


def test_a_diagnosis_copied_from_the_transcript_is_written_as_the_finding() -> None:
    out = _one(
        "Diagnosis", "Blood pressure today is one-fifty over ninety-five which is high [S8 E1]."
    )
    assert out == "High blood pressure (BP 150/95 mmHg) [S8 E1]."


def test_short_clinic_items_and_undated_earlier_records_are_labelled_and_dated() -> None:
    out = _one(
        "Clinical Examination Updates",
        "- Pupils BERL\n- Spine wnl\n- BP 150/95 mmHg [S8 E1]",
    )
    # TASK-1079 item 7 — one label per block: the two clinic items are one line.
    assert out == (
        "- Earlier record (2025-06-20): Pupils BERL; Spine wnl\n"
        "- Encounter 1 (2026-10-18 11:29 UTC): BP 150/95 mmHg [S8 E1]"
    )
    out = _one(
        "Investigations Compared",
        "Earlier record: Thyroglobulin Antibodies (Anti Tg), Serum: 488.2 IU/mL.",
    )
    assert out == (
        "Earlier record (2025-07-17): Thyroglobulin Antibodies (Anti Tg), Serum: 488.2 IU/mL."
    )
    out = _one("Diagnosis", "- Hypertension\n- Papillary thyroid carcinoma (from 2025-07-08 note).")
    # TASK-1079 item 8 — an undated record carries the date of the one sheet that states it.
    assert out == (
        "- Earlier record (2025-06-20): Hypertension\n"
        "- Earlier record (2025-07-08): Papillary thyroid carcinoma."
    )
