"""The final note's post-pass and restore, TASK-1079 round-15 fix lane P (local e2e round 15).

Fixtures are the run's own: consultation 01a15403… (encounter 1 new visit 11:54 UTC, encounter 2
revisit 11:59 UTC) — encounter 1's lines from the `encounter.transcript` frame of `e2-R15B.jsonl`,
encounter 2's final `transcript.segment`s numbered as the note cites them (S53…), the clinic
records of the finalize input, and the revisit v1 note as stored (`note-R15B-v1.md`). The Today
block carries the ledger rows the code-built "Today's Recorded Facts" box listed for encounter 2
("Yes! After break fast, as you said, no stomach upset." as a MEDICATION) and encounter 1's pulse
row. The document template is owner-frozen. No model is called.

1 — "The patient's pulse is 88 [S36 E1]." on its own line under the revisit's examination,
    although encounter 2 states "your pulse is 82" [S71 E2]: not the round-14 rule's phrasing —
    the post-pass took it out, and the restore (`_restore_today_lines`, encounter 1's non-critical
    ``vital`` row) wrote it back in. The restore keeps the post-pass's rule.
2 — patient / companion speech copied as clinical text: "Yes! After break fast, as the patient
    said, no stomach upset [S65 E2]" (Treatment History — the ledger row restored verbatim) and
    "Doctor, should he stop going to the office? he climbs those stairs every day? [S68 E2]" (Plan).
    A question, or an utterance a patient line opens with "Yes!" / "Doctor," is not note content:
    dropped by the post-pass and never restored; a question never stays in a plan section.
3 — "I am also referring you for a treadmill stress test next week …" [S77 E2] was in no version's
    plan: a spoken referral / order of the current encounter that no section states is restored
    into the plan, like "come back with the results".
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-19 11:54 UTC"
E2_TIME = "2026-10-19 11:59 UTC"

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
    "[S5 E1 Patient 00:15] For the last two days I have had a tightness in my chest. It comes when "
    "I climbed the stairs to my office. It is on the second floor\n"
    "[S19 E1 Patient 01:03] Yes, Penicillin, I get a rash all over my body\n"
    "[S36 E1 Doctor 02:13] The nurse measured your blood pressure at 152/94, and your pulse is 88\n"
    "[S37 E1 Doctor 02:19] Your heart sounds are normal, no murmur. The chest is clear on both "
    "sides. There is no swelling in your legs\n"
    "[S42 E1 Doctor 02:46] I am ordering an ECG and a troponin blood test today, and an HbA1c for "
    "your diabetes\n"
    "[S43 E1 Doctor 02:53] I am also starting Aspirin 75mg once daily after food\n"
    "[S51 E1 Doctor 03:27] Please come back to me today with the results"
)
E2_LINES = (
    "[S56 E2 Doctor 00:18] Good. Your ECG is normal. No signs of a heart attack. The troponin is "
    "12, which is normal.\n"
    "[S58 E2 Doctor 00:27] Your HbA1c is 9.2%. So your diabetes is not well controlled.\n"
    "[S59 E2 Patient 00:33] I have not been careful with sweets recently, I must admit.\n"
    "[S63 E2 Patient 00:50] Only a little when I walked fast from the parking area, it went away "
    "in a minute\n"
    "[S64 E2 Doctor 00:55] Did you take the aspirin this morning?\n"
    "[S65 E2 Patient 00:58] Yes! After break fast, as you said, no stomach upset.\n"
    "[S67 E2 Patient 01:05] No, nothing like that\n"
    "[S68 E2 Patient 01:09] Doctor, should he stop going to the office? he climbs those stairs "
    "every day?\n"
    "[S69 E2 Doctor 01:13] He can go to work.\n"
    "[S70 E2 Doctor 01:15] But please use the lift for now, and no rushing on the stairs until the "
    "stress test.\n"
    "[S71 E2 Doctor 01:21] The nurse checked your blood pressure again. It is 146/90, and your "
    "pulse is 82\n"
    "[S72 E2 Doctor 01:35] Because the sugars are high, I am increasing Metformin to 1000mg twice "
    "daily\n"
    "[S73 E2 Doctor 01:40] For the blood pressure, I am starting amlodipine 5mg once daily\n"
    "[S76 E2 Doctor 01:55] Continue the aspirin and the atorvastatin as before\n"
)
REFERRAL = (
    "[S77 E2 Doctor 01:59] I am also referring you for a treadmill stress test next week to check "
    "the heart properly\n"
)
E2_TAIL = (
    "[S78 E2 Doctor 02:05] Please cut down on sweets and rice and walk 30 minutes daily on flat "
    "ground, not stairs\n"
    "[S87 E2 Patient 02:44] Okay, and the stress test. Do I need to stop any tablets before it?\n"
    "[S90 E2 Doctor 02:58] Review in 4 weeks with a fasting sugar\n"
    "[S91 E2 Doctor 03:01] Come earlier if the chest pain gets worse, and go to the emergency "
    "department if it comes at rest"
)
E1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the PREVIOUS VISIT",
    "content": E1_LINES,
}


def _e2(content: str) -> dict[str, str]:
    return {
        "key": "encounter_2",
        "role": "encounter_transcript",
        "label": f"Encounter 2 transcript (revisit, {E2_TIME}, 5 minutes after Encounter 1) — the "
        "CURRENT visit",
        "content": content,
    }


E2 = _e2(E2_LINES + REFERRAL + E2_TAIL)
#: The Today block for encounter 2: the ledger rows the Recorded Facts box listed (a patient's
#: "Yes! …" filed as a medication), and encounter 1's pulse row.
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": f"Interval since last visit: 5 minutes — from Encounter 1 ({E1_TIME}) to Encounter 2 "
    f"({E2_TIME}) of this consultation.\n"
    "Vitals stated in this consultation: HR 82 bpm [S71 E2]\n"
    "E1-F9 vital: your pulse is 88 [S36 E1]\n"
    "E2-F6 medication: Yes! After break fast, as you said, no stomach upset. [S65 E2]\n"
    "E2-F7 medication: Amlodipine 5mg once in the morning. [S73 E2]",
}
TITLES = [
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
EXAM = "Clinical Examination Updates"
TREATMENT = "Treatment History & Response"
PLAN_OF_CARE = "Plan of Care – Current"
FOLLOW_UP = "Follow-Up & Monitoring Strategy"
EDUCATION = "Patient Education & Consent"
PLAN = _plan([CLINIC, E1, E2, TODAY], TITLES)

#: The v1 sections as stored (note-R15B-v1.md), before the stray lines the restore appended.
V1_EXAM = (
    "Nurse checked blood pressure again: 146/90, and pulse is 82 [S71 E2]. Heart sounds are "
    "normal, no murmur. The chest is clear on both sides. Encounter 1 (2026-10-19 11:54 UTC): There "
    "is no swelling in the patient's legs [S37 E1]."
)
V1_TREATMENT = (
    "Earlier record (2026-06-20): Type 2 diabetes on metformin 500 mg BD with HbA1c 7.8%; Advised "
    "diet control. Atorvastatin 10 mg HS started."
)
V1_PLAN = (
    "Increasing Metformin to 1000mg twice daily with meals [S72 E2] for blood sugar control, "
    "starting amlodipine 5mg once in the morning for blood pressure [S73 E2], and continuing "
    "aspirin 75mg after breakfast and atorvastatin at night as before [S76 E2]. Patient advised to "
    "cut down on sweets and rice and walk 30 minutes daily on flat ground, not stairs [S78 E2]."
)
V1_FOLLOW_UP = (
    "Review in 4 weeks with a fasting sugar [S90 E2]. Come earlier if the chest pain gets worse, "
    "and go to the emergency department if it comes at rest [S91 E2]."
)
V1_EDUCATION = (
    "Patient advised to use the lift for now, and no rushing on the stairs until the stress test "
    "[S70 E2]."
)
QUESTION = "Doctor, should he stop going to the office? he climbs those stairs every day? [S68 E2]."
YES_QUOTE = "Yes! After break fast, as the patient said, no stomach upset [S65 E2]."


def _final(sections: dict[str, str], plan=PLAN) -> dict[str, str]:  # type: ignore[no-untyped-def]
    """The executor's order: the post-pass, then the ledger / transcript restore."""
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    out, _ = restore_missing_facts(plan, out, list(keyed))
    return {title: out[_key(title)] for title in sections}


def _v1(**changes: str) -> dict[str, str]:
    sections = {
        EXAM: V1_EXAM,
        TREATMENT: V1_TREATMENT,
        PLAN_OF_CARE: V1_PLAN,
        FOLLOW_UP: V1_FOLLOW_UP,
        EDUCATION: V1_EDUCATION,
    }
    sections.update({title: changes[_key(title)] for title in sections if _key(title) in changes})
    return sections


# --- 1 — encounter 1's pulse is not restored into today's examination ------------------------------


def test_1_encounter_1s_pulse_row_is_not_restored_into_the_revisit_examination() -> None:
    out = _final(_v1())[EXAM]
    assert "88" not in out, out
    assert "pulse is 82 [S71 E2]" in out


def test_1_the_model_written_line_goes_and_stays_gone() -> None:
    out = _final(
        _v1(clinical_examination_updates=f"{V1_EXAM}\nThe patient's pulse is 88 [S36 E1].")
    )
    assert "88" not in out[EXAM], out[EXAM]


def test_1_an_earlier_pulse_is_restored_when_this_visit_measured_none() -> None:
    plan = _plan(
        [
            CLINIC,
            E1,
            _e2(E2_LINES.replace(", and your pulse is 82", "") + REFERRAL + E2_TAIL),
            {
                **TODAY,
                "content": TODAY["content"].replace("HR 82 bpm [S71 E2]", "BP 146/90 [S71 E2]"),
            },
        ],
        TITLES,
    )
    exam = "Nurse checked blood pressure again: 146/90 [S71 E2]."
    out = _final(_v1(clinical_examination_updates=exam), plan)[EXAM]
    assert "pulse is 88 [S36 E1]" in out, out


# --- 2 — patient speech is not note text --------------------------------------------------------


def test_2_the_patients_yes_row_is_not_restored_as_a_medication() -> None:
    out = _final(_v1())
    assert "Yes!" not in "\n".join(out.values()), out[TREATMENT]
    assert "break fast" not in out[TREATMENT]


def test_2_a_copied_yes_quote_goes_from_the_model_text() -> None:
    out = _final(_v1(treatment_history_response=f"{V1_TREATMENT}\n{YES_QUOTE}"))[TREATMENT]
    assert "Yes!" not in out
    assert "Earlier record (2026-06-20)" in out


def test_2_a_companions_question_never_stays_in_the_plan() -> None:
    out = _final(_v1(plan_of_care_current=f"{V1_PLAN}\n{QUESTION}\nHe can go to work [S69 E2]."))
    plan_text = out[PLAN_OF_CARE]
    assert "?" not in plan_text, plan_text
    assert "should he stop going" not in plan_text
    # The doctor's answer is the plan's.
    assert "He can go to work [S69 E2]." in plan_text
    assert "Increasing Metformin to 1000mg" in plan_text


def test_2_a_question_cited_to_a_patient_line_goes_from_any_section() -> None:
    quoted = "Do I need to stop any tablets before it? [S87 E2]."
    out = _final(_v1(patient_education_consent=f"{V1_EDUCATION} {quoted}"))[EDUCATION]
    assert "?" not in out
    assert "until the stress test [S70 E2]" in out


def test_2_a_reported_patient_statement_stays() -> None:
    text = (
        "Patient admits to not being careful with sweets recently [S59 E2]. Patient reports only a "
        "little tightness when walking fast from the parking area [S63 E2]."
    )
    sections = {"Presenting Complaints & Updates": text}
    keyed = {_key(t): v for t, v in sections.items()}
    out = postprocess_note(PLAN, keyed, list(keyed)).sections
    assert out[_key("Presenting Complaints & Updates")] == text


def test_2_a_query_diagnosis_is_not_a_question() -> None:
    text = "? Stable angina, to rule out acute coronary syndrome [S56 E2]."
    keyed = {_key("New Findings & Complications"): text}
    out = postprocess_note(PLAN, keyed, list(keyed)).sections
    assert "Stable angina" in out[_key("New Findings & Complications")]


# --- 3 — the spoken referral reaches the plan -----------------------------------------------------


def test_3_the_stress_test_referral_is_restored_into_the_plan() -> None:
    out = _final(_v1())[PLAN_OF_CARE]
    assert "treadmill stress test" in out, out
    assert "[S77 E2]" in out
    assert out.count("treadmill") == 1


def test_3_a_referral_the_note_states_is_not_restored_twice() -> None:
    plan_text = f"{V1_PLAN} Referred for a treadmill stress test next week [S77 E2]."
    out = _final(_v1(plan_of_care_current=plan_text))[PLAN_OF_CARE]
    assert out.count("stress test") == 1, out


def test_3_a_referral_stated_in_another_section_is_not_restored() -> None:
    education = f"{V1_EDUCATION} Stress test referral to cardiology arranged [S77 E2]."
    out = _final(_v1(patient_education_consent=education))
    assert "treadmill" not in out[PLAN_OF_CARE], out[PLAN_OF_CARE]


def test_3_the_stress_test_named_without_a_referral_still_restores_it() -> None:
    # v1: Patient Education names "the stress test" (the lift advice) — not the referral.
    out = _final(_v1())
    assert "until the stress test [S70 E2]" in out[EDUCATION]
    # TASK-1096 P1 — the clinician's "I am also referring you for …" is written as the action.
    assert "Referred for a treadmill stress test" in out[PLAN_OF_CARE]


def test_3_an_earlier_encounters_order_is_not_restored_into_todays_plan() -> None:
    out = _final(_v1())[PLAN_OF_CARE]
    assert "troponin" not in out
    assert "[S42 E1]" not in out


def test_3_a_patients_mention_of_the_test_is_no_referral() -> None:
    plan = _plan([CLINIC, E1, _e2(E2_LINES + E2_TAIL), TODAY], TITLES)
    out = _final(_v1(), plan)[PLAN_OF_CARE]
    assert "stress test" not in out, out


def _complaints(text: str) -> str:
    key = _key("Presenting Complaints & Updates")
    return postprocess_note(PLAN, {key: text}, [key]).sections[key]


def test_2_an_answer_word_before_a_statement_goes_and_the_statement_stays() -> None:
    # "No, no family history …" — the lead is the answer, the statement carries its own negation.
    out = _complaints("No, the tightness went away in a minute [S63 E2].")
    assert out == "The tightness went away in a minute [S63 E2]."


def test_2_a_companions_vocative_before_a_statement_goes() -> None:
    out = _complaints("Doctor, he climbs those stairs every day [S68 E2].")
    assert out == "He climbs those stairs every day [S68 E2]."


def test_2_a_bare_answer_word_takes_its_utterance_with_it() -> None:
    out = _complaints(f"Patient admits to not being careful with sweets [S59 E2]. {YES_QUOTE}")
    assert out == "Patient admits to not being careful with sweets [S59 E2]."
