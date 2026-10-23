"""The final note's post-pass, TASK-1079 round-9 fix lane P (local e2e round 9, 2026-10-19).

Fixtures are the run's own blocks and notes (consultation 01a1526e…, patient 790002: encounter 1
new visit, encounter 2 revisit, two regenerates) — `.e2e-tools/t1079/note-{e1,e2v1,e2v2,e2v3}.md`
and the ALaaS frames that carried the clinic records and the transcript. The document template is
owner-frozen: every rule rewrites, moves or drops text between the sections it already has. No
model is called.

D1 — a ledger row copied as note text ("[S10 E1] E1-F6 order: Sending for a troponin …"): the
     ``E<n>-F<n> <kind>:`` prefix goes and a leading citation is written at the sentence's end.
D3 — an earlier record's medicine is not current: "Earlier record (…): … currently on amlodipine"
     → "was on" (the live note's rule, `turn-contract.ts` ``withClinicRecordLabels``, ported).
D4 — "Previous record noted occasional dizziness …" is the dated clinic record's, labelled.
D6 — owner decision 8: a history of illness that is only the complaint's copy drops the copy
     (its earlier-record content stays, else "Not discussed").
D7 — the patient's complaint under the investigations moves to its home, or goes when the note
     already states it.
D8 — an earlier encounter's complaint written uncited under an encounter-2 complaint section is
     that encounter's, cited; one reading is written once; a follow-up the follow-up section
     states is not repeated under the plan (owner decision 9).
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
E1_LINES = (
    "[S1 E1 Doctor 00:00] Good Morning. What brings you in today?\n"
    "[S2 E1 Patient 00:02] I have had chest tightness for two days, mostly when I climb the stairs.\n"
    "[S3 E1 Doctor 00:05] Do you have any allergies to medicines?\n"
    "[S5 E1 Patient 00:09] I am allergic to penicillin. It gives me a rash.\n"
    "[S6 E1 Doctor 00:12] What medicines do you take regularly?\n"
    "[S7 E1 Patient 00:14] Metformin: five hundred milligrams twice daily for my diabetes.\n"
    "[S8 E1 Doctor 00:18] Your blood pressure today is 150/95\n"
    "[S9 E1 Doctor 00:20] which is high.\n"
    "[S10 E1 Doctor 00:22] I am sending you for an ECG and a troponin blood test now\n"
    "[S11 E1 Doctor 00:25] Please come back to me with the results"
)
E1_CURRENT = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit, 2026-10-19 04:32 UTC) — the CURRENT visit",
    "content": E1_LINES,
}
E1_PREVIOUS = {
    **E1_CURRENT,
    "label": "Encounter 1 transcript (new-visit, 2026-10-19 04:32 UTC) — the PREVIOUS VISIT",
}
E2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": "Encounter 2 transcript (revisit, 2026-10-19 04:34 UTC, 1 minute after Encounter 1)"
    " — the CURRENT visit",
    "content": "[S12 E2 Doctor 00:00] Welcome back!\n"
    "[S13 E2 Doctor 00:02] Your ECG is normal and the troponin is 12, which is normal.\n"
    "[S14 E2 Patient 00:05] That is a relief.\n"
    "[S15 E2 Patient 00:07] The tightness is a bit better today.\n"
    "[S16 E2 Doctor 00:10] Your sugars are high, so I am increasing Metformin to one thousand "
    "milligrams twice daily.\n"
    "[S17 E2 Doctor 00:14] I am also starting amlodipine 5mg once daily for the blood pressure\n"
    "[S18 E2 Patient 00:17] Okay, Dr., should I come back?\n"
    "[S19 E2 Doctor 00:19] Yes.\n"
    "[S20 E2 Doctor 00:20] review in four weeks\n"
    "[S21 E2 Doctor 00:22] and come earlier if the chest pain gets worse",
}
TODAY_E1 = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]",
}
TODAY_E2 = {
    **TODAY_E1,
    "content": "Vitals stated in this consultation: BP 142/90 mmHg [R1]\n"
    "earlier in this consultation — not the current visit's: BP 150/95 mmHg [S8 E1]\n"
    "E2-F3 dose_change: metformin to one thousand milligrams twice daily [S16 E2]\n"
    "E2-F4 medication: Starting amlodipine 5mg once daily for the blood pressure. [S17 E2]",
}
PREVIOUS_PLAN = {
    "key": "previous_plan",
    "role": "encounter_ledger",
    "label": "Previous plan (Encounter 1, 2026-10-19 04:32 UTC) — what the current visit reviews",
    "content": "E1-F5 order: Sending for an ECG now. [S10 E1]\n"
    "E1-F6 order: Sending for a troponin blood test now. [S10 E1]\n"
    "E1-F7 follow_up: Come back with the results. [S11 E1]\n"
    "Under Review of Previous Plan & Adherence, review exactly these items of Encounter 1.",
}
E1_TITLES = [
    "Patient Demographics",
    "Risk Factors & Exposures",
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
]
PLAN_E1 = _plan([CLINIC, E1_CURRENT, TODAY_E1], E1_TITLES)
PLAN_E2 = _plan([CLINIC, E1_PREVIOUS, E2, TODAY_E2, PREVIOUS_PLAN], E2_TITLES)

E1_TIME = "Encounter 1 (2026-10-19 04:32 UTC)"


def _post(sections: dict[str, str], plan=PLAN_E1) -> dict[str, str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


def _one(title: str, text: str, plan=PLAN_E1) -> str:  # type: ignore[no-untyped-def]
    return _post({title: text}, plan)[title]


def _final(sections: dict[str, str], plan) -> dict[str, str]:  # type: ignore[no-untyped-def]
    """The post-pass then the restore, as the executor runs them."""
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    out, _ = restore_missing_facts(plan, out, list(keyed))
    return {title: out[_key(title)] for title in sections}


# --- D1 — ledger ids are not note text -----------------------------------------------------------


def test_a_copied_ledger_row_loses_its_id_and_its_leading_citation() -> None:
    out = _one(
        "Review of Previous Plan & Adherence",
        "[S10 E1] E1-F6 order: Sending for a troponin blood test now. [S10 E1]",
        PLAN_E2,
    )
    assert out == "Sending for a troponin blood test now [S10 E1]."


def test_a_ledger_prefix_is_taken_off_a_cited_sentence() -> None:
    out = _one(
        "Review of Previous Plan & Adherence",
        "E1-F7 follow_up: Come back with the results [S11 E1]. E1-F5 order: ECG done [S13 E2].",
        PLAN_E2,
    )
    assert out == "Come back with the results [S11 E1]. ECG done [S13 E2]."


def test_a_leading_citation_is_written_at_the_end_of_its_sentence() -> None:
    out = _one("Investigations Compared", "[S13 E2] ECG is normal and troponin is 12.", PLAN_E2)
    assert out == "ECG is normal and troponin is 12 [S13 E2]."


def test_a_ledger_id_inside_a_citation_stays_a_citation() -> None:
    text = "Troponin blood test ordered [S10 E1, E1-F6]."
    assert _one("Investigations", text) == text


# --- D3 — an earlier record's medicine is not current --------------------------------------------


def test_an_earlier_records_medicine_is_written_as_was_on() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2025-11-14): Known hypertension, currently on amlodipine 5 mg once daily.",
    )
    assert out == (
        "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily."
    )


def test_a_currently_taking_lead_in_an_earlier_record_is_its_medication_list() -> None:
    out = _one(
        "Treatment History",
        "Earlier record (2025-11-14): The patient is currently taking amlodipine 5 mg once daily.",
    )
    # The live rule's lead form, ported as is: "(The patient is) currently on / taking" → the list.
    assert out == "Earlier record (2025-11-14): Medications: amlodipine 5 mg once daily."


def test_is_currently_taking_inside_an_earlier_record_is_was_taking() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2025-11-14): Known hypertension and is currently taking amlodipine 5 mg.",
    )
    assert out == "Earlier record (2025-11-14): Known hypertension and was taking amlodipine 5 mg."


def test_todays_current_medicine_is_left_current() -> None:
    text = "Currently on Metformin 500 mg twice daily for diabetes [S7 E1]."
    assert _one("Medications & Allergies", text) == text


# --- D4 — an unlabelled record sentence is the dated record's ------------------------------------


def test_a_previous_record_sentence_is_labelled_with_its_records_date() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Previous record noted occasional dizziness with neurological exam within normal limits "
        "and advice for MRI Brain.",
    )
    assert out == (
        "Earlier record (2026-03-03): Occasional dizziness with neurological exam within normal "
        "limits and advice for MRI Brain."
    )


def test_a_previous_record_sentence_no_record_carries_is_left_alone() -> None:
    text = "Previous record noted a knee replacement in 2010."
    assert _one("Past Medical & Surgical History", text) == text


# --- D6 — owner decision 8: the illness drops a complaint copy -----------------------------------


def test_the_illness_drops_the_complaint_copy_and_keeps_its_earlier_record() -> None:
    out = _post(
        {
            "Presenting Complaints": "Chest tightness for two days, mostly when climbing stairs "
            "[S2 E1].",
            "History of Illness": "Chest tightness for two days, mostly when climbing stairs "
            "[S2 E1].\nPrevious record noted occasional dizziness with neurological exam within "
            "normal limits and advice for MRI Brain.",
        }
    )
    assert out["Presenting Complaints"] == (
        "Chest tightness for two days, mostly when climbing stairs [S2 E1]."
    )
    assert out["History of Illness"] == (
        "Earlier record (2026-03-03): Occasional dizziness with neurological exam within normal "
        "limits and advice for MRI Brain."
    )


def test_an_illness_that_is_only_the_complaint_copy_is_not_discussed() -> None:
    complaint = "Chest tightness for two days, mostly when climbing stairs [S2 E1]."
    out = _post({"Presenting Complaints": complaint, "History of Illness": complaint})
    assert out == {"Presenting Complaints": complaint, "History of Illness": "Not discussed"}


# --- D7 — the complaint is not an investigation --------------------------------------------------


def test_a_complaint_under_the_investigations_the_note_states_goes() -> None:
    out = _post(
        {
            "Presenting Complaints": "Chest tightness for two days, mostly when climbing stairs "
            "[S2 E1].",
            "Investigations": "ECG and a troponin blood test ordered [S10 E1].\nPatient reports "
            "chest tightness for two days, mostly when climbing stairs [S2 E1].",
        }
    )
    assert out["Investigations"] == "ECG and a troponin blood test ordered [S10 E1]."
    assert out["Presenting Complaints"] == (
        "Chest tightness for two days, mostly when climbing stairs [S2 E1]."
    )


def test_an_earlier_encounters_complaint_under_the_investigations_moves_to_the_complaints() -> None:
    out = _post(
        {
            "Presenting Complaints & Updates": "Tightness is a bit better today [S15 E2].",
            "Investigations Compared": "ECG was normal and troponin was 12, which is normal "
            f"[S13 E2].\n{E1_TIME}: Patient reports chest tightness for two days, mostly when "
            "climbing stairs [S2 E1].",
        },
        PLAN_E2,
    )
    assert out["Investigations Compared"] == (
        "ECG was normal and troponin was 12, which is normal [S13 E2]."
    )
    assert out["Presenting Complaints & Updates"] == (
        f"Tightness is a bit better today [S15 E2].\n{E1_TIME}: Patient reports chest tightness "
        "for two days, mostly when climbing stairs [S2 E1]."
    )


def test_a_complaint_another_section_states_is_dropped_from_the_investigations() -> None:
    findings = (
        f"{E1_TIME}: Chest tightness was reported for two days, mostly when climbing stairs "
        "[S2 E1]. The tightness is a bit better today [S15 E2]."
    )
    out = _post(
        {
            "Presenting Complaints & Updates": "Tightness is a bit better today [S15 E2].",
            "Investigations Compared": "ECG was normal and troponin was 12, which is normal "
            f"[S13 E2].\n{E1_TIME}: Patient reports chest tightness for two days, mostly when "
            "climbing stairs [S2 E1].",
            "New Findings & Complications": findings,
        },
        PLAN_E2,
    )
    assert out["Investigations Compared"] == (
        "ECG was normal and troponin was 12, which is normal [S13 E2]."
    )
    assert out["Presenting Complaints & Updates"] == "Tightness is a bit better today [S15 E2]."
    # TASK-1092 w5a N5 — today's line leaves encounter 1's block: it is written before the label.
    assert out["New Findings & Complications"] == (
        f"The tightness is a bit better today [S15 E2]. {E1_TIME}: Chest tightness was reported for "
        "two days, mostly when climbing stairs [S2 E1]."
    )


def test_a_complaint_under_the_investigations_no_section_states_moves_to_the_illness() -> None:
    out = _post(
        {
            "Presenting Complaints": "Not discussed",
            "History of Illness": "Not discussed",
            "Investigations": "ECG and a troponin blood test ordered [S10 E1]. Patient reports "
            "chest tightness for two days, mostly when climbing stairs [S2 E1].",
        }
    )
    assert out["Investigations"] == "ECG and a troponin blood test ordered [S10 E1]."
    assert out["History of Illness"] == (
        "Patient reports chest tightness for two days, mostly when climbing stairs [S2 E1]."
    )


def test_a_result_under_the_investigations_stays() -> None:
    text = "ECG was normal and troponin was 12, which is normal [S13 E2]."
    assert _one("Investigations Compared", text, PLAN_E2) == text


# --- D8 — the regenerated revisit ----------------------------------------------------------------


def test_an_uncited_earlier_encounter_complaint_is_that_encounters_cited() -> None:
    out = _one(
        "Presenting Complaints & Updates",
        "Patient reports chest tightness for two days, mostly when climbing stairs.",
        PLAN_E2,
    )
    assert out == (
        f"{E1_TIME}: Patient reports chest tightness for two days, mostly when climbing stairs "
        "[S2 E1]."
    )


def test_one_reading_is_written_once_in_the_note() -> None:
    reading = f"Blood pressure in {E1_TIME} was 150/95 mmHg [S8 E1]."
    out = _post(
        {
            "Investigations Compared": f"ECG is normal and the troponin is 12, which is normal "
            f"[S13 E2]. {reading}",
            "Treatment History & Response": "Allergies: Penicillin; reaction: gives a rash "
            f"[S5 E1]. Metformin: five hundred milligrams twice daily for diabetes [S7 E1]. "
            f"{reading}",
        },
        PLAN_E2,
    )
    note = "\n".join(out.values())
    assert note.count("150/95") == 1
    assert out["Investigations Compared"].endswith(reading)


def test_a_follow_up_the_follow_up_section_states_leaves_the_plan() -> None:
    follow = "Review in four weeks [S20 E2] and come earlier if the chest pain gets worse [S21 E2]."
    out = _post(
        {
            "Plan of Care – Current": "Increasing Metformin to one thousand milligrams twice daily "
            "[S16 E2]. Starting amlodipine 5mg once daily for the blood pressure [S17 E2]. Review "
            "in four weeks [S20 E2]. Come earlier if chest pain gets worse [S21 E2].",
            "Follow-Up & Monitoring Strategy": follow,
        },
        PLAN_E2,
    )
    assert out["Plan of Care – Current"] == (
        "Increasing Metformin to one thousand milligrams twice daily [S16 E2]. Starting "
        "amlodipine 5mg once daily for the blood pressure [S17 E2]."
    )
    assert out["Follow-Up & Monitoring Strategy"] == follow


def test_a_plan_that_is_only_the_follow_up_is_never_emptied() -> None:
    follow = "Review in four weeks [S20 E2] and come earlier if the chest pain gets worse [S21 E2]."
    out = _post(
        {
            "Plan of Care – Current": "Review in four weeks [S20 E2].",
            "Follow-Up & Monitoring Strategy": follow,
        },
        PLAN_E2,
    )
    assert out["Plan of Care – Current"] == "Review in four weeks [S20 E2]."


# --- the round-9 notes, end to end ---------------------------------------------------------------

E1_NOTE = {
    "Presenting Complaints": "Chest tightness for two days, mostly when climbing stairs [S2 E1].",
    "History of Illness": "Chest tightness for two days, mostly when climbing stairs [S2 E1].\n"
    "Previous record noted occasional dizziness with neurological exam within normal limits and "
    "advice for MRI Brain.",
    "Past Medical & Surgical History": "Earlier record (2025-11-14): Known hypertension, "
    "currently on amlodipine 5 mg once daily.",
    "Medications & Allergies": "Metformin: five hundred milligrams twice daily for their diabetes "
    "[S7 E1]. Allergy to penicillin; reaction: gives them a rash [S5 E1].",
    "Physical Examination": "Blood pressure today is 150/95 mmHg [S8 E1].",
    "Investigations": "ECG and a troponin blood test ordered [S10 E1].\nPatient reports chest "
    "tightness for two days, mostly when climbing stairs [S2 E1].",
    "Plan of Care": "Please come back to them with the results of the ECG and troponin blood test "
    "[S11 E1].",
}


def test_the_round_9_new_visit_note() -> None:
    out = _final(E1_NOTE, PLAN_E1)
    assert out["History of Illness"] == (
        "Earlier record (2026-03-03): Occasional dizziness with neurological exam within normal "
        "limits and advice for MRI Brain."
    )
    assert "currently" not in out["Past Medical & Surgical History"]
    assert out["Investigations"] == "ECG and a troponin blood test ordered [S10 E1]."
    # TASK-1092 w6a R20-7 — S11 is the doctor's "come back to me": the stored "them" is undone.
    # TASK-1094 R3-A — and the imperative said to the patient is written as the advice.
    assert out["Plan of Care"] == (
        "Advised to come back with the results of the ECG and troponin blood test [S11 E1]."
    )


E2V2_NOTE = {
    "Interval Since Last Visit": "1 minute",
    "Review of Previous Plan & Adherence": "[S10 E1] E1-F6 order: Sending for a troponin blood "
    "test now. [S10 E1]",
    "Presenting Complaints & Updates": "Patient reports chest tightness for two days, mostly when "
    "climbing stairs.",
    "Investigations Compared": "ECG is normal and the troponin is 12, which is normal [S13 E2]. "
    f"Blood pressure in {E1_TIME} was 150/95 mmHg [S8 E1].",
    "Treatment History & Response": "Allergies: Penicillin; reaction: gives a rash [S5 E1]. "
    "Metformin: five hundred milligrams twice daily for diabetes [S7 E1]. Blood pressure in "
    f"{E1_TIME} was 150/95 mmHg [S8 E1].",
    "New Findings & Complications": "Chest tightness is a bit better today [S15 E2]. Sugars are "
    "high, leading to an increase in Metformin dose.",
    "Plan of Care – Current": "Metformin increased to one thousand milligrams twice daily "
    "[S16 E2]. Starting amlodipine 5mg once daily for blood pressure [S17 E2].",
    "Follow-Up & Monitoring Strategy": "Review in four weeks [S20 E2]; come earlier if the chest "
    "pain gets worse [S21 E2].",
}


def test_the_round_9_regenerated_revisit_note() -> None:
    out = _final(E2V2_NOTE, PLAN_E2)
    note = "\n".join(out.values())
    assert "E1-F" not in note
    assert out["Review of Previous Plan & Adherence"] == (
        "Sending for a troponin blood test now [S10 E1]."
    )
    assert out["Presenting Complaints & Updates"].startswith(f"{E1_TIME}: ")
    assert out["Presenting Complaints & Updates"].endswith("[S2 E1].")
    assert note.count("150/95") == 1
