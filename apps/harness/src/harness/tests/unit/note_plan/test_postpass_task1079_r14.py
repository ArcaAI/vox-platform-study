"""The final note's post-pass and coverage, TASK-1079 round-14 fix lane P (local e2e round 14).

Fixtures are the run's own: consultation 01a15384… (encounter 1 new visit 09:36 UTC, encounter 2
revisit 09:41 UTC) — the transcript lines from the ALaaS frames (`e2-R14B.jsonl`: encounter 1's
`encounter.transcript`, encounter 2's final `transcript.segment`s, numbered as the note cites them),
the clinic records and open vitals from the finalize activity's input (`hist-e2v1.json`), and the
revisit v1 note as stored (`note-R14B-v1.md`). Encounter 2's open sent BP 146/90 · HR 82, but the
plan carried no "Vitals measured for the current visit" row: encounter 2 SPOKE a pulse (S66), so the
composer marked the open's set superseded. The document template is owner-frozen. No model is called.

1 — the repair-instruction strip removes the whole copied block: an instruction the model opened
    with "(" ("… occasional [S77 E2] (Facts the draft left out:") takes the "(" and every line it
    listed with it — the v1 note kept "… occasional [S77 E2] (" and six quoted transcript lines. The
    gap that says instructions were removed is never settled away by an unrelated closed gap.
2 — "The nurse checked your blood pressure again. It is 146/90, and your pulse is 82" [S66 E2] is
    this visit's BP: the reading was read off the next sentence. Encounter 1's 152/94 counted as
    this visit's and the gap inverted the two ("states BP 146/90 from an earlier reading but not
    this visit's BP 152/94").
3 — encounter 1's "Pulse is 88 [S32 E1]" does not stand in the revisit's examination when this
    visit measured a pulse (82, spoken in encounter 2) — round 13 did this for the open's results
    only, and this visit had none.
4 — the v1 note kept one earlier record of the three the plan carried. The finalize activity's
    output is the post-passed note (the first draft is not in the history), so this pins that the
    post-pass keeps every dated record a draft writes: the loss is the model's (composer lever).
"""

from __future__ import annotations

from harness.services.note_plan.coverage import (
    check_coverage,
    directive_leak_gap,
    strip_repair_directives,
)
from harness.services.note_plan.postpass import (
    postprocess_note,
    restore_missing_facts,
    settle_coverage,
)
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-19 09:36 UTC"
E2_TIME = "2026-10-19 09:41 UTC"
E1_LEAD = f"Encounter 1 ({E1_TIME})"

CLINIC = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2026-06-20 · BREAST AND ENDOCRINE SURGERY · Dr. ANEESH SUGUNAN · DIABETES CLINIC\n"
    "Type 2 diabetes on metformin 500 mg BD. HbA1c 7.8 %. Advised diet control. Atorvastatin 10 "
    "mg HS started.\n\n"
    "2026-03-03 · NEUROLOGY · Dr. JAMES HOWLETT · PATIENT CASE SHEET\n"
    "Patient reports occasional dizziness. Neurological exam within normal limits. Advised MRI "
    "Brain. MRI not done.\n\n"
    "2025-11-14 · CARDIOLOGY · Dr. SARAH CONNOR · PATIENT CASE SHEET\n"
    "Chief Complaints: ocassional palpitations. Known hypertension, currently on amlodipine 5 mg "
    "once daily (stopped by patient in 2026). BP 138/88. Allergy: penicillin (rash). Plan: review "
    "with reports after lipid profile.",
}
E1_LINES = (
    "[S5 E1 Patient 00:15] For the last two days I have had a tightness in my chest\n"
    "[S6 E1 Patient 00:19] It comes when I climbed the stairs to my office. It is on the second "
    "floor\n"
    "[S8 E1 Patient 00:30] It lasts maybe five minutes and goes away when I sit down. It does not "
    "go to my arm. Sometimes I feel a little shot of breath with it\n"
    "[S17 E1 Patient 01:03] Yes, Penicillin, I get a rash all over my body\n"
    "[S19 E1 Patient 01:14] metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and "
    "Atorvastatin ten milligrams at night\n"
    "[S20 E1 Doctor 01:22] Sorry, did you say at a vastet in 20?\n"
    "[S21 E1 Patient 01:26] No Dr. Ten് മിലഗ്രാം. Only Ten്\n"
    "[S22 E1 Doctor 01:30] Fine, at a vastet in ten milligrams at night\n"
    "[S32 E1 Doctor 02:11] Now let me examine you. The nurse measured your blood pressure at "
    "152/94. and your pulse is 88\n"
    "[S33 E1 Doctor 02:20] Your heart sounds are normal, no murmur. The chest is clear on both "
    "sides. There is no swelling in your legs\n"
    "[S38 E1 Doctor 02:47] I am ordering an ECG and a troponin blood test today, and an HbA1c for "
    "your diabetes\n"
    "[S39 E1 Doctor 02:54] I am also starting Aspirin 75mg once daily after food\n"
    "[S42 E1 Doctor 03:10] Very important if the chest pain comes at rest. Lasts more than 15 "
    "minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait\n"
    "[S44 E1 Doctor 03:28] Please avoid climbing stairs quickly and heavy exercise until we have "
    "the results"
)
S66 = "[S66 E2 Doctor 01:18] The nurse checked your blood pressure again. It is 146/90, and your "
S66_PULSE = "pulse is 82\n"
E2_HEAD = (
    "[S50 E2 Doctor 00:09] Good. Your ECG is normal. No signs of a heart attack.\n"
    "[S51 E2 Doctor 00:13] the troponin is 12, which is normal\n"
    "[S53 E2 Doctor 00:19] Your HbA1c is 9.2%. So your diabetes is not well controlled\n"
    "[S56 E2 Patient 00:36] A little better. I have not climbed stairs since then\n"
    "[S58 E2 Patient 00:44] Only a little when I walked fast from the parking area, it went away in "
    "a minute\n"
    "[S60 E2 Patient 00:53] Yes! after break fast, as you said, no stomach upset.\n"
    "[S63 E2 Patient 01:06] Doctor, should he stop going to the office? he climbs those stairs "
    "every day?\n"
    "[S64 E2 Doctor 01:11] He can go to work.\n"
)
E2_TAIL = (
    "[S67 E2 Doctor 01:25] Because the sugars are high, I am increasing Metformin to 1000mg twice "
    "daily\n"
    "[S68 E2 Doctor 01:32] For the blood pressure, I am starting amlodipine 5mg once daily\n"
    "[S71 E2 Doctor 01:46] Call the clinic\n"
    "[S72 E2 Doctor 01:47] Continue the aspirin and the atorvastatin as before\n"
    "[S73 E2 Doctor 01:51] I am also referring you for a treadmill stress test next week to check "
    "the heart properly\n"
    "[S74 E2 Doctor 01:57] Please cut down on sweets and rice, and walk 30 minutes daily on flat "
    "ground, not stairs\n"
    "[S77 E2 Doctor 02:10] Small portions of fruit are fine, one serving at a time. Mangos are very "
    "sweet, so keep them occasional\n"
    "[S78 E2 Doctor 02:18] Let me explain the medicines once more. Metformin 1,000 milligrams twice "
    "daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a "
    "vastet in 10 milligrams at night\n"
    "[S82 E2 Doctor 02:45] I will write it down for you as well\n"
    "[S86 E2 Doctor 03:02] The cardiology team will tell you, usually you continue everything. "
    "Bring this report with you\n"
    "[S88 E2 Doctor 03:12] Review in 4 weeks with a fasting sugar\n"
    "[S89 E2 Doctor 03:15] Come earlier if the chest pain gets worse, and go to the emergency "
    "department if it comes at rest"
)
E1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the PREVIOUS VISIT",
    "content": E1_LINES,
}


def _e2(s66: str) -> dict[str, str]:
    return {
        "key": "encounter_2",
        "role": "encounter_transcript",
        "label": f"Encounter 2 transcript (revisit, {E2_TIME}, 6 minutes after Encounter 1) — the "
        "CURRENT visit",
        "content": E2_HEAD + s66 + E2_TAIL,
    }


E2 = _e2(S66 + S66_PULSE)
#: The Today block as composed for encounter 2: no "measured for the current visit" row (the open's
#: set was superseded by the pulse encounter 2 spoke).
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": f"Interval since last visit: 6 minutes — from Encounter 1 ({E1_TIME}) to Encounter 2 "
    f"({E2_TIME}) of this consultation.\n"
    "Vitals stated in this consultation: HR 82 bpm [S66 E2]\n"
    f"Vitals stated in Encounter 1 ({E1_TIME}), earlier in this consultation — not the current "
    "visit's: BP 152/94 mmHg [S32 E1], HR 88 bpm [S32 E1]",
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
PLAN = _plan([CLINIC, E1, E2, TODAY], TITLES)

#: The v1 examination as stored (note-R14B-v1.md).
V1_EXAM = (
    "Nurse measured the patient's blood pressure at 146/90 mmHg and pulse is 82 bpm [S66 E2]. "
    "Heart sounds are normal, no murmur. The chest is clear on both sides. "
    f"{E1_LEAD}: There is no swelling in the patient's legs [S33 E1] (\n"
    "Pulse is 88 [S32 E1]."
)
V1_EXAM_CLEAN = (
    "Nurse measured the patient's blood pressure at 146/90 mmHg and pulse is 82 bpm [S66 E2]. "
    "Heart sounds are normal, no murmur. The chest is clear on both sides. "
    f"{E1_LEAD}: There is no swelling in the patient's legs [S33 E1]"
)
PLAN_HEAD = (
    "Increasing Metformin to 1000mg twice daily [S67 E2]. Starting Amlodipine 5mg once daily for "
    "blood pressure [S68 E2]. Referring the patient for a treadmill stress test next week to check "
    "the heart properly [S73 E2]. Mangos are very sweet, so keep them occasional [S77 E2]"
)
#: The quoted transcript lines the v1 plan kept after the cut (note-R14B-v1.md).
LISTED = (
    "Atorvastatin increased to ten milligrams at night [S22 E1].\n"
    "He can go to work [S64 E2].\n"
    "Call the clinic [S71 E2].\n"
    "Let them explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. "
    "-Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a vastet in 10 "
    "milligrams at night [S78 E2].\n"
    "The doctor will write it down for the patient as well [S82 E2].\n"
    "The cardiology team will tell the patient, usually the patient continue everything. Bring this "
    "report with the patient [S86 E2]."
)


def _post(sections: dict[str, str], plan=PLAN) -> dict[str, str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


def _gaps(sections: dict[str, str], plan=PLAN) -> list[str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    result = check_coverage(plan, keyed, {key: [] for key in keyed})
    return [g.detail for g in result.gaps if g.kind == "ungrounded"]


# --- 1 — the copied instruction block goes whole --------------------------------------------------


def test_1_an_instruction_opened_with_a_parenthesis_takes_the_lines_it_listed() -> None:
    raw = f"{PLAN_HEAD} (Facts the draft left out:\n{LISTED}"
    assert strip_repair_directives(raw) == (PLAN_HEAD, True)


def test_1_a_fix_opened_with_a_parenthesis_leaves_no_parenthesis() -> None:
    raw = (
        f"{V1_EXAM_CLEAN} (Fix: Clinical Examination Updates states BP 146/90 from an earlier "
        "reading but not this visit's BP 152/94, which encounter 1's transcript states [S32 E1]; "
        "state it with that label.\nPulse is 88 [S32 E1]."
    )
    assert strip_repair_directives(raw) == (V1_EXAM_CLEAN, True)


def test_1_text_after_the_closing_parenthesis_is_kept() -> None:
    raw = (
        f"{PLAN_HEAD} (Fix: Plan of Care – Current omits the follow-up of Encounter 1 "
        f"({E1_TIME}).) Review in 4 weeks with a fasting sugar [S88 E2]."
    )
    assert strip_repair_directives(raw) == (
        f"{PLAN_HEAD} Review in 4 weeks with a fasting sugar [S88 E2].",
        True,
    )


def test_1_a_block_closed_on_a_later_line_keeps_what_follows_it() -> None:
    raw = (
        f"{PLAN_HEAD} (Facts the draft left out:\n"
        '- plan [S64]: "He can go to work."\n'
        "Call the clinic [S71].)\n"
        "Review in 4 weeks with a fasting sugar [S88 E2]."
    )
    assert strip_repair_directives(raw) == (
        f"{PLAN_HEAD}\nReview in 4 weeks with a fasting sugar [S88 E2].",
        True,
    )


def test_1_a_review_heading_takes_the_lines_it_lists_up_to_a_blank_line() -> None:
    raw = f"{PLAN_HEAD}.\nFacts the draft left out:\n{LISTED}\n\nCall the clinic [S71 E2]."
    assert strip_repair_directives(raw) == (f"{PLAN_HEAD}.\n\nCall the clinic [S71 E2].", True)


def test_1_a_clinical_parenthesis_is_left_as_written() -> None:
    for text in (
        "Aspirin 75mg after breakfast (\nas before) [S72 E2].",
        "Metformin increased (from 500 mg [S67 E2].",
        "Fixation (of the fracture) planned [S9].",
    ):
        assert strip_repair_directives(text) == (text, False)


def test_1_the_v1_plan_after_the_post_pass_has_no_residue() -> None:
    raw = f"{PLAN_HEAD} (Facts the draft left out:\n{LISTED}"
    stripped, _ = strip_repair_directives(raw)
    out = _post({PLAN_OF_CARE: stripped})[PLAN_OF_CARE]
    assert "(" not in out
    assert "ten milligrams" not in out
    assert "Let them explain" not in out


def test_1_the_leak_gap_survives_a_closed_gap_of_the_same_section() -> None:
    # e2e r14 v1: Treatment History kept a "(" residue but no "repeated the repair instructions"
    # gap — another ungrounded gap of that section closed, and the settle dropped both.
    before = {_key(TREATMENT): "Pulse is 120 bpm [S66 E2]."}
    after = {_key(TREATMENT): "Pulse is 82 bpm [S66 E2]."}
    keys = [_key(TREATMENT)]
    first = check_coverage(PLAN, before, {k: [] for k in keys}, checked_keys=keys)
    assert first.gaps, "the fixture needs a gap the post-pass closes"
    leak = directive_leak_gap(PLAN, _key(TREATMENT))
    coverage = first.model_copy(update={"status": "gaps", "gaps": [*first.gaps, leak]})
    settled = settle_coverage(PLAN, coverage, before, after, keys)
    assert leak in settled.gaps
    assert settled.status == "gaps"


# --- 2 — this visit's BP is encounter 2's ----------------------------------------------------------


def test_2_the_v1_examination_has_no_inverted_bp_gap() -> None:
    gaps = _gaps({EXAM: V1_EXAM_CLEAN})
    assert not [g for g in gaps if "BP" in g], gaps


def test_2_encounter_1s_bp_alone_is_the_earlier_reading() -> None:
    gaps = _gaps({EXAM: "Blood pressure 152/94 mmHg, pulse 82 bpm [S32 E1, S66 E2]."})
    assert any(
        "states BP 152/94 from an earlier reading but not this visit's BP 146/90" in g
        and "encounter 2's transcript" in g
        and "[S66 E2]" in g
        for g in gaps
    ), gaps


def test_2_a_bp_value_encounter_2_states_is_never_an_earlier_reading() -> None:
    # The same value spoken in encounter 2 without "blood pressure" on its line.
    plan = _plan(
        [CLINIC, E1, _e2("[S66 E2 Doctor 01:18] It is 146/90, and your pulse is 82\n"), TODAY],
        TITLES,
    )
    gaps = _gaps({EXAM: V1_EXAM_CLEAN}, plan)
    assert not [g for g in gaps if "146/90 from an earlier reading" in g], gaps


def test_2_the_measured_row_marks_this_visits_bp_too() -> None:
    today = {
        **TODAY,
        "content": TODAY["content"]
        + f"\nVitals measured for the current visit (Encounter 2, {E2_TIME}), sent by the clinic "
        "at its start: BP 146/90 mmHg · HR 82 bpm [R1] — this visit's readings.",
    }
    results = {
        "key": "results",
        "role": "results",
        "label": "Results",
        "content": "[R1] Measured vitals: BP 146/90 mmHg · HR 82 bpm",
    }
    plan = _plan([CLINIC, results, E1, _e2(""), today], TITLES)
    gaps = _gaps({EXAM: "BP 146/90 mmHg, HR 82 bpm [R1]."}, plan)
    assert not [g for g in gaps if "BP" in g], gaps


# --- 3 — an earlier encounter's reading leaves this visit's examination ----------------------------


def test_3_encounter_1s_pulse_leaves_the_revisit_examination() -> None:
    out = _post({EXAM: V1_EXAM_CLEAN + "\nPulse is 88 [S32 E1]."})[EXAM]
    assert "88" not in out
    assert "146/90 mmHg and pulse is 82 bpm [S66 E2]" in out
    assert "no swelling in the patient's legs [S33 E1]" in out


def test_3_encounter_1s_led_reading_leaves_too() -> None:
    out = _post(
        {EXAM: f"BP 146/90 mmHg, pulse 82 bpm [S66 E2]. {E1_LEAD}: BP 152/94 mmHg, pulse 88 bpm."}
    )[EXAM]
    assert out == "BP 146/90 mmHg, pulse 82 bpm [S66 E2]."


def test_3_an_earlier_pulse_stays_when_this_visit_measured_none() -> None:
    plan = _plan([CLINIC, E1, _e2(S66 + "\n"), TODAY], TITLES)
    out = _post({EXAM: "BP 146/90 mmHg [S66 E2]. Pulse is 88 [S32 E1]."}, plan)[EXAM]
    assert "Pulse is 88 [S32 E1]" in out


def test_3_and_after_the_restore() -> None:
    keyed = {_key(EXAM): V1_EXAM_CLEAN + "\nPulse is 88 [S32 E1]."}
    out = postprocess_note(PLAN, keyed, list(keyed)).sections
    out, _ = restore_missing_facts(PLAN, out, list(keyed))
    assert "88" not in out[_key(EXAM)]


# --- 4 — every earlier record a draft writes survives the post-pass --------------------------------


def test_4_the_three_clinic_records_survive_the_revisit_post_pass() -> None:
    draft = (
        "Allergies: Penicillin with a rash [S17 E1]. Earlier record (2026-06-20): Type 2 diabetes "
        "on metformin 500 mg BD; HbA1c 7.8%; advised diet control; Atorvastatin 10 mg HS started. "
        "Earlier record (2026-03-03): Occasional dizziness; MRI Brain advised, not done. Earlier "
        "record (2025-11-14): Known hypertension, on amlodipine 5 mg once daily (stopped by "
        "patient in 2026); BP 138/88. Metformin increased to 1000mg twice daily [S67 E2]."
    )
    keyed = {_key(TREATMENT): draft}
    out = postprocess_note(PLAN, keyed, list(keyed)).sections
    out, _ = restore_missing_facts(PLAN, out, list(keyed))
    for date in ("2026-06-20", "2026-03-03", "2025-11-14"):
        assert f"Earlier record ({date})" in out[_key(TREATMENT)], date
