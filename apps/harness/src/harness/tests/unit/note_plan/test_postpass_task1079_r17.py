"""The final note's post-pass and restore, TASK-1079 round-17 lane H2 (local e2e round 16).

Round 16 ran the round-14/15 script again (scripted English consultation 01a15485…, the UI revisit
01a154a6…). Its stored notes are not in the repository; the fixtures below are the script's lines
(numbered as the round-14/15 runs numbered them, round 16's ASR spelling — "at a vastet in" for
atorvastatin, also in the doctor's "continue … as before" line S76) and the round-16 findings as the
ticket records them. The document template is owner-frozen; no model is called.

F2  — a ledger row's ``E1-F24 plan:`` copied into the text where no sentence starts ("Encounter 1
      (…): E1-F24 plan: …", after a ";" or a ", and").
F3  — "Earlier record (2026-06-20): Atorvastatin 10 mg at night" in a section-regenerated plan
      although the doctor continued it today (S76, ASR-garbled, so the drug check failed).
F4  — the doctor's answer words and an ASR echo under Medications: "Fine. At a vastet in ten
      milligrams…", "Yes, it is safe with Metformin and Atorvastatin".
F5  — the revisit examination wrote the same reading set twice: "HR 82, BP 146/90 [S71 E2]. BP
      146/90, HR 82 [R3]".
F13 — a dangling "and tell us if it continues" fragment under education.
D14 — a stale "come back with the results" is not restored; its emergency-department safety net is
      restored on its own (owner decision 2026-10-21).
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-19 13:02 UTC"
E2_TIME = "2026-10-19 13:08 UTC"

CLINIC = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2026-06-20 · BREAST AND ENDOCRINE SURGERY · Dr. ANEESH SUGUNAN · DIABETES CLINIC\n"
    "Type 2 diabetes on metformin 500 mg BD. HbA1c 7.8 %. Advised diet control. Atorvastatin 10 "
    "mg HS started.\n\n"
    "2025-11-14 · CARDIOLOGY · Dr. SARAH CONNOR · PATIENT CASE SHEET\n"
    "Chief Complaints: ocassional palpitations. Known hypertension, currently on amlodipine 5 mg "
    "once daily (stopped by patient in 2026). BP 138/88. Allergy: penicillin (rash). Plan: review "
    "with reports after lipid profile.",
}
E1_LINES = (
    "[S5 E1 Patient 00:15] For the last two days I have had a tightness in my chest\n"
    "[S6 E1 Patient 00:19] It comes when I climbed the stairs to my office. It is on the second "
    "floor\n"
    "[S17 E1 Patient 01:03] Yes, Penicillin, I get a rash all over my body\n"
    "[S19 E1 Patient 01:14] metformin five hundred milligrams twice a day for diabetes. and "
    "Atorvastatin ten milligrams at night\n"
    "[S20 E1 Doctor 01:22] Sorry, did you say at a vastet in 20?\n"
    "[S21 E1 Patient 01:26] No Dr. Ten milligram. Only Ten\n"
    "[S22 E1 Doctor 01:30] Fine, at a vastet in ten milligrams at night\n"
    "[S32 E1 Doctor 02:11] Now let me examine you. The nurse measured your blood pressure at "
    "152/94. and your pulse is 88\n"
    "[S38 E1 Doctor 02:47] I am ordering an ECG and a troponin blood test today, and an HbA1c for "
    "your diabetes\n"
    "[S39 E1 Doctor 02:54] I am also starting Aspirin 75mg once daily after food\n"
    "[S40 E1 Patient 02:58] Is the aspirin safe with my other tablets?\n"
    "[S41 E1 Doctor 03:02] Yes, it is safe with Metformin and Atorvastatin\n"
    "[S44 E1 Doctor 03:28] Please avoid climbing stairs quickly and heavy exercise until we have "
    "the results, and tell us if it continues\n"
    "[S51 E1 Doctor 03:40] Please come back to me today with the results, and go to the emergency "
    "department if the pain comes at rest"
)
E2_LINES = (
    "[S56 E2 Doctor 00:18] Good. Your ECG is normal. No signs of a heart attack. The troponin is "
    "12, which is normal.\n"
    "[S58 E2 Doctor 00:27] Your HbA1c is 9.2%. So your diabetes is not well controlled.\n"
    "[S71 E2 Doctor 01:21] The nurse checked your blood pressure again. It is 146/90, and your "
    "pulse is 82\n"
    "[S72 E2 Doctor 01:35] Because the sugars are high, I am increasing Metformin to 1000mg twice "
    "daily\n"
    "[S73 E2 Doctor 01:40] For the blood pressure, I am starting amlodipine 5mg once daily\n"
    "[S76 E2 Doctor 01:55] Continue the aspirin and the at a vastet in as before\n"
    "[S78 E2 Doctor 02:05] Let me explain the medicines once more. Metformin 1,000 milligrams "
    "twice daily with meals. Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. At "
    "a vastet in 10 milligrams at night\n"
    "[S90 E2 Doctor 02:58] Review in 4 weeks with a fasting sugar"
)
E1_PREVIOUS = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the PREVIOUS VISIT",
    "content": E1_LINES,
}
E1_CURRENT = {
    **E1_PREVIOUS,
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the CURRENT visit",
}
E2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": f"Encounter 2 transcript (revisit, {E2_TIME}, 6 minutes after Encounter 1) — the "
    "CURRENT visit",
    "content": E2_LINES,
}
RESULTS = {
    "key": "results",
    "role": "results",
    "label": "Results",
    "content": "[R3] Measured vitals: BP 146/90 mmHg · HR 82 bpm",
}
E1_TITLES = [
    "Patient Identifiers",
    "Presenting Complaints",
    "History of Illness",
    "Past Medical History",
    "Medications",
    "Allergies",
    "Examination",
    "Investigations",
    "Diagnosis",
    "Plan",
    "Follow-Up",
    "Patient Education",
]
E2_TITLES = [
    "Patient Identifiers",
    "Interval Since Last Visit",
    "Presenting Complaints & Updates",
    "Clinical Examination Updates",
    "Investigations Compared",
    "Treatment History & Response",
    "Plan of Care – Current",
    "Follow-Up & Monitoring Strategy",
    "Patient Education & Consent",
]
ENC1 = _plan([CLINIC, E1_CURRENT], E1_TITLES)
ENC2 = _plan([CLINIC, E1_PREVIOUS, E2, RESULTS], E2_TITLES)


def _post(plan, sections: dict[str, str]) -> dict[str, str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


def _final(plan, sections: dict[str, str]) -> dict[str, str]:  # type: ignore[no-untyped-def]
    """The executor's order: the post-pass, then the ledger / transcript restore."""
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    out, _ = restore_missing_facts(plan, out, list(keyed))
    return {title: out[_key(title)] for title in sections}


# --- F2 — a ledger row's id and kind are never note text -----------------------------------------


def test_f2_a_ledger_prefix_after_an_encounter_lead_goes() -> None:
    plan = f"Encounter 1 ({E1_TIME}): E1-F24 plan: Please come back with the results [S51 E1]."
    out = _post(ENC2, {"Plan of Care – Current": plan})["Plan of Care – Current"]
    assert "E1-F24" not in out, out
    assert "come back with the results [S51 E1]" in out


def test_f2_a_ledger_prefix_inside_a_sentence_goes() -> None:
    plan = (
        "Aspirin 75 mg once daily [S39 E1]; E1-F24 plan: ECG ordered [S38 E1]. Metformin to 1000mg "
        "twice daily [S72 E2], and E2-F3 dose_change: amlodipine 5mg once daily [S73 E2]."
    )
    out = _post(ENC2, {"Plan of Care – Current": plan})["Plan of Care – Current"]
    assert "E1-F24" not in out and "E2-F3" not in out, out
    assert "dose_change" not in out and "plan:" not in out
    assert "ECG ordered [S38 E1]" in out
    assert "amlodipine 5mg once daily [S73 E2]" in out


def test_f2_a_capitalised_kind_is_a_ledger_prefix_too() -> None:
    out = _post(ENC2, {"Plan of Care – Current": "E1-F24 Plan: Review in 4 weeks [S90 E2]."})
    assert out["Plan of Care – Current"] == "Review in 4 weeks [S90 E2].", out


def test_f2_a_fact_id_inside_a_citation_stays_a_citation() -> None:
    text = "Review in 4 weeks with a fasting sugar [S90 E2, E2-F9 follow_up: review]."
    out = _post(ENC2, {"Follow-Up & Monitoring Strategy": text})
    assert "[S90 E2, E2-F9 follow_up: review]" in out["Follow-Up & Monitoring Strategy"], out


# --- F3 — a medicine continued today is not an earlier record ------------------------------------


def test_f3_a_medicine_the_doctor_continues_today_keeps_its_citation() -> None:
    plan = (
        "Increasing Metformin to 1000mg twice daily [S72 E2]. Continuing aspirin 75mg after "
        "breakfast [S76 E2]. Atorvastatin 10 mg at night [S76 E2]."
    )
    out = _post(ENC2, {"Plan of Care – Current": plan})["Plan of Care – Current"]
    assert "Earlier record" not in out, out
    assert "Atorvastatin 10 mg at night [S76 E2" in out
    # The line that states today's 10 mg is cited with it.
    assert "S78 E2" in out


def test_f3_a_superseded_dose_cited_to_the_continue_line_is_still_the_record() -> None:
    # Metformin went up to 1000 mg today; "500 mg" is the clinic record's, never today's.
    plan = "Increasing Metformin to 1000mg twice daily [S72 E2]. Metformin 500 mg BD [S76 E2]."
    out = _post(ENC2, {"Plan of Care – Current": plan})["Plan of Care – Current"]
    # TASK-1092 w5a N-R19-2 — encounter 1's line S19 states it ("metformin 500 … twice a day"), so
    # it is encounter 1's statement, not the clinic record's; still never today's.
    assert "Encounter 1 (2026-10-19 13:02 UTC): Metformin 500 mg BD [S19 E1]" in out, out
    assert "Earlier record" not in out, out


def test_f3_an_earlier_encounters_line_never_makes_it_today() -> None:
    # Encounter 1's "Fine, at a vastet in ten milligrams at night" is no continuation today.
    plan = "Atorvastatin 10 mg at night [S22 E1]."
    out = _post(ENC2, {"Plan of Care – Current": plan})["Plan of Care – Current"]
    assert "S76" not in out, out


# --- F4 — an answer word and an ASR echo are not note text ---------------------------------------

MEDICATIONS = (
    "Metformin 500 mg twice a day for diabetes and Atorvastatin 10 mg at night [S19 E1]. Fine. At "
    "a vastet in ten milligrams at night [S22 E1]. Yes, it is safe with Metformin and Atorvastatin "
    "[S41 E1]."
)


def test_f4_the_doctors_answer_words_and_the_asr_echo_go() -> None:
    # TASK-1092 w6a F4 (owner rule) — the drug-safety reply is counselling: it moves to the
    # education section word for word (its answer word aside), never dropped.
    both = _post(ENC1, {"Medications": MEDICATIONS, "Patient Education": "Not discussed"})
    out = both["Medications"]
    assert "Fine" not in out, out
    assert "vastet" not in out
    assert "Yes" not in out and "it is safe" not in out.lower()
    assert out == (
        "Metformin 500 mg twice a day for diabetes and Atorvastatin 10 mg at night [S19 E1]."
    )
    assert "It is safe with Metformin and Atorvastatin [S41 E1]." in both["Patient Education"]


def test_f4_an_echo_whose_fact_nothing_else_states_keeps_the_fact() -> None:
    out = _post(ENC1, {"Medications": "Fine. At a vastet in ten milligrams at night [S22 E1]."})
    medications = out["Medications"]
    assert "Fine" not in medications, medications
    assert "[S22 E1]" in medications
    assert "ten milligrams at night" in medications


def test_f4_an_answer_word_before_a_doctors_order_goes_and_the_order_stays() -> None:
    out = _post(ENC1, {"Plan": "Yes, starting Aspirin 75mg once daily after food [S39 E1]."})
    assert out["Plan"] == "Starting Aspirin 75mg once daily after food [S39 E1].", out


# --- F5 — one reading set, written once ----------------------------------------------------------


def test_f5_the_same_reading_set_in_another_order_is_written_once() -> None:
    out = _post(
        ENC2, {"Clinical Examination Updates": "HR 82, BP 146/90 [S71 E2]. BP 146/90, HR 82 [R3]."}
    )
    exam = out["Clinical Examination Updates"]
    assert exam == "HR 82, BP 146/90 [S71 E2].", exam


def test_f5_different_readings_both_stay() -> None:
    text = f"HR 82, BP 146/90 [S71 E2]. Encounter 1 ({E1_TIME}): BP 152/94, HR 88 [S32 E1]."
    out = _post(ENC2, {"Clinical Examination Updates": text})["Clinical Examination Updates"]
    assert "146/90" in out, out


# --- F13 — no dangling fragment -------------------------------------------------------------------


def test_f13_a_dangling_and_fragment_joins_its_sentence() -> None:
    text = (
        "Avoid climbing stairs quickly and heavy exercise until the results [S44 E1]. and tell us "
        "if it continues."
    )
    out = _post(ENC1, {"Patient Education": text})["Patient Education"]
    assert ". and" not in out, out
    assert not any(part.lstrip().startswith("and ") for part in out.split(". ")), out
    assert "[S44 E1]" in out
    assert "tell us if it continues" in out


def test_f13_a_fragment_opening_the_section_is_capitalised() -> None:
    out = _post(ENC1, {"Patient Education": "and avoid heavy exercise [S44 E1]."})
    assert out["Patient Education"] == "Avoid heavy exercise [S44 E1].", out


# --- D14 — the emergency safety net of a stale return is restored on its own ---------------------


def test_d14_the_safety_net_of_a_resulted_return_is_restored_alone() -> None:
    sections = {
        "Plan of Care – Current": "Increasing Metformin to 1000mg twice daily [S72 E2].",
        "Follow-Up & Monitoring Strategy": "Review in 4 weeks with a fasting sugar [S90 E2].",
    }
    out = _final(ENC2, sections)
    note = "\n".join(out.values())
    assert "come back" not in note.lower(), note
    assert "emergency department if the pain comes at rest [S51 E1]" in note, note
    assert note.count("emergency") == 1


def test_d14_a_safety_net_the_note_states_is_not_restored() -> None:
    sections = {
        "Plan of Care – Current": "Increasing Metformin to 1000mg twice daily [S72 E2].",
        "Follow-Up & Monitoring Strategy": (
            "Review in 4 weeks with a fasting sugar [S90 E2]. Go to the emergency department if "
            "the chest pain comes at rest [S51 E1]."
        ),
    }
    note = "\n".join(_final(ENC2, sections).values())
    assert note.count("emergency") == 1, note


def test_d14_a_return_not_yet_resulted_is_restored_whole() -> None:
    out = _final(ENC1, {"Plan": "Aspirin 75mg once daily [S39 E1]."})["Plan"]
    assert "come back to the doctor today with the results" in out.lower() or (
        "come back" in out.lower() and "[S51 E1]" in out
    ), out
    assert out.count("emergency") == 1
