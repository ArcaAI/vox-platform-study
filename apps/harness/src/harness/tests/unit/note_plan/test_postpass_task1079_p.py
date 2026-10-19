"""The final note's post-pass, TASK-1079 review-fix lane P. Drafts are fixtures; no model is called.

H3 — a clinical "Note: …" / "(Note: …)" is note text: only a remark about the draft, the
     transcript, the ledger or the model's instructions is taken out, and never a sentence that
     cites the transcript.
M4 — an undated "Earlier record:" is dated only on evidence: the only date the records carry is
     used when every record is dated and the sentence shares something with it.
L1 — a plan / assessment section, and a target or goal, is never relabelled as a clinic reading.
L2 — an earlier record moved out of the examination never lands under family / social history.
L3 — a record block is one sentence; an uncited sentence after a record on its line is this
     visit's, so today's fact is not restored twice.
L4 — "$5-$10" is money, not math; LaTeX cleaning keeps the spacing outside math; a rule that drops
     a sentence keeps the note's blank lines.
N1 — "come back with the ECG and troponin" from any encounter of the visit is the plan's return
     instruction, and a spoken result reaches the investigations though the plan names the test.
"""

from __future__ import annotations

from harness.services.note_plan.coverage import _split_earlier_record
from harness.services.note_plan.postpass import (
    _plain_latex,
    postprocess_note,
    restore_missing_facts,
)
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan
from harness.tests.unit.note_plan.test_postpass_task1079 import CLINIC, TITLES, TODAY, VISIT

VISIT_P = {
    **VISIT,
    "content": VISIT["content"]
    + "\n[S3 E1 Patient 01:40] Metformin 500 mg twice a day upsets my stomach"
    "\n[S4 E1 Patient 01:45] I had an inguinal hernia repair in 2019"
    "\n[S15 E1 Doctor 01:50] Your ECG is normal"
    "\n[S16 E1 Doctor 01:55] Dietary instructions given to you today"
    "\n[S17 E1 Doctor 02:00] Increase amlodipine to 10 mg daily",
}
PLAN = _plan([CLINIC, VISIT_P, TODAY], TITLES)


def _post(sections: dict[str, str], plan=PLAN) -> dict[str, str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


def _one(title: str, text: str, plan=PLAN) -> str:  # type: ignore[no-untyped-def]
    return _post({title: text}, plan)[title]


# --- H3 — a clinical note stays ------------------------------------------------------------------


def test_a_clinical_bracketed_note_stays() -> None:
    text = "Metformin 500 mg BD (Note: patient reports GI upset) [S3 E1]."
    assert _one("Plan of Care", text) == text


def test_a_clinical_note_naming_a_repair_stays() -> None:
    text = "Note: Inguinal hernia repair done in 2019 [S4 E1]."
    assert _one("Past Medical & Surgical History", text) == text


def test_a_clinical_note_saying_corrected_stays() -> None:
    text = "Note: Hypokalaemia corrected with oral KCl."
    assert _one("Plan of Care", text) == text


def test_a_clinical_note_naming_instructions_stays() -> None:
    text = "Note: Dietary instructions given [S16 E1]."
    assert _one("Patient Education & Consent", text) == text


def test_a_bracketed_remark_about_the_transcript_is_still_taken_out() -> None:
    out = _one(
        "Physical Examination",
        "BP 150/95 mmHg [S8 E1] (Note: per the transcript, not the clinic sheet).",
    )
    assert out == "BP 150/95 mmHg [S8 E1]."


def test_a_note_sentence_citing_the_transcript_is_never_dropped() -> None:
    text = "Note: BP 150/95 mmHg as stated in the transcript [S8 E1]."
    assert _one("Physical Examination", text) == text


# --- M4 — the only date is used on evidence only -------------------------------------------------

ONE_DATE = {
    **CLINIC,
    "content": "2025-07-08 · BREAST AND ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET\n"
    "Procedure : Total Thyroidectomy\n"
    "Histologic tumor type : Papillary thyroid carcinoma",
}
WITH_UNDATED = {
    **CLINIC,
    "content": "Known hypertensive on amlodipine\n\n"
    "2025-07-08 · BREAST AND ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET\n"
    "Procedure : Total Thyroidectomy\n"
    "Histologic tumor type : Papillary thyroid carcinoma",
}


def test_an_earlier_record_sharing_nothing_with_the_only_dated_entry_stays_undated() -> None:
    plan = _plan([ONE_DATE, VISIT_P, TODAY], TITLES)
    text = "Earlier record: Knee replacement in 2010."
    assert _one("Past Medical & Surgical History", text, plan) == text


def test_an_undated_entry_keeps_the_only_date_from_being_assumed() -> None:
    plan = _plan([WITH_UNDATED, VISIT_P, TODAY], TITLES)
    text = "Earlier record: Knee pain, joint swelling, thyroid nodule, back ache."
    assert _one("Past Medical & Surgical History", text, plan) == text


def test_the_only_date_still_dates_a_record_that_shares_with_it() -> None:
    plan = _plan([ONE_DATE, VISIT_P, TODAY], TITLES)
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record: Knee pain, joint swelling, thyroid nodule, back ache.",
        plan,
    )
    assert (
        out == "Earlier record (2025-07-08): Knee pain, joint swelling, thyroid nodule, back ache."
    )


# --- L1 — plan targets are not clinic readings ---------------------------------------------------


def test_a_plan_target_is_not_relabelled_as_an_earlier_record() -> None:
    text = "Target BP 100/80 mmHg."
    assert _one("Plan of Care", text) == text


def test_a_goal_reading_is_not_relabelled_in_any_section() -> None:
    text = "Goal BP 100/80 mmHg."
    assert _one("Investigations", text) == text


def test_readings_under_the_plan_are_not_relabelled() -> None:
    text = "Keep BP around 100/80 mmHg."
    assert _one("Plan of Care", text) == text


# --- L2 — family / social history is no home for an earlier record -------------------------------


def test_an_examination_record_does_not_move_to_family_or_social_history() -> None:
    plan = _plan(
        [CLINIC, VISIT_P, TODAY], ["Physical Examination", "Family History", "Social History"]
    )
    exam = "BP 150/95 mmHg [S8 E1]. Earlier record (2025-06-20): Pupils BERL."
    out = _post(
        {"Physical Examination": exam, "Family History": "Not discussed", "Social History": "Nil"},
        plan,
    )
    assert out["Physical Examination"] == exam
    assert out["Family History"] == "Not discussed"
    assert out["Social History"] == "Nil"


# --- L3 — a record block is one sentence; what follows on its line is this visit's ---------------


def test_a_record_block_is_written_as_one_sentence() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2025-07-08): Total thyroidectomy. Earlier record (2025-07-08): Papillary "
        "thyroid carcinoma, classic subtype.",
    )
    assert out == (
        "Earlier record (2025-07-08): Total thyroidectomy; Papillary thyroid carcinoma, classic "
        "subtype."
    )


TODAY_MED = {
    **TODAY,
    "content": TODAY["content"] + "\nE1-F1 dose_change: amlodipine to 10 mg daily [S17 E1]",
}


def test_todays_uncited_fact_after_a_record_on_its_line_is_not_restored_twice() -> None:
    plan = _plan([CLINIC, VISIT_P, TODAY_MED], TITLES)
    sections = {
        "plan_of_care": "Earlier record (2025-06-20): Pupils BERL. Amlodipine increased to 10 mg "
        "daily.",
        "follow_up": "Review in four weeks [S12 E1].",
    }
    out, _ = restore_missing_facts(plan, sections, list(sections))
    assert "\n".join(out.values()).lower().count("amlodipine") == 1


def test_coverage_reads_an_uncited_sentence_after_a_record_as_this_visit() -> None:
    earlier, current = _split_earlier_record(
        "Earlier record (2025-06-20): HR 74 bpm [R1]. Metformin 1 g BD."
    )
    assert earlier == "Earlier record (2025-06-20): HR 74 bpm [R1]."
    assert current == "Metformin 1 g BD."


def test_coverage_still_reads_a_record_cited_continuation_as_the_record() -> None:
    earlier, current = _split_earlier_record(
        "Earlier record (2025-06-20): HR 74 bpm [R1]. RR 18 /min [R1]."
    )
    assert current == ""
    assert "RR 18" in earlier


# --- L4 — money, spacing and blank lines ---------------------------------------------------------


def test_a_dollar_range_is_money_not_math() -> None:
    text = "Advised to reduce salt and walk daily [S13 E1]. Fee $5-$10 explained."
    assert _one("Patient Education & Consent", text) == text


def test_latex_cleaning_keeps_the_spacing_outside_math() -> None:
    assert _plain_latex("Creatinine  (renal):\t$0.81 \\text{ mg/dL}$") == (
        "Creatinine  (renal):\t0.81 mg/dL"
    )


def test_dropping_a_greeting_keeps_the_notes_blank_lines() -> None:
    out = _one(
        "Patient Education & Consent",
        "Advised to reduce salt and walk daily [S13 E1].\n\n"
        "Continue amlodipine 5 mg daily [S14 E1]. Good morning.",
    )
    assert out == (
        "Advised to reduce salt and walk daily [S13 E1].\n\nContinue amlodipine 5 mg daily [S14 E1]."
    )


def test_dropping_a_model_note_keeps_the_notes_blank_lines() -> None:
    out = _one(
        "Physical Examination",
        "BP 150/95 mmHg [S8 E1].\n\nChest clear on auscultation [S9 E1]. Note: The draft stated "
        "100/80 mmHg.",
    )
    assert out == "BP 150/95 mmHg [S8 E1].\n\nChest clear on auscultation [S9 E1]."


# --- N1 open item — return with the tests, any encounter; spoken result under investigations ----

RETURN_TEST = {
    **VISIT,
    "content": "[S2 E1 Patient 00:02] I have chest tightness for two days\n"
    "[S10 E1 Doctor 00:31] We will do an ECG and troponin, come back with the ECG and troponin\n"
    "[S14 E1 Doctor 00:50] Continue amlodipine 5 mg daily",
}
SECOND = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": "Encounter 2 transcript (follow-up, 2026-10-19 11:10 UTC, 120 minutes after "
    "Encounter 1) — the CURRENT visit",
    "content": "[S1 E2 Doctor 00:01] How is the chest pain now\n"
    "[S2 E2 Patient 00:05] It is a little better",
}


def test_come_back_with_the_named_tests_is_restored_into_the_plan() -> None:
    plan = _plan([CLINIC, RETURN_TEST, TODAY], TITLES)
    sections = {"plan_of_care": "Continue amlodipine 5 mg daily [S14 E1]."}
    out, _ = restore_missing_facts(plan, sections, list(sections))
    assert "come back with the ECG and troponin [S10 E1]" in out["plan_of_care"]


def test_a_return_instruction_from_an_earlier_encounter_of_the_visit_is_restored() -> None:
    plan = _plan([CLINIC, RETURN_TEST, SECOND, TODAY], TITLES)
    sections = {"plan_of_care": "Continue amlodipine 5 mg daily [S14 E1]."}
    out, _ = restore_missing_facts(plan, sections, list(sections))
    assert "come back with the ECG and troponin [S10 E1]" in out["plan_of_care"]


def test_a_stated_return_with_the_tests_is_not_restored_again() -> None:
    plan = _plan([CLINIC, RETURN_TEST, TODAY], TITLES)
    sections = {"plan_of_care": "Return with the ECG and troponin [S10 E1]."}
    out, _ = restore_missing_facts(plan, sections, list(sections))
    assert out == sections


def test_a_spoken_result_reaches_the_investigations_though_the_plan_names_the_test() -> None:
    sections = {
        "investigations": "Not discussed",
        "plan_of_care": "ECG and troponin ordered [S10 E1].",
    }
    out, _ = restore_missing_facts(PLAN, sections, list(sections))
    assert "ECG is normal [S15 E1]" in out["investigations"]


def test_a_result_the_note_states_is_not_restored_again() -> None:
    sections = {
        "investigations": "ECG normal [S15 E1].",
        "plan_of_care": "ECG and troponin ordered [S10 E1].",
    }
    out, _ = restore_missing_facts(PLAN, sections, list(sections))
    assert out["investigations"] == "ECG normal [S15 E1]."
