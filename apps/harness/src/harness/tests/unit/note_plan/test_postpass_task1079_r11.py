"""The final note's post-pass, TASK-1079 round-11 fix lane P (local e2e round 11, 2026-10-19).

Fixtures are the run's own blocks and notes (consultation 01a15306…: encounter 1 new visit 07:18 UTC,
encounter 2 revisit 07:20 UTC, two regenerates) — `.e2e-tools/t1079/note-r11{e1,v1,v2,v3}.md`, the
ALaaS frames that carried the clinic records, the open vitals and the transcript (`e1-E11A.jsonl`,
`e2-E11B.jsonl`), and the coverage frames (`regen-r11v*.jsonl`). The document template is
owner-frozen: every rule rewrites, moves or drops text between the sections it already has. No model
is called.

a — a value a dated clinic record states and the transcript line it cites does not is the record's:
    "Earlier record (2025-11-14): … amlodipine 5 mg once daily. BP 138/88 [S7 E1]." loses the
    transcript citation and stays in the record (coverage: "S7 does not name/state it").
b — a diagnosis does not repeat the examination's reading, also as a parenthesis with its own
    citation: "High blood pressure (BP 150/95 mmHg) [S8 E1]".
c — a heading echoed inside its own body, also case-insensitively and in the heading's own words
    ("Review of previous plan and adherence: …" under "Review of Previous Plan & Adherence").
d — what the patient reports is not an examination finding: "Examination noted that tightness is a
    bit better today [S15 E2]" moves to the complaint / new-findings section.
e — a dated clinic record the composer supplied is kept under the template's history section.
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

CLINIC = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2025-11-14 · CARDIOLOGY · Dr. SARAH CONNOR · PATIENT CASE SHEET\n"
    "Chief Complaints: ocassional palpitations. Known hypertension, currently on amlodipine 5 mg "
    "once daily. BP 138/88. Allergy: penicillin (rash). Plan: review with reports after lipid "
    "profile.\n\n"
    "2026-03-03 · NEUROLOGY · Dr. JAMES HOWLETT · PATIENT CASE SHEET\n"
    "Patient reports occasional dizziness. Neurological exam within normal limits. Advised MRI "
    "Brain.",
}
RESULTS_E1 = {
    "key": "results",
    "role": "results",
    "label": "Results",
    "content": "[R1] Measured vitals: BP 150/95 mmHg · HR 84 bpm",
}
RESULTS_E2 = {**RESULTS_E1, "content": "[R1] Measured vitals: BP 142/90 mmHg · HR 78 bpm"}
E1_LINES = (
    "[S1 E1 Doctor 00:00] Good Morning. What brings you in today?\n"
    "[S2 E1 Patient 00:02] I have had chest tightness for two days, mostly when I climb the stairs\n"
    "[S3 E1 Doctor 00:07] Do you have any allergies to medicines?\n"
    "[S4 E1 Patient 00:10] and yes.\n"
    "[S5 E1 Patient 00:11] I am allergic to penicillin. It gives me a rash.\n"
    "[S6 E1 Doctor 00:15] What medicines do you take regularly?\n"
    "[S7 E1 Patient 00:17] Metformin: five hundred milligrams twice daily for my diabetes.\n"
    "[S8 E1 Doctor 00:21] Your blood pressure today is 150/95\n"
    "[S9 E1 Doctor 00:23] which is high.\n"
    "[S10 E1 Doctor 00:25] I am sending you for an ECG and a troponin blood test now\n"
    "[S11 E1 Doctor 00:29] Please come back to me with the results."
)
E1_TIME = "2026-10-19 07:18 UTC"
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
E2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": "Encounter 2 transcript (revisit, 2026-10-19 07:20 UTC, 2 minutes after Encounter 1)"
    " — the CURRENT visit",
    "content": "[S12 E2 Doctor 00:00] Welcome back!\n"
    "[S13 E2 Doctor 00:02] Your ECG is normal and the troponin is 12, which is normal\n"
    "[S14 E2 Patient 00:05] That is a relief.\n"
    "[S15 E2 Patient 00:07] The tightness is a bit better today.\n"
    "[S16 E2 Doctor 00:10] Your sugars are high, so I am increasing Metformin to one thousand "
    "milligrams twice daily\n"
    "[S17 E2 Doctor 00:15] I am also starting amlodipine 5mg once daily for the blood pressure\n"
    "[S18 E2 Patient 00:18] Okay, Dr., should I come back?\n"
    "[S19 E2 Doctor 00:20] Yes.\n"
    "[S20 E2 Doctor 00:21] review in four weeks.\n"
    "[S21 E2 Doctor 00:23] and come earlier if the chest pain gets worse.",
}
TODAY_E1 = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]",
}
TODAY_E2 = {
    **TODAY_E1,
    "content": "Interval since last visit: 2 minutes — from Encounter 1 (2026-10-19 07:18 UTC) to "
    "Encounter 2 (2026-10-19 07:20 UTC) of this consultation.\n"
    "Vitals stated in Encounter 1 (2026-10-19 07:18 UTC), earlier in this consultation — not the "
    "current visit's: BP 150/95 mmHg [S8 E1]\n"
    "E2-F3 dose_change: Metformin increased to one thousand milligrams twice daily. [S16 E2]\n"
    "E2-F4 medication: Starting amlodipine 5mg once daily for the blood pressure. [S17 E2]",
}
PREVIOUS_PLAN = {
    "key": "previous_plan",
    "role": "encounter_ledger",
    "label": f"Previous plan (Encounter 1, {E1_TIME}) — what the current visit reviews",
    "content": "E1-F5 order: Sending for an ECG now. [S10 E1]\n"
    "E1-F6 order: Sending for a troponin blood test now. [S10 E1]\n"
    "E1-F7 follow_up: Come back with the results. [S11 E1]",
}
E1_TITLES = [
    "Patient Demographics",
    "Risk Factors & Exposures",
    "Personal & Reproductive History",
    "Family History",
    "Presenting Complaints",
    "History of Illness",
    "Past Medical & Surgical History",
    "Treatment History",
    "Medications & Allergies",
    "Physical Examination",
    "Investigations",
    "Diagnosis",
    "Plan of Care",
    "Patient Education & Consent",
]
E2_TITLES = [
    "Patient Identifiers",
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
    "Prepared By & Signatories",
]
PLAN_E1 = _plan([CLINIC, RESULTS_E1, E1_CURRENT, TODAY_E1], E1_TITLES)
PLAN_E2 = _plan([CLINIC, RESULTS_E2, E1_PREVIOUS, E2, TODAY_E2, PREVIOUS_PLAN], E2_TITLES)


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


# --- a — a clinic value is not cited to the transcript -------------------------------------------

#: Treatment History & Response of the revisit (v1, as the coverage step quoted it).
V1_TREATMENT = (
    "Allergies: Penicillin; reaction: gives them a rash [S5 E1]. Earlier record (2026-03-03): "
    "Patient reports occasional dizziness; Neurological exam within normal limits; Advised MRI "
    "Brain. Earlier record (2025-11-14): Chief Complaints: occasional palpitations; Known "
    "hypertension, was on amlodipine 5 mg once daily. BP 138/88 [S7 E1]."
)
#: v3's — the same record without its complaint.
V3_TREATMENT = (
    "Allergies: Penicillin; reaction: gives them a rash [S5 E1]. Earlier record (2026-03-03): "
    "Patient reports occasional dizziness; Neurological exam within normal limits; Advised MRI "
    "Brain. Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily. "
    "BP 138/88 [S7 E1]."
)


def test_a_clinic_reading_cited_to_the_transcript_loses_that_citation_v1() -> None:
    out = _one("Treatment History & Response", V1_TREATMENT)
    assert "[S7 E1]" not in out
    assert out.endswith(
        # TASK-1079 round 13 #3 — the clinic sheet's "Chief Complaints:" field name goes.
        "Earlier record (2025-11-14): Occasional palpitations; Known "
        "hypertension, was on amlodipine 5 mg once daily; BP 138/88."
    )
    assert out.startswith("Allergies: Penicillin; reaction: gives them a rash [S5 E1]. ")


def test_a_clinic_reading_cited_to_the_transcript_loses_that_citation_v3() -> None:
    out = _one("Treatment History & Response", V3_TREATMENT)
    assert out.endswith(
        "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily; "
        "BP 138/88."
    )
    assert "[S7 E1]" not in out


def test_dropping_a_clinic_values_wrong_citation_raises_no_gap() -> None:
    keyed = {_key("Treatment History & Response"): V3_TREATMENT}
    result = postprocess_note(PLAN_E2, keyed, list(keyed))
    assert result.gaps == []


def test_a_bare_reading_the_cited_line_states_keeps_its_citation() -> None:
    text = "Earlier record (2025-11-14): Known hypertension. BP 150/95 mmHg [S8 E1]."
    assert _one("Medications & Allergies", text, PLAN_E1) == text


def test_an_uncited_clinic_record_is_left_alone() -> None:
    text = "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily."
    assert _one("Treatment History & Response", text) == text


# --- b — the diagnosis does not repeat the reading -----------------------------------------------


def test_a_diagnosis_with_the_exams_reading_in_parentheses_drops_it() -> None:
    out = _post(
        {
            "Physical Examination": "BP 150/95 mmHg [S8 E1].",
            "Diagnosis": "High blood pressure (BP 150/95 mmHg) [S8 E1].",
        },
        PLAN_E1,
    )
    assert out["Physical Examination"] == "BP 150/95 mmHg [S8 E1]."
    assert out["Diagnosis"] == "High blood pressure [S8 E1]."


def test_a_diagnosis_parenthesis_with_its_own_citation_drops_it() -> None:
    out = _post(
        {
            "Physical Examination": "BP 150/95 mmHg [S8 E1].",
            "Diagnosis": "High blood pressure (BP 150/95 mmHg [S8 E1]) [S9 E1].",
        },
        PLAN_E1,
    )
    assert out["Diagnosis"] == "High blood pressure [S9 E1]."


def test_the_round_11_diagnosis_drops_the_reading_the_restore_writes_into_the_exam() -> None:
    # e2e r11 e1: the composer wrote the reading only in the diagnosis; the restore then wrote it
    # into the empty examination, and the note carried it twice.
    out = _final(
        {
            "Physical Examination": "Not discussed",
            "Diagnosis": "Blood pressure today is 150/95, which is high [S8 E1].",
        },
        PLAN_E1,
    )
    assert out["Physical Examination"] == "BP 150/95 mmHg [S8 E1]."
    assert out["Diagnosis"] == "High blood pressure [S8 E1]."


def test_with_no_examination_reading_the_diagnosis_keeps_its_parenthesis() -> None:
    text = "High blood pressure (BP 150/95 mmHg) [S8 E1]."
    out = _post({"Physical Examination": "Not discussed", "Diagnosis": text}, PLAN_E1)
    assert out["Diagnosis"] == text


# --- c — a heading echoed inside its own body ----------------------------------------------------


def test_a_lowercase_heading_echo_in_the_heading_words_is_taken_out() -> None:
    out = _one(
        "Review of Previous Plan & Adherence",
        "Review of previous plan and adherence: ECG was ordered in Encounter 1 [S10 E1].",
    )
    assert out == "ECG was ordered in Encounter 1 [S10 E1]."


def test_a_partial_heading_echo_is_taken_out() -> None:
    out = _one(
        "Review of Previous Plan & Adherence",
        "Previous plan: ECG was ordered in Encounter 1 [S10 E1].",
    )
    assert out == "ECG was ordered in Encounter 1 [S10 E1]."


def test_a_label_that_is_not_the_heading_is_kept() -> None:
    text = "Allergies: Penicillin; reaction: gives them a rash [S5 E1]."
    assert _one("Treatment History & Response", text) == text


# --- d — a symptom is not an examination finding -------------------------------------------------


def test_a_reported_symptom_moves_out_of_the_examination() -> None:
    out = _post(
        {
            "Presenting Complaints & Updates": f"{E1_LEAD}: Patient reports chest tightness for "
            "two days, mostly when climbing stairs [S2 E1].",
            "Clinical Examination Updates": "Examination noted that tightness is a bit better "
            "today [S15 E2].",
            "New Findings & Complications": "Sugars are high [S16 E2].",
        }
    )
    assert out["Clinical Examination Updates"] == "Not discussed"
    assert "Tightness is a bit better today [S15 E2]." in out["Presenting Complaints & Updates"]
    assert "Examination noted" not in "\n".join(out.values())


def test_an_examination_finding_stays_in_the_examination() -> None:
    text = "BP 150/95 mmHg [S8 E1]."
    out = _post({"Presenting Complaints": "Not discussed", "Physical Examination": text}, PLAN_E1)
    assert out["Physical Examination"] == text


# --- e — a dated clinic record the composer supplied keeps a home --------------------------------


def test_the_round_11_new_visit_keeps_both_clinic_records_under_treatment_history() -> None:
    out = _final(
        {
            "Treatment History": "Earlier record (2026-03-03): Patient reports occasional "
            "dizziness; Neurological exam within normal limits; Advised MRI Brain. Earlier record "
            "(2025-11-14): Known hypertension, currently on amlodipine 5 mg once daily. BP 138/88.",
            "Physical Examination": "BP 150/95 mmHg [S8 E1].",
        },
        PLAN_E1,
    )
    treatment = out["Treatment History"]
    assert "Earlier record (2026-03-03)" in treatment
    assert "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily" in (
        treatment
    )


def test_a_symptom_the_complaint_already_states_is_dropped_from_the_examination() -> None:
    out = _post(
        {
            "Presenting Complaints & Updates": "Tightness is a bit better today [S15 E2].",
            "Clinical Examination Updates": "Examination noted that tightness is a bit better "
            "today [S15 E2].",
        }
    )
    assert out == {
        "Presenting Complaints & Updates": "Tightness is a bit better today [S15 E2].",
        "Clinical Examination Updates": "Not discussed",
    }


def test_on_the_new_visit_a_symptom_moves_to_the_presenting_complaints() -> None:
    out = _post(
        {
            "Presenting Complaints": "Not discussed",
            "Physical Examination": "BP 150/95 mmHg [S8 E1]. Chest tightness for two days, "
            "mostly when climbing stairs [S2 E1].",
        },
        PLAN_E1,
    )
    assert out == {
        "Presenting Complaints": "Chest tightness for two days, mostly when climbing stairs "
        "[S2 E1].",
        "Physical Examination": "BP 150/95 mmHg [S8 E1].",
    }


# --- the round-11 notes, end to end --------------------------------------------------------------

#: The regenerated revisit (v1) as stored, its sections fed through the post-pass and the restore.
V1_NOTE = {
    "Interval Since Last Visit": "2 minutes",
    "Review of Previous Plan & Adherence": "Sending for a troponin blood test now [S10 E1].",
    "Presenting Complaints & Updates": f"{E1_LEAD}: Patient reports chest tightness for two days, "
    "mostly when climbing stairs [S2 E1].",
    "Clinical Examination Updates": "Examination noted that tightness is a bit better today "
    "[S15 E2].",
    "Investigations Compared": "ECG was normal [S13 E2]. Troponin was 12, which is normal [S13 E2].",
    "Treatment History & Response": V1_TREATMENT,
    "New Findings & Complications": "Sugars are high [S16 E2].",
    "Plan of Care – Current": "Metformin increased to one thousand milligrams twice daily "
    "[S16 E2]. Amlodipine started at 5mg once daily for the blood pressure [S17 E2].",
    "Follow-Up & Monitoring Strategy": "Review in four weeks [S20 E2] and come earlier if the "
    "chest pain gets worse [S21 E2].",
}
V3_NOTE = {
    "Interval Since Last Visit": "2 minutes",
    "Review of Previous Plan & Adherence": "Review of previous plan and adherence: ECG was ordered "
    "in Encounter 1 [S10 E1] and troponin blood test was ordered in Encounter 1 [S10 E1]. The ECG "
    "was normal and the troponin was 12, which is normal in Encounter 2 [S13 E2].",
    "Presenting Complaints & Updates": "Tightness is a bit better today [S15 E2].\n"
    f"{E1_LEAD}: Patient reports chest tightness for two days, mostly when climbing stairs "
    "[S2 E1].",
    "Clinical Examination Updates": "Not discussed",
    "Treatment History & Response": V3_TREATMENT,
    "New Findings & Complications": "Sugars are high in Encounter 2 [S16 E2].",
    "Plan of Care – Current": "Metformin increased to one thousand milligrams twice daily "
    "[S16 E2]. Amlodipine 5mg once daily started for blood pressure [S17 E2].",
    "Follow-Up & Monitoring Strategy": "Review in four weeks [S20 E2]; come earlier if the chest "
    "pain gets worse [S21 E2].",
}


def test_the_round_11_regenerated_revisit_v1() -> None:
    out = _final(V1_NOTE, PLAN_E2)
    note = "\n".join(out.values())
    assert "BP 138/88 [S7 E1]" not in note and "138/88 [" not in note
    assert "Examination noted" not in note
    assert out["Clinical Examination Updates"] == "Not discussed"
    assert "Tightness is a bit better today [S15 E2]." in out["Presenting Complaints & Updates"]
    assert "Earlier record (2026-03-03)" in out["Treatment History & Response"]
    assert "Earlier record (2025-11-14)" in out["Treatment History & Response"]


def test_the_round_11_regenerated_revisit_v3() -> None:
    out = _final(V3_NOTE, PLAN_E2)
    review = out["Review of Previous Plan & Adherence"]
    assert not review.lower().startswith("review of previous plan")
    assert review.startswith("ECG was ordered in Encounter 1 [S10 E1]")
    assert "138/88 [" not in out["Treatment History & Response"]
    assert "Earlier record (2025-11-14)" in out["Treatment History & Response"]


def test_the_round_11_new_visit_writes_the_reading_once() -> None:
    out = _final(
        {
            "Presenting Complaints": "Chest tightness for two days, mostly when the patient "
            "climbs the stairs [S2 E1]",
            "Treatment History": "Earlier record (2026-03-03): Patient reports occasional "
            "dizziness; Neurological exam within normal limits; Advised MRI Brain.",
            "Medications & Allergies": "Metformin: five hundred milligrams twice daily for their "
            "diabetes [S7 E1]. Allergy to penicillin; reaction: gives them a rash [S5 E1]",
            "Physical Examination": "Not discussed",
            "Investigations": "ECG and a troponin blood test ordered [S10 E1]",
            "Diagnosis": "High blood pressure (BP 150/95 mmHg) [S8 E1].",
        },
        PLAN_E1,
    )
    assert "\n".join(out.values()).count("150/95") == 1
    assert out["Physical Examination"] == "BP 150/95 mmHg [S8 E1]."
    assert out["Diagnosis"] == "High blood pressure [S8 E1]."


# --- follow-ups — a dated clinic record line is content ------------------------------------------


def test_a_clinic_allergy_record_citing_the_line_that_states_it_is_kept() -> None:
    # The clinic sheet states the allergy and S5 states it too: label and citation both hold.
    text = "Earlier record (2025-11-14): Allergy: penicillin (rash) [S5 E1]."
    assert _one("Treatment History & Response", text) == text
    assert _one("Treatment History", text, PLAN_E1) == text


def test_a_clinic_allergy_record_citing_a_line_that_does_not_state_it_keeps_the_record() -> None:
    out = _one(
        "Treatment History & Response",
        "Earlier record (2025-11-14): Allergy: penicillin (rash) [S7 E1].",
    )
    assert out == "Earlier record (2025-11-14): Allergy: penicillin (rash)."


def test_an_encounter_led_allergy_on_the_revisit_is_not_a_directive_echo() -> None:
    text = f"{E1_LEAD}: Allergy: penicillin (rash) [S5 E1]."
    assert _one("Treatment History & Response", text) == text


def test_a_clinic_diagnosis_record_keeps_its_label() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2025-11-14): Known hypertension [S8 E1, S9 E1].",
        PLAN_E1,
    )
    assert out == "Earlier record (2025-11-14): Known hypertension."


def test_a_clinic_record_dated_with_the_wrong_sheet_and_cited_carries_the_right_date() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2026-03-03): Known hypertension [S8 E1].",
        PLAN_E1,
    )
    assert out == "Earlier record (2025-11-14): Known hypertension."


def test_a_clinic_drug_record_cited_to_another_drugs_line_is_labelled_once() -> None:
    out = _one(
        "Treatment History",
        "Earlier record (2025-11-14): Known hypertension, currently on amlodipine 5 mg once daily "
        "[S7 E1].",
        PLAN_E1,
    )
    assert out == (
        "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily."
    )


# --- this visit's clinic-measured vitals into the examination ------------------------------------

#: The Today block as the round-11 revisit's plan carried it (lane K): the open's vitals as this
#: visit's readings, citing the current results block [R1].
TODAY_E2_MEASURED = {
    **TODAY_E1,
    "content": "Interval since last visit: 2 minutes — from Encounter 1 (2026-10-19 07:18 UTC) to "
    "Encounter 2 (2026-10-19 07:20 UTC) of this consultation.\n"
    "Vitals measured for the current visit (Encounter 2, 2026-10-19 07:20 UTC), sent by the "
    "clinic at its start: BP 142/90 mmHg · HR 78 bpm [R1] — this visit's readings, also where a "
    "History block repeats them: write them under Clinical Examination Updates as today's, citing "
    "[R1], never as an earlier record.\n"
    "Vitals stated in Encounter 1 (2026-10-19 07:18 UTC), earlier in this consultation — not the "
    "current visit's: BP 150/95 mmHg [S8 E1]\n"
    "E2-F3 dose_change: Metformin increased to one thousand milligrams twice daily. [S16 E2]\n"
    "E2-F4 medication: Starting amlodipine 5mg once daily for the blood pressure. [S17 E2]",
}
PLAN_E2_MEASURED = _plan(
    [CLINIC, RESULTS_E2, E1_PREVIOUS, E2, TODAY_E2_MEASURED, PREVIOUS_PLAN], E2_TITLES
)
MEASURED = "BP 142/90 mmHg, HR 78 bpm [R1]."


def test_this_visits_measured_vitals_are_written_into_an_empty_examination() -> None:
    out = _final({"Clinical Examination Updates": "Not discussed"}, PLAN_E2_MEASURED)
    assert out["Clinical Examination Updates"] == MEASURED


def test_the_round_11_v1_examination_gets_the_measured_vitals_not_the_symptom() -> None:
    out = _final(V1_NOTE, PLAN_E2_MEASURED)
    assert out["Clinical Examination Updates"] == MEASURED
    note = "\n".join(out.values())
    assert note.count("142/90") == 1
    assert "Earlier record (2025-11-14)" in out["Treatment History & Response"]
    assert "Earlier record" not in out["Clinical Examination Updates"]


def test_an_examination_stating_a_measured_reading_is_left_alone() -> None:
    text = "BP 142/90 mmHg [R1]."
    out = _final({"Clinical Examination Updates": text}, PLAN_E2_MEASURED)
    assert out["Clinical Examination Updates"] == text


def test_the_measured_reading_is_written_once_in_the_examination() -> None:
    out = _final(
        {
            "Clinical Examination Updates": "Not discussed",
            "New Findings & Complications": "Blood pressure reading today is 142/90 mmHg [R1]. "
            "Sugars are high [S16 E2].",
        },
        PLAN_E2_MEASURED,
    )
    assert out["Clinical Examination Updates"] == MEASURED
    assert out["New Findings & Complications"] == "Sugars are high [S16 E2]."


def test_without_a_measured_row_the_examination_is_not_given_the_results() -> None:
    out = _final({"Clinical Examination Updates": "Not discussed"}, PLAN_E2)
    assert out["Clinical Examination Updates"] == "Not discussed"
