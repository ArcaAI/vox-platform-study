"""TASK-1079 round 17 — the round-16 scripted revisit, as the note plan carried it.

Consultation ``01a15485-f63f-7fd4-91dc-e95af4dd59c7`` (encounter 1 new visit 14:17 UTC, encounter 2
revisit 14:23 UTC, a section regenerate then a whole regenerate). The transcript lines are the run's
own final segments (``.e2e-tools/t1079/r14/out/e{1,2}-R16{A,B}.jsonl``, S-number = utterance index +
1, encounter 2 continuing after encounter 1's 46 segments); the notes are ``note-R16B-v1.md``,
``note-R16B-section-regen.md`` and ``note-R16B-whole-regen.md``. Encounter 1's medication line came
back from ASR in Malayalam script (D1); this visit raised metformin to 1000 mg (S68) and restated it
as "Metformin 1,000 milligrams twice daily" (S82).

Not a test module: the round-17 tests import it.
"""

from __future__ import annotations

import json
from typing import Any

from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

E1_TIME = "2026-10-19 14:17 UTC"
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
RESULTS = {
    "key": "results",
    "role": "results",
    "label": "Results",
    "content": "[R2] Diet counselling booked\n[R3] Measured vitals: BP 146/90 mmHg · HR 82 bpm",
}
E1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": f"Encounter 1 transcript (new-visit, {E1_TIME}) — the PREVIOUS VISIT",
    "content": "[S5 E1 Patient 00:12] For the last two days I have had a tightness in my chest.\n"
    "[S18 E1 Patient 01:02] Yes, Penicillin, I get a rash all over my body\n"
    "[S19 E1 Doctor 01:06] Noted: allergic to penicillin with a rash. What medicines are you "
    "taking at the moment?\n"
    "[S20 E1 Patient 01:10] metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ് ട്വൈസ് എ ഡേ ഫോർ ഡയബറ്റീസ്. and "
    "Atorvastatin ten milligrams at night\n"
    "[S23 E1 Doctor 01:24] Fine. At a vastet in ten milligrams at night, do you smoke or drink "
    "alcohol?\n"
    "[S36 E1 Doctor 02:50] It could also be something less serious. But we must rule out the "
    "heart first\n"
    "[S38 E1 Doctor 03:01] I am ordering an ECG and a troponin blood test today, and an HbA1c for "
    "your diabetes\n"
    "[S39 E1 Doctor 03:08] I am also starting Aspirin 75mg once daily after food\n"
    "[S45 E1 Doctor 03:40] Please come back to me today with the results",
}
E2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": "Encounter 2 transcript (revisit, 2026-10-19 14:23 UTC, 6 minutes after Encounter 1)"
    " — the CURRENT visit",
    "content": "[S50 E2 Doctor 00:30] Your ECG is normal, no signs of a heart attack\n"
    "[S53 E2 Doctor 00:41] Your HbA1c is 9.2%, so your diabetes is not well controlled\n"
    "[S67 E2 Doctor 02:10] The nurse checked your blood pressure again. It is 146/90, and your "
    "pulse is 82\n"
    "[S68 E2 Doctor 02:16] Because the sugars are high, I am increasing Metformin to 1000mg twice "
    "daily\n"
    "[S69 E2 Doctor 02:22] For the blood pressure, I am starting amlodipine 5mg once daily\n"
    "[S73 E2 Doctor 02:40] Continue the aspirin and the atorvastatin as before\n"
    "[S82 E2 Doctor 03:30] Let me explain the medicines once more. Metformin 1,000 milligrams twice "
    "daily with meals. -Amlodipine 5mg once in the morning. Aspirin 75mg after breakfast. -at a "
    "vastet\n"
    "[S90 E2 Doctor 04:30] Review in 4 weeks with a fasting sugar",
}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "Vitals stated in this consultation: BP 146/90 mmHg [S67 E2] · HR 82 bpm [S67 E2]\n"
    "E2-F7 medication: Aspirin 75mg after breakfast. [S82 E2] — previously: I am also starting "
    "Aspirin 75mg once daily after food [S39 E1]\n"
    "E2-F8 medication: Metformin 1,000 milligrams twice daily with meals. [S82 E2]\n"
    "E2-F9 medication: Amlodipine 5mg once in the morning. [S82 E2]\n"
    "E1-F3 allergy: allergic to penicillin with a rash. [S18 E1]\n"
    "E1-F5 medication: Atorvastatin ten milligrams at night [S20 E1]",
}
PREVIOUS_PLAN = {
    "key": "previous_plan",
    "role": "encounter_ledger",
    "label": f"Previous plan (Encounter 1, {E1_TIME}) — what the current visit reviews",
    "content": "E1-F24 plan: It could also be something less serious. But we must rule out the "
    "heart first [S36 E1]\n"
    "E1-F25 order: I am ordering an ECG and a troponin blood test today, and an HbA1c for your "
    "diabetes [S38 E1]\n"
    "E1-F27 follow_up: Please come back to me today with the results [S45 E1]",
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
TH = _key("Treatment History & Response")
PLAN_KEY = _key("Plan of Care – Current")
REVIEW = _key("Review of Previous Plan & Adherence")
EXAM = _key("Clinical Examination Updates")
KEYS = [_key(title) for title in TITLES]

#: The ledger's critical medication facts of this visit, as the composer marks them.
CRITICAL_FACTS: list[dict[str, Any]] = [
    {
        "factId": "E2-F8",
        "encounterSeq": 2,
        "key": "med:metformin",
        "kind": "medication",
        "anchors": ["metformin"],
        "numbers": [{"value": "1,000", "unit": "milligrams"}],
        "citations": ["S82"],
    },
    {
        "factId": "E2-F9",
        "encounterSeq": 2,
        "key": "med:amlodipine",
        "kind": "medication",
        "anchors": ["amlodipine"],
        "numbers": [{"value": "5", "unit": "mg"}],
        "citations": ["S82"],
    },
]


def plan(*, critical: bool = True) -> NotePlanV1:
    built = _plan([CLINIC, RESULTS, E1, E2, TODAY, PREVIOUS_PLAN], TITLES)
    if not critical:
        return built
    raw: dict[str, Any] = json.loads(json.dumps(built.model_dump(by_alias=True)))
    raw["coverage"]["criticalFacts"] = CRITICAL_FACTS
    return NotePlanV1.model_validate(raw)


#: ``note-R16B-section-regen.md`` (v2, the whole regenerate's previous version), the sections the
#: round-17 tests read.
V2 = {
    REVIEW: "But we must rule out the heart first [S36 E1].",
    EXAM: "Blood pressure measured at 146/90 mmHg and pulse is 82 bpm [R3].",
    TH: (
        "Allergies: Penicillin with a rash [S18 E1]. Earlier record (2026-06-20): Type 2 diabetes "
        "on metformin 500 mg BD; HbA1c 7.8 %; Advised diet control. Atorvastatin 10 mg HS "
        "started. Earlier record (2026-03-03): Patient reports occasional dizziness; Neurological "
        "exam within normal limits; Advised MRI Brain; MRI not done. Earlier record (2025-11-14): "
        "Occasional palpitations; Known hypertension, was on amlodipine 5 mg once daily (stopped "
        "by patient in 2026); BP 138/88. Allergy: penicillin (rash). Earlier record (2025-11-14): "
        f"Plan: review with reports after lipid profile. {E1_LEAD}: Metformin 500 mg BD and "
        "Atorvastatin ten milligrams at night [S20 E1, S23 E1].\n"
        "Aspirin 75mg after breakfast [S82 E2]."
    ),
    PLAN_KEY: (
        "Diet counselling booked [R2]. Continue Aspirin 75mg after breakfast, Metformin 1,000 "
        "milligrams twice daily with meals [S82 E2]. Amlodipine 5mg once in the morning [S69 E2, "
        "S82 E2]. Review in 4 weeks with a fasting sugar [S90 E2]"
    ),
}

#: ``note-R16B-whole-regen.md`` (v3) — the whole regenerate as stored.
V3_TH = (
    "Allergies: Penicillin with a rash [S18 E1]. Current medications include Metformin 500 mg BD "
    "for diabetes and Atorvastatin 10 mg at night [S20 E1]. Earlier record (2026-03-03): Patient "
    "reports occasional dizziness; Neurological exam within normal limits; Advised MRI Brain; MRI "
    "not done."
)
V3_PLAN = (
    "Increasing Metformin to 1,000 milligrams twice daily for blood pressure. Starting Amlodipine "
    "5mg once daily for blood pressure [S69 E2, S68 E2]. Continue Aspirin 75mg after breakfast "
    "and Atorvastatin at night as before [S73 E2]."
)
#: ``note-R16B-v1.md`` — the first note's Plan of Care.
V1_PLAN = (
    "Increasing Metformin to 1000mg twice daily [S68 E2] for the blood pressure, starting "
    "amlodipine 5mg once daily [S69 E2], continuing aspirin and atorvastatin as before [S73 E2]."
)


def answer(sections: dict[str, str]) -> str:
    """A plan call's JSON answer: one string per section key."""
    return json.dumps(sections)
