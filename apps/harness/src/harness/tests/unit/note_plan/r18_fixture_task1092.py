"""TASK-1092 wave-3 lane B — the round-18 scripted consultation, as the note plan carried it.

Consultation ``01a16183-30fc-7187-b802-841b7757fd0b`` (ArcaAI tenant, ``realtime-transcription``):
encounter 1 new visit 02:49 UTC, encounter 2 revisit 02:54 UTC, then a section regenerate of Plan of
Care – Current (v2) and a whole regenerate (v3). The transcript lines are the run's own final
segments (``.e2e-tools/t1079/r14/out/e1-R18AA.jsonl`` / ``e2-R18AB.jsonl``), numbered as the notes
cite them: S-number = utterance index + 1, encounter 2 continuing after encounter 1's 47 segments.
The clinic records are the synthetic patient's case sheets (as round 17); the results block is the
uploaded ``lab-report.txt``; the Today rows are the ones the code-built "Today's Recorded Facts" box
listed. The note texts are ``note-R18AA-v1.md``, ``note-R18AB-v1.md``,
``note-R18AB-section-regen.md`` and ``note-R18AB-whole-regen.md``. The document templates are
owner-frozen.

S16 E1 is the line as the stored transcript (and so the note's Today box) read it — "metformin five
hundred milligrams twice a day for diabetes" — where the live segment carried the Malayalam
code-switch.

Not a test module: the lane-B tests import it.
"""

from __future__ import annotations

from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan import r17c_fixture_task1092 as r17
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-22 02:49 UTC"
E2_TIME = "2026-10-22 02:54 UTC"
E1_LEAD = f"Encounter 1 ({E1_TIME})"

CLINIC = r17.CLINIC
E1_LINES = (
    "[S1 E1 Doctor 00:00] Good Morning\n"
    "[S2 E1 Doctor 00:01] Please have a seat. How are you today?\n"
    "[S3 E1 Patient 00:03] Good Morning, Dr.! I am okay, a bit tired. The traffic was terrible this morning.\n"
    "[S4 E1 Doctor 00:10] It always is at this hour. So, what brings you in today?\n"
    "[S5 E1 Patient 00:14] For the last two days I have had a tightness in my chest. It comes when I climbed the stairs to my office. It is on the second floor\n"
    "[S6 E1 Doctor 00:24] How long does the tightness last, and does it go anywhere, to your arm or jaw?\n"
    "[S7 E1 Patient 00:30] It lasts maybe five minutes and goes away when I sit down. It does not go to my arm. Sometimes I feel a little shot of breath with it\n"
    "[S8 E1 Doctor 00:40] Any sweating, palpitations, or fainting with these episodes\n"
    "[S9 E1 Patient 00:45] No sweating and no fainting, palpitations, no\n"
    "[S10 E1 Doctor 00:50] Have you had any chest pain at rest?\n"
    "[S11 E1 Doctor 00:52] or at night while sleeping\n"
    "[S12 E1 Patient 00:54] No, only when I walk fast or climb\n"
    "[S13 E1 Doctor 00:58] Okay, do you have any allergies to medicines?\n"
    "[S14 E1 Patient 01:02] Yes, Penicillin, I get a rash all over my body\n"
    "[S15 E1 Doctor 01:06] Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?\n"
    "[S16 E1 Patient 01:12] metformin five hundred milligrams twice a day for diabetes. and Atorvastatin ten milligrams at night\n"
    "[S17 E1 Doctor 01:21] Sorry, did you say at a vastet in 20?\n"
    "[S18 E1 Patient 01:24] No, Dr. Tenൻ മില്ലഗ്രാം, Only Tenൻ\n"
    "[S19 E1 Doctor 01:28] Fine\n"
    "[S20 E1 Doctor 01:29] at a vastet in 10 milligrams at night\n"
    "[S21 E1 Doctor 01:32] Do you smoke or drink alcohol?\n"
    "[S22 E1 Patient 01:34] I stopped smoking five years ago. I drink only occasionally at weddings\n"
    "[S23 E1 Doctor 01:41] Is there any family history of heart disease?\n"
    "[S24 E1 Doctor 01:44] Like your parents or brothers having heart attacks?\n"
    "[S25 E1 Patient 01:47] No, no family history of heart disease. My mother had diabetes\n"
    "[S26 E1 Patient 01:53] Doctor, he also gets breathless at night sometimes\n"
    "[S27 E1 Patient 01:57] I have no sisters\n"
    "[S28 E1 Doctor 01:59] Thank you. That is helpful. Do you need extra pillows to sleep?\n"
    "[S29 E1 Patient 02:04] No, one pillow is enough\n"
    "[S30 E1 Patient 02:07] The breathlessness at night is rare\n"
    "[S31 E1 Doctor 02:09] Now let me examine you\n"
    "[S32 E1 Doctor 02:12] the nurse measured your blood pressure at 152/94, and your pulse is 88\n"
    "[S33 E1 Doctor 02:17] Your heart sounds are normal, no murmur. The chest is clear on both sides\n"
    "[S34 E1 Doctor 02:23] There is no swelling in your legs\n"
    "[S35 E1 Doctor 02:25] So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious. But we must rule out the heart first\n"
    "[S36 E1 Patient 02:37] Is it a heart attack?\n"
    "[S37 E1 Patient 02:39] Dr\n"
    "[S38 E1 Doctor 02:40] I do not think you are having a heart attack now, but we need tests\n"
    "[S39 E1 Doctor 02:45] I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes\n"
    "[S40 E1 Doctor 02:52] I am also starting Aspirin 75mg once daily after food\n"
    "[S41 E1 Patient 02:58] Okay. Is Aspirin safe with my other tablets?\n"
    "[S42 E1 Doctor 03:02] Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast\n"
    "[S43 E1 Doctor 03:08] Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait\n"
    "[S44 E1 Patient 03:20] Understood. I will go to the emergency department if that happens\n"
    "[S45 E1 Doctor 03:25] Please avoid climbing stairs quickly and heavy exercise until we have the results\n"
    "[S46 E1 Doctor 03:30] Please come back to me today with the results\n"
    "[S47 E1 Patient 03:34] Thank you, Dr. I will come back after the tests"
)
E2_LINES = (
    "[S48 E2 Doctor 00:00] Welcome back\n"
    "[S49 E2 Doctor 00:01] Please sit down. Did the tests go smoothly?\n"
    "[S50 E2 Patient 00:04] Yes, Dr., It took some time at the lab, but it is done.\n"
    "[S51 E2 Doctor 00:09] Good. Your ECG is normal. No signs of a heart attack. The troponin is 12, which is normal.\n"
    "[S52 E2 Patient 00:17] That is a relief.\n"
    "[S53 E2 Doctor 00:19] Your HbA1c is 9.2%. So your diabetes is not well controlled\n"
    "[S54 E2 Patient 00:26] I have not been careful with sweets recently, I must admit.\n"
    "[S55 E2 Doctor 00:31] I understand. How is the chest tightness since this morning?\n"
    "[S56 E2 Patient 00:36] A little better. I have not climbed stairs since then\n"
    "[S57 E2 Doctor 00:40] Any tightness at all while walking from the lab to here\n"
    "[S58 E2 Patient 00:44] Only a little when I walked fast from the parking area, it went away in a minute.\n"
    "[S59 E2 Doctor 00:50] Did you take the aspirin this morning?\n"
    "[S60 E2 Patient 00:53] Yes! After break fast, as you said, no stomach upset.\n"
    "[S61 E2 Doctor 00:58] Good. Any black stools or bleeding gums since starting it?\n"
    "[S62 E2 Patient 01:03] No, nothing like that.\n"
    "[S63 E2 Patient 01:06] Doctor, should he stop going to the office? he climbs those stairs every day?\n"
    "[S64 E2 Doctor 01:11] He can go to work.\n"
    "[S65 E2 Doctor 01:13] But please use the lift for now, and no rushing on the stairs until the stress test\n"
    "[S66 E2 Doctor 01:18] The nurse checked your blood pressure again. It is 146/90, and your pulse is 82\n"
    "[S67 E2 Doctor 01:26] Because the sugars are high, I am increasing Metformin to 1000mg twice daily\n"
    "[S68 E2 Doctor 01:33] For the blood pressure, I am starting amlodipine 5mg once daily\n"
    "[S69 E2 Patient 01:38] Will the amlodipine make me dizzy?\n"
    "[S70 E2 Doctor 01:41] Some people get mild ankle swelling or dizziness at first if it is bad\n"
    "[S71 E2 Doctor 01:46] Call the clinic\n"
    "[S72 E2 Doctor 01:48] Continue the aspirin and the atorvastatin as before\n"
    "[S73 E2 Doctor 01:52] I am also referring you for a treadmill stress test next week to check the heart properly\n"
    "[S74 E2 Doctor 01:58] Please cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs\n"
    "[S75 E2 Patient 02:05] Doctor, Can I still eat fruits?\n"
    "[S76 E2 Patient 02:08] My wife says mangoes are bad for sugar\n"
    "[S77 E2 Doctor 02:11] Small portions of fruit are fine, one serving at a time, mangos are very sweet\n"
    "[S78 E2 Doctor 02:17] So keep them occasional\n"
    "[S79 E2 Doctor 02:19] Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning\n"
    "[S80 E2 Doctor 02:29] Aspirin 75mg after breakfast\n"
    "[S81 E2 Doctor 02:32] at a vastet in 10 milligrams at night\n"
    "[S82 E2 Patient 02:35] metformin വ തൗസണ്ട് ക്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ്. Aspirin after breakfast, at atorvastatin at night\n"
    "[S83 E2 Patient 02:43] correct\n"
    "[S84 E2 Doctor 02:44] Exactly right\n"
    "[S85 E2 Doctor 02:46] I will write it down for you as well\n"
    "[S86 E2 Doctor 02:49] If you get diarrhea or stomach pain with the higher Metformin dose\n"
    "[S87 E2 Doctor 02:53] Take it in the middle of the meal, and tell us if it continues\n"
    "[S88 E2 Patient 02:57] ഓക്കേ, ആൻഡ് സ്ട്രെസ്സ് ടെസ്റ്റ്\n"
    "[S89 E2 Patient 02:59] Do I need to stop any tablets before it?\n"
    "[S90 E2 Doctor 03:02] The cardiology team will tell you, usually you continue everything. Bring this report with you\n"
    "[S91 E2 Patient 03:09] ഓക്കേ ഡോക്ടർ, when should I come back?\n"
    "[S92 E2 Doctor 03:13] Review in 4 weeks with a fasting sugar\n"
    "[S93 E2 Doctor 03:16] Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest\n"
    "[S94 E2 Patient 03:22] Thank you very much, Dr"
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
    "label": f"Encounter 2 transcript (revisit, {E2_TIME}, 5 minutes after Encounter 1) — the "
    "CURRENT visit",
    "content": E2_LINES,
}
#: Encounter 1 as its own (new-visit) note read it: the only encounter, so the current one.
E1_ONLY = {**E1, "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the CURRENT visit"}
#: The uploaded lab report (``lab-report.txt``), as the note cites it.
RESULTS = {
    "key": "results",
    "role": "results",
    "label": "Results",
    "content": "[R1] ECG: Normal sinus rhythm, rate 80/min, no ST-T changes. Troponin I (hs): "
    "12 ng/L (reference < 34 ng/L). HbA1c: 9.2 %.",
}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Interval since last visit: 5 minutes — from Encounter 1 "
    f"({E1_TIME}) to Encounter 2 ({E2_TIME}) of this consultation.\n"
    "Vitals stated in this consultation: BP 146/90 mmHg [S66 E2] · HR 82 bpm [S66 E2]\n"
    "E2-F5 dose_change: I am increasing Metformin to 1000mg twice daily. [S67 E2, S79 E2]\n"
    "E2-F6 medication: I am starting amlodipine 5mg once daily. [S68 E2, S79 E2]\n"
    "E2-F7 medication: Continue the aspirin and the atorvastatin as before. [S72 E2]\n"
    "E2-F8 medication: Metformin 1,000 milligrams twice daily with meals. [S79 E2]\n"
    "E2-F9 medication: Aspirin 75mg after breakfast. [S80 E2]\n"
    "E1-F3 allergy: allergic to penicillin with a rash. [S14 E1]\n"
    "E1-F12 medication: I am also starting Aspirin 75mg once daily after food. [S40 E1]",
}
PREVIOUS_PLAN = {
    "key": "previous_plan",
    "role": "encounter_ledger",
    "label": f"Previous plan (Encounter 1, {E1_TIME}) — what the current visit reviews",
    "content": "E1-F14 order: I am ordering an ECG and a troponin blood test today, and an HbA1c "
    "for your diabetes [S39 E1]\n"
    "E1-F15 medication: I am also starting Aspirin 75mg once daily after food [S40 E1]\n"
    "E1-F18 follow_up: Please come back to me today with the results [S46 E1]",
}
TITLES = r17.TITLES
E1_TITLES = r17.E1_TITLES
COMPLAINTS = r17.COMPLAINTS
INVESTIGATIONS = _key("Investigations Compared")
TH = r17.TH
PLAN_KEY = r17.PLAN_KEY
EDUCATION = r17.EDUCATION
KEYS = r17.KEYS
MEDS = r17.MEDS
E1_TH = _key("Treatment History")
E1_EDUCATION = _key("Patient Education & Consent")
E1_KEYS = r17.E1_KEYS


def plan() -> NotePlanV1:
    """Encounter 2's (the revisit's) note plan."""
    return _plan([CLINIC, E1, E2, RESULTS, TODAY, PREVIOUS_PLAN], TITLES)


def plan_e1() -> NotePlanV1:
    """Encounter 1's (the new visit's) note plan."""
    return _plan([CLINIC, E1_ONLY], E1_TITLES)


# --- the notes as stored ------------------------------------------------------------------------

#: ``note-R18AB-v1.md`` — Plan of Care – Current (v1, the regression baseline of v2).
V1_PLAN = (
    "Metformin increased from 500 mg to 1000mg twice daily with meals [S79 E2, S16 E1]. "
    "Amlodipine 5mg once in the morning started for blood pressure control [S68 E2, S79 E2]. "
    "Aspirin 75mg after breakfast continued [S80 E2, S72 E2, S82 E2]. Atorvastatin 10 mg at night "
    "continued as before [S72 E2, S82 E2, S16 E1]. Referral for a treadmill stress test next week "
    "to check the heart properly [S73 E2]."
)
#: ``note-R18AB-section-regen.md`` — Plan of Care – Current (v2): all four orders gone.
V2_PLAN = (
    "The patient is instructed to cut down on sweets and rice, and walk 30 minutes daily on flat "
    "ground, not stairs [S74 E2]. Small portions of fruit are fine, one serving at a time; mangos "
    "are very sweet, so keep them occasional [S75 E2, S76 E2, S77 E2]. Referral for a treadmill "
    "stress test next week to check the heart properly [S73 E2]."
)
#: ``note-R18AB-v1.md`` — Treatment History & Response (preserved by the section regenerate).
V1_TH = (
    "Allergies: Penicillin with a rash [S14 E1]. Current medications include Metformin 1000mg "
    "twice daily with meals (increased from 500 mg) [S79 E2, S16 E1], Amlodipine 5mg once in the "
    "morning [S68 E2, S79 E2], Aspirin 75mg after breakfast [S80 E2, S72 E2, S82 E2], and "
    "Atorvastatin 10 mg at night [S72 E2, S82 E2, S16 E1]. Earlier record (2026-03-03): Patient "
    "reports occasional dizziness; Neurological exam within normal limits; Advised MRI Brain; MRI "
    "not done. Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily "
    "(stopped by patient in 2026); BP 138/88."
)
#: ``note-R18AB-v1.md`` — Patient Education & Consent.
V1_EDUCATION = (
    "Patient advised to cut down on sweets and rice, and walk 30 minutes daily on flat ground, not "
    "stairs [S74 E2]. Small portions of fruit are fine, one serving at a time; mangos are very sweet "
    "so keep them occasional [S75 E2, S76 E2, S77 E2]."
)
#: ``note-R18AB-v1.md`` — Investigations Compared, before the person rewrite took "I" (N4).
RESULTS_TEXT = (
    "ECG: Normal sinus rhythm, rate 80/min, no ST-T changes [R1]. Troponin I (hs): 12 ng/L "
    "(reference < 34 ng/L) [R1]. HbA1c: 9.2% [R1]."
)
#: ``note-R18AA-v1.md`` (encounter 1) — Patient Education & Consent (N9).
E1_EDUCATION_TEXT = (
    "Very important if chest pain comes at rest, lasts more than 15 minutes, or the patient feels "
    "sweaty or faint, go straight to the emergency department. Please come back to me today with "
    "the results [S43 E1, S46 E1]."
)
#: ``note-R18AA-v1.md`` (encounter 1) — Treatment History (F4).
E1_TH_TEXT = (
    "Earlier record (2026-06-20): Metformin 500 mg BD for Type 2 diabetes started. Atorvastatin "
    "10 mg HS started. Metformin and Atorvastatin are safe with Aspirin [S42 E1]."
)
#: ``note-R18AA-v1.md`` — every section, the previous version encounter 2's first note was compared
#: with (N10).
E1_NOTE = {
    _key("Risk Factors & Exposures"): "Stopped smoking five years ago [S22 E1]. Drinks only "
    "occasionally at weddings [S22 E1]. No family history of heart disease reported [S25 E1]. "
    "Mother had diabetes [S25 E1].",
    _key("Presenting Complaints"): "Tightness in chest when climbing stairs to the second floor, "
    "lasting about five minutes and resolving with sitting down. Occasional breathlessness at "
    "night which is rare [S5 E1, S30 E1, S7 E1].",
    _key("Plan of Care"): "Ordering an ECG and a troponin blood test today, and an HbA1c for "
    "diabetes [S39 E1]. Starting Aspirin 75mg once daily after food [S40 E1]. Advised to avoid "
    "climbing stairs quickly and heavy exercise until results are available [S45 E1].",
    E1_EDUCATION: "Very important if chest pain comes at rest, lasts more than 15 minutes, or the "
    "patient feels sweaty or faint, go straight to the emergency department. Please come back to "
    "them today with the results [S43 E1, S46 E1].",
}
