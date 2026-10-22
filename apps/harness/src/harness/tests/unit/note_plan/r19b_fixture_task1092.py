"""TASK-1092 wave-5 lane A — the round-19 RERUN scripted consultation, as the note plan carried it.

Consultation ``01a1627b-9766-7215-b294-2a75806dfaad`` (ArcaAI tenant, workflow
``arcaai-bren-consultation``): encounter 1 new visit 07:20 UTC, encounter 2 revisit 07:26 UTC, then
a section regenerate, a whole regenerate (v3) and two clinician edits (v4, v5). Both encounters got
fact ledgers in this run.

The transcript lines are the run's own final segments (``.e2e-tools/t1079/r14/out/e2-R19BB.jsonl``:
encounter 1 as its ``encounter.transcript`` replay, encounter 2 as its final ``transcript.segment``
frames), numbered as the notes cite them: S-number = position + 1 in encounter 1, encounter 2
continuing after its 40 segments (S41 = encounter 2's first). The clinic records are the synthetic
patient's three case sheets (as rounds 17 – 19). The Today / previous-plan ledger rows are written
from the stored notes' "Today's Recorded Facts" (the ledger item itself is not in the evidence). The
note texts are ``note-R19BA-v1.md`` (encounter 1), ``note-R19BB-v1.md`` and
``note-R19BB-whole-regen.md`` / ``note-R19BB-v4.md``. The document templates are owner-frozen.

Not a test module: the wave-5 lane-A tests import it.
"""

from __future__ import annotations

from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan import r17c_fixture_task1092 as r17
from harness.tests.unit.note_plan import r18_fixture_task1092 as r18
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-22 07:20 UTC"
E2_TIME = "2026-10-22 07:26 UTC"
E1_LEAD = f"Encounter 1 ({E1_TIME})"

CLINIC = r17.CLINIC
E1_LINES = (
    "[S1 E1 Doctor 00:00] Good Morning\n"
    "[S2 E1 Doctor 00:01] Please have a seat. How are you today?\n"
    "[S3 E1 Patient 00:03] Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning\n"
    "[S4 E1 Doctor 00:10] It always is at this hour. So, what brings you in today?\n"
    "[S5 E1 Patient 00:15] For the last two days I have had a tightness in my chest. It comes when I climbed the stairs to my office. It is on the second floor\n"
    "[S6 E1 Doctor 00:25] How long does the tightness last, and does it go anywhere, to your arm or jaw?\n"
    "[S7 E1 Patient 00:31] It lasts maybe five minutes and goes away when I sit down, it does not go to my arm. Sometimes I feel a little shot of breath with it\n"
    "[S8 E1 Doctor 00:41] Any sweating, palpitations, or fainting with these episodes\n"
    "[S9 E1 Patient 00:46] No sweating and no fainting, palpitations, no\n"
    "[S10 E1 Doctor 00:51] Have you had any chest pain at rest?\n"
    "[S11 E1 Doctor 00:54] or at night while sleeping\n"
    "[S12 E1 Patient 00:56] No, only when I walk fast or climb\n"
    "[S13 E1 Doctor 01:00] Okay, do you have any allergies to medicines?\n"
    "[S14 E1 Patient 01:04] Yes, Penicillin, I get a rash all over my body\n"
    "[S15 E1 Doctor 01:08] Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?\n"
    "[S16 E1 Patient 01:15] metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night\n"
    "[S17 E1 Doctor 01:23] Sorry, did you say at a vastet in 20?\n"
    "[S18 E1 Patient 01:26] No Dr. Tenn് മില്ലഗ്രാം. Only Tenn്\n"
    "[S19 E1 Doctor 01:30] Fine. At a vastet in ten milligrams at night, do you smoke or drink alcohol?\n"
    "[S20 E1 Patient 01:36] I stopped smoking five years ago. I drink only occasionally at weddings\n"
    "[S21 E1 Doctor 01:43] Is there any family history of heart disease?\n"
    "[S22 E1 Doctor 01:46] Like your parents or brothers having heart attacks?\n"
    "[S23 E1 Patient 01:50] No, no family history of heart disease. My mother had diabetes\n"
    "[S24 E1 Patient 01:56] Doctor, he also gets breathless at night sometimes. I have noticed it\n"
    "[S25 E1 Doctor 02:01] Thank you. That is helpful. Do you need extra pillows to sleep?\n"
    "[S26 E1 Patient 02:07] No, one pillow is enough. The breathlessness at night is rare\n"
    "[S27 E1 Doctor 02:12] Now let me examine you. The nurse measured your blood pressure at 152/94. and your pulse is 88\n"
    "[S28 E1 Doctor 02:20] Your heart sounds are normal, no murmur. The chest is clear on both sides. There is no swelling in your legs\n"
    "[S29 E1 Doctor 02:28] So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious. But we must rule out the heart first\n"
    "[S30 E1 Patient 02:40] Is it a heart attack?\n"
    "[S31 E1 Patient 02:42] Dr\n"
    "[S32 E1 Doctor 02:43] I do not think you are having a heart attack now, but we need tests. . I am ordering an ECG and a troponin blood test today and an HbA1c for your diabetes\n"
    "[S33 E1 Doctor 02:55] I am also starting Aspirin 75mg once daily after food\n"
    "[S34 E1 Patient 03:01] Okay. Is Aspirin safe with my other tablets?\n"
    "[S35 E1 Doctor 03:05] Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast\n"
    "[S36 E1 Doctor 03:11] Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait\n"
    "[S37 E1 Patient 03:23] Understood. I will go to the emergency department if that happens\n"
    "[S38 E1 Doctor 03:28] Please avoid climbing stairs quickly and heavy exercise until we have the results\n"
    "[S39 E1 Doctor 03:34] Please come back to me today with the results\n"
    "[S40 E1 Patient 03:37] Thank you, Dr. I will come back after the tests"
)
E2_LINES = (
    "[S41 E2 Doctor 00:00] Welcome back\n"
    "[S42 E2 Doctor 00:01] Please sit down. Did the tests go smoothly?\n"
    "[S43 E2 Patient 00:04] Yes, Dr., It took some time at the lab, but it is done.\n"
    "[S44 E2 Doctor 00:08] Good. Your ECG is normal. No signs of a heart attack\n"
    "[S45 E2 Doctor 00:13] the troponin is 12, which is normal\n"
    "[S46 E2 Patient 00:16] That is a relief\n"
    "[S47 E2 Doctor 00:18] Your HbA1c is 9.2%\n"
    "[S48 E2 Doctor 00:21] So your diabetes is not well controlled\n"
    "[S49 E2 Patient 00:24] I have not been careful with sweets recently, I must admit\n"
    "[S50 E2 Doctor 00:29] I understand\n"
    "[S51 E2 Doctor 00:31] How is the chest tightness since this morning?\n"
    "[S52 E2 Patient 00:34] A little better. I have not climbed stairs since then\n"
    "[S53 E2 Doctor 00:39] Any tightness at all while walking from the lab to here\n"
    "[S54 E2 Patient 00:42] Only a little when I walked fast from the parking area, it went away in a minute\n"
    "[S55 E2 Doctor 00:49] Did you take the aspirin this morning?\n"
    "[S56 E2 Patient 00:52] Yes! After breakfast, as you said, no stomach upset\n"
    "[S57 E2 Doctor 00:57] Good. Any black stools or bleeding gums since starting it?\n"
    "[S58 E2 Patient 01:01] No, nothing like that\n"
    "[S59 E2 Patient 01:04] Doctor, should he stop going to the office he climbs those stairs every day\n"
    "[S60 E2 Doctor 01:10] He can go to work\n"
    "[S61 E2 Doctor 01:12] But please use the lift for now, and no rushing on the stairs until the stress test\n"
    "[S62 E2 Doctor 01:17] The nurse checked your blood pressure again. It is 146/90, and your pulse is 82\n"
    "[S63 E2 Doctor 01:25] Because the sugars are high, I am increasing Metformin to 1000mg twice daily\n"
    "[S64 E2 Doctor 01:31] For the blood pressure, I am starting amlodipine 5mg once daily\n"
    "[S65 E2 Patient 01:37] Will the amlodipine make me dizzy?\n"
    "[S66 E2 Doctor 01:40] Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic\n"
    "[S67 E2 Doctor 01:47] Continue the aspirin and the atorvastatin as before\n"
    "[S68 E2 Doctor 01:51] I am also referring you for a treadmill stress test next week to check the heart properly\n"
    "[S69 E2 Doctor 01:57] Please cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs\n"
    "[S70 E2 Patient 02:05] Doctor, can I still eat fruits?\n"
    "[S71 E2 Patient 02:07] My wife says mangoes are bad for sugar\n"
    "[S72 E2 Doctor 02:11] Small portions of fruit are fine, one serving at a time. Mangos are very sweet\n"
    "[S73 E2 Doctor 02:16] So keep them occasional\n"
    "[S74 E2 Doctor 02:18] Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast\n"
    "[S75 E2 Doctor 02:31] at a vastet in 10 milligrams at night\n"
    "[S76 E2 Patient 02:34] metformin വ തൗസണ്ട് ട്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ് Aspirin after breakfast at atorvastatin at night\n"
    "[S77 E2 Patient 02:43] correct\n"
    "[S78 E2 Doctor 02:44] Exactly right\n"
    "[S79 E2 Doctor 02:46] I will write it down for you as well\n"
    "[S80 E2 Doctor 02:49] If you get diarrhea or stomach pain with the higher Metformin dose, take it in the middle of the meal. and tell us if it continues\n"
    "[S81 E2 Patient 02:57] Okay, and the stress test. Do I need to stop any tablets before it?\n"
    "[S82 E2 Doctor 03:03] The cardiology team will tell you, usually you continue everything. Bring this report with you\n"
    "[S83 E2 Patient 03:10] ഓക്കേ ഡോക്ടർ, when should I come back?\n"
    "[S84 E2 Doctor 03:13] Review in 4 weeks with a fasting sugar\n"
    "[S85 E2 Doctor 03:16] Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest\n"
    "[S86 E2 Patient 03:22] Thank you very much, Dr"
)
E1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the PREVIOUS VISIT",
    "content": E1_LINES,
}
E2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": f"Encounter 2 transcript (revisit, {E2_TIME}, 6 minutes after Encounter 1) — the "
    "CURRENT visit",
    "content": E2_LINES,
}
#: Encounter 1 as its own (new-visit) note read it: the only encounter, so the current one.
E1_ONLY = {**E1, "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the CURRENT visit"}
RESULTS = r18.RESULTS
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Interval since last visit: 6 minutes — from Encounter 1 "
    f"({E1_TIME}) to Encounter 2 ({E2_TIME}) of this consultation.\n"
    "Vitals stated in this consultation: BP 146/90 mmHg [S62 E2] · HR 82 bpm [S62 E2]\n"
    "E2-F5 dose_change: I am increasing Metformin to 1000mg twice daily. [S63 E2]\n"
    "E2-F6 medication: I am starting amlodipine 5mg once daily. [S64 E2]\n"
    "E2-F7 medication: Continue the aspirin and the atorvastatin as before. [S67 E2]\n"
    "E2-F8 medication: Aspirin 75mg after breakfast. [S74 E2]\n"
    "E1-F3 allergy: allergic to penicillin with a rash. [S14 E1]\n"
    "E1-F4 medication: Atorvastatin ten milligrams at night. [S16 E1]\n"
    "E1-F12 medication: I am also starting Aspirin 75mg once daily after food. [S33 E1]",
}
PREVIOUS_PLAN = {
    "key": "previous_plan",
    "role": "encounter_ledger",
    "label": f"Previous plan (Encounter 1, {E1_TIME}) — what the current visit reviews",
    "content": "E1-F14 order: I am ordering an ECG and a troponin blood test today and an HbA1c "
    "for your diabetes [S32 E1]\n"
    "E1-F15 medication: I am also starting Aspirin 75mg once daily after food [S33 E1]\n"
    "E1-F18 follow_up: Please come back to me today with the results [S39 E1]",
}
TITLES = r17.TITLES
E1_TITLES = r17.E1_TITLES
KEYS = r17.KEYS
E1_KEYS = r17.E1_KEYS
REVIEW = r17.REVIEW
COMPLAINTS = r17.COMPLAINTS
EXAM = r17.EXAM
TH = r17.TH
FINDINGS = r17.FINDINGS
PLAN_KEY = r17.PLAN_KEY
EDUCATION = r17.EDUCATION
FOLLOW_UP = _key("Follow-Up & Monitoring Strategy")
HOI = r17.HOI
MEDS = r17.MEDS
E1_TH = _key("Treatment History")
E1_PLAN = _key("Plan of Care")
E1_EDUCATION = _key("Patient Education & Consent")


def plan() -> NotePlanV1:
    """Encounter 2's (the revisit's) note plan, with both encounters' ledger rows."""
    return _plan([CLINIC, E1, E2, RESULTS, TODAY, PREVIOUS_PLAN], TITLES)


def plan_e1() -> NotePlanV1:
    """Encounter 1's (the new visit's) note plan."""
    return _plan([CLINIC, E1_ONLY], E1_TITLES)


def whole(**sections: str) -> dict[str, str]:
    return {key: sections.get(key, "Not discussed") for key in KEYS}


# --- the notes as stored ------------------------------------------------------------------------

#: ``note-R19BA-v1.md`` — encounter 1's Treatment History (N-R19-5: existing meds "started").
E1_TH_TEXT = (
    "Metformin 500 mg BD for type 2 diabetes and Atorvastatin 10 mg at night started [S16 E1]."
)
#: ``note-R19BA-v1.md`` — encounter 1's Plan of Care and Patient Education (N-R19-8: the orphan).
E1_PLAN_TEXT = (
    "Ordering an ECG and a troponin blood test today and an HbA1c for diabetes [S32 E1]. Starting "
    "Aspirin 75mg once daily after food [S33 E1]. Very important if chest pain comes at rest. Lasts "
    "more than 15 minutes, or feel sweaty or faint, go straight to the emergency department [S36 "
    "E1]. Please avoid climbing stairs quickly and heavy exercise until we have the results [S38 "
    "E1]. Come back with results today [S39 E1]."
)
E1_EDUCATION_TEXT = "Do not wait [S36 E1]."

#: ``note-R19BB-v1.md`` — Review of Previous Plan & Adherence (N-R19-2: aspirin started at
#: encounter 1 labelled as the 2025-11-14 record; D9: the bracketed heading lead).
V1_REVIEW = (
    "Review of previous plan (Encounter 1, 2026-10-22 07:20 UTC): Order for ECG and troponin blood "
    "test today and an HbA1c for diabetes [S32 E1]. Plan to avoid climbing stairs quickly and "
    "heavy exercise until results are available [S38 E1]. Very important if the chest pain comes "
    "at rest [S85 E2]. Lasts more than 15 minutes, or the patient feels sweaty or faint, go "
    "straight to the emergency department. Do not wait [S36 E1]. Earlier record (2025-11-14): Take "
    "Aspirin 75mg once daily after food."
)
#: ``note-R19BB-v1.md`` — Treatment History & Response (F3: today's aspirin in the earlier-record
#: clause).
V1_TH = (
    "Allergies: Penicillin with a rash [S14 E1]. Current medications include Metformin 1000mg "
    "twice daily [S63 E2]. Earlier record (2026-06-20): Atorvastatin ten milligrams at night, and "
    "Aspirin 75mg after breakfast [S74 E2]; Type 2 diabetes on metformin 500 mg BD; Advised diet "
    "control.\nAtorvastatin ten milligrams at night [S16 E1]."
)
#: ``note-R19BB-v1.md`` — Plan of Care – Current (N-R19-7: the fruit advice, paraphrased).
V1_PLAN = (
    "Increasing Metformin to 1000mg twice daily [S63 E2]. Starting amlodipine 5mg once daily for "
    "blood pressure control [S64 E2]. Continue Aspirin 75mg after breakfast and Atorvastatin at "
    "night as before [S67 E2, S74 E2]. Referring for a treadmill stress test next week to check "
    "the heart properly [S68 E2]. But please use the lift for now, and no rushing on the stairs "
    "until the stress test [S61 E2]. Please cut down on sweets and rice, and walk 30 minutes daily "
    "on flat ground, not stairs [S69 E2]. Small portions of fruit are fine, one serving at a time; "
    "keep them occasional (e.g., mangoes) [S72 E2, S73 E2]."
)

#: ``note-R19BB-whole-regen.md`` (v3) — Review of Previous Plan & Adherence (D9: the bracketed lead).
V3_REVIEW = (
    "Review of previous plan (Encounter 1, 2026-10-22 07:20 UTC): Order: ordering an ECG and a "
    "troponin blood test today and an HbA1c for the patient's diabetes [S32 E1]. Plan: Take it "
    "after breakfast [S35 E1]. Plan: Very important if the chest pain comes at rest. Lasts more "
    "than 15 minutes, or the patient feels sweaty or faint, go straight to the emergency department "
    "[S36 E1]. Plan: Please avoid climbing stairs quickly and heavy exercise until we have the "
    "results [S38 E1]. Adherence review: Aspirin was taken after breakfast as advised [S56 E2]. "
    "Metformin dose increased to 1000mg twice daily [S63 E2], starting amlodipine 5mg once daily "
    "[S64 E2], and continuing atorvastatin at night [S75 E2]."
)
#: v3 — Presenting Complaints & Updates (N5: today's lines under the Encounter 1 label).
V3_COMPLAINTS = (
    "Encounter 1 (2026-10-22 07:20 UTC): For the last two days had a tightness in their chest when "
    "climbing stairs to the office on the second floor [S5 E1]. It lasts maybe five minutes and "
    "goes away when sitting down; sometimes feels a little short of breath with it [S5 E1, S7 E1]. "
    "A little better since not climbing stairs since this morning, only a little tightness when "
    "walking fast from the parking area, which went away in a minute [S52 E2], but still noted some "
    "chest tightness [S51 E2]."
)
#: v3 — Treatment History & Response (N-R19-3: the ";:" merge; N-R19-2: amlodipine started today
#: labelled as the 2026-06-20 record).
V3_TH = (
    "Allergies: Penicillin with a rash [S14 E1]. Earlier record (2026-06-20): Medications: "
    "Metformin 500 mg BD;: Metformin 500 mg BD for diabetes. Current regimen: Metformin 1,000 "
    "milligrams twice daily with meals [S74 E2]. Earlier record (2026-06-20): Atorvastatin ten "
    "milligrams at night, and Amlodipine 5mg once in the morning [S74 E2]. Aspirin 75mg after "
    "breakfast [S74 E2]."
)
#: v3 — Plan of Care – Current.
V3_PLAN = (
    "Increasing Metformin to 1000mg twice daily [S63 E2], starting amlodipine 5mg once daily for "
    "blood pressure [S64 E2], and continuing aspirin 75mg after breakfast and atorvastatin at night "
    "as before [S74 E2]. Referring for a treadmill stress test next week to check the heart "
    "properly [S68 E2]. Patient advised to cut down on sweets and rice, and walk 30 minutes daily "
    "on flat ground, not stairs [S69 E2], and small portions of fruit are fine, one serving at a "
    "time; keep them occasional as mangos are very sweet. If diarrhea or stomach pain occurs with "
    "the higher Metformin dose, take it in the middle of the meal and report if it continues [S80 "
    "E2, S72 E2]."
)

#: ``note-R19BB-section-regen.md`` (v2) — Plan of Care – Current: the previous version of the whole
#: regenerate (D9: "control, available, recent" read as earlier-record terms).
SECTION_REGEN_PLAN = (
    "Earlier record (2026-06-20): Diet control for Type 2 diabetes. Avoid climbing stairs quickly "
    "and heavy exercise until results are available from recent tests [S38 E1]. But please use the "
    "lift for now, and no rushing on the stairs until the stress test [S61 E2]. Please cut down on "
    "sweets and rice, and walk 30 minutes daily on flat ground, not stairs [S69 E2]. Small portions "
    "of fruit are fine, one serving at a time [S72 E2]. Mangos are very sweet so keep them "
    "occasional [S72 E2]. Continue the aspirin and the atorvastatin as before [S67 E2].\nThe doctor "
    "is also referring the patient for a treadmill stress test next week to check the heart "
    "properly [S68 E2]. Increasing Metformin to 1000mg twice daily [S63 E2]. Starting amlodipine "
    "5mg once daily for blood pressure control [S64 E2]."
)
