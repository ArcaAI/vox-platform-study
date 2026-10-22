"""TASK-1092 lane NOTE — the round-17 rerun scripted consultation, as the note plan carried it.

Consultation ``01a16126-1317-7dab-821f-74ec2d7066cd`` (ArcaAI tenant, workflow
``arcaai-bren-consultation``): encounter 1 new visit 01:07 UTC, encounter 2 revisit 01:14 UTC, then a
section regenerate (v2) and a whole regenerate (v3). The transcript lines are the run's own final
segments (``.e2e-tools/t1079/r14/out/e1-R17CA.jsonl`` / ``e2-R17CB.jsonl``), numbered as the notes
cite them: S-number = utterance index + 1 in encounter 1, encounter 2 continuing after its 47
segments (S48 = encounter 2's first). The clinic records are the synthetic patient's three case
sheets; the Today rows are the ones the code-built "Today's Recorded Facts" box listed. The note
texts are ``note-R17CA-v1.md``, ``note-R17CB-v1.md``, ``note-R17CB-section-regen.md`` and
``note-R17CB-whole-regen.md``. The document templates are owner-frozen.

Not a test module: the lane-NOTE tests import it.
"""

from __future__ import annotations

from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-22 01:07 UTC"
E2_TIME = "2026-10-22 01:14 UTC"
E1_LEAD = f"Encounter 1 ({E1_TIME})"

CLINIC = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2025-11-14 · CARDIOLOGY · Dr. SARAH CONNOR · PATIENT CASE SHEET\n"
    "Chief Complaints: ocassional palpitations. Known hypertension, currently on amlodipine 5 mg "
    "once daily (stopped by patient in 2026). BP 138/88. Allergy: penicillin (rash). Plan: review "
    "with reports after lipid profile.\n\n"
    "2026-03-03 · NEUROLOGY · Dr. JAMES HOWLETT · PATIENT CASE SHEET\n"
    "Patient reports occasional dizziness. Neurological exam within normal limits. Advised MRI "
    "Brain. MRI not done.\n\n"
    "2026-06-20 · ENDOCRINOLOGY · Dr. MAYA ROSS · PATIENT CASE SHEET\n"
    "Type 2 diabetes on metformin 500 mg BD. HbA1c 7.8 %. Advised diet control. Atorvastatin 10 mg "
    "HS started.",
}
E1_LINES = (
    "[S1 E1 Doctor 00:00] Good Morning\n"
    "[S2 E1 Doctor 00:01] Please have a seat. How are you today?\n"
    "[S3 E1 Patient 00:03] Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning\n"
    "[S4 E1 Doctor 00:10] It always is at this hour. So, what brings you in today?\n"
    "[S5 E1 Patient 00:15] For the last two days I have had a tightness in my chest\n"
    "[S6 E1 Patient 00:19] It comes when I climbed the stairs to my office. It is on the second floor\n"
    "[S7 E1 Doctor 00:24] How long does the tightness last?\n"
    "[S8 E1 Doctor 00:26] And does it go anywhere?\n"
    "[S9 E1 Doctor 00:28] to your arm or jaw\n"
    "[S10 E1 Patient 00:29] It lasts maybe five minutes and goes away when I sit down, it does not go to my arm\n"
    "[S11 E1 Patient 00:36] Sometimes I feel a little shot of breath with it\n"
    "[S12 E1 Doctor 00:39] Any sweating\n"
    "[S13 E1 Doctor 00:41] palpitations, or fainting with these episodes\n"
    "[S14 E1 Patient 00:45] No sweating and no fainting, palpitations, no\n"
    "[S15 E1 Doctor 00:49] Have you had any chest pain at rest?\n"
    "[S16 E1 Doctor 00:52] or at night while sleeping\n"
    "[S17 E1 Patient 00:54] No, only when I walk fast or climb\n"
    "[S18 E1 Doctor 00:57] Okay. Do you have any allergies to medicines?\n"
    "[S19 E1 Patient 01:01] Yes, Penicillin, I get a rash all over my body\n"
    "[S20 E1 Doctor 01:06] Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?\n"
    "[S21 E1 Patient 01:12] metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night\n"
    "[S22 E1 Doctor 01:20] Sorry, did you say at a vastet in 20?\n"
    "[S23 E1 Patient 01:24] No Dr. Ten് മിലഗ്രാം. Only Ten്\n"
    "[S24 E1 Doctor 01:28] Fine. At a vastet in ten milligrams at night, do you smoke or drink alcohol?\n"
    "[S25 E1 Patient 01:34] I stopped smoking five years ago. I drink only occasionally at weddings\n"
    "[S26 E1 Doctor 01:40] Is there any family history of heart disease?\n"
    "[S27 E1 Doctor 01:44] Like your parents or brothers having heart attacks?\n"
    "[S28 E1 Patient 01:47] No, no family history of heart disease. My mother had diabetes\n"
    "[S29 E1 Patient 01:53] Doctor, he also gets breathless at night sometimes. I have noticed it\n"
    "[S30 E1 Doctor 01:59] Thank you. That is helpful. Do you need extra pillows to sleep?\n"
    "[S31 E1 Patient 02:04] No, one pillow is enough\n"
    "[S32 E1 Patient 02:07] The breathlessness at night is rare\n"
    "[S33 E1 Doctor 02:09] Now let me examine you. The nurse measured your blood pressure at 152/94. and your pulse is 88\n"
    "[S34 E1 Doctor 02:18] Your heart sounds are normal, no murmur. The chest is clear on both sides. There is no swelling in your legs\n"
    "[S35 E1 Doctor 02:25] So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious. But we must rule out the heart first\n"
    "[S36 E1 Patient 02:38] Is it a heart attack?\n"
    "[S37 E1 Patient 02:40] Dr\n"
    "[S38 E1 Doctor 02:40] I do not think you are having a heart attack now, but we need tests\n"
    "[S39 E1 Doctor 02:45] I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes\n"
    "[S40 E1 Doctor 02:52] I am also starting Aspirin 75mg once daily after food\n"
    "[S41 E1 Patient 02:58] Okay. Is Aspirin safe with my other tablets?\n"
    "[S42 E1 Doctor 03:02] Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast\n"
    "[S43 E1 Doctor 03:09] Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait\n"
    "[S44 E1 Patient 03:21] Understood. I will go to the emergency department if that happens\n"
    "[S45 E1 Doctor 03:26] Please avoid climbing stairs quickly and heavy exercise until we have the results\n"
    "[S46 E1 Doctor 03:31] Please come back to me today with the results\n"
    "[S47 E1 Patient 03:35] Thank you, Dr. I will come back after the tests"
)
E2_LINES = (
    "[S48 E2 Doctor 00:00] Welcome back\n"
    "[S49 E2 Doctor 00:01] Please sit down. Did the tests go smoothly?\n"
    "[S50 E2 Patient 00:04] Yes, Dr. It took some time at the lab but it is done\n"
    "[S51 E2 Doctor 00:08] Good. Your ECG is normal. No signs of a heart attack\n"
    "[S52 E2 Doctor 00:13] The troponin is 12, which is normal\n"
    "[S53 E2 Patient 00:16] That is a relief\n"
    "[S54 E2 Doctor 00:18] Your HbA1c is 9.2%. So your diabetes is not well controlled\n"
    "[S55 E2 Patient 00:25] I have not been careful with sweets recently, I must admit\n"
    "[S56 E2 Doctor 00:30] I understand\n"
    "[S57 E2 Doctor 00:31] How is the chest tightness since this morning?\n"
    "[S58 E2 Patient 00:34] A little better. I have not climbed stairs since then\n"
    "[S59 E2 Doctor 00:39] Any tightness at all while walking from the lab to here\n"
    "[S60 E2 Patient 00:43] Only a little when I walked fast from the parking area, it went away in a minute\n"
    "[S61 E2 Doctor 00:49] Did you take the aspirin this morning?\n"
    "[S62 E2 Patient 00:52] Yes! After breakfast, as you said, no stomach upset\n"
    "[S63 E2 Doctor 00:57] Good. Any black stools or bleeding gums since starting it?\n"
    "[S64 E2 Patient 01:02] No, nothing like that\n"
    "[S65 E2 Patient 01:05] Doctor, Should he stop going to the office he climbs those stairs every day\n"
    "[S66 E2 Doctor 01:11] He can go to work\n"
    "[S67 E2 Doctor 01:12] But please use the lift for now, and no rushing on the stairs until the stress test\n"
    "[S68 E2 Doctor 01:18] The nurse checked your blood pressure again. It is 146/90, and your pulse is 82\n"
    "[S69 E2 Doctor 01:25] Because the sugars are high, I am increasing Metformin to 1000mg twice daily\n"
    "[S70 E2 Doctor 01:32] For the blood pressure, I am starting amlodipine 5mg once daily\n"
    "[S71 E2 Patient 01:38] Will the amlodipine make me dizzy?\n"
    "[S72 E2 Doctor 01:41] Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic\n"
    "[S73 E2 Doctor 01:47] Continue the aspirin and the atorvastatin as before\n"
    "[S74 E2 Doctor 01:51] I am also referring you for a treadmill stress test next week to check the heart properly\n"
    "[S75 E2 Doctor 01:57] Please cut down on sweets and rice and walk 30 minutes daily on flat ground, not stairs\n"
    "[S76 E2 Patient 02:04] Doctor, can I still eat fruits?\n"
    "[S77 E2 Patient 02:07] My wife says mangoes are bad for sugar\n"
    "[S78 E2 Doctor 02:11] Small portions of fruit are fine, one serving at a time. Mangos are very sweet, so keep them occasional\n"
    "[S79 E2 Doctor 02:19] Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a vastet in 10 milligrams at night\n"
    "[S80 E2 Patient 02:34] metformin വ തൗസണ്ട് ട്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ്. Aspirin after breakfast, at atorvastatin at night\n"
    "[S81 E2 Patient 02:43] correct\n"
    "[S82 E2 Doctor 02:44] Exactly right\n"
    "[S83 E2 Doctor 02:46] I will write it down for you as well\n"
    "[S84 E2 Doctor 02:49] If you get diarrhea or stomach pain with the higher Metformin dose, take it in the middle of the meal. and tell us if it continues\n"
    "[S85 E2 Patient 02:57] Okay, and the stress test. Do I need to stop any tablets before it?\n"
    "[S86 E2 Doctor 03:03] The cardiology team will tell you, usually you continue everything\n"
    "[S87 E2 Doctor 03:07] Bring this report with you\n"
    "[S88 E2 Patient 03:10] ഓക്കേ ഡോക്ടർ, when should I come back?\n"
    "[S89 E2 Doctor 03:13] Review in 4 weeks with a fasting sugar\n"
    "[S90 E2 Doctor 03:16] Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest\n"
    "[S91 E2 Patient 03:23] Thank you very much, Dr"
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
    "label": f"Encounter 2 transcript (revisit, {E2_TIME}, 7 minutes after Encounter 1) — the "
    "CURRENT visit",
    "content": E2_LINES,
}
#: Encounter 1 as its own (new-visit) note read it: the only encounter, so the current one.
E1_ONLY = {**E1, "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the CURRENT visit"}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Interval since last visit: 7 minutes — from Encounter 1 "
    f"({E1_TIME}) to Encounter 2 ({E2_TIME}) of this consultation.\n"
    "Vitals stated in this consultation: BP 146/90 mmHg [S68 E2] · HR 82 bpm [S68 E2]\n"
    "E2-F5 dose_change: Because the sugars are high, I am increasing Metformin to 1000mg twice "
    "daily [S69 E2]\n"
    "E2-F6 medication: Continue the atorvastatin as before. [S73 E2, S79 E2]\n"
    "E2-F7 medication: Metformin 1,000 milligrams twice daily with meals. [S79 E2]\n"
    "E2-F8 medication: Amlodipine 5mg once in the morning. [S79 E2]\n"
    "E1-F3 allergy: allergic to penicillin with a rash. [S19 E1]\n"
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
#: The revisit template (``arcaai-bren-soap-revisit``), as the note heads it.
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
#: The new-visit template (``arcaai-bren-soap-new-visit``), as encounter 1's note heads it.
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
REVIEW = _key("Review of Previous Plan & Adherence")
COMPLAINTS = _key("Presenting Complaints & Updates")
EXAM = _key("Clinical Examination Updates")
TH = _key("Treatment History & Response")
FINDINGS = _key("New Findings & Complications")
PLAN_KEY = _key("Plan of Care – Current")
EDUCATION = _key("Patient Education & Consent")
KEYS = [_key(title) for title in TITLES]
HOI = _key("History of Illness")
MEDS = _key("Medications & Allergies")
E1_KEYS = [_key(title) for title in E1_TITLES]


def plan() -> NotePlanV1:
    """Encounter 2's (the revisit's) note plan."""
    return _plan([CLINIC, E1, E2, TODAY, PREVIOUS_PLAN], TITLES)


def plan_e1() -> NotePlanV1:
    """Encounter 1's (the new visit's) note plan."""
    return _plan([CLINIC, E1_ONLY], E1_TITLES)


# --- the notes as stored ------------------------------------------------------------------------

#: ``note-R17CB-v1.md`` and ``note-R17CB-section-regen.md`` — Review of Previous Plan & Adherence.
V1_REVIEW = (
    "Encounter 1's orders and plan were reviewed. No changes to the plan were made based on "
    "Encounter 2."
)
#: ``note-R17CB-whole-regen.md`` (v3) — Review of Previous Plan & Adherence.
V3_REVIEW = (
    "Encounter 1's orders and plan were reviewed. The ECG, troponin blood test, and HbA1c for "
    "diabetes were ordered in Encounter 1 [S39 E1]., the ECG was normal [S51 E2] and the troponin "
    "was 12, which is normal [S52 E2]."
)
#: ``note-R17CB-whole-regen.md`` (v3) — Presenting Complaints & Updates.
V3_COMPLAINTS = (
    "The patient reported a tightness in the chest for the last two days, occurring when climbing "
    "stairs to the second floor of their office. The tightness lasted maybe five minutes and went "
    "away when sitting down; it did not go to the arm. Sometimes they felt a little short of breath "
    "with it [S58 E2]. Since this morning, the tightness has been a little better, and they have "
    "not climbed stairs since then [S58 E2]. There was only a little tightness when walking fast "
    "from the parking area, which went away in a minute [S60 E2]."
)
#: ``note-R17CB-v1.md`` — Clinical Examination Updates.
V1_EXAM = (
    "The nurse checked blood pressure again, which was 146/90, and pulse was 82 [S68 E2]. Heart "
    "sounds were normal, no murmur. Chest clear on both sides. Encounter 1 (2026-10-22 01:07 UTC): "
    "No swelling in legs [S34 E1]."
)
#: ``note-R17CB-v1.md`` — Treatment History & Response.
V1_TH = (
    "Earlier record (2026-06-20): Type 2 diabetes on metformin 500 mg BD with HbA1c 7.8%; Advised "
    "diet control. Atorvastatin 10 mg HS started. Earlier record (2026-03-03): Patient reports "
    "occasional dizziness; Neurological exam within normal limits; Advised MRI Brain; MRI not "
    "done. Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily "
    "(stopped by patient in 2026); BP 138/88. Allergy: penicillin (rash). Earlier record "
    "(2025-11-14): Plan: review with reports after lipid profile. Current medications include "
    "Metformin 1,000 milligrams twice daily with meals [S79 E2], Amlodipine 5mg once in the "
    "morning [S79 E2], Aspirin 75mg after breakfast [S79 E2], and Atorvastatin 10 mg at night "
    "[S79 E2]. Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast [S42 E1]."
)
#: ``note-R17CB-v1.md`` — New Findings & Complications.
V1_FINDINGS = (
    "HbA1c is 9.2%, indicating diabetes is not well controlled [S54 E2]. Patient reports mild "
    "ankle swelling or dizziness as a potential side effect of amlodipine, which is expected "
    "initially [S72 E2]."
)
#: ``note-R17CB-v1.md`` — Patient Education & Consent.
V1_EDUCATION = (
    "Patient advised to use the lift for now and avoid rushing on stairs until the stress test "
    "[S67 E2]. Patient advised small portions of fruit are fine, one serving at a time; mangoes "
    "should be kept occasional due to high sugar content [S78 E2]."
)
#: ``note-R17CB-v1.md`` — Plan of Care – Current.
V1_PLAN = (
    "Metformin increased to 1,000mg twice daily with meals due to high sugars [S69 E2]. Amlodipine "
    "started at 5mg once in the morning for blood pressure [S70 E2]. Aspirin 75mg after breakfast "
    "and Atorvastatin 10 mg at night continue as before [S73 E2, S79 E2]. Referral for a treadmill "
    "stress test next week to check the heart properly [S74 E2]."
)
#: ``note-R17CA-v1.md`` (encounter 1) — History of Illness and Medications & Allergies.
E1_HOI = (
    "Occasional palpitations reported previously. Earlier record (2025-11-14): Known hypertension, "
    "was on amlodipine 5 mg once daily (stopped by patient in 2026). Earlier record (2026-06-20): "
    "Type 2 diabetes managed with Metformin 500 mg BD; HbA1c was 7.8% at a previous visit."
)
E1_MEDS = (
    "Allergies: Penicillin, rash [S19 E1]. Current medications: Metformin 500 mg twice a day for "
    "diabetes and Atorvastatin ten milligrams at night [S21 E1]. Yes, it is safe with Metformin "
    "and Atorvastatin. Take it after breakfast [S42 E1]."
)
