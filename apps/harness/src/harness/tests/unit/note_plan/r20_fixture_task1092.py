"""TASK-1092 wave-6 lane A — the round-20 scripted consultation, as the note plan carried it.

Consultation ``01a16342-fae6-7e4b-851b-c46d439c2956`` (ArcaAI tenant, workflow
``arcaai-bren-consultation``): encounter 1 new visit 10:58 UTC, encounter 2 revisit 11:03 UTC, then a
section regenerate, a whole regenerate (v3), a correction (v4), a save (v5) and the signed note.

The transcript lines are the run's own final segments (``.e2e-tools/t1079/r14/out/e1-R20AA.jsonl``
and ``e2-R20AB.jsonl``, ``isFinal`` frames by ``utteranceIndex``), numbered as the notes cite them:
S-number = utterance index + 1 in encounter 1, encounter 2 continuing after its 53 segments (S54 =
encounter 2's first). Malayalam-mixed lines are kept as spoken (owner rule: no word is filtered for its
script). The clinic records are the synthetic patient's three case sheets (as rounds 17 – 19). The
Today / previous-plan ledger rows are written from the stored notes' "Today's Recorded Facts" (the
ledger item itself is not in the evidence). The note texts are ``note-R20AA-v1.md`` (encounter 1),
``note-R20AB-v1.md``, ``-section-regen.md``, ``-whole-regen.md`` and the encounter-2 live snapshots.
The document templates are owner-frozen.

Not a test module: the wave-6 lane-A tests import it.
"""

from __future__ import annotations

from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan import r17c_fixture_task1092 as r17
from harness.tests.unit.note_plan import r18_fixture_task1092 as r18
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-22 10:58 UTC"
E2_TIME = "2026-10-22 11:03 UTC"
E1_LEAD = f"Encounter 1 ({E1_TIME})"

CLINIC = r17.CLINIC
E1_LINES = (
    "[S1 E1 Doctor 00:02] Good Morning\n"
    "[S2 E1 Doctor 00:06] Please have a seat. How are you today?\n"
    "[S3 E1 Patient 00:15] Good Morning, Dr. I am okay, a bit tired. The traffic was terrible this morning\n"
    "[S4 E1 Doctor 00:22] It always is at this hour. So, what brings you in today?\n"
    "[S5 E1 Patient 00:29] For the last two days I have had a tightness in my chest\n"
    "[S6 E1 Patient 00:38] It comes when I climbed the stairs to my office. It is on the second floor\n"
    "[S7 E1 Doctor 00:42] How long does the tightness last?\n"
    "[S8 E1 Doctor 00:45] And does it go anywhere?\n"
    "[S9 E1 Doctor 00:48] to your arm of jaw\n"
    "[S10 E1 Patient 00:59] It lasts maybe five minutes and goes away when I sit down, it does not go to my arm\n"
    "[S11 E1 Patient 01:05] Sometimes I feel a little shot of breath with it\n"
    "[S12 E1 Doctor 01:07] Any sweating\n"
    "[S13 E1 Doctor 01:09] palpitations\n"
    "[S14 E1 Doctor 01:13] or fainting with these episodes\n"
    "[S15 E1 Patient 01:21] No sweating and no fainting, palpitations, no\n"
    "[S16 E1 Doctor 01:25] Have you had any chest pain at rest?\n"
    "[S17 E1 Doctor 01:28] or at night while sleeping\n"
    "[S18 E1 Patient 01:34] No, only when I walk fast or climb\n"
    "[S19 E1 Doctor 01:40] Okay. Do you have any allergies to medicines?\n"
    "[S20 E1 Patient 01:48] Yes, Penicillin, I get a rash all over my body\n"
    "[S21 E1 Doctor 01:58] Noted: allergic to penicillin with a rash. What medicines are you taking at the moment?\n"
    "[S22 E1 Patient 02:12] metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and Atorvastatin ten milligrams at night\n"
    "[S23 E1 Doctor 02:17] Sorry, did you say at a vastet in 20?\n"
    "[S24 E1 Patient 02:23] No Dr. Tenn് മില്ലഗ്രാം. Only Tenn്\n"
    "[S25 E1 Doctor 02:29] Fine, at a vastet in ten milligrams at night\n"
    "[S26 E1 Doctor 02:33] Do you smoke or drink alcohol?\n"
    "[S27 E1 Patient 02:43] I stopped smoking five years ago. I drink only occasionally at weddings\n"
    "[S28 E1 Doctor 02:49] Is there any family history of heart disease?\n"
    "[S29 E1 Doctor 02:55] Like your parents or brothers having heart attacks\n"
    "[S30 E1 Patient 03:05] No, no family history of heart disease. My mother had diabetes\n"
    "[S31 E1 Patient 03:12] Doctor, he also gets breathless at night sometimes\n"
    "[S32 E1 Patient 03:15] I have no sisters\n"
    "[S33 E1 Doctor 03:23] Thank you. That is helpful. Do you need extra pillows to sleep?\n"
    "[S34 E1 Patient 03:27] No, വൺ പിലോ ഇസ് ഇനഫ്\n"
    "[S35 E1 Patient 03:31] The breathlessness at night is rare\n"
    "[S36 E1 Doctor 03:44] Now let me examine you. The nurse measured your blood pressure at 152/94. and your pulse is 88\n"
    "[S37 E1 Doctor 03:53] Your heart sounds are normal, no murmur. The chest is clear on both sides\n"
    "[S38 E1 Doctor 03:56] There is no swelling in your legs\n"
    "[S39 E1 Doctor 04:18] So, the tightness on exertion could be angina. which means the heart is not getting enough blood when it works harder. It could also be something less serious. But we must rule out the heart first\n"
    "[S40 E1 Patient 04:21] Is it a heart attack?\n"
    "[S41 E1 Patient 04:22] Dr\n"
    "[S42 E1 Doctor 04:30] I do not think you are having a heart attack now, but we need tests\n"
    "[S43 E1 Doctor 04:43] I am ordering an ECG and a troponin blood test today, and an HbA1c for your diabetes\n"
    "[S44 E1 Doctor 04:53] I am also starting Aspirin 75mg once daily after food\n"
    "[S45 E1 Patient 04:59] Okay. Is Aspirin safe with my other tablets?\n"
    "[S46 E1 Doctor 05:00] Yes\n"
    "[S47 E1 Doctor 05:05] It is safe with metformin and atorvastatin\n"
    "[S48 E1 Doctor 05:08] take it off to breakfast\n"
    "[S49 E1 Doctor 05:30] Very important if the chest pain comes at rest. Lasts more than 15 minutes, or you feel sweaty or faint, go straight to the emergency department. Do not wait\n"
    "[S50 E1 Patient 05:39] Understood. I will go to the emergency department if that happens\n"
    "[S51 E1 Doctor 05:48] Please avoid climbing stairs quickly and heavy exercise until we have the results\n"
    "[S52 E1 Doctor 05:53] Please come back to me today with the results\n"
    "[S53 E1 Patient 05:59] Thank you, Dr. I will come back after the tests"
)
E2_LINES = (
    "[S54 E2 Doctor 00:02] Welcome back!\n"
    "[S55 E2 Doctor 00:08] Please sit down. Did the tests go smoothly?\n"
    "[S56 E2 Patient 00:16] Yes, Dr., It took some time at the lab, but it is done.\n"
    "[S57 E2 Doctor 00:29] Good. Your ECG is normal. No signs of a heart attack. The troponin is 12, which is normal\n"
    "[S58 E2 Patient 00:32] That is a relief.\n"
    "[S59 E2 Doctor 00:43] Your HbA1c is 9.2%. So your diabetes is not well controlled\n"
    "[S60 E2 Patient 00:51] I have not been careful with sweets recently, I must admit.\n"
    "[S61 E2 Doctor 00:53] I understand.\n"
    "[S62 E2 Doctor 00:58] How is the chest tightness since this morning?\n"
    "[S63 E2 Patient 01:05] A little better. I have not climbed stairs since then.\n"
    "[S64 E2 Doctor 01:11] Any tightness at all while walking from the lab to here.\n"
    "[S65 E2 Patient 01:21] Only a little when I walked fast from the parking area, it went away in a minute\n"
    "[S66 E2 Doctor 01:25] Did you take the aspirin this morning?\n"
    "[S67 E2 Patient 01:34] Yes! After break fast, as you said, no stomach upset.\n"
    "[S68 E2 Doctor 01:41] Good. Any black stools or bleeding gums since starting it?\n"
    "[S69 E2 Patient 01:45] No, nothing like that.\n"
    "[S70 E2 Patient 01:54] Doctor, should he stop going to the office he climbs those stairs every day\n"
    "[S71 E2 Doctor 01:55] He can go to work.\n"
    "[S72 E2 Doctor 02:04] But please use the lift for now, and no rushing on the stairs until the stress test.\n"
    "[S73 E2 Doctor 02:17] The nurse checked your blood pressure again. It is 146/90, and your pulse is 82.\n"
    "[S74 E2 Doctor 02:27] Because the sugars are high, I am increasing Metformin to 1000mg twice daily.\n"
    "[S75 E2 Doctor 02:36] For the blood pressure, I am starting amlodipine 5mg once daily.\n"
    "[S76 E2 Patient 02:41] Will the amlodipine make me dizzy?\n"
    "[S77 E2 Doctor 02:52] Some people get mild ankle swelling or dizziness at first. If it is bad, call the clinic\n"
    "[S78 E2 Doctor 02:58] Continue the aspirin and the atorvastatin as before\n"
    "[S79 E2 Doctor 03:08] I am also referring you for a treadmill stress test next week to check the heart properly.\n"
    "[S80 E2 Doctor 03:20] Please cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs.\n"
    "[S81 E2 Patient 03:24] Doctor, can I still eat fruits?\n"
    "[S82 E2 Patient 03:30] My wife says mangoes are bad for sugar.\n"
    "[S83 E2 Doctor 03:40] Small portions of fruit are fine, one serving at a time. Mangos are very sweet.\n"
    "[S84 E2 Doctor 03:43] So keep them occasional.\n"
    "[S85 E2 Doctor 04:11] Let me explain the medicines once more. Metformin 1,000 milligrams twice daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a vastet in 10 milligrams at night\n"
    "[S86 E2 Patient 04:25] metformin വ തൗസണ്ട് ട്വൈസ് ആംലോഡിപീൻ ഫൈവ് ഇൻ ദ മോർനിങ് Aspirin after breakfast, at atorvastatin at night\n"
    "[S87 E2 Patient 04:26] correct.\n"
    "[S88 E2 Doctor 04:33] Exactly right. I will write it down for you as well.\n"
    "[S89 E2 Doctor 04:47] If you get diarrhea or stomach pain with the higher Metformin dose, take it in the middle of the meal. and tell us if it continues\n"
    "[S90 E2 Patient 04:56] Okay, and the stress test. Do I need to stop any tablets before it?\n"
    "[S91 E2 Doctor 05:08] The cardiology team will tell you, usually you continue everything. Bring this report with you.\n"
    "[S92 E2 Patient 05:13] ഓക്കേ ഡോക്ടർ, when should I come back?\n"
    "[S93 E2 Doctor 05:18] Review in 4 weeks with a fasting sugar.\n"
    "[S94 E2 Doctor 05:30] Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest.\n"
    "[S95 E2 Patient 05:33] Thank you very much, Dr."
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
#: Encounter 1's Today ledger rows (its stored note's "Today's Recorded Facts").
E1_TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "E1-F3 allergy: Allergic to Penicillin with a rash. [S20 E1]\n"
    "E1-F4 medication: metformin five hundred milligrams twice a day for diabetes. and "
    "Atorvastatin ten milligrams at night [S22 E1]\n"
    "E1-F5 medication: Fine, at a vastet in ten milligrams at night [S25 E1]\n"
    "E1-F12 medication: starting Aspirin 75mg once daily after food [S44 E1]",
}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Interval since last visit: 6 minutes — from Encounter 1 "
    f"({E1_TIME}) to Encounter 2 ({E2_TIME}) of this consultation.\n"
    "Vitals stated in this consultation: BP 146/90 mmHg [S73 E2] · HR 82 bpm [S73 E2]\n"
    "E2-F5 dose_change: I am increasing Metformin to 1000mg twice daily. [S74 E2]\n"
    "E2-F6 medication: I am starting amlodipine 5mg once daily. [S75 E2]\n"
    "E2-F7 medication: Continue the aspirin and the atorvastatin as before. [S78 E2]\n"
    "E2-F8 medication: Metformin 1,000 milligrams twice daily with meals. [S85 E2]\n"
    "E1-F3 allergy: Allergic to Penicillin with a rash. [S20 E1]\n"
    "E1-F5 medication: Fine, at a vastet in ten milligrams at night [S25 E1]",
}
PREVIOUS_PLAN = {
    "key": "previous_plan",
    "role": "encounter_ledger",
    "label": f"Previous plan (Encounter 1, {E1_TIME}) — what the current visit reviews",
    "content": "E1-F14 order: I am ordering an ECG and a troponin blood test today, and an HbA1c "
    "for your diabetes [S43 E1]\n"
    "E1-F15 medication: I am also starting Aspirin 75mg once daily after food [S44 E1]\n"
    "E1-F18 follow_up: Please come back to me today with the results [S52 E1]",
}
TITLES = r17.TITLES
E1_TITLES = r17.E1_TITLES
KEYS = r17.KEYS
E1_KEYS = r17.E1_KEYS
IDENTIFIERS = _key("Patient Identifiers")
INTERVAL = _key("Interval Since Last Visit")
REVIEW = r17.REVIEW
COMPLAINTS = r17.COMPLAINTS
EXAM = r17.EXAM
INVESTIGATIONS = _key("Investigations Compared")
TH = r17.TH
FINDINGS = r17.FINDINGS
PLAN_KEY = r17.PLAN_KEY
FOLLOW_UP = _key("Follow-Up & Monitoring Strategy")
EDUCATION = r17.EDUCATION
MEDS = r17.MEDS
E1_COMPLAINTS = _key("Presenting Complaints")
E1_DIAGNOSIS = _key("Diagnosis")
E1_PLAN = _key("Plan of Care")
E1_EDUCATION = _key("Patient Education & Consent")


def plan() -> NotePlanV1:
    """Encounter 2's (the revisit's) note plan, with both encounters' ledger rows."""
    return _plan([CLINIC, E1, E2, RESULTS, TODAY, PREVIOUS_PLAN], TITLES)


def plan_e1() -> NotePlanV1:
    """Encounter 1's (the new visit's) note plan."""
    return _plan([CLINIC, E1_ONLY, E1_TODAY], E1_TITLES)


def whole(**sections: str) -> dict[str, str]:
    return {key: sections.get(key, "Not discussed") for key in KEYS}


def whole_e1(**sections: str) -> dict[str, str]:
    return {key: sections.get(key, "Not discussed") for key in E1_KEYS}


# --- the Document templates (owner-frozen), as the system prompt carries them -----------------
#: ``07b-arcaai-clinical-content-v3.ts`` (removed by TASK-1106) BREAST_ENDOCRINE_FOLLOWUP_CONTENT_V3: its heading block, verbatim at round 20.
TEMPLATE_REVISIT = (
    "\n"
    'When the current encounter’s department is "Breast & Endocrine Surgery" and the patient is a REVIEW (follow-up), produce a structured clinical summary using these headings in order:\n'
    "\n"
    "**Patient Identifiers**\n"
    "\n"
    "   - SOURCE: encounter metadata; the primary diagnosis may come from the record, dated.\n"
    "   - Name, Hospital/Visit Number, Date of Review, Primary Diagnosis\n"
    "   - Omit any item that was not supplied. Never construct an identifier.\n"
    "\n"
    "**Interval Since Last Visit**\n"
    "\n"
    "   - SOURCE: encounter metadata and the prior record for the previous visit date; today's transcript for interim events.\n"
    "   - Time elapsed and interim events (surgery performed, RAI/chemo cycles, complications, admissions)\n"
    "   - State the interval only if the previous visit date is known, and name the date it runs from. Record an interim event only if it was described today or is documented in the record — in which case date it. Never assume a planned operation or cycle actually took place.\n"
    "\n"
    "**Review of Previous Plan & Adherence**\n"
    "\n"
    "   - SOURCE: prior record for the plan — date it; today's transcript for adherence, tolerance and side effects.\n"
    "   - Last plan recap (surgery/systemic/RAI/thyroxine/calcium regimen), adherence, tolerance, side effects\n"
    '   - Adherence, tolerance and side effects come only from what the patient said today. Never record "tolerating well" or "compliant" from silence. If the previous plan was not raised today, omit this heading.\n'
    "\n"
    "**Presenting Complaints & Updates**\n"
    "\n"
    "   - SOURCE: today's transcript only.\n"
    "   - New or ongoing issues since prior visit (e.g., pain, swelling, wound issues, voice change, hypocalcemic symptoms)\n"
    "\n"
    "**Clinical Examination Updates**\n"
    "\n"
    "   - SOURCE: today's transcript only, plus `Recent Vitals` under the VITALS rule above. Omit any sub-item not examined today.\n"
    "   - **General Exam:** updated vitals/systemic exam\n"
    "   - **Local Exam:**\n"
    "     • **Breast:** operative site status, seroma, infection, ROM of shoulder, lymphedema; axillary basin\n"
    "     • **Thyroid/Parathyroid:** neck scar/wound, voice quality, signs of hypocalcemia, cervical nodes\n"
    '   - Wound and site status are recorded only if inspected today. Never write "wound healthy", "no seroma", "no signs of hypocalcemia" or any other negative unless the clinician said so.\n'
    "\n"
    "**Investigations Compared**\n"
    "\n"
    "   - SOURCE: today's transcript for the current result and the comparison the clinician drew; the prior record may supply the earlier value, dated. Every value carries its date.\n"
    "   - Imaging: new vs. prior mammogram/US/MRI/PET-CT; neck US (nodule/bed, nodes) with trend\n"
    "   - Pathology addenda if any; margins, nodes, receptor conversions\n"
    "   - Labs: thyroid panel (TSH/FT4/T3), Tg/TgAb if applicable; Ca/iCa/PTH/Vit D; tumor markers; show trend (↑/↓/stable) with dates\n"
    "   - Show a trend arrow only where two dated values are actually available; otherwise report the single value with its date. Never estimate a missing prior value to complete a comparison, and never report a receptor conversion that no report states.\n"
    "\n"
    "**Treatment History & Response**\n"
    "\n"
    "   - SOURCE: today's transcript; the prior record may supply regimen detail referred to today, dated.\n"
    "   - Ongoing systemic therapy (chemo/hormonal/targeted), RAI doses, levothyroxine/anti-thyroid meds, calcium/vit D; clinical/lab response and AEs\n"
    "   - Record response only as the clinician characterised it today; do not derive it from the lab trend yourself.\n"
    "\n"
    "**New Findings & Complications**\n"
    "\n"
    "   - SOURCE: today's transcript only.\n"
    "   - Recurrence/suspicion, contralateral lesions, metastasis; post-op issues (infection, hematoma, seroma, hypocalcemia, vocal cord palsy)\n"
    "   - Record a suspicion of recurrence only if the clinician voiced it. Do not raise one yourself.\n"
    "\n"
    "**Plan of Care – Current**\n"
    "\n"
    "   - SOURCE: today's transcript only. If no plan was made today, omit this heading — never restate the previous plan here.\n"
    "   - Management plan from **this** encounter: further surgery/procedures, systemic therapy changes, RAI plans, thyroid hormone adjustments, calcium/vit D changes, **investigations ordered today**\n"
    '   - Record a dose change only where the new dose was spoken. "Continue same dose" is recorded only where the clinician said it, and names only the drugs the clinician named.\n'
    "\n"
    "**Follow-Up & Monitoring Strategy**\n"
    "\n"
    "    - SOURCE: today's transcript only.\n"
    "    - Next review interval; monitoring parameters (labs/imaging), survivorship/rehab referrals; patient-reported outcome tracking\n"
    "\n"
    "**Patient Education & Consent**\n"
    "\n"
    "    - SOURCE: today's transcript only.\n"
    "    - Counseling provided, return precautions, wound/voice/hypocalcemia instructions, therapy-specific counseling; consent updates\n"
    "    - Record only counselling that was actually given in this conversation.\n"
    "\n"
    "**Prepared By & Signatories**\n"
    "\n"
    "    - SOURCE: encounter metadata only.\n"
    "    - Prepared By: [Clinician Name & Role]\n"
    "    - Signatories: [Co-signers & Dates]\n"
    "    - Fill each line only from supplied metadata. If it was not supplied, omit that line. Never output the bracketed placeholder text and never invent a name, role or date.\n"
)
#: ``07b-arcaai-clinical-content-v3.ts`` (removed by TASK-1106) BREAST_ENDOCRINE_NEW_REFERRAL_CONTENT_V3: its heading block, verbatim at round 20.
TEMPLATE_NEW = (
    'When the current encounter’s department is "Breast & Endocrine Surgery" and the patient is NEW or REFERRAL, produce a structured clinical summary using these headings in order:\n'
    "\n"
    "**Patient Demographics**\n"
    "\n"
    "   - SOURCE: encounter metadata only, supplemented by details stated aloud today.\n"
    "   - Name, Hospital/Visit Number, Age, Sex, Date of Admission (DOA), Date of Surgery (DOS, if applicable)\n"
    "   - Omit any item that was not supplied. Never construct an identifier or a date, and never record a date of surgery for an operation that has only been proposed.\n"
    "\n"
    "**Risk Factors & Exposures**\n"
    "\n"
    "   - SOURCE: today's transcript only.\n"
    "   - BMI; prior chest/neck radiation; tobacco/alcohol use; diet; physical activity; endocrine disruptors (if relevant)\n"
    "   - Record only factors the patient was asked about and answered. Do not compute BMI unless height and weight were both stated today or the BMI itself was stated. Silence about tobacco or alcohol is not abstinence.\n"
    "\n"
    "**Personal & Reproductive History**\n"
    "\n"
    "   - SOURCE: today's transcript only. Omit any sub-item not elicited today; record only the individual data points that were actually given.\n"
    "   - Menstrual history (menarche, LMP, cycle regularity, menopause, flow, dysmenorrhea, OCP/HRT)\n"
    "   - Obstetric history (G-P-L-A, deliveries, age at last childbirth)\n"
    "   - Lactation history (duration, difficulties)\n"
    "   - Endocrine symptoms (thyroid: hypo/hyper features, compressive symptoms; parathyroid: bone pain, nephrolithiasis, fractures, neurocognitive symptoms)\n"
    "   - Record a G-P-L-A string only if the clinician stated it or all four values were given; never derive or complete it. Never assume menopausal status from age.\n"
    "\n"
    "**Family History**\n"
    "\n"
    "   - SOURCE: today's transcript only.\n"
    "   - Breast/thyroid/endocrine malignancies or benign disease; relationship and age at diagnosis; known genetic syndromes (e.g., BRCA, MEN)\n"
    "   - Record a genetic syndrome only if it was named, and a mutation only if a result was reported.\n"
    "\n"
    "**Presenting Complaints**\n"
    "\n"
    "   - SOURCE: today's transcript only.\n"
    "   - Chief complaint(s) with onset, duration, progression, associated positives/negatives\n"
    "   - Record each attribute only where it was stated; a negative only where it was explicitly denied.\n"
    "\n"
    "**History of Illness**\n"
    "\n"
    "   - SOURCE: today's transcript only.\n"
    "   - Symptom evolution narrative, organ-specific details (e.g., breast lump changes, nipple discharge, skin changes; thyroid nodule growth, voice change, dysphagia/dyspnea; hyper/hypocalcemic symptoms)\n"
    "   - Describe growth or change only as the patient described it; do not infer progression from imaging.\n"
    "\n"
    "**Past Medical & Surgical History**\n"
    "\n"
    "   - SOURCE: today's transcript; an entry from the prior record may appear if it was raised today, and it then carries its date.\n"
    "   - Prior diagnoses (DM, HTN, CAD, CKD, etc.), surgeries/procedures with dates, complications/outcomes\n"
    "\n"
    "**Treatment History**\n"
    "\n"
    "   - SOURCE: today's transcript; the prior record may supply a therapy referred to today, dated.\n"
    "   - Previous RAI doses, prior thyroid hormone therapy (dose/titration)\n"
    "   - Reproduce doses exactly as stated. Never reconstruct a titration history.\n"
    "\n"
    "**Medications & Allergies**\n"
    "\n"
    "   - SOURCE: today's transcript.\n"
    "   - Current medications (name, dose, route, frequency, duration), adherence/tolerance\n"
    "   - Drug/contrast allergies; reactions\n"
    '   - Record only what was stated. Never write "no known drug allergy" unless the patient was asked and denied it. Where a drug name was mangled by the microphone, repair it only through the RULE 6 gate and show the raw transcription alongside; a dose, strength or frequency is never repaired, and never substituted from a recorded value.\n'
    "\n"
    "**Physical Examination**\n"
    "\n"
    "    - SOURCE: today's transcript only, plus `Recent Vitals` under the VITALS rule above. Omit every sub-item not examined today; do not describe an examination that did not happen.\n"
    "    - **General Exam:** vitals (HR, BP, RR, T, SpO₂, Wt/BMI), systemic findings\n"
    "    - **Local Exam:**\n"
    "      • **Breast:** side/site, size (L×W×D), margins, mobility, consistency, tenderness, skin tethering/peau d’orange, nipple retraction/discharge; **axillary/supraclavicular nodes** (size, mobility, fixation)\n"
    "      • **Thyroid/Parathyroid:** goiter size (WHO/clinical), nodules (number, size, consistency), tenderness, tracheal deviation, Pemberton’s sign; **cervical nodes** (levels, size, fixity); voice/stridor\n"
    '    - Record side, site and dimensions only as spoken — laterality is never inferred. Record a sign such as Pemberton\'s only if it was elicited and its result stated. Node status is recorded only if the basin was examined; "no palpable nodes" requires the clinician to have said so.\n'
    "\n"
    "**Investigations**\n"
    "\n"
    "    - SOURCE: today's transcript for what was reviewed or reported today; the prior record may supply a result the clinician referred to, dated. Every result carries its date.\n"
    "    - **Imaging:** Mammogram/US breast, MRI breast; Neck US; CT/MRI/PET-CT (include BI-RADS/TIRADS, size, characteristics, node status, extrathyroidal extension, metastasis; with **dates**)\n"
    "    - **Biopsy/Pathology:** FNAC/core/HPE (grade, margins, LVI/PNI, nodes, extrathyroidal extension; **ER/PR/HER2**, Ki-67; molecular if available; with **dates**)\n"
    "    - **Laboratory:** CBC, LFTs; **Thyroid** (TSH, FT4/T3, anti-TPO/TgAb); **Parathyroid/Calcium** (Ca, iCa, PTH, Vit D, phosphate, 24-hr Ca); tumor markers if any (CEA, CA 15-3), with **dates**\n"
    "    - Omit any sub-item with no reported result. Never assign a BI-RADS or TIRADS category, a grade, a margin status, a node count or a receptor status that no report stated, and never complete a partial panel.\n"
    "\n"
    "**Diagnosis**\n"
    "\n"
    "    - SOURCE: today's transcript only.\n"
    "    - Confirmed and provisional diagnosis(es), by name. Do not write, guess, or transcribe a diagnostic code — codes are attached separately from a verified terminology source; list **all** differentials in order of likelihood if provisional\n"
    "    - Record a stage only if it was stated — never derive one from the imaging or pathology described. Add no differential of your own.\n"
    "\n"
    "**Plan of Care**\n"
    "\n"
    "    - SOURCE: today's transcript only. If no plan was discussed today, omit this heading and all its sub-items — never restate a plan from the record here.\n"
    "    - **Surgical/Procedural:** planned operation (e.g., breast-conserving surgery/mastectomy; hemithyroidectomy/total thyroidectomy; parathyroidectomy), timing, consent status\n"
    "    - **Medical:** medications (e.g., levothyroxine titration, anti-thyroid drugs, calcium/vit D), systemic therapy plans (chemo/hormonal, targeted, RAI)\n"
    "    - **Referrals:** medical oncology, radiation oncology, endocrinology, genetics, physiotherapy\n"
    "    - **Follow-Up:** timeframe and purpose; required pre-op optimization steps\n"
    "    - Record the procedure named, including side, exactly as stated; a mangled procedure name is repaired under RULE 6 and annotated, but the side is never repaired. Record doses only where spoken. List only referrals that were actually made.\n"
    "\n"
    "**Patient Education & Consent**\n"
    "\n"
    "    - SOURCE: today's transcript only.\n"
    "    - Risks/benefits discussed, expectations, wound/voice/hypocalcemia precautions, teaching materials provided; consent obtained\n"
    "    - Record consent only if it was actually taken today, and record exactly what was consented to. Never record a standard risk-disclosure list that was not spoken.\n"
)


# --- the notes as stored (sections, without the code-built Today's Recorded Facts) ----------

#: ``note-R20AA-v1.md`` — encounter 1's note.
E1_V1: dict[str, str] = {
    _key("Patient Demographics"): ("Not discussed"),
    _key("Risk Factors & Exposures"): (
        "Stopped smoking five years ago [S27 E1]. No family history of heart disease reported. Mother had diabetes [S30 E1]."
    ),
    _key("Personal & Reproductive History"): ("No sisters reported [S32 E1]."),
    _key("Family History"): ("No family history of heart disease reported [S30 E1]."),
    _key("Presenting Complaints"): (
        "Tightness in chest for the last two days, occurring when climbing stairs to the second floor. Lasts about five minutes and resolves with sitting down. Occasional breathlessness at night [S51 E1]."
    ),
    _key("History of Illness"): (
        "Occasional nocturnal breathlessness reported by wife; patient denies orthopnoea [R1]. Previous history of occasional palpitations. Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily (stopped by patient in 2026)."
    ),
    _key("Past Medical & Surgical History"): (
        "Earlier record (2026-06-20): Type 2 diabetes managed with Metformin 500 mg BD. Earlier record (2026-03-03): Previous history of occasional dizziness, neurological exam within normal limits, advised MRI Brain but not done."
    ),
    _key("Treatment History"): (
        "On Metformin 500 mg twice a day for diabetes and Atorvastatin 10 mg at night [S22 E1]. Earlier record (2026-06-20): Previous plan included diet control for type 2 diabetes and starting Atorvastatin 10 mg HS."
    ),
    _key("Medications & Allergies"): (
        "Allergic to Penicillin with a rash [S20 E1]. Current medications include Metformin five hundred milligrams twice a day for diabetes and Atorvastatin ten milligrams at night [S22 E1]. The patient was advised, 'Fine, at a vastet in ten milligrams at night' [S25 E1].\n"
        "It is safe with metformin and atorvastatin [S47 E1]."
    ),
    _key("Physical Examination"): (
        "Blood pressure measured at 152/94 mmHg [S36 E1], pulse is 88 bpm [S36 E1]. Heart sounds are normal, no murmur. Chest is clear on both sides. No swelling in legs [S37 E1, S38 E1]."
    ),
    _key("Investigations"): (
        "Ordering ECG and a troponin blood test today, and an HbA1c for diabetes [S43 E1]."
    ),
    _key("Diagnosis"): (
        "Tightness on exertion could be angina or something less serious; heart must be not suspected at this time; tests ordered [S39 E1]. Earlier record: No specific diagnosis stated in this encounter."
    ),
    _key("Plan of Care"): (
        "Ordering ECG and a troponin blood test today, and an HbA1c for diabetes [S43 E1]. Starting Aspirin 75mg once daily after food [S44 E1]. Advised to avoid climbing stairs quickly and heavy exercise until results are available [S51 E1].\n"
        "Please come back to them today with the results [S52 E1]."
    ),
    _key("Patient Education & Consent"): (
        "Advised to go straight to the emergency department if chest pain comes at rest, lasts more than 15 minutes, or patient feels sweaty or faint [S49 E1]. Patient understood and agreed to seek ED if symptoms occur [S50 E1]."
    ),
}
#: ``note-R20AB-v1.md`` — encounter 2's first note.
V1: dict[str, str] = {
    _key("Patient Identifiers"): ("Not discussed"),
    _key("Interval Since Last Visit"): ("6 minutes"),
    _key("Review of Previous Plan & Adherence"): (
        "Encounter 1 order (2026-10-22): ordering an ECG and a troponin blood test today, and an HbA1c for the patient's diabetes [S43 E1]. Order (2026-10-22): Please avoid climbing stairs quickly and heavy exercise until we have the results [S51 E1]. Earlier record: Adherence: Aspirin 75mg once daily after food was taken as instructed on Encounter 2. Metformin dose increased to 1000mg twice daily with meals due to high sugars [S85 E2]. Amlodipine 5mg once in the morning started [S85 E2]. Aspirin and atorvastatin continued as before [S78 E2, S85 E2]."
    ),
    _key("Presenting Complaints & Updates"): (
        "Encounter 1 (2026-10-22 10:58 UTC): For the last two days, tightness in chest occurred when climbing stairs to the second floor of the office [S5 E1, S6 E1]. It lasts maybe five minutes and goes away when sitting down [S10 E1]. Sometimes a little shortness of breath with it occurs."
    ),
    _key("Clinical Examination Updates"): (
        "Blood pressure measured at 146/90 mmHg [R4]. Pulse is 82 bpm [R4]. Encounter 1 (2026-10-22 10:58 UTC): Heart sounds are normal, no murmur [S37 E1]. Chest is clear on both sides [S37 E1]. No swelling in legs [S38 E1]."
    ),
    _key("Investigations Compared"): (
        "ECG: Normal sinus rhythm, rate 80/min, no ST-T changes [R1]. Troponin I (hs): 12 ng/L (reference < 34 ng/L) [R1]. HbA1c: 9.2% [R1, R2]."
    ),
    _key("Treatment History & Response"): (
        "Allergies: Penicillin with a rash [S20 E1]. Current medications: Metformin 1,000 milligrams twice daily with meals [S85 E2], Amlodipine 5mg once in the morning [S85 E2], Aspirin 75mg after breakfast [S85 E2], at atorvastatin at night [S85 E2]. Earlier record (2025-11-14): Patient reports occasional palpitations; Known hypertension, was on amlodipine 5 mg once daily (stopped by patient in 2026).\n"
        "Fine, at a vastet in ten milligrams at night [S25 E1].\n"
        "It is safe with metformin and atorvastatin [S47 E1]."
    ),
    _key("New Findings & Complications"): (
        "ECG is normal with no signs of a heart attack [S57 E2]. Troponin is 12, which is normal [S57 E2]. HbA1c is 9.2%, indicating diabetes is not well controlled [S59 E2]. Chest tightness was slightly better; only a little when walking fast from the parking area, it went away in a minute [S62 E2, S65 E2]."
    ),
    _key("Plan of Care – Current"): (
        "Metformin increased to 1000mg twice daily with meals [S74 E2]. Amlodipine 5mg once in the morning started for blood pressure [S75 E2]. Aspirin 75mg after breakfast, at atorvastatin at night continued as before [S85 E2]. Patient advised to cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs [S80 E2]. Small portions of fruit are fine, one serving at a time; keep them occasional due to sweetness [S83 E2].\n"
        "The doctor is also referring the patient for a treadmill stress test next week to check the heart properly [S79 E2]."
    ),
    _key("Follow-Up & Monitoring Strategy"): (
        "Review in 4 weeks with a fasting sugar [S93 E2]. Come earlier if chest pain gets worse, and go to the emergency department if it comes at rest [S94 E2]."
    ),
    _key("Patient Education & Consent"): (
        "Patient advised to avoid climbing stairs quickly and heavy exercise until stress test results are available; use lift for now, and no rushing on the stairs until the stress test [S72 E2]."
    ),
    _key("Prepared By & Signatories"): ("Not discussed"),
}
#: ``note-R20AB-section-regen.md`` — the section regenerate (the whole regenerate's previous version).
V2: dict[str, str] = {
    _key("Patient Identifiers"): ("Not discussed"),
    _key("Interval Since Last Visit"): ("6 minutes"),
    _key("Review of Previous Plan & Adherence"): (
        "Encounter 1 order (2026-10-22): ordering an ECG and a troponin blood test today, and an HbA1c for the patient's diabetes [S43 E1]. Order (2026-10-22): Please avoid climbing stairs quickly and heavy exercise until we have the results [S51 E1]. Earlier record: Adherence: Aspirin 75mg once daily after food was taken as instructed on Encounter 2. Metformin dose increased to 1000mg twice daily with meals due to high sugars [S85 E2]. Amlodipine 5mg once in the morning started [S85 E2]. Aspirin and atorvastatin continued as before [S78 E2, S85 E2]."
    ),
    _key("Presenting Complaints & Updates"): (
        "Encounter 1 (2026-10-22 10:58 UTC): For the last two days, tightness in chest occurred when climbing stairs to the second floor of the office [S5 E1, S6 E1]. It lasts maybe five minutes and goes away when sitting down [S10 E1]. Sometimes a little shortness of breath with it occurs."
    ),
    _key("Clinical Examination Updates"): (
        "Blood pressure measured at 146/90 mmHg [R4]. Pulse is 82 bpm [R4]. Encounter 1 (2026-10-22 10:58 UTC): Heart sounds are normal, no murmur [S37 E1]. Chest is clear on both sides [S37 E1]. No swelling in legs [S38 E1]."
    ),
    _key("Investigations Compared"): (
        "ECG: Normal sinus rhythm, rate 80/min, no ST-T changes [R1]. Troponin I (hs): 12 ng/L (reference < 34 ng/L) [R1]. HbA1c: 9.2% [R1, R2]."
    ),
    _key("Treatment History & Response"): (
        "Allergies: Penicillin with a rash [S20 E1]. Current medications: Metformin 1,000 milligrams twice daily with meals [S85 E2], Amlodipine 5mg once in the morning [S85 E2], Aspirin 75mg after breakfast [S85 E2], at atorvastatin at night [S85 E2]. Earlier record (2025-11-14): Patient reports occasional palpitations; Known hypertension, was on amlodipine 5 mg once daily (stopped by patient in 2026).\n"
        "Fine, at a vastet in ten milligrams at night [S25 E1].\n"
        "It is safe with metformin and atorvastatin [S47 E1]."
    ),
    _key("New Findings & Complications"): (
        "ECG is normal with no signs of a heart attack [S57 E2]. Troponin is 12, which is normal [S57 E2]. HbA1c is 9.2%, indicating diabetes is not well controlled [S59 E2]. Chest tightness was slightly better; only a little when walking fast from the parking area, it went away in a minute [S62 E2, S65 E2]."
    ),
    _key("Plan of Care – Current"): (
        "Cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs [S80 E2]. Small portions of fruit are fine, one serving at a time [S83 E2]. Mangos are very sweet; so keep them occasional [S83 E2]. Metformin 1,000 milligrams twice daily with meals [S74 E2, S85 E2]. Amlodipine 5mg once in the morning [S75 E2, S85 E2]. Aspirin 75mg after breakfast, at atorvastatin at night [S85 E2].\n"
        "The doctor is also referring the patient for a treadmill stress test next week to check the heart properly [S79 E2]."
    ),
    _key("Follow-Up & Monitoring Strategy"): (
        "Review in 4 weeks with a fasting sugar [S93 E2]. Come earlier if chest pain gets worse, and go to the emergency department if it comes at rest [S94 E2]."
    ),
    _key("Patient Education & Consent"): (
        "Patient advised to avoid climbing stairs quickly and heavy exercise until stress test results are available; use lift for now, and no rushing on the stairs until the stress test [S72 E2]."
    ),
    _key("Prepared By & Signatories"): ("Not discussed"),
}
#: ``note-R20AB-whole-regen.md`` — the whole regenerate.
V3: dict[str, str] = {
    _key("Patient Identifiers"): ("Not discussed"),
    _key("Interval Since Last Visit"): ("6 minutes"),
    _key("Review of Previous Plan & Adherence"): (
        "Encounter 1 (2026-10-22 10:58 UTC): Order for ECG and troponin blood test today, and an HbA1c for the diabetes [S43 E1]. Advised to avoid climbing stairs quickly and heavy exercise until results are available [S51 E1]. Adherence review: ECG and troponin tests were ordered in Encounter 1 but results were discussed."
    ),
    _key("Presenting Complaints & Updates"): (
        "A little better since this morning; has not climbed stairs since then [S63 E2]. Only a little tightness when walking fast from the parking area, which went away in a minute [S65 E2]. Encounter 1 (2026-10-22 10:58 UTC): For the last two days, tightness in their chest when climbing stairs to the second floor [S5 E1, S6 E1]. Lasted maybe five minutes and went away when sitting down [S10 E1]. Sometimes felt a little short of breath with it."
    ),
    _key("Clinical Examination Updates"): (
        "Blood pressure measured at 146/90 mmHg and pulse is 82 bpm [R4]. Encounter 1 (2026-10-22 10:58 UTC): Heart sounds are normal, no murmur [S37 E1]. Chest is clear on both sides [S37 E1]. No swelling in legs [S38 E1]."
    ),
    _key("Investigations Compared"): (
        "ECG: Normal sinus rhythm, rate 80/min, no ST-T changes [R1], normal ECG noted [S57 E2]. Troponin I (hs): 12 ng/L (reference < 34 ng/L), which is normal [R1, S57 E2]. HbA1c: 9.2% [R1, S59 E2]."
    ),
    _key("Treatment History & Response"): (
        "Allergies: Penicillin with a rash [S20 E1]. Current medications include Metformin 1,000 milligrams twice daily with meals [S85 E2], Amlodipine 5mg once in the morning [S85 E2], Aspirin 75mg after breakfast [S85 E2], and Atorvastatin 10 milligrams at night [S85 E2]. Earlier record (2026-06-20): Type 2 diabetes on metformin 500 mg BD; Advised diet control; Atorvastatin 10 mg HS started. Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily (stopped by patient in 2026).\n"
        "It is safe with metformin and atorvastatin [S47 E1]. Earlier record (2025-11-14): Patient reports occasional palpitations."
    ),
    _key("New Findings & Complications"): (
        "Chest tightness improved slightly since this morning [S62 E2]. No black stools or bleeding gums since starting Aspirin [S68 E2]. Encounter 1 (2026-10-22 10:58 UTC): Patient reports occasional nocturnal breathlessness, which is rare [S35 E1]."
    ),
    _key("Plan of Care – Current"): (
        "Metformin increased to 1,000mg twice daily with meals due to high sugars [S74 E2]. Amlodipine 5mg once in the morning started for blood pressure [S75 E2]. Aspirin 75mg after breakfast and Atorvastatin 10 milligrams at night continued as before [S78 E2, S85 E2]. Referral for a treadmill stress test next week to check the heart properly [S79 E2]. Advised to cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs [S80 E2]."
    ),
    _key("Follow-Up & Monitoring Strategy"): (
        "Review in 4 weeks with a fasting sugar [S93 E2]. Come earlier if the chest pain gets worse, and go to the emergency department if it comes at rest [S94 E2]."
    ),
    _key("Patient Education & Consent"): (
        "Advised to continue Aspirin and Atorvastatin as before [S78 E2, S85 E2]. Small portions of fruit are fine, one serving at a time; keep them occasional due to mangoes being very sweet [S83 E2]. Encounter 1 (2026-10-22 10:58 UTC): Advised to avoid climbing stairs quickly and heavy exercise until results are available [S51 E1]."
    ),
    _key("Prepared By & Signatories"): ("Not discussed"),
}
