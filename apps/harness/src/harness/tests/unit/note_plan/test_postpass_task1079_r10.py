"""The final note's post-pass, TASK-1079 round-10 fix lane P (local e2e round 10, 2026-10-19).

Fixtures are the run's own blocks and notes (consultation 01a152b6…, regNo 790010: encounter 1 new
visit 05:51 UTC, encounter 2 revisit 05:54 UTC, two regenerates) —
`.e2e-tools/t1079/note-r10{e1,v1,v2,v3}.md`, the ALaaS frames that carried the clinic records, the
open vitals and the transcript (`e1-E10A.jsonl`, `e2-E10B.jsonl`), and the coverage frames that
quote the sections at the post-pass's citation step (`regen-r10v*.jsonl`). The document template is
owner-frozen: every rule rewrites, moves or drops text between the sections it already has. No
model is called.

#2 — "Earlier record (…)" is only a dated clinic / pre-visit record's: a sentence citing the
     transcript, an earlier encounter of THIS consultation (dated with its time), today's open
     vitals ([R1] of the current results) or nothing any record states is not labelled one.
#4 — one reading is written once, in the examination: elsewhere a sentence that is only the
     reading goes, and a reading clause beside other content is cut.
#5 — the plan keeps today's orders; the plan / follow-up dedupe moves follow-up timing only.
#8 — meta sentences out: "… are not detailed in the transcript", "Encounter 2 states …" lead-ins,
     and a heading echoed inside its own body.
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
#: The open's vitals (ALaaS `vitals`), the current results block: encounter 1 sent 150/95, which
#: the doctor also states; encounter 2 sent 142/90, which nobody states.
RESULTS_E1 = {
    "key": "results",
    "role": "results",
    "label": "Results",
    "content": "[R1] Measured vitals: BP 150/95 mmHg · HR 84 bpm — clinic record, not this visit's "
    "reading: the BP stated in this consultation (Today block) supersede it. Its HR are the "
    "clinic's earlier record, never this visit's vitals.",
}
RESULTS_E2 = {**RESULTS_E1, "content": "[R1] Measured vitals: BP 142/90 mmHg · HR 78 bpm"}
E1_LINES = (
    "[S1 E1 Doctor 00:00] Good Morning. What brings you in today?\n"
    "[S2 E1 Patient 00:02] I have had chest tightness for two days, mostly when I climb the stairs\n"
    "[S3 E1 Doctor 00:07] Do you have any allergies to medicines?\n"
    "[S4 E1 Patient 00:10] and yes\n"
    "[S5 E1 Patient 00:11] I am allergic to penicillin. It gives me a rash\n"
    "[S6 E1 Doctor 00:15] What medicines do you take regularly?\n"
    "[S7 E1 Patient 00:17] Metformin five hundred milligrams twice daily for my diabetes\n"
    "[S8 E1 Doctor 00:21] Your blood pressure today is 150/95\n"
    "[S9 E1 Doctor 00:23] which is high\n"
    "[S10 E1 Doctor 00:25] I am sending you for an ECG and a troponin blood test now\n"
    "[S11 E1 Doctor 00:29] Please come back to me with the results"
)
E1_TIME = "2026-10-19 05:51 UTC"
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
    "label": "Encounter 2 transcript (revisit, 2026-10-19 05:54 UTC, 4 minutes after Encounter 1)"
    " — the CURRENT visit",
    "content": "[S12 E2 Doctor 00:00] Welcome back!\n"
    "[S13 E2 Doctor 00:02] your ECG is normal and the troponin is 12, which is normal.\n"
    "[S14 E2 Patient 00:05] That is a relief.\n"
    "[S15 E2 Patient 00:07] The tightness is a bit better today.\n"
    "[S16 E2 Doctor 00:10] Your sugars are high, so.\n"
    "[S17 E2 Doctor 00:12] I am increasing Metformin to 1000mg twice daily.\n"
    "[S18 E2 Doctor 00:15] I am also starting amlodipine 5mg once daily for the blood pressure\n"
    "[S19 E2 Patient 00:18] Okay, Dr., should I come back?\n"
    "[S20 E2 Doctor 00:20] Yes.\n"
    "[S21 E2 Doctor 00:21] Review in 4 weeks.\n"
    "[S22 E2 Doctor 00:23] and come earlier if the chest pain gets worse.",
}
TODAY_E1 = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]",
}
TODAY_E2 = {
    **TODAY_E1,
    "content": "Interval since last visit: 4 minutes — from Encounter 1 (2026-10-19 05:51 UTC) to "
    "Encounter 2 (2026-10-19 05:54 UTC) of this consultation.\n"
    "Vitals measured for the current visit (Encounter 2, 2026-10-19 05:54 UTC), sent by the "
    "clinic at its start: BP 142/90 mmHg · HR 78 bpm [R1] — this visit's readings: an examination "
    "heading writes them as today's, citing [R1].\n"
    "Vitals stated in Encounter 1 (2026-10-19 05:51 UTC), earlier in this consultation — not the "
    "current visit's: BP 150/95 mmHg [S8 E1]\n"
    "E2-F3 dose_change: Metformin increased to 1000mg twice daily. [S17 E2]\n"
    "E2-F4 medication: Starting amlodipine 5mg once daily for the blood pressure. [S18 E2]",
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


# --- #2 — "Earlier record" is a dated clinic record's only ---------------------------------------

#: Treatment History & Response as the regenerated revisit (v1) wrote it — the coverage frame of
#: `e2-E10B.jsonl` quotes it at the citation step: an encounter-1 fact dated with the neurology
#: sheet, a clinic record, and encounter 1's complaint "dated" with that encounter's own time.
V1_TREATMENT = (
    "Allergies: Penicillin; reaction is a rash [S5 E1]. Earlier record (2026-03-03): Metformin "
    "five hundred milligrams twice daily for their diabetes. Earlier record (2025-11-14): Known "
    "hypertension, currently on amlodipine 5 mg once daily. Earlier record (2026-10-19 05:51 UTC): "
    "Patient had chest tightness for two days, mostly when I climb the stairs [S2 E1]."
)


def test_encounter_1_facts_on_the_revisit_are_that_encounters_not_an_earlier_record() -> None:
    out = _one("Treatment History & Response", V1_TREATMENT, PLAN_E2)
    assert out == (
        "Allergies: Penicillin; reaction is a rash [S5 E1]. "
        f"{E1_LEAD}: Metformin five hundred milligrams twice daily for their diabetes [S7 E1]. "
        "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily. "
        f"{E1_LEAD}: Patient had chest tightness for two days, mostly when the patient climbs the "
        "stairs [S2 E1]."
    )


def test_a_spoken_fact_dated_with_an_unrelated_clinic_sheet_is_the_transcripts() -> None:
    out = _one(
        "Risk Factors & Exposures",
        "Earlier record (2026-03-03): Metformin five hundred milligrams twice daily for their "
        "diabetes.",
    )
    assert out == "Metformin five hundred milligrams twice daily for their diabetes [S7 E1]."


def test_an_earlier_record_citing_the_transcript_is_not_one() -> None:
    out = _one(
        "Treatment History & Response",
        "Earlier record (2025-11-14): Blood pressure was 150/95 mmHg [S8 E1].",
        PLAN_E2,
    )
    assert out == f"{E1_LEAD}: Blood pressure was 150/95 mmHg [S8 E1]."


def test_todays_open_vitals_led_as_clinic_vitals_are_not_an_earlier_record() -> None:
    # v2 New Findings: "Earlier record: Blood pressure reading today is 142/90 mmHg [R1]" — R1 is
    # this visit's results block (the open's vitals), cited as such.
    out = _one(
        "New Findings & Complications",
        "Clinic vitals: Blood pressure reading today is 142/90 mmHg [R1]. Sugars are high [S16 E2].",
        PLAN_E2,
    )
    assert out == "Blood pressure reading today is 142/90 mmHg [R1]. Sugars are high [S16 E2]."


def test_a_model_written_record_label_on_todays_results_is_dropped() -> None:
    out = _one(
        "New Findings & Complications",
        "Earlier record: Blood pressure reading today is 142/90 mmHg [R1].",
        PLAN_E2,
    )
    assert out == "Blood pressure reading today is 142/90 mmHg [R1]."


def test_a_dated_clinic_results_row_is_still_an_earlier_record() -> None:
    history_results = {
        "key": "results",
        "role": "results",
        "label": "History (not this consultation) — Results",
        "content": "[R1] Measured vitals: BP 110/60 mmHg · HR 74 bpm · recorded 2025-06-20",
    }
    plan = _plan([CLINIC, history_results, E1_CURRENT, TODAY_E1], E1_TITLES)
    out = _one("Past Medical & Surgical History", "Clinic vitals: BP 110/60 mmHg [R1].", plan)
    assert out == "Earlier record (2025-06-20): BP 110/60 mmHg [R1]."


def test_an_invented_record_negative_is_not_discussed() -> None:
    out = _one("Family History", "Earlier record: No family history documented.")
    assert out == "Not discussed"


def test_a_record_dated_with_the_wrong_sheet_carries_the_sheet_that_states_it() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Earlier record (2026-03-03): Known hypertension, on amlodipine 5 mg once daily.",
    )
    assert out == "Earlier record (2025-11-14): Known hypertension, on amlodipine 5 mg once daily."


def test_genuine_clinic_records_keep_their_label_and_date() -> None:
    out = _post(
        {
            "Past Medical & Surgical History": "Earlier record (2025-11-14): Hypertension (known).",
            "Treatment History": "Earlier record (2025-11-14): Amlodipine 5 mg once daily (from "
            "previous visit).",
        }
    )
    assert out == {
        "Past Medical & Surgical History": "Earlier record (2025-11-14): Hypertension (known).",
        "Treatment History": "Earlier record (2025-11-14): Amlodipine 5 mg once daily (from "
        "previous visit).",
    }


# --- #4 — one reading, written once, in the examination ------------------------------------------

E1_NOTE = {
    "Risk Factors & Exposures": "Metformin five hundred milligrams twice daily for diabetes "
    "[S7 E1].",
    "Family History": "Earlier record: No family history documented.",
    "Presenting Complaints": "Chest tightness for two days, mostly when climbing stairs [S2 E1].",
    "Past Medical & Surgical History": "Earlier record (2025-11-14): Hypertension (known).",
    "Treatment History": "Earlier record (2025-11-14): Amlodipine 5 mg once daily (from previous "
    "visit).",
    "Medications & Allergies": "Allergic to penicillin, causing a rash [S5 E1]. Metformin five "
    "hundred milligrams twice daily for diabetes [S7 E1]. Current blood pressure is 150/95 mmHg "
    "[S8 E1].",
    "Physical Examination": "BP 150/95 mmHg [S8 E1].",
    "Investigations": "ECG and troponin blood test ordered [S10 E1]. BP 150/95 mmHg [S8 E1].",
    "Diagnosis": "Earlier record (2025-11-14): Hypertension (known). Blood pressure today is "
    "150/95, which is high [S9 E1, S8 E1].",
    "Plan of Care": "Sending for an ECG and a troponin blood test now. Please come back to them "
    "with the results [S10 E1].",
}


def test_the_round_10_new_visit_note_writes_the_reading_once_in_the_examination() -> None:
    out = _final(E1_NOTE, PLAN_E1)
    note = "\n".join(out.values())
    assert note.count("150/95") == 1
    assert out["Physical Examination"] == "BP 150/95 mmHg [S8 E1]."
    assert out["Medications & Allergies"] == (
        "Allergic to penicillin, causing a rash [S5 E1]. Metformin five hundred milligrams twice "
        "daily for diabetes [S7 E1]."
    )
    assert out["Investigations"] == "ECG and troponin blood test ordered [S10 E1]."
    assert out["Diagnosis"] == (
        "Earlier record (2025-11-14): Hypertension (known). High blood pressure [S9 E1, S8 E1]."
    )
    assert out["Family History"] == "Not discussed"


def test_a_reading_clause_beside_other_content_is_cut() -> None:
    out = _post(
        {
            "Physical Examination": "BP 150/95 mmHg [S8 E1].",
            "Medications & Allergies": "Metformin five hundred milligrams twice daily [S7 E1], "
            "blood pressure 150/95 mmHg [S8 E1].",
        }
    )
    assert out["Medications & Allergies"] == (
        "Metformin five hundred milligrams twice daily [S7 E1]."
    )


def test_with_no_examination_the_first_section_keeps_the_reading() -> None:
    out = _post(
        {
            "Medications & Allergies": "Metformin five hundred milligrams twice daily [S7 E1]. "
            "Current blood pressure is 150/95 mmHg [S8 E1].",
            "Investigations": "ECG and troponin blood test ordered [S10 E1]. BP 150/95 mmHg [S8 E1].",
        }
    )
    assert "150/95" in out["Medications & Allergies"]
    assert out["Investigations"] == "ECG and troponin blood test ordered [S10 E1]."


def test_a_reading_sentence_with_other_content_is_left_whole() -> None:
    text = "Chest tightness on exertion with blood pressure 150/95 mmHg [S2 E1, S8 E1]."
    out = _post({"Physical Examination": "BP 150/95 mmHg [S8 E1].", "Presenting Complaints": text})
    assert out["Presenting Complaints"] == text


# --- #5 — the plan keeps today's orders ----------------------------------------------------------

V3_NOTE = {
    "Review of Previous Plan & Adherence": "Encounter 2 states the ECG was normal and the "
    "troponin was 12, which is normal.",
    "Presenting Complaints & Updates": "Tightness is a bit better today [S15 E2].",
    "Clinical Examination Updates": "Not discussed",
    "Treatment History & Response": "Allergies: Penicillin (rash) [S5 E1]. Earlier record "
    "(2026-03-03): Metformin five hundred milligrams twice daily for their diabetes. Earlier "
    "record (2025-11-14): Known hypertension, currently on amlodipine 5 mg once daily. Treatment "
    "History & Response: Metformin increased to 1000mg twice daily [S17 E2]. Starting amlodipine "
    "5mg once daily for the blood pressure [S18 E2].",
    "New Findings & Complications": "Sugars are high [S16 E2].",
    "Plan of Care – Current": "Review in 4 weeks [S21 E2] and come earlier if the chest pain gets "
    "worse [S22 E2].",
    "Follow-Up & Monitoring Strategy": "Review in 4 weeks [S21 E2]; come earlier if the chest "
    "pain gets worse [S22 E2].",
}


def test_the_round_10_v3_plan_keeps_todays_orders() -> None:
    out = _final(V3_NOTE, PLAN_E2)
    plan = out["Plan of Care – Current"]
    assert "Metformin increased" in plan and "1000mg twice daily" in plan
    assert "Starting amlodipine 5mg once daily for the blood pressure [S18 E2]." in plan
    assert "Review in 4 weeks" not in plan
    assert out["Follow-Up & Monitoring Strategy"] == V3_NOTE["Follow-Up & Monitoring Strategy"]
    treatment = out["Treatment History & Response"]
    assert "Treatment History & Response:" not in treatment
    assert "1000mg" not in treatment and "[S18 E2]" not in treatment
    assert f"{E1_LEAD}: Metformin five hundred milligrams" in treatment


def test_a_plan_order_sentence_naming_the_review_is_not_moved_to_the_follow_up() -> None:
    order = "Start amlodipine 5mg once daily and review in 4 weeks [S18 E2, S21 E2]."
    out = _post(
        {
            "Plan of Care – Current": f"Metformin increased to 1000mg twice daily [S17 E2]. {order}",
            "Follow-Up & Monitoring Strategy": "Start amlodipine 5mg once daily [S18 E2] and "
            "review in 4 weeks [S21 E2].",
        },
        PLAN_E2,
    )
    assert out["Plan of Care – Current"].endswith(order)


def test_a_plan_with_its_orders_is_left_alone() -> None:
    plan = (
        "Metformin increased from 500 mg to 1000mg twice daily [S17 E2, S7 E1]. Starting "
        "amlodipine 5mg once daily for the blood pressure [S18 E2]."
    )
    out = _post(
        {
            "Treatment History & Response": "Allergies: Penicillin (rash) [S5 E1].",
            "Plan of Care – Current": plan,
            "Follow-Up & Monitoring Strategy": "Review in 4 weeks [S21 E2].",
        },
        PLAN_E2,
    )
    assert out["Plan of Care – Current"] == plan
    assert out["Treatment History & Response"] == "Allergies: Penicillin (rash) [S5 E1]."


# --- #8 — meta sentences out ---------------------------------------------------------------------


def test_examination_not_detailed_in_the_transcript_is_not_discussed() -> None:
    out = _one(
        "Clinical Examination Updates",
        "Examination findings are not detailed in the transcript.",
        PLAN_E2,
    )
    assert out == "Not discussed"


def test_a_meta_sentence_beside_a_finding_goes_alone() -> None:
    out = _one(
        "Physical Examination",
        "BP 150/95 mmHg [S8 E1]. Other examination findings are not documented in the transcript.",
    )
    assert out == "BP 150/95 mmHg [S8 E1]."


def test_a_clinical_negative_is_not_a_meta_sentence() -> None:
    text = "Chest pain not present at rest."
    assert _one("Presenting Complaints", text) == text


def test_an_encounter_states_lead_in_is_taken_off_and_the_line_cited() -> None:
    out = _one(
        "Review of Previous Plan & Adherence",
        "Encounter 2 states the ECG was normal and the troponin was 12, which is normal.",
        PLAN_E2,
    )
    assert out == "The ECG was normal and the troponin was 12, which is normal [S13 E2]."


def test_an_encounter_states_lead_in_mid_line_is_taken_off() -> None:
    out = _one(
        "Investigations Compared",
        "ECG and troponin blood test were ordered [S10 E1]. Encounter 2 states the ECG is normal "
        "and the troponin is 12, which is normal [S13 E2].",
        PLAN_E2,
    )
    assert "states" not in out
    # TASK-1092 w5a N5 — today's statement leaves encounter 1's block: it is written first.
    assert out.startswith("The ECG is normal and the troponin is 12, which is normal [S13 E2].")


def test_an_earlier_encounters_states_lead_in_is_that_encounters_label() -> None:
    out = _one(
        "Review of Previous Plan & Adherence",
        "Encounter 1 notes that an ECG and a troponin blood test were ordered [S10 E1].",
        PLAN_E2,
    )
    assert out == f"{E1_LEAD}: An ECG and a troponin blood test were ordered [S10 E1]."


def test_a_heading_echoed_inside_its_body_is_taken_out() -> None:
    out = _one(
        "Treatment History & Response",
        "Allergies: Penicillin (rash) [S5 E1]. Treatment History & Response: Sugars are high "
        "[S16 E2].",
        PLAN_E2,
    )
    assert out == "Allergies: Penicillin (rash) [S5 E1]. Sugars are high [S16 E2]."


# --- the round-10 regenerated revisit (v2), end to end -------------------------------------------

V2_NOTE = {
    "Interval Since Last Visit": "4 minutes",
    "Presenting Complaints & Updates": f"{E1_LEAD}: Patient reported chest tightness for two "
    "days, mostly when climbing stairs [S2 E1]. Tightness is a bit better today [S15 E2].",
    "Clinical Examination Updates": "Examination findings are not detailed in the transcript.",
    "Investigations Compared": "ECG was normal [S13 E2]. Troponin was 12, which is normal [S13 E2].",
    "Treatment History & Response": "Allergies: Penicillin; reaction is a rash [S5 E1]. Earlier "
    "record (2026-03-03): Metformin five hundred milligrams twice daily for their diabetes. "
    "Earlier record (2025-11-14): Known hypertension, currently on amlodipine 5 mg once daily. "
    f"{E1_LEAD}: Blood pressure was 150/95 mmHg [S8 E1].",
    "New Findings & Complications": "Clinic vitals: Blood pressure reading today is 142/90 mmHg "
    "[R1]. Sugars are high [S16 E2].",
    "Plan of Care – Current": "Metformin increased to 1000mg twice daily [S17 E2]. Starting "
    "amlodipine 5mg once daily for the blood pressure [S18 E2].",
    "Follow-Up & Monitoring Strategy": "Review in 4 weeks [S21 E2] and come earlier if the chest "
    "pain gets worse [S22 E2].",
}


def test_the_round_10_regenerated_revisit_note() -> None:
    out = _final(V2_NOTE, PLAN_E2)
    note = "\n".join(out.values())
    # Only the clinic sheet's own record is "Earlier record", with that sheet's date.
    assert note.count("Earlier record") == 1
    assert "Earlier record (2025-11-14): Known hypertension, was on amlodipine" in note
    assert (
        f"{E1_LEAD}: Metformin five hundred milligrams twice daily for their diabetes [S7 E1]"
        in (out["Treatment History & Response"])
    )
    # The encounter-1 reading keeps its citation (judged on its own sentence).
    assert out["Treatment History & Response"].endswith(
        f"{E1_LEAD}: Blood pressure was 150/95 mmHg [S8 E1]."
    )
    # Round 11 (lane K) — this visit's clinic-measured vitals are written into the examination,
    # and the reading is written once there.
    assert out["New Findings & Complications"] == "Sugars are high [S16 E2]."
    assert out["Clinical Examination Updates"] == "BP 142/90 mmHg, HR 78 bpm [R1]."
    assert "Metformin increased" in out["Plan of Care – Current"]


def test_a_medicine_the_patient_started_long_ago_is_not_moved_to_the_plan() -> None:
    history = "Metformin five hundred milligrams twice daily, started last year [S7 E1]."
    out = _post(
        {
            "Treatment History": history,
            "Plan of Care": "Sending for an ECG and a troponin blood test now [S10 E1].",
        }
    )
    assert out["Treatment History"] == history
    assert out["Plan of Care"] == "Sending for an ECG and a troponin blood test now [S10 E1]."
