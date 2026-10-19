"""The final note's post-pass, TASK-1079 round-12 fix lane P (local e2e round 12, 2026-10-19).

Fixtures are the run's own blocks and notes (consultation 01a15347…: encounter 1 new visit 08:29 UTC,
encounter 2 revisit 08:31 UTC, two regenerates) — `.e2e-tools/t1079/note-r12{e1,v1,v2,v3}.md`, the
ALaaS frames that carried the clinic records, the pre-summary, the open vitals and the transcript
(`e1-E12C.jsonl`, `e2-E12D.jsonl`), and the coverage frames (`regen-r12v*.jsonl`). The document
template is owner-frozen: every rule rewrites, moves or drops text between the sections it already
has. No model is called.

a — a meta line is not note text: "Examination findings are not discussed." is "Not discussed"; a
    heading echoed with a "from Encounter N (…)" suffix keeps the encounter lead only; "These were
    performed in Encounter 2." does not narrate the current encounter.
b — an earlier record in parentheses inside a sentence is its own "Earlier record (<date>): …"
    sentence, its medicine "was on", and the sentence it hung off is not a second copy of it.
c — "Earlier record: No family history documented" — an absence the pre-summary model wrote and no
    clinic record states — is "Not discussed".
d — a clinic record written as today's report ("Patient reports occasional dizziness (Earlier record
    (2026-03-03): …)") is the record's: "Earlier record (2026-03-03): Occasional dizziness; …".
e — one statement per fact: within a section the cited current one wins over the record and an
    earlier encounter's copy; across sections a clinic record is written in its home only.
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

#: The pre-summary the case-notes-pre-summary agent wrote at e1's open (the reading line dropped,
#: as the composer drops clinic reading lines). Its "No family history documented" is invented.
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
E1_TIME = "2026-10-19 08:29 UTC"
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
    "label": "Encounter 2 transcript (revisit, 2026-10-19 08:31 UTC, 2 minutes after Encounter 1)"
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
    "content": "Interval since last visit: 2 minutes — from Encounter 1 (2026-10-19 08:29 UTC) to "
    "Encounter 2 (2026-10-19 08:31 UTC) of this consultation.\n"
    "Vitals measured for the current visit (Encounter 2, 2026-10-19 08:31 UTC), sent by the "
    "clinic at its start: BP 142/90 mmHg · HR 78 bpm [R1] — this visit's readings, also where a "
    "History block repeats them: write them under Clinical Examination Updates as today's, citing "
    "[R1], never as an earlier record.\n"
    "Vitals stated in Encounter 1 (2026-10-19 08:29 UTC), earlier in this consultation — not the "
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


# --- the round-12 notes as stored (note-r12*.md, without "Today's Recorded Facts") ----------------

E1_NOTE = {
    "Patient Demographics": "Not discussed",
    "Risk Factors & Exposures": "Metformin five hundred milligrams twice daily for diabetes "
    "[S7 E1]",
    "Personal & Reproductive History": "Not discussed",
    "Family History": "Earlier record: No family history documented",
    "Presenting Complaints": "Chest tightness for two days, mostly when climbing stairs [S2 E1]",
    "History of Illness": "Patient reports occasional dizziness (Earlier record (2026-03-03): "
    "Neurological exam within normal limits. Earlier record (2026-03-03): Advised MRI Brain.)",
    "Past Medical & Surgical History": "Earlier record (2025-11-14): Hypertension (known)",
    "Treatment History": "Amlodipine 5 mg once daily for hypertension (Earlier record "
    "(2025-11-14): Known hypertension, currently on amlodipine 5 mg once daily.)",
    "Medications & Allergies": "Allergic to penicillin; reaction: gives them a rash [S5 E1]. "
    "Patient takes Metformin five hundred milligrams twice daily for their diabetes [S7 E1]. "
    "Earlier record (2025-11-14): Amlodipine 5 mg once daily (for hypertension)",
    "Physical Examination": "BP 150/95 mmHg [S8 E1].",
    "Investigations": "ECG and a troponin blood test ordered [S10 E1].",
    "Diagnosis": "Earlier record (2025-11-14): Hypertension (known)",
    "Plan of Care": "Sending for an ECG and a troponin blood test now. Please come back to them "
    "with the results [S10 E1].",
    "Patient Education & Consent": "Not discussed",
}
V1_TREATMENT = (
    "Allergies: Penicillin (rash) [S5 E1]. Earlier record (2025-11-14): Allergy: penicillin "
    f"(rash). {E1_LEAD}: Allergy: penicillin (rash), reaction: gives them a rash [S5 E1]. "
    "Current medications: Metformin 1000 milligrams twice daily (increased from 500 milligrams "
    "twice daily) [S16 E2, S7 E1], amlodipine 5mg once daily started [S17 E2]."
)
V1_NOTE = {
    "Patient Identifiers": "Not discussed",
    "Interval Since Last Visit": "2 minutes",
    "Review of Previous Plan & Adherence": "Sending for a troponin blood test now [S10 E1].",
    "Presenting Complaints & Updates": f"{E1_LEAD}: Patient reports chest tightness for two days, "
    "mostly when climbing stairs [S2 E1].",
    "Clinical Examination Updates": "Examination findings are not discussed.",
    "Investigations Compared": "ECG is normal and troponin is 12, which is normal [S13 E2].",
    "Treatment History & Response": V1_TREATMENT,
    "New Findings & Complications": "Chest tightness is a bit better today [S15 E2]. Sugars are "
    "high [S16 E2].",
    "Plan of Care – Current": "Increasing Metformin from 500 mg to one thousand milligrams twice "
    "daily [S16 E2, S7 E1], starting amlodipine 5mg once daily for the blood pressure [S17 E2].",
    "Follow-Up & Monitoring Strategy": "Review in four weeks [S20 E2], and come earlier if the "
    "chest pain gets worse [S21 E2].",
    "Patient Education & Consent": "Not discussed",
    "Prepared By & Signatories": "Not discussed",
}
V3_REVIEW = (
    f"Review of previous plan and adherence from {E1_LEAD}: ECG was ordered, and a troponin blood "
    "test was ordered. These were performed in Encounter 2."
)
V3_NOTE = {
    **V1_NOTE,
    "Review of Previous Plan & Adherence": V3_REVIEW,
    "Presenting Complaints & Updates": f"{E1_LEAD}: Patient reported chest tightness for two "
    "days, mostly when climbing stairs [S2 E1]. Tightness is a bit better today [S15 E2].",
    "Investigations Compared": "ECG was normal and troponin is 12, which is normal [S13 E2].",
    "Treatment History & Response": "Allergies: Penicillin; reaction: gives them a rash [S5 E1]. "
    f"{E1_LEAD}: Metformin five hundred milligrams twice daily for their diabetes [S7 E1]. "
    "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily.",
    "New Findings & Complications": "Sugars are high [S16 E2].",
    "Plan of Care – Current": "Increasing Metformin from 500 mg to one thousand milligrams twice "
    "daily [S16 E2, S7 E1] and starting amlodipine 5mg once daily for the blood pressure "
    "[S17 E2].",
}


# --- a — meta lines --------------------------------------------------------------------------------


def test_a_examination_not_discussed_sentence_is_not_discussed() -> None:
    assert _one("Clinical Examination Updates", "Examination findings are not discussed.") == (
        "Not discussed"
    )


def test_a_the_restore_then_writes_the_open_vitals_alone() -> None:
    out = _final(
        {"Clinical Examination Updates": "Examination findings are not discussed."}, PLAN_E2
    )
    assert out["Clinical Examination Updates"] == "BP 142/90 mmHg, HR 78 bpm [R1]."


def test_a_a_not_discussed_sentence_beside_a_finding_goes_alone() -> None:
    # The stored r12 v1/v3 examination, as the post-pass and the restore leave it.
    out = _final(
        {
            "Clinical Examination Updates": "Examination findings are not discussed.\n"
            "BP 142/90 mmHg, HR 78 bpm [R1]."
        },
        PLAN_E2,
    )
    assert out["Clinical Examination Updates"] == "BP 142/90 mmHg, HR 78 bpm [R1]."


def test_a_the_sentence_alone_goes_beside_a_transcript_finding() -> None:
    out = _one(
        "Physical Examination",
        "Examination findings are not discussed.\nBP 150/95 mmHg [S8 E1].",
        PLAN_E1,
    )
    assert out == "BP 150/95 mmHg [S8 E1]."


def test_a_a_topic_the_heading_does_not_name_is_kept() -> None:
    text = "Smoking was not discussed."
    assert _one("Personal & Reproductive History", text, PLAN_E1) == text


def test_a_a_cited_negative_is_kept() -> None:
    text = "Chest pain was not discussed further [S21 E2]."
    assert _one("New Findings & Complications", text) == text


def test_a_heading_echo_with_an_encounter_suffix_keeps_the_encounter_lead() -> None:
    out = _one("Review of Previous Plan & Adherence", V3_REVIEW)
    assert out.startswith(f"{E1_LEAD}: ECG was ordered, and a troponin blood test was ordered")
    assert "Review of previous plan" not in out
    assert "Encounter 2" not in out


def test_a_these_were_performed_in_the_current_encounter_is_a_plain_statement() -> None:
    out = _one("Review of Previous Plan & Adherence", V3_REVIEW)
    assert out.endswith("These were performed.")


def test_a_a_sentence_naming_an_earlier_encounter_is_left_alone() -> None:
    text = "These were ordered in Encounter 1 [S10 E1]."
    assert _one("Review of Previous Plan & Adherence", text) == text


# --- b — an earlier record in parentheses ----------------------------------------------------------


def test_b_a_parenthesised_record_is_its_own_sentence_and_was_on() -> None:
    out = _one("Treatment History", E1_NOTE["Treatment History"], PLAN_E1)
    assert out == (
        "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily."
    )


def test_b_a_parenthesised_record_after_a_cited_statement_is_split_out() -> None:
    out = _one(
        "Treatment History",
        "Metformin five hundred milligrams twice daily [S7 E1] (Earlier record (2025-11-14): "
        "Known hypertension, currently on amlodipine 5 mg once daily.)",
        PLAN_E1,
    )
    assert out == (
        "Metformin five hundred milligrams twice daily [S7 E1]. Earlier record (2025-11-14): "
        "Known hypertension, was on amlodipine 5 mg once daily."
    )


def test_b_a_parenthesis_that_is_not_a_record_is_kept() -> None:
    text = "Metformin five hundred milligrams twice daily (for diabetes) [S7 E1]."
    assert _one("Treatment History", text, PLAN_E1) == text


# --- c — an invented record absence ----------------------------------------------------------------


def test_c_the_pre_summary_absence_is_not_discussed() -> None:
    assert _one("Family History", "Earlier record: No family history documented", PLAN_E1) == (
        "Not discussed"
    )


def test_c_the_absence_with_a_full_stop_too() -> None:
    assert _one("Family History", "Earlier record: No family history documented.", PLAN_E1) == (
        "Not discussed"
    )


def test_c_the_absence_survives_neither_the_restore() -> None:
    out = _final({"Family History": "Earlier record: No family history documented"}, PLAN_E1)
    assert out["Family History"] == "Not discussed"


def test_c_a_record_the_pre_summary_and_the_clinic_state_is_kept() -> None:
    text = "Earlier record (2025-11-14): Hypertension (known)."
    assert _one("Past Medical & Surgical History", text, PLAN_E1) == text


# --- d — a clinic record written as today's report -------------------------------------------------


def test_d_a_record_written_as_todays_report_is_the_records() -> None:
    out = _one("History of Illness", E1_NOTE["History of Illness"], PLAN_E1)
    assert "Patient reports" not in out
    assert out.startswith("Earlier record (2026-03-03): Occasional dizziness")
    assert "Neurological exam within normal limits" in out
    assert "Advised MRI Brain" in out
    assert out.count("Earlier record") == 1


def test_d_a_report_the_transcript_states_stays_todays() -> None:
    text = "Patient reports chest tightness for two days, mostly when climbing stairs [S2 E1]."
    assert _one("History of Illness", text, PLAN_E1) == text


# --- e — one statement per fact --------------------------------------------------------------------


def test_e_the_v1_penicillin_allergy_is_written_once() -> None:
    out = _one("Treatment History & Response", V1_TREATMENT)
    assert out.lower().count("penicillin") == 1
    assert out.startswith("Allergies: Penicillin (rash) [S5 E1]. Current medications:")


def test_e_a_record_with_no_current_statement_keeps_its_label() -> None:
    text = "Earlier record (2025-11-14): Allergy: penicillin (rash)."
    assert _one("Treatment History & Response", text) == text


def test_e_an_earlier_encounters_copy_of_a_cited_current_statement_goes() -> None:
    out = _one(
        "Treatment History & Response",
        f"Allergies: Penicillin (rash) [S5 E1]. {E1_LEAD}: Allergy to penicillin; reaction: "
        "gives them a rash [S5 E1].",
    )
    assert out == "Allergies: Penicillin (rash) [S5 E1]."


def test_e_a_clinic_record_is_written_in_its_home_only() -> None:
    out = _post(
        {
            "Past Medical & Surgical History": "Earlier record (2025-11-14): Hypertension (known)",
            "Treatment History": "Earlier record (2025-11-14): Known hypertension, was on "
            "amlodipine 5 mg once daily.",
            "Medications & Allergies": "Allergic to penicillin; reaction: gives them a rash "
            "[S5 E1]. Earlier record (2025-11-14): Amlodipine 5 mg once daily (for hypertension)",
        },
        PLAN_E1,
    )
    note = "\n".join(out.values())
    assert note.lower().count("amlodipine") == 1
    assert "Amlodipine 5 mg once daily" in out["Medications & Allergies"]
    assert out["Past Medical & Surgical History"] == (
        "Earlier record (2025-11-14): Hypertension (known)"
    )


def test_e_the_only_statement_of_a_record_is_never_deleted() -> None:
    text = "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily."
    assert _post({"Treatment History": text}, PLAN_E1) == {"Treatment History": text}


def test_e_the_diagnosis_keeps_a_known_diagnosis() -> None:
    out = _post(
        {
            "Past Medical & Surgical History": "Earlier record (2025-11-14): Hypertension (known)",
            "Diagnosis": "Earlier record (2025-11-14): Hypertension (known)",
        },
        PLAN_E1,
    )
    assert out["Diagnosis"] == "Earlier record (2025-11-14): Hypertension (known)"


# --- the round-12 notes, end to end ----------------------------------------------------------------


def test_the_round_12_new_visit_e1() -> None:
    out = _final(E1_NOTE, PLAN_E1)
    note = "\n".join(out.values())
    assert out["Family History"] == "Not discussed"
    assert "currently on" not in note
    assert "Patient reports occasional dizziness" not in note
    assert note.lower().count("amlodipine") == 1
    assert out["Diagnosis"] == "Earlier record (2025-11-14): Hypertension (known)"
    assert out["Past Medical & Surgical History"] == (
        "Earlier record (2025-11-14): Hypertension (known)"
    )


def test_the_round_12_revisit_v1() -> None:
    out = _final(V1_NOTE, PLAN_E2)
    assert out["Clinical Examination Updates"] == "BP 142/90 mmHg, HR 78 bpm [R1]."
    assert out["Treatment History & Response"].lower().count("penicillin") == 1


def test_the_round_12_revisit_v3() -> None:
    out = _final(V3_NOTE, PLAN_E2)
    review = out["Review of Previous Plan & Adherence"]
    assert "Review of previous plan" not in review and "Encounter 2" not in review
    assert out["Clinical Examination Updates"] == "BP 142/90 mmHg, HR 78 bpm [R1]."
