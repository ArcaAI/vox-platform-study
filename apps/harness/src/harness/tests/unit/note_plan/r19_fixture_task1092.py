"""TASK-1092 wave-4 lane A — the round-19 scripted consultation, as the note plan carried it.

Consultation ``01a16217-f102-7cf8-9bb5-276eddbac820`` (ArcaAI tenant, workflow
``arcaai-bren-consultation``): encounter 1 new visit 05:31 UTC, encounter 2 revisit 05:52 UTC, then a
whole regenerate (v2) and the signed note. The guardrail judge was down after Stop, so the fact
ledger was NEVER produced: the gateway logged "Fact ledger not current after the wait — those
encounters stay verbatim and uncovered" and stored every version ``coverageStatus=unchecked``. The
plan therefore carries the two transcripts verbatim, the clinic records and the lab report, and NO
critical facts (``criticalFacts`` absent) and no Today / previous-plan ledger rows.

The transcript lines are the run's own final segments (``.e2e-tools/t1079/r14/out/e2-R19AB.jsonl``:
encounter 1 as its ``encounter.transcript`` replay, encounter 2 as its final ``transcript.segment``
frames), numbered as the notes cite them: S-number = position + 1 in encounter 1, encounter 2
continuing after its 44 segments (S45 = encounter 2's first). The clinic records are the synthetic
patient's three case sheets (as rounds 17 / 18); the results block is the uploaded
``lab-report.txt``. The note texts are the v1 note (stream seq ~515), the whole regenerate v2 (~523)
and the signed note (~579). The document templates are owner-frozen.

Not a test module: the wave-4 lane-A tests import it.
"""

from __future__ import annotations

import json
from typing import Any

from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan import r17c_fixture_task1092 as r17
from harness.tests.unit.note_plan import r18_fixture_task1092 as r18
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-22 05:31 UTC"
E2_TIME = "2026-10-22 05:52 UTC"
E1_LEAD = f"Encounter 1 ({E1_TIME})"

CLINIC = r17.CLINIC
E1_LINES = (
    "[S1 E1 Doctor 00:00] Good Morning\n"
    "[S2 E1 Doctor 00:01] Please have a seat. How are you today?\n"
    "[S3 E1 Patient 00:03] Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning\n"
    "[S4 E1 Doctor 00:10] It always is at this hour. So, what brings you in today?\n"
    "[S5 E1 Patient 00:15] For the last two days I have had a tightness in my chest\n"
    "[S6 E1 Patient 00:19] It comes when I climbed the stairs to my office. It is on the second floor\n"
    "[S7 E1 Doctor 00:24] How long does the tightness last?\n"
    "[S8 E1 Doctor 00:26] And does it go anywhere? To your arm or jaw?\n"
    "[S9 E1 Patient 00:30] It lasts maybe five minutes and goes away when I sit down. It does not go to my arm. Sometimes I feel a little shot of breath with it\n"
    "[S10 E1 Doctor 00:40] Any sweating\n"
    "[S11 E1 Doctor 00:41] palpitations, or fainting with these episodes\n"
    "[S12 E1 Patient 00:45] No sweating and no fainting, palpitations, no\n"
    "[S13 E1 Doctor 00:49] Have you had any chest pain at rest?\n"
    "[S14 E1 Doctor 00:52] or at night while sleeping\n"
    "[S15 E1 Patient 00:54] No, only when I walk fast or climb\n"
    "[S16 E1 Doctor 00:58] Okay. Do you have any allergies to medicines?\n"
    "[S17 E1 Patient 01:02] Yes, Penicillin, I get a rash all over my body\n"
    "[S18 E1 Doctor 01:07] Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?\n"
    "[S19 E1 Patient 01:13] metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night\n"
    "[S20 E1 Doctor 01:21] Sorry, did you say at a vastet in 20?\n"
    "[S21 E1 Patient 01:25] No Dr. Ten് മിലഗ്രാം. Only Ten്\n"
    "[S22 E1 Doctor 01:29] Fine. At a vastet in ten milligrams at night, do you smoke or drink alcohol?\n"
    "[S23 E1 Patient 01:35] I stopped smoking five years ago. I drink only occasionally at weddings\n"
    "[S24 E1 Doctor 01:42] Is there any family history of heart disease?\n"
    "[S25 E1 Doctor 01:45] Like your parents or brothers having heart attacks\n"
    "[S26 E1 Patient 01:48] No, no family history of heart disease. My mother had diabetes\n"
    "[S27 E1 Patient 01:54] Doctor, he also gets breathless at night sometimes. I have noticed it\n"
    "[S28 E1 Doctor 02:00] Thank you. That is helpful. Do you need extra pillows to sleep?\n"
    "[S29 E1 Patient 02:05] No, one pillow is enough\n"
    "[S30 E1 Patient 02:07] The breathlessness at night is rare\n"
    "[S31 E1 Doctor 02:10] Now let me examine you. The nurse measured your blood pressure at 152/94. and your pulse is 88\n"
    "[S32 E1 Doctor 02:19] Your heart sounds are normal, no murmur. The chest is clear on both sides. There is no swelling in your legs\n"
    "[S33 E1 Doctor 02:26] So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious, but we must rule out the heart first\n"
    "[S34 E1 Patient 02:39] Is it a heart attack?\n"
    "[S35 E1 Patient 02:41] Dr\n"
    "[S36 E1 Doctor 02:42] I do not think you are having a heart attack now, but we need tests. . I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes\n"
    "[S37 E1 Doctor 02:53] I am also starting Aspirin 75mg once daily after food\n"
    "[S38 E1 Patient 02:59] Okay. Is Aspirin safe with my other tablets?\n"
    "[S39 E1 Doctor 03:04] Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast\n"
    "[S40 E1 Doctor 03:10] Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait\n"
    "[S41 E1 Patient 03:22] Understood. I will go to the emergency department if that happens\n"
    "[S42 E1 Doctor 03:27] Please avoid climbing stairs quickly and heavy exercise until we have the results\n"
    "[S43 E1 Doctor 03:32] Please come back to me today with the results\n"
    "[S44 E1 Patient 03:36] Thank you, Dr. I will come back after the tests"
)
E2_LINES = (
    "[S45 E2 Doctor 00:00] Welcome back\n"
    "[S46 E2 Doctor 00:01] Please sit down. Did the tests go smoothly?\n"
    "[S47 E2 Patient 00:04] Yes, Dr. It took some time at the lab but it is done\n"
    "[S48 E2 Doctor 00:09] Good. Your ECG is normal. No signs of a heart attack. The troponin is 12, which is normal\n"
    "[S49 E2 Patient 00:16] That is a relief\n"
    "[S50 E2 Doctor 00:18] Your HbA1c is 9.2%. So your diabetes is not well controlled\n"
    "[S51 E2 Patient 00:25] I have not been careful with sweets recently, I must admit\n"
    "[S52 E2 Doctor 00:30] I understand. How is the chest tightness since this morning?\n"
    "[S53 E2 Patient 00:35] A little better. I have not climbed stairs since then\n"
    "[S54 E2 Doctor 00:39] Any tightness at all while walking from the lab to here\n"
    "[S55 E2 Patient 00:43] Only a little when I walked fast from the parking area, it went away in a minute\n"
    "[S56 E2 Doctor 00:49] Did you take the aspirin this morning?\n"
    "[S57 E2 Patient 00:52] Yes! After breakfast, as you said, no stomach upset\n"
    "[S58 E2 Doctor 00:57] Good. Any black stools or bleeding gums since starting it?\n"
    "[S59 E2 Patient 01:02] No, nothing like that\n"
    "[S60 E2 Patient 01:05] Doctor, should he stop going to the office he climbs those stairs every day\n"
    "[S61 E2 Doctor 01:10] He can go to work\n"
    "[S62 E2 Doctor 01:12] But please use the lift for now, and no rushing on the stairs until the stress test\n"
    "[S63 E2 Doctor 01:17] The nurse checked your blood pressure again. It is 146/90, and your pulse is 82\n"
    "[S64 E2 Doctor 01:24] Because the sugars are high, I am increasing Metformin to 1000mg twice daily\n"
    "[S65 E2 Doctor 01:31] For the blood pressure, I am starting amlodipine 5mg once daily\n"
    "[S66 E2 Patient 01:36] Will the amlodipine make me dizzy?\n"
    "[S67 E2 Doctor 01:40] Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic\n"
    "[S68 E2 Doctor 01:47] Continue the aspirin and the atorvastatin as before\n"
    "[S69 E2 Doctor 01:50] I am also referring you for a treadmill stress test next week to check the heart properly\n"
    "[S70 E2 Doctor 01:57] Please cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs\n"
    "[S71 E2 Patient 02:04] Doctor, can I still eat fruits?\n"
    "[S72 E2 Patient 02:07] My wife says mangoes are bad for sugar\n"
    "[S73 E2 Doctor 02:10] Small portions of fruit are fine, one serving at a time. Mangos are very sweet, so keep them occasional\n"
    "[S74 E2 Doctor 02:18] Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a vastet in 10 milligrams at night\n"
    "[S75 E2 Patient 02:34] metformin വ തൗസണ്ട് ട്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ്. Aspirin after breakfast, at atorvastatin at night\n"
    "[S76 E2 Patient 02:42] correct\n"
    "[S77 E2 Doctor 02:43] Exactly right. I will write it down for you as well\n"
    "[S78 E2 Doctor 02:48] If you get diarrhea or stomach pain with the higher Metformin dose, take it in the middle of the meal. and tell us if it continues\n"
    "[S79 E2 Patient 02:56] Okay, and the stress test. Do I need to stop any tablets before it?\n"
    "[S80 E2 Doctor 03:02] The cardiology team will tell you, usually you continue everything. Bring this report with you\n"
    "[S81 E2 Patient 03:08] ഓക്കേ ഡോക്ടർ, when should I come back?\n"
    "[S82 E2 Doctor 03:12] Review in 4 weeks with a fasting sugar\n"
    "[S83 E2 Doctor 03:15] Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest\n"
    "[S84 E2 Patient 03:21] Thank you very much, Dr"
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
    "label": f"Encounter 2 transcript (revisit, {E2_TIME}, 20 minutes after Encounter 1) — the "
    "CURRENT visit",
    "content": E2_LINES,
}
RESULTS = r18.RESULTS
TITLES = r17.TITLES
KEYS = r17.KEYS
REVIEW = r17.REVIEW
COMPLAINTS = r17.COMPLAINTS
EXAM = r17.EXAM
TH = r17.TH
FINDINGS = r17.FINDINGS
PLAN_KEY = r17.PLAN_KEY
EDUCATION = r17.EDUCATION
FOLLOW_UP = _key("Follow-Up & Monitoring Strategy")
INVESTIGATIONS = _key("Investigations Compared")


def plan() -> NotePlanV1:
    """Encounter 2's note plan as round 19 carried it: no fact ledger (``criticalFacts`` absent)."""
    raw: dict[str, Any] = json.loads(
        json.dumps(_plan([CLINIC, E1, E2, RESULTS], TITLES).model_dump(by_alias=True))
    )
    raw["coverage"]["criticalFacts"] = None
    return NotePlanV1.model_validate(raw)


def plan_with_ledger() -> NotePlanV1:
    """The same plan with a (checked, empty) fact ledger: the coverage check runs."""
    return _plan([CLINIC, E1, E2, RESULTS], TITLES)


def whole(**sections: str) -> dict[str, str]:
    return {key: sections.get(key, "Not discussed") for key in KEYS}


def answer(sections: dict[str, str]) -> str:
    """A plan call's JSON answer: one string per section key."""
    return json.dumps(sections)


# --- the notes as stored ------------------------------------------------------------------------

#: v1 — Review of Previous Plan & Adherence.
V1_REVIEW = (
    "Earlier record (2026-06-20): Advised diet control for type 2 diabetes. Started Atorvastatin "
    "10 mg HS."
)
#: v1 — Presenting Complaints & Updates (N5: the uncited encounter-1 opening before its label).
V1_COMPLAINTS = (
    "For the last two days the patient has had a tightness in their chest, which comes when the "
    "patient climbed the stairs to their office on the second floor. Encounter 1 (2026-10-22 05:31 "
    "UTC): It lasts maybe five minutes and goes away when the patient sits down [S9 E1]. Sometimes "
    "the patient feels a little shot of breath with it [S9 E1]. A little better since this "
    "morning; has not climbed stairs since then [S53 E2]. Only a little tightness when walking "
    "fast from the parking area, which went away in a minute [S53 E2, S55 E2]."
)
#: v1 — Clinical Examination Updates and Investigations Compared. The run also cited ``R4`` (the
#: clinic's vitals row), which this fixture's results block does not carry: dropped here.
V1_EXAM = (
    "Blood pressure measured at 146/90 mmHg and pulse is 82 bpm [S63 E2]. Encounter 1 (2026-10-22 "
    "05:31 UTC): Heart sounds are normal, no murmur [S32 E1]. The chest is clear on both sides [S32 "
    "E1]. There is no swelling in the legs [S32 E1]."
)
V1_INVESTIGATIONS = (
    "ECG: Normal sinus rhythm, rate 80/min, no ST-T changes [R1]. Troponin I (hs): 12 ng/L "
    "(reference < 34 ng/L) [R1]. HbA1c: 9.2% [R1]."
)
#: v1 — Treatment History & Response.
V1_TH = (
    "Earlier record (2026-06-20): Type 2 diabetes on metformin 500 mg BD; HbA1c 7.8%; Advised diet "
    "control. Atorvastatin 10 mg HS started [S19 E1]. Earlier record (2025-11-14): Known "
    "hypertension, was on amlodipine 5 mg once daily (stopped by patient in 2026). Allergy: "
    "penicillin (rash). Current medications include Metformin 500 mg BD and Atorvastatin 10 mg HS "
    "[S19 E1].\nEarlier record (2026-06-20): Atorvastatin 10 mg at night."
)
#: v1 — New Findings & Complications (D9: "episode" cites today's S55).
V1_FINDINGS = (
    "The patient's diabetes is not well controlled with an HbA1c of 9.2% [S50 E2]. The chest "
    "tightness has improved, but there was a brief episode when walking fast from the parking area "
    "[S55 E2]."
)
#: v1 — Plan of Care – Current (D5 baseline: metformin "due to high sugars").
V1_PLAN = (
    "Metformin increased to 1000mg twice daily with meals due to high sugars [S64 E2]. Amlodipine "
    "5mg once in the morning started for blood pressure [S65 E2]. Aspirin 75mg after breakfast "
    "continued [S74 E2]. Earlier record (2026-06-20): Atorvastatin 10 mg at night continued. "
    "Referral for a treadmill stress test next week to check the heart properly [S69 E2]. Cut down "
    "on sweets and rice, and walk 30 minutes daily on flat ground, not stairs [S70 E2]. Small "
    "portions of fruit are fine, one serving at a time; keep mangos occasional due to sweetness "
    "[S73 E2]."
)
V1_FOLLOW_UP = (
    "Review in 4 weeks with a fasting sugar [S82 E2]. Come earlier if the chest pain gets worse, "
    "and go to the emergency department if it comes at rest [S83 E2]."
)
V1_EDUCATION = (
    "Metformin 1,000 milligrams twice daily with meals [S64 E2, S74 E2]. Amlodipine 5mg once in the "
    "morning [S65 E2, S74 E2]. Aspirin 75mg after breakfast [S74 E2]."
)

#: v2 (whole regenerate) — Review of Previous Plan & Adherence (D9: the leaked lead).
V2_REVIEW = (
    "Earlier record (2026-06-20): Review of previous plan: Advised diet control for type 2 "
    "diabetes. Started Atorvastatin 10 mg HS. Earlier record (2026-06-20): Type 2 diabetes on "
    "metformin 500 mg BD; HbA1c 7.8 %; Advised diet control. Atorvastatin 10 mg HS started."
)
#: v2 — Presenting Complaints & Updates (N5 variant: encounter-1 content cited S53 E2 + S9 E1).
V2_COMPLAINTS = (
    "Tightness is a little better since this morning; only a little when walking fast from the "
    "parking area, it went away in a minute [S52 E2, S55 E2]. Patient admits not being careful "
    "with sweets recently due to high sugars [S51 E2]. Encounter 1 (2026-10-22 05:31 UTC): The "
    "tightness comes when climbing stairs to their office on the second floor and sometimes the "
    "patient feels a little shot of breath with it [S6 E1, S9 E1].\nPatient reports tightness in "
    "chest when climbing stairs to the second floor, lasting maybe five minutes and going away when "
    "sitting down [S53 E2, S9 E1]."
)
#: v2 — Treatment History & Response (F1: metformin 500 mg as current; F13: the unlabelled clinic
#: record).
V2_TH = (
    "Allergies: Penicillin with a rash [S17 E1]. Current medications: Metformin 500 mg BD and "
    "Atorvastatin 10 mg HS (at night) [S19 E1, S74 E2]. Earlier record (2026-03-03): Patient "
    "reports occasional dizziness; Neurological exam within normal limits; Advised MRI Brain; MRI "
    "not done. History of hypertension was noted, and the patient stopped taking amlodipine 5 mg "
    "once daily in 2026."
)
V2_EXAM = (
    "Blood pressure measured at 146/90 mmHg and pulse is 82 bpm [S63 E2]. Encounter 1 (2026-10-22 "
    "05:31 UTC): Heart sounds are normal, no murmur [S32 E1]. Chest is clear on both sides [S32 "
    "E1]. No swelling in legs [S32 E1]."
)
V2_INVESTIGATIONS = (
    "ECG: Normal sinus rhythm, rate 80/min, no ST-T changes [R1]. Troponin I (hs): 12 ng/L "
    "(reference < 34 ng/L) [R1]. HbA1c: 9.2% [R1], which is not well controlled [S50 E2]."
)
V2_FINDINGS = (
    "ECG is normal with no signs of a heart attack [R1]. Troponin I (hs) is 12 ng/L, which is "
    "normal [R1]. HbA1c is 9.2% [R1], indicating that the diabetes is not well controlled [S50 E2]."
)
#: v2 — Plan of Care – Current (D5: metformin "for blood pressure control"; F3: atorvastatin
#: labelled as the earlier record although S68 E2 continues it today).
V2_PLAN = (
    "Metformin increased to 1000mg twice daily for blood pressure control [S64 E2]. Amlodipine 5mg "
    "once daily started for blood pressure [S65 E2]. Aspirin 75mg after breakfast continued [S74 "
    "E2]. Earlier record (2026-06-20): Atorvastatin 10 mg at night continued. Patient advised to "
    "cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs [S70 E2]. "
    "Small portions of fruit are fine, one serving at a time; keep mangos occasional due to "
    "sweetness [S73 E2].\nThe doctor is also referring the patient for a treadmill stress test next "
    "week to check the heart properly [S69 E2]."
)
V2_EDUCATION = (
    "Metformin 1,000 milligrams twice daily with meals [S64 E2, S74 E2]. Amlodipine 5mg once in the "
    "morning [S65 E2, S74 E2]. Aspirin 75mg after breakfast, at atorvastatin at night [S74 E2]."
)

#: The v1 note (the regenerate's previous version), the sections this lane reads.
V1 = whole(
    **{
        REVIEW: V1_REVIEW,
        COMPLAINTS: V1_COMPLAINTS,
        EXAM: V1_EXAM,
        INVESTIGATIONS: V1_INVESTIGATIONS,
        TH: V1_TH,
        FINDINGS: V1_FINDINGS,
        PLAN_KEY: V1_PLAN,
        FOLLOW_UP: V1_FOLLOW_UP,
        EDUCATION: V1_EDUCATION,
    }
)
#: The v2 whole regenerate, as the model answered it.
V2 = whole(
    **{
        REVIEW: V2_REVIEW,
        COMPLAINTS: V2_COMPLAINTS,
        EXAM: V2_EXAM,
        INVESTIGATIONS: V2_INVESTIGATIONS,
        TH: V2_TH,
        FINDINGS: V2_FINDINGS,
        PLAN_KEY: V2_PLAN,
        FOLLOW_UP: V1_FOLLOW_UP,
        EDUCATION: V2_EDUCATION,
    }
)
