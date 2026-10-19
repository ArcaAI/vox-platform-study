"""The final note's deterministic post-pass, TASK-1079 lane N1 (e2e round 8).

The note STRUCTURE (the document template's sections, headings and order) is owner-frozen and is
never changed here: every rule below rewrites, moves or cites text between the sections the template
already has. Drafts are fixtures; no model is called.

1. A model's own note ("(Note: The draft stated 100/80 …)") is not note text.
2. Meta sentences ("Vitals stated in this consultation: …", "Current vitals are not specified for
   this consultation") are not note text; the readings stay.
3. A greeting with bare citation labels ("Good Morning S11 E1, S23 E1") is not content.
4. LaTeX ("$0.81 \\text{ mg/dL}$") is written as plain text.
5. The presenting complaint is not repeated verbatim in the history of illness.
6. Plan and follow-up do not carry the same text.
7. "Earlier record (2025-07-08):" is written once per block, not on every sentence.
8. Every clinic label is "Earlier record (<date>)": undated ones are dated, the old "From the clinic
   record" wording and clinic vitals carry it.
9. The current examination holds only this consultation's findings.
10. One spelling of "Not discussed".
11. A small, conservative medical-misspelling map corrects clinic typos ("ocassional").
12. (report item) an earlier record naming "review with reports" never stands in for today's "come
    back with the results".
"""

from __future__ import annotations

from harness.services.note_plan.coverage import check_coverage
from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import (
    ENC1_NOTE,
    ENC1_PLAN,
    EXAM1,
    _key,
    _plan,
)

CLINIC = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2025-07-17 · BREAST AND ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET\n"
    "To perform TG, ATG review with reports\n\n"
    "2025-07-08 · BREAST AND ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET\n"
    "Procedure : Total Thyroidectomy\n"
    "Histologic tumor type : Papillary thyroid carcinoma, Classic subtype\n"
    "Ocassional ethanol consumption\n\n"
    "2025-06-20 · ANAESTHESIA · Dr. Y · PATIENT CASE SHEET\n"
    "Pulse rate (PR) 84 B/M, Blood Pressure (BP) 100/80 MMHG, SpO2 97 %\n"
    "Pupils\n\nBERL\n\nCreatinine 0.81 mg/dL",
}
VISIT = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit, 2026-10-19 09:10 UTC) — the CURRENT visit",
    "content": "[S2 E1 Patient 00:02] I have chest tightness for two days when I climb the stairs\n"
    "[S6 E1 Patient 00:08] It comes on when I walk and settles when I rest\n"
    "[S8 E1 Doctor 00:21] Your blood pressure today is 150/95\n"
    "[S9 E1 Doctor 00:25] Chest is clear on auscultation, S1 S2 heard, no murmur\n"
    "[S10 E1 Doctor 00:31] We will do an ECG and troponin, come back with the results\n"
    "[S11 E1 Doctor 00:35] Good morning\n"
    "[S12 E1 Doctor 00:40] Review in four weeks\n"
    "[S13 E1 Doctor 00:44] Reduce salt in your diet and walk daily\n"
    "[S14 E1 Doctor 00:50] Continue amlodipine 5 mg daily\n"
    "[S23 E1 Doctor 01:30] Good morning",
}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]",
}
TITLES = [
    "Presenting Complaints",
    "History of Illness",
    "Past Medical & Surgical History",
    "Physical Examination",
    "Investigations",
    "Plan of Care",
    "Follow-Up",
    "Patient Education & Consent",
]
PLAN = _plan([CLINIC, VISIT, TODAY], TITLES)


def _post(sections: dict[str, str], plan=PLAN) -> dict[str, str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


def _one(title: str, text: str, plan=PLAN) -> str:  # type: ignore[no-untyped-def]
    return _post({title: text}, plan)[title]


# --- 1. leftover model notes ---------------------------------------------------------------------


def test_a_parenthesised_model_note_is_taken_out() -> None:
    out = _one(
        "Physical Examination",
        "BP 150/95 mmHg [S8 E1] (Note: The draft stated 100/80 (clinic), which was corrected).",
    )
    assert out == "BP 150/95 mmHg [S8 E1]."


def test_a_standalone_model_note_about_the_draft_is_taken_out() -> None:
    out = _one(
        "Physical Examination",
        "BP 150/95 mmHg [S8 E1]. Note: The draft stated 100/80 mmHg; corrected to the transcript.",
    )
    assert out == "BP 150/95 mmHg [S8 E1]."


# --- 2. meta sentences ---------------------------------------------------------------------------


def test_the_vitals_row_lead_is_not_written_and_its_readings_stay() -> None:
    out = _one(
        "Physical Examination", "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]."
    )
    assert out == "BP 150/95 mmHg [S8 E1]."


def test_a_vitals_not_specified_sentence_is_taken_out() -> None:
    out = _one(
        "Physical Examination",
        "Current vitals are not specified for this consultation. Chest clear on auscultation "
        "[S9 E1].",
    )
    assert out == "Chest clear on auscultation [S9 E1]."
    assert (
        _one("Physical Examination", "Current vitals are not specified for this consultation.")
        == "Not discussed"
    )


def test_restored_readings_are_written_without_the_vitals_row_lead() -> None:
    sections = {"physical_examination": "Not discussed", "plan_of_care": "Review [S12 E1]."}
    out, _ = restore_missing_facts(PLAN, sections, list(sections))
    assert out["physical_examination"] == "BP 150/95 mmHg [S8 E1]."


# --- 3. greetings and bare citations -------------------------------------------------------------


def test_a_greeting_with_bare_citations_is_not_content() -> None:
    out = _one(
        "Patient Education & Consent",
        "Advised to reduce salt and walk daily [S13 E1]. Good Morning S11 E1, S23 E1",
    )
    assert out == "Advised to reduce salt and walk daily [S13 E1]."


def test_bare_encounter_labels_after_content_are_written_as_a_citation() -> None:
    out = _one("Patient Education & Consent", "Advised to reduce salt and walk daily S13 E1.")
    assert out == "Advised to reduce salt and walk daily [S13 E1]."


def test_a_heart_sound_is_not_a_citation() -> None:
    out = _one("Physical Examination", "S1 S2 heard, no murmur [S9 E1].")
    assert out == "S1 S2 heard, no murmur [S9 E1]."


# --- 4. LaTeX ------------------------------------------------------------------------------------


def test_latex_text_units_are_written_as_plain_text() -> None:
    for draft in (
        "Earlier record (2025-06-20): Creatinine $0.81 \\text{ mg/dL}$.",
        "Earlier record (2025-06-20): Creatinine $0.81 \text{ mg/dL}$.",  # \t read as a tab
        "Earlier record (2025-06-20): Creatinine $0.81 ext{ mg/dL}$.",
    ):
        assert _one("Investigations", draft) == (
            "Earlier record (2025-06-20): Creatinine 0.81 mg/dL."
        ), draft


def test_a_currency_amount_is_left_alone() -> None:
    text = "Advised to reduce salt and walk daily [S13 E1]. Fee $5 and $10 explained."
    assert _one("Patient Education & Consent", text) == text


# --- 5. complaint repeated in the history of illness --------------------------------------------


def test_the_history_of_illness_does_not_repeat_the_complaint_verbatim() -> None:
    out = _post(
        {
            "Presenting Complaints": "Chest tightness for two days when climbing stairs [S2 E1].",
            "History of Illness": "Chest tightness for two days when climbing stairs [S2 E1]. "
            "It comes on when walking and settles with rest [S6 E1].",
        }
    )
    assert (
        out["Presenting Complaints"] == "Chest tightness for two days when climbing stairs [S2 E1]."
    )
    assert out["History of Illness"] == "It comes on when walking and settles with rest [S6 E1]."


def test_a_history_of_illness_with_only_the_complaint_drops_the_copy() -> None:
    # TASK-1079 owner decision 8 (round 9) — the copy goes; the illness is "Not discussed".
    complaint = "Chest tightness for two days when climbing stairs [S2 E1]."
    out = _post({"Presenting Complaints": complaint, "History of Illness": complaint})
    assert out["History of Illness"] == "Not discussed"


# --- 6. plan and follow-up ------------------------------------------------------------------------


def test_plan_and_follow_up_do_not_carry_the_same_text() -> None:
    both = "Continue amlodipine 5 mg daily [S14 E1]. Review in four weeks [S12 E1]."
    out = _post({"Plan of Care": both, "Follow-Up": both})
    assert out["Plan of Care"] == "Continue amlodipine 5 mg daily [S14 E1]."
    assert out["Follow-Up"] == "Review in four weeks [S12 E1]."


def test_a_sentence_only_one_section_states_stays_there() -> None:
    out = _post(
        {
            "Plan of Care": "Continue amlodipine 5 mg daily [S14 E1].",
            "Follow-Up": "Review in four weeks [S12 E1].",
        }
    )
    assert out == {
        "Plan of Care": "Continue amlodipine 5 mg daily [S14 E1].",
        "Follow-Up": "Review in four weeks [S12 E1].",
    }


# --- 7. one label per block ----------------------------------------------------------------------


def test_the_earlier_record_label_is_written_once_per_block() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2025-07-08): Total thyroidectomy. Earlier record (2025-07-08): Papillary "
        "thyroid carcinoma, classic subtype. Earlier record (2025-07-08): Occasional ethanol "
        "consumption. Earlier record (2025-06-20): Pupils BERL.",
    )
    assert out == (
        "Earlier record (2025-07-08): Total thyroidectomy; Papillary thyroid carcinoma, classic "
        "subtype; Occasional ethanol consumption. Earlier record (2025-06-20): Pupils BERL."
    )


def test_a_labelled_list_is_one_block() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "- Earlier record (2025-07-08): Total thyroidectomy.\n"
        "- Earlier record (2025-07-08): Papillary thyroid carcinoma, classic subtype.\n"
        "- Earlier record (2025-06-20): Pupils BERL.",
    )
    assert out == (
        "- Earlier record (2025-07-08): Total thyroidectomy; Papillary thyroid carcinoma, classic "
        "subtype.\n- Earlier record (2025-06-20): Pupils BERL."
    )


# --- 8. clinic labels ----------------------------------------------------------------------------


def test_an_undated_earlier_record_carries_its_date() -> None:
    out = _one("Past Medical & Surgical History", "Earlier record: Thyroid surgery done.")
    assert out == "Earlier record (2025-07-08): Thyroid surgery done."


def test_the_old_clinic_record_wording_is_the_earlier_record_label() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "From the clinic record (2025-07-08): Total thyroidectomy. Clinic record (2025-06-20): "
        "Pupils BERL.",
    )
    assert out == (
        "Earlier record (2025-07-08): Total thyroidectomy. Earlier record (2025-06-20): Pupils "
        "BERL."
    )


def test_clinic_vitals_are_labelled_as_the_dated_earlier_record() -> None:
    assert _one(
        "Investigations", "Clinic vitals: pulse rate 84 bpm, BP 100/80 mmHg, SpO2 97%."
    ) == ("Earlier record (2025-06-20): Pulse rate 84 bpm, BP 100/80 mmHg, SpO2 97%.")
    assert _one("Investigations", "BP 100/80 mmHg, SpO2 97%.") == (
        "Earlier record (2025-06-20): BP 100/80 mmHg, SpO2 97%."
    )


def test_a_todays_reading_is_not_a_clinic_vital() -> None:
    text = "BP 150/95 mmHg [S8 E1]."
    assert _one("Investigations", text) == text


# --- 9. the current examination holds only this consultation -------------------------------------


def test_a_clinic_item_under_the_examination_moves_to_past_history() -> None:
    out = _post(
        {
            "Past Medical & Surgical History": "Earlier record (2025-07-08): Total thyroidectomy.",
            "Physical Examination": "BP 150/95 mmHg [S8 E1]. Earlier record (2025-06-20): Pupils "
            "BERL.",
        }
    )
    assert out["Physical Examination"] == "BP 150/95 mmHg [S8 E1]."
    assert out["Past Medical & Surgical History"] == (
        "Earlier record (2025-07-08): Total thyroidectomy.\nEarlier record (2025-06-20): Pupils "
        "BERL."
    )


def test_uncited_clinic_vitals_under_the_examination_move_out() -> None:
    out = _post(
        {
            "Past Medical & Surgical History": "Earlier record (2025-07-08): Total thyroidectomy.",
            "Physical Examination": "BP 150/95 mmHg [S8 E1]. Pulse rate 84 b/m, BP 100/80 mmHg.",
        }
    )
    assert out["Physical Examination"] == "BP 150/95 mmHg [S8 E1]."
    assert out["Past Medical & Surgical History"].endswith(
        "Earlier record (2025-06-20): Pulse rate 84 b/m, BP 100/80 mmHg."
    )


def test_an_examination_of_only_clinic_items_is_not_discussed() -> None:
    out = _post(
        {
            "Past Medical & Surgical History": "Earlier record (2025-07-08): Total thyroidectomy.",
            "Physical Examination": "Earlier record (2025-06-20): Pupils BERL.",
        }
    )
    assert out["Physical Examination"] == "Not discussed"


# --- 10. one spelling of "Not discussed" ---------------------------------------------------------


def test_not_discussed_is_written_one_way() -> None:
    assert _one("Investigations", "not discussed") == "Not discussed"
    assert _one("Investigations", "NOT DISCUSSED.") == "Not discussed"
    assert _one(
        "Patient Education & Consent", "Smoking: not discussed. Alcohol: Not Discussed."
    ) == ("Smoking: Not discussed. Alcohol: Not discussed.")


# --- 11. clinic typos ----------------------------------------------------------------------------


def test_a_known_misspelling_is_corrected_and_its_case_kept() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2025-07-08): Ocassional ethanol consumption, ocassional chest pain.",
    )
    assert out == (
        "Earlier record (2025-07-08): Occasional ethanol consumption, occasional chest pain."
    )


# --- 12. "come back with the results" is not masked by an earlier record ------------------------


def test_an_earlier_review_with_reports_does_not_stand_in_for_todays_return() -> None:
    sections = {
        "plan_of_care": "Earlier record (2025-07-17): To perform TG, ATG review with reports.",
        "follow_up": "Review in four weeks [S12 E1].",
    }
    out, _ = restore_missing_facts(PLAN, sections, list(sections))
    assert "come back with the results [S10 E1]" in out["plan_of_care"]


# --- 7 (coverage) — a block's later sentences are that earlier record's -------------------------


def test_coverage_reads_a_blocks_unlabelled_sentence_as_the_earlier_record() -> None:
    exam = "BP 152/94 mmHg [S17 E1]. Earlier record (2025-06-20): HR 74 bpm [R1]. RR 18 /min [R1]."
    result = check_coverage(ENC1_PLAN, {**ENC1_NOTE, EXAM1: exam}, {})
    assert [g.detail for g in result.gaps if "as current" in g.detail] == []
    # A sentence citing the transcript ends the block: what follows is this visit's again.
    exam = "Earlier record (2025-06-20): HR 74 bpm [R1]. BP 152/94 mmHg [S17 E1]. RR 18 /min [R1]."
    result = check_coverage(ENC1_PLAN, {**ENC1_NOTE, EXAM1: exam}, {})
    assert any("RR 18 as current" in g.detail for g in result.gaps)
