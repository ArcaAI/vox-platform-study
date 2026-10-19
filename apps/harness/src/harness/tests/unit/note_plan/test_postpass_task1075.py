"""The final note's deterministic post-pass, TASK-1075 (e2e r4).

* Item 2 — clinic examination findings written as today's in Physical Examination:
  L1 "Respiratory System: NVBS, NO ADDED SOUNDS. Cardiovascular System: S1,S2 +. Central Nervous
  System: NO NEUROLOGICAL DEFICIT." and L3 A "Pulse rate (PR) 84 B/M, Blood Pressure (B/M) 100/80
  MMHG, SpO2 97 %." — uncited (the repair's ``[previous_visits]`` citation is taken out before the
  note is stored), and spread over several lines of the clinic sheet, so the TASK-1074 one-line
  history match never saw them. In an examination section, an uncited sentence an earlier record's
  ENTRY carries (or a reading no encounter states that an entry carries) is labelled
  ``Earlier record (<date>): …``.
* Item 3 — L2 enc 2 "Current medications include … T. NEBICARD 5MG 1-0-1, …, and T. MOXILONG 0.3MG
  0-0-1 [S6 E1, S7 E1, S18 E1]": the clinic's medication list cited to transcript lines that never
  name those drugs. A clause naming a dosed drug its cited lines do not name loses that citation; when
  an earlier record names the drugs it is written as that record's, dated.
* Item 5 — L3 B "## History of Illness\\nPre-Summary of Medical History\\n- …": the pre-summary block's
  own title copied into the note as a line.
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_sections
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

TITLES = [
    "History of Illness",
    "Treatment History & Response",
    "Physical Examination",
    "Plan of Care",
]
PRE_SUMMARY = {
    "key": "pre_summary",
    "role": "pre_summary",
    "label": "History (not this consultation) — summary of earlier records",
    "content": "Pre-Summary of Medical History\n\n- Medications Prescribed (Latest Note):\n"
    "    - T. NEBICARD 5MG 1-0-1\n    - T. PRAZOPRESS XL 5MG 1-0-1\n    - T. MOXILONG 0.3MG 0-0-1",
}
PREVIOUS = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2026-03-03 · CARDIOLOGY · Dr. X · PATIENT CASE SHEET\nEXAMINATION\n\nStable\n\nPR 84\n\n"
    "BP 120/70\n\nCHEST CLEAR\n\n"
    "2025-06-20 · ANAESTHESIA · Dr. Y · PATIENT CASE SHEET\nDetails\n\nP.R\n89 B/M\n\nB.P\n"
    "100/80 MMHG\n\nSPO2\n97 %\n\nRespiration/Chest\n\nNVBS,NO ADDED SOUNDS\n\n"
    "Cardiovascular System\n\nS1,S2 +\n\nCentral Nervous System\n\nNO NEUROLOGICAL DEFICIT\n\n"
    "Neck Movement\n\nNormal",
}
ENCOUNTER_1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit)",
    "content": "[S6 E1 Doctor 00:14] What medicines do you take regularly?\n"
    "[S7 E1 Doctor 00:17] Metformin five hundred milligrams twice daily for my diabetes\n"
    "[S8 E1 Patient 00:21] Your blood pressure today is 150/95, which is high\n"
    "[S18 E1 Doctor 00:50] Metformin five hundred milligrams twice daily for my diabetes",
}
ENCOUNTER_2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": "Encounter 2 transcript (revisit)",
    "content": "[S36 E2 Doctor 01:42] Your sugars are high, so I am increasing metformin to one "
    "thousand milligrams twice daily\n"
    "[S37 E2 Doctor 01:48] I am also starting amlodipine 5mg once daily, your chest is clear",
}
PLAN = _plan([PRE_SUMMARY, PREVIOUS, ENCOUNTER_1, ENCOUNTER_2], TITLES)


def _run(title: str, text: str) -> str:
    return postprocess_sections(PLAN, {_key(title): text}, [_key(title)])[_key(title)]


# --- item 2 -----------------------------------------------------------------------------------


def test_clinic_system_findings_spread_over_the_sheet_are_labelled_as_that_record() -> None:
    out = _run(
        "Physical Examination",
        "Blood Pressure: 150/95 mmHg [S8 E1]. Respiratory System: NVBS, NO ADDED SOUNDS. "
        "Cardiovascular System: S1,S2 +. Central Nervous System: NO NEUROLOGICAL DEFICIT.",
    )
    # TASK-1076 item 1 — the plan has two encounters: a reading only encounter 1 states is its own.
    # TASK-1079 item 7 — the record's label is written once per block.
    assert out == (
        "Encounter 1: Blood Pressure: 150/95 mmHg [S8 E1]. "
        "Earlier record (2025-06-20): Respiratory System: NVBS, NO ADDED SOUNDS; "
        "Cardiovascular System: S1,S2 +; "
        "Central Nervous System: NO NEUROLOGICAL DEFICIT."
    )


def test_clinic_readings_from_two_sheets_are_labelled_with_both_dates() -> None:
    out = _run(
        "Physical Examination",
        "Blood pressure today is 150/95 mmHg [S8 E1]. Pulse rate (PR) 84 B/M, Blood Pressure (B/M) "
        "100/80 MMHG, SpO2 97 %. Neck Movement: Normal.",
    )
    assert out == (
        "Encounter 1: Blood pressure today is 150/95 mmHg [S8 E1]. "
        "Earlier record (2026-03-03, 2025-06-20): "
        "Pulse rate (PR) 84 B/M, Blood Pressure (B/M) 100/80 MMHG, SpO2 97 %. "
        "Earlier record (2025-06-20): Neck Movement: Normal."
    )


def test_an_uncited_finding_the_transcript_states_is_left_alone() -> None:
    # Not labelled an earlier record; TASK-1077 item 3 cites it to the current encounter's line.
    assert _run("Physical Examination", "Chest clear.") == "Chest clear [S37 E2]."


def test_a_finding_already_called_an_earlier_record_is_left_alone() -> None:
    text = "Heart rate: 74 bpm [R1] (clinic's earlier record on 2025-06-20)."
    assert _run("Physical Examination", text) == text


# --- item 3 -----------------------------------------------------------------------------------


def test_a_clinic_medication_list_cited_to_unrelated_lines_is_written_as_the_clinic_record() -> (
    None
):
    out = _run(
        "Treatment History & Response",
        "Current medications include Metformin five hundred milligrams twice daily for diabetes "
        "[S7 E1, S18 E1], T. NEBICARD 5MG 1-0-1, T. PRAZOPRESS XL 5MG 1-0-1, and T. MOXILONG 0.3MG "
        "0-0-1 [S6 E1, S7 E1, S18 E1]. Metformin was increased to one thousand milligrams twice daily "
        "[S36 E2].",
    )
    assert out == (
        "Current medications include Metformin five hundred milligrams twice daily for diabetes "
        "[S7 E1, S18 E1]. Earlier record (2025-06-20): T. NEBICARD 5MG 1-0-1, T. PRAZOPRESS XL 5MG "
        "1-0-1, "
        "and T. MOXILONG 0.3MG 0-0-1. Metformin was increased to one thousand milligrams twice daily "
        "[S36 E2]."
    )


def test_a_dosed_drug_its_citation_names_keeps_the_citation() -> None:
    text = "Amlodipine 5mg once daily was started [S37 E2]."
    assert _run("Plan of Care", text) == text


def test_an_unsupported_citation_with_no_clinic_record_of_the_drug_is_only_removed() -> None:
    out = _run("Plan of Care", "Aspirin 75 mg once daily was started [S37 E2].")
    assert out == "Aspirin 75 mg once daily was started."


# --- item 5 -----------------------------------------------------------------------------------


def test_the_pre_summary_title_line_is_not_note_text() -> None:
    out = _run(
        "History of Illness",
        "Pre-Summary of Medical History\n- Allergies & Contraindications: Allergic to allopurinol.",
    )
    assert out == "- Allergies & Contraindications: Allergic to allopurinol."
