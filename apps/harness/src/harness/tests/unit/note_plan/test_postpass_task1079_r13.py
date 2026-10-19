"""The final note's post-pass, TASK-1079 round-13 fix lane P (local e2e round 13, 2026-10-19).

Fixtures are the run's own blocks and notes (consultation 01a15366…: encounter 1 new visit 09:02 UTC,
encounter 2 revisit 09:04 UTC) — `.e2e-tools/t1079/note-r13{e1,v1,v2,v3}.md`, the ALaaS frames that
carried the clinic records, the pre-summary and the open vitals (`e1-E13A.jsonl`, `e2-E13B.jsonl`).
The document template is owner-frozen: every rule rewrites, moves or drops text between the sections
it already has. No model is called.

1 — a dated clinic record the model cites with this visit's result label ("Earlier record
    (2025-11-14): Known hypertension [R1]") keeps its label: the label was stripped, the record read
    as this visit's (round 13: the uncited "Allergies: Penicillin (rash)." and "Known hypertension."),
    and the revisit lost every earlier-record line. On a revisit template (no past-history heading)
    Treatment History & Response is a record's home; the only statement of a record is never deleted.
2 — "No family history documented", unlabelled, is labelled from the pre-summary after the record
    check ran: an absence only the pre-summary model wrote is "Not discussed", never a record.
3 — an uncited short clinic fact ("Known hypertension.") is the dated earlier record's; a record's
    "Chief Complaints:" field label is the clinic sheet's chrome; a clinic allergy under the past
    history is written in the template's allergies section (once).
4 — "Hypertension (known) which is high [S9 E1]": a known diagnosis and today's reading are two
    statements — the record's diagnosis and today's finding.
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan
from harness.tests.unit.note_plan.test_postpass_task1079_r11 import (
    CLINIC,
    E1_LINES,
    E1_TITLES,
    E2_TITLES,
    RESULTS_E1,
    RESULTS_E2,
)
from harness.tests.unit.note_plan.test_postpass_task1079_r12 import E2 as E2_R12
from harness.tests.unit.note_plan.test_postpass_task1079_r12 import PREVIOUS_PLAN as PLAN_R12
from harness.tests.unit.note_plan.test_postpass_task1079_r12 import TODAY_E2 as TODAY_E2_R12

#: The pre-summary of round 13 (e1-E13A.jsonl seq 35): round 12's plus a reading line.
PRE_SUMMARY = {
    "key": "pre_summary",
    "role": "pre_summary",
    "label": "History (not this consultation) — summary of earlier records",
    "content": "Pre-Summary of Medical History\n\n- Allergies & Contraindications:\n"
    "    - Penicillin (rash)\n\n- Confirmed & Provisional Diagnoses:\n"
    "    - Hypertension (known)\n\n- Family History:\n    - No family history documented\n\n"
    "- Plan of Care (Latest Note):\n    - Advised MRI Brain for occasional dizziness.\n\n"
    "- Investigations (Latest Note):\n    - MRI Brain advised in previous visit.\n\n"
    "- Medications Prescribed (Latest Note):\n    - Amlodipine 5 mg once daily (for hypertension)",
}
E1_TIME = "2026-10-19 09:02 UTC"
E1_LEAD = f"Encounter 1 ({E1_TIME})"
E1_CURRENT = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the CURRENT visit",
    "content": E1_LINES,
}
E1_PREVIOUS = {
    **E1_CURRENT,
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the PREVIOUS VISIT",
}


def _r13(block: dict[str, str]) -> dict[str, str]:
    return {
        key: value.replace("08:29", "09:02").replace("08:31", "09:04")
        for key, value in block.items()
    }


E2 = _r13(E2_R12)
TODAY_E1 = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]",
}
TODAY_E2 = _r13(TODAY_E2_R12)
PREVIOUS_PLAN = _r13(PLAN_R12)
PLAN_E1 = _plan([CLINIC, PRE_SUMMARY, RESULTS_E1, E1_CURRENT, TODAY_E1], E1_TITLES)
PLAN_E2 = _plan(
    [CLINIC, PRE_SUMMARY, RESULTS_E2, E1_PREVIOUS, E2, TODAY_E2, PREVIOUS_PLAN], E2_TITLES
)


def _post(sections: dict[str, str], plan=PLAN_E2) -> dict[str, str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


def _one(title: str, text: str, plan=PLAN_E2) -> str:  # type: ignore[no-untyped-def]
    return _post({title: text}, plan)[title]


def _final(sections: dict[str, str], plan) -> dict[str, str]:  # type: ignore[no-untyped-def]
    """The post-pass then the restore, as the executor runs them."""
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    out, _ = restore_missing_facts(plan, out, list(keyed))
    return {title: out[_key(title)] for title in sections}


# --- the round-13 notes (note-r13*.md, without "Today's Recorded Facts") ---------------------------

E1_NOTE = {
    "Patient Demographics": "Not discussed",
    "Risk Factors & Exposures": "Metformin five hundred milligrams twice daily for diabetes "
    "[S7 E1]",
    "Personal & Reproductive History": "Not discussed",
    "Family History": "Earlier record: No family history documented",
    "Presenting Complaints": "Chest tightness for two days, mostly when climbing stairs [S2 E1]",
    "History of Illness": "Patient has had chest tightness for two days, mostly when climbing the "
    "stairs [S2 E1]. Known hypertension.",
    "Past Medical & Surgical History": "Earlier record (2025-11-14): Chief Complaints: occasional "
    "palpitations. Allergy: penicillin (rash)",
    "Treatment History": "Earlier record (2026-03-03): Advised MRI Brain for occasional dizziness.",
    "Medications & Allergies": "Allergies: Penicillin; reaction: gives them a rash [S5 E1]. "
    "Medications: Metformin five hundred milligrams twice daily for their diabetes [S7 E1]. "
    "Earlier record (2025-11-14): Amlodipine 5 mg once daily (for hypertension)",
    "Physical Examination": "BP 150/95 mmHg [S8 E1].",
    "Investigations": "ECG and a troponin blood test ordered [S10 E1].",
    "Diagnosis": "Hypertension (known) which is high [S9 E1]",
    "Plan of Care": "Sending for an ECG and a troponin blood test now. Please come back to them "
    "with the results [S10 E1].",
    "Patient Education & Consent": "Not discussed",
}
#: Round 12 v2's Treatment History & Response, the lines round 13 lost.
R12_V2_TREATMENT = (
    f"Allergies: Penicillin (rash) [S5 E1]. {E1_LEAD}: Allergy to penicillin; reaction: gives "
    "them a rash [S5 E1]. Earlier record (2025-11-14): Chief Complaints: occasional palpitations; "
    "Known hypertension, was on amlodipine 5 mg once daily. "
    f"{E1_LEAD}: Metformin five hundred milligrams twice daily for their diabetes [S7 E1]."
)
V1_NOTE = {
    "Patient Identifiers": "Not discussed",
    "Interval Since Last Visit": "2 minutes",
    "Review of Previous Plan & Adherence": "Sending for a troponin blood test now [S10 E1].",
    "Presenting Complaints & Updates": f"{E1_LEAD}: Patient reports chest tightness for two days, "
    "mostly when climbing stairs [S2 E1].",
    "Clinical Examination Updates": "BP 142/90 mmHg, HR 78 bpm [R1].",
    "Investigations Compared": "ECG is normal and troponin is 12, which is normal [S13 E2].",
    "Treatment History & Response": R12_V2_TREATMENT,
    "New Findings & Complications": "Sugars are high, so Metformin is increased from 500 mg to "
    "one thousand milligrams twice daily [S16 E2, S7 E1].",
    "Plan of Care – Current": "Increasing Metformin from 500 mg to one thousand milligrams twice "
    "daily [S16 E2, S7 E1]. Starting amlodipine 5mg once daily for the blood pressure [S17 E2].",
    "Follow-Up & Monitoring Strategy": "Review in four weeks [S20 E2], and come earlier if the "
    "chest pain gets worse [S21 E2].",
    "Patient Education & Consent": "Not discussed",
    "Prepared By & Signatories": "Not discussed",
}


# --- 1 — the revisit keeps its earlier records ------------------------------------------------------


def test_1_the_round_12_records_survive_the_revisit_post_pass() -> None:
    # A pin: the round-12 v2 lines on the round-13 revisit plan, the whole note as stored.
    out = _final(V1_NOTE, PLAN_E2)["Treatment History & Response"]
    assert "Earlier record (2025-11-14): Occasional palpitations" in out
    assert "Known hypertension, was on amlodipine 5 mg once daily" in out


def test_1_a_record_citing_this_visits_result_keeps_its_label() -> None:
    out = _final(
        {
            **V1_NOTE,
            "Treatment History & Response": "Earlier record (2025-11-14): Known hypertension, "
            "currently on amlodipine 5 mg once daily [R1].",
        },
        PLAN_E2,
    )["Treatment History & Response"]
    assert out == (
        "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily."
    )


def test_1_a_short_record_citing_this_visits_result_keeps_its_label() -> None:
    out = _one(
        "Treatment History & Response", "Earlier record (2025-11-14): Known hypertension [R1]."
    )
    assert out == "Earlier record (2025-11-14): Known hypertension."


def test_1_the_result_reading_labelled_a_record_is_still_todays() -> None:
    # Round 10 #2 stands: the open's reading is this visit's, whatever label the model wrote.
    out = _final(
        {"Clinical Examination Updates": "Earlier record: BP 142/90 mmHg, HR 78 bpm [R1]."}, PLAN_E2
    )
    assert out["Clinical Examination Updates"] == "BP 142/90 mmHg, HR 78 bpm [R1]."


def test_1_a_record_under_the_examination_goes_to_the_treatment_history_on_a_revisit() -> None:
    record = "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily."
    out = _post(
        {
            "Clinical Examination Updates": f"BP 142/90 mmHg, HR 78 bpm [R1]. {record}",
            "Investigations Compared": "ECG is normal and troponin is 12, which is normal "
            "[S13 E2].",
            "Treatment History & Response": "Allergies: Penicillin (rash) [S5 E1].",
        }
    )
    assert record in out["Treatment History & Response"]
    assert "hypertension" not in out["Investigations Compared"].lower()
    assert "hypertension" not in out["Clinical Examination Updates"].lower()


def test_1_a_record_in_two_sections_keeps_the_treatment_history_copy_on_a_revisit() -> None:
    record = "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily."
    out = _post(
        {
            "Presenting Complaints & Updates": f"{E1_LEAD}: Patient reports chest tightness "
            f"[S2 E1]. {record}",
            "Treatment History & Response": record,
        }
    )
    note = "\n".join(out.values())
    assert note.count("Known hypertension") == 1
    assert out["Treatment History & Response"] == record


# --- 2 — the pre-summary's absence ------------------------------------------------------------------


def test_2_an_unlabelled_pre_summary_absence_is_not_discussed() -> None:
    assert _one("Family History", "No family history documented", PLAN_E1) == "Not discussed"


def test_2_and_after_the_restore() -> None:
    out = _final({"Family History": "No family history documented."}, PLAN_E1)
    assert out["Family History"] == "Not discussed"


def test_2_an_absence_the_transcript_states_is_kept() -> None:
    plan = _plan(
        [
            CLINIC,
            PRE_SUMMARY,
            RESULTS_E1,
            {**E1_CURRENT, "content": E1_LINES + "\n[S12 E1 Patient 00:31] No family history."},
            TODAY_E1,
        ],
        E1_TITLES,
    )
    out = _one("Family History", "No family history [S12 E1].", plan)
    assert out == "No family history [S12 E1]."


# --- 3 — clinic facts in the history ----------------------------------------------------------------


def test_3_an_uncited_clinic_fact_in_the_illness_is_the_dated_record() -> None:
    out = _one("History of Illness", E1_NOTE["History of Illness"], PLAN_E1)
    assert out == (
        "Patient has had chest tightness for two days, mostly when climbing the stairs [S2 E1]. "
        "Earlier record (2025-11-14): Known hypertension."
    )


def test_3_an_uncited_fact_the_transcript_states_stays_todays() -> None:
    text = "Chest tightness for two days."
    assert _one("History of Illness", text, PLAN_E1) == text


def test_3_a_records_chief_complaints_label_is_stripped() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2025-11-14): Chief Complaints: occasional palpitations.",
        PLAN_E1,
    )
    assert out == "Earlier record (2025-11-14): Occasional palpitations."


def test_3_a_clinic_allergy_under_past_history_goes_to_the_allergies_section() -> None:
    out = _post(
        {
            "Past Medical & Surgical History": E1_NOTE["Past Medical & Surgical History"],
            "Medications & Allergies": "Medications: Metformin five hundred milligrams twice "
            "daily for their diabetes [S7 E1].",
        },
        PLAN_E1,
    )
    assert out["Past Medical & Surgical History"] == (
        "Earlier record (2025-11-14): Occasional palpitations."
    )
    assert "Earlier record (2025-11-14): Allergy: penicillin (rash)" in (
        out["Medications & Allergies"]
    )


def test_3_the_moved_allergy_is_written_once_beside_todays() -> None:
    out = _post(
        {
            "Past Medical & Surgical History": E1_NOTE["Past Medical & Surgical History"],
            "Medications & Allergies": E1_NOTE["Medications & Allergies"],
        },
        PLAN_E1,
    )
    assert out["Medications & Allergies"].lower().count("penicillin") == 1
    assert "penicillin" not in out["Past Medical & Surgical History"].lower()


# --- 4 — a known diagnosis and today's reading -----------------------------------------------------


def test_4_a_known_diagnosis_is_not_merged_with_todays_reading() -> None:
    out = _one("Diagnosis", E1_NOTE["Diagnosis"], PLAN_E1)
    assert "which is high" not in out
    assert out.startswith("Earlier record (2025-11-14): Hypertension (known).")
    assert "Hypertension (known) [S" not in out
    assert "[S8 E1, S9 E1]" in out
    assert "high blood pressure" in out.lower()


def test_4_a_diagnosis_today_alone_is_left_to_the_finding_rule() -> None:
    out = _one("Diagnosis", "Blood pressure today is 150/95 which is high [S8 E1, S9 E1]", PLAN_E1)
    assert out == "High blood pressure (BP 150/95 mmHg) [S8 E1, S9 E1]."


# --- the round-13 new visit, end to end -------------------------------------------------------------


def test_the_round_13_new_visit_e1() -> None:
    out = _final(E1_NOTE, PLAN_E1)
    note = "\n".join(out.values())
    assert out["Family History"] == "Not discussed"
    assert "Known hypertension." not in out["History of Illness"].replace(
        "Earlier record (2025-11-14): Known hypertension.", ""
    )
    assert "Chief Complaints" not in note
    assert note.lower().count("penicillin") == 1
    assert "which is high" not in out["Diagnosis"]
    assert out["Diagnosis"].startswith("Earlier record (2025-11-14): Hypertension (known).")


# --- lane R input (a) — an earlier encounter's reading in the revisit examination ------------------

V3_EXAM = f"{E1_LEAD}: BP 150/95 mmHg [S8 E1].\nBP 142/90 mmHg, HR 78 bpm [R1]."


def test_a_an_earlier_encounters_reading_does_not_stand_beside_this_visits() -> None:
    # note-r13v3: encounter 1's BP above the open's vitals in Clinical Examination Updates.
    out = _final({**V1_NOTE, "Clinical Examination Updates": V3_EXAM}, PLAN_E2)
    assert out["Clinical Examination Updates"] == "BP 142/90 mmHg, HR 78 bpm [R1]."


def test_a_a_lead_less_copy_citing_the_earlier_line_goes_too() -> None:
    exam = "BP 150/95 mmHg [S8 E1].\nBP 142/90 mmHg, HR 78 bpm [R1]."
    out = _final({**V1_NOTE, "Clinical Examination Updates": exam}, PLAN_E2)
    assert out["Clinical Examination Updates"] == "BP 142/90 mmHg, HR 78 bpm [R1]."


def test_a_an_earlier_encounters_finding_that_is_not_a_reading_stays() -> None:
    text = f"{E1_LEAD}: Chest clear on auscultation [S8 E1]."
    out = _post({"Clinical Examination Updates": f"{text}\nBP 142/90 mmHg, HR 78 bpm [R1]."})
    assert text in out["Clinical Examination Updates"]


def test_a_the_new_visits_own_reading_stays() -> None:
    out = _final(E1_NOTE, PLAN_E1)
    assert out["Physical Examination"] == "BP 150/95 mmHg [S8 E1]."
