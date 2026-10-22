"""The final note's deterministic post-pass, TASK-1076 (e2e r5, ArcaAI BREN).

* Item 1 — clinic / EMR content in a section of this visit, unlabelled: L2 enc 1 Treatment History
  appended "T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG 0-1-0, … T. MOXILONG 0.3MG 0-0-1." uncited
  after the spoken metformin; L3 B's History of Illness was the clinic case sheets ("Patient reports
  occasional dizziness."). Every section but a past/previous-history one now labels an uncited
  sentence an earlier record carries (one line of it, or one dated entry as a whole). And enc 2's
  Clinical Examination Updates wrote encounter 1's "BP 150/95 mmHg [S8 E1]" as its own: a sentence
  citing only an earlier encounter of the consultation is labelled ``Encounter 1 (<time>): …``.
* Item 2 — a citation that does not state its clause: "Occasional ethanol consumption [S18 E1]"
  (S18 is the metformin line; the clinic sheet carries it) and "Metformin 1000 milligrams …
  (increased from 500 milligrams …) [S88 E2]" (S88 never says 500). A clause none of whose content
  words its cited lines state loses the citation and is the clinic record's when one carries it,
  else is flagged; a number the cited lines lack gains the transcript line that states it.
* Item 3 — the final note left out today's facts the ledger holds (B: ECG normal, troponin 12, the
  metformin increase, amlodipine started) and enc 1's examination said "Not discussed" though BP
  150/95 was spoken. A critical fact still missing after the repair — read on the note without its
  earlier-record sentences — is written into its home section from the ledger, cited; a reading the
  current encounter states goes into an examination section that does not state it.
* Item 4 — enc 2's Interval Since Last Visit was "4 weeks", the follow-up interval: an interval
  section states the minutes since the previous encounter of the consultation.
* Item 5 — "Chest tightness … mostly when I climb the stairs", "Metformin 1000mg twice daily for my
  diabetes" (the 500 → 1000 change merged away), and an uncited, unspoken "No family history of
  asthma reported": first person becomes third, a drug at its new dose says what it was increased
  from, and an uncited negative is the clinic record's or is removed and flagged.
"""

from __future__ import annotations

from harness.services.note_plan.models import CoverageNumber, CriticalFact
from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

TITLES = [
    "Interval Since Last Visit",
    "Risk Factors & Exposures",
    "Family History",
    "Presenting Complaints & Updates",
    "History of Illness",
    "Past Medical & Surgical History",
    "Treatment History & Response",
    "Clinical Examination Updates",
    "Investigations Compared",
    "Plan of Care – Current",
]
PRE_SUMMARY = {
    "key": "pre_summary",
    "role": "pre_summary",
    "label": "History (not this consultation) — summary of earlier records",
    "content": "Pre-Summary of Medical History\n\n- Family History:\n"
    "    - No family history of asthma was documented.\n- Medications Prescribed (Latest Note):\n"
    "    - T. NEBICARD 5MG 1-0-1\n    - T. CLOPILET A 75MG 0-1-0\n    - T. MOXILONG 0.3MG 0-0-1",
}
PREVIOUS = {
    "key": "previous_visits",
    "role": "pre_summary",
    "label": "History (not this consultation) — Previous visits stated by the clinic",
    "content": "2026-03-03 · NEUROLOGY · Dr. X · PATIENT CASE SHEET\nChief Complaints\n\n"
    "Patient reports occasional dizziness. Neurological exam is within normal limits.\n\n"
    "2025-06-20 · ANAESTHESIA · Dr. Y · PATIENT CASE SHEET\nComments\n\nocassional ethanol consumption",
}
ENCOUNTER_1 = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit, 2026-10-18 11:29 UTC) — the PREVIOUS VISIT of this "
    "patient (an earlier encounter of this consultation)",
    "content": "[S2 E1 Patient 00:02] Chest tightness for two days, mostly when I climb the stairs\n"
    "[S5 E1 Patient 00:10] I am allergic to penicillin, it gives me a rash\n"
    "[S7 E1 Patient 00:17] Metformin five hundred milligrams twice daily for my diabetes\n"
    "[S8 E1 Doctor 00:21] Your blood pressure today is 150/95, which is high\n"
    "[S9 E1 Doctor 00:26] I am sending you for an ECG and a troponin blood test now\n"
    "[S18 E1 Doctor 00:50] What medicines do you take regularly?",
}
ENCOUNTER_2 = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": "Encounter 2 transcript (revisit, 2026-10-18 11:35 UTC) — the CURRENT visit, 6 minutes "
    "after Encounter 1",
    "content": "[S57 E2 Doctor 02:00] Your ECG is normal and the troponin is 12, which is normal\n"
    "[S60 E2 Doctor 02:10] Your sugars are high, so I am increasing metformin to one thousand "
    "milligrams twice daily\n"
    "[S61 E2 Doctor 02:15] I am also starting amlodipine 5mg once daily for the blood pressure\n"
    "[S72 E2 Doctor 02:40] Yes, review in four weeks and come earlier if the chest pain gets worse\n"
    "[S88 E2 Doctor 03:30] Your sugars are high, so I am increasing Metformin to 1000 milligrams "
    "twice daily",
}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "E1-F4 allergy: Allergic to penicillin, which gives a rash. [S5]\n"
    "E2-F3 dose_change: increasing metformin to one thousand milligrams twice daily [S60, S88]\n"
    "E2-F4 dose_change: starting amlodipine 5mg once daily for the blood pressure [S61]\n"
    "E2-F1 result: Your ECG is normal and the troponin is 12, which is normal [S57]\n"
    "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]",
}
FACTS = [
    CriticalFact(
        fact_id="E2-F3",
        encounter_seq=2,
        key="dose_change:metformin",
        kind="dose_change",
        anchors=["metformin"],
        numbers=[CoverageNumber(value="1000", unit="mg")],
        citations=["S60", "S88"],
    ),
    CriticalFact(
        fact_id="E2-F1",
        encounter_seq=2,
        key="result:troponin",
        kind="result",
        anchors=["troponin"],
        numbers=[],
        citations=["S57"],
    ),
]
PLAN = _plan([PRE_SUMMARY, PREVIOUS, ENCOUNTER_1, ENCOUNTER_2, TODAY], TITLES)
PLAN_FACTS = PLAN.model_copy(
    update={"coverage": PLAN.coverage.model_copy(update={"critical_facts": FACTS})}
)


def _run(title: str, text: str) -> str:
    return postprocess_note(PLAN, {_key(title): text}, [_key(title)]).sections[_key(title)]


# --- item 1 -----------------------------------------------------------------------------------


def test_an_uncited_clinic_medication_list_is_labelled_as_the_earlier_record() -> None:
    out = _run(
        "Treatment History & Response",
        "Metformin five hundred milligrams twice daily for diabetes [S7 E1]. T. NEBICARD 5MG 1-0-1, "
        "T. CLOPILET A 75MG 0-1-0, T. MOXILONG 0.3MG 0-0-1.",
    )
    # TASK-1078 V-2 — the superseded dose (E2 increased metformin to 1000 mg) is no current dose.
    assert out == (
        "Metformin five hundred milligrams twice daily for diabetes (since increased to 1000 mg) "
        "[S7 E1]. Earlier record: T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG 0-1-0, "
        "T. MOXILONG 0.3MG 0-0-1."
    )


def test_clinic_case_sheet_text_in_the_history_of_illness_is_labelled_with_its_date() -> None:
    out = _run(
        "History of Illness",
        "Patient reports occasional dizziness. Chest tightness for two days [S2 E1].",
    )
    assert out == (
        "Earlier record (2026-03-03): Patient reports occasional dizziness. "
        "Chest tightness for two days [S2 E1]."
    )


def test_an_uncited_clinic_tail_after_a_cited_clause_is_its_own_earlier_record_sentence() -> None:
    out = _run(
        "History of Illness",
        "Chest tightness for two days [S2 E1], patient reports occasional dizziness, neurological "
        "exam is within normal limits.",
    )
    assert out == (
        "Chest tightness for two days [S2 E1]. Earlier record (2026-03-03): Patient reports "
        "occasional dizziness, neurological exam is within normal limits."
    )


def test_an_uncited_sentence_the_transcript_states_is_not_an_earlier_record() -> None:
    text = "Allergic to penicillin."
    assert _run("Treatment History & Response", text) == text


def test_an_earlier_encounters_reading_in_the_current_examination_is_named_as_its_own() -> None:
    out = _run(
        "Clinical Examination Updates",
        "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]. ECG is normal [S57 E2].",
    )
    # TASK-1092 w5a N5 — today's line is written before the earlier encounter's block, never
    # under its label.
    assert out == (
        "ECG is normal [S57 E2]. Encounter 1 (2026-10-18 11:29 UTC): BP 150/95 mmHg [S8 E1]."
    )


def test_a_sentence_already_naming_its_encounter_is_left_alone() -> None:
    text = "Encounter 1: chest tightness for two days [S2 E1]."
    assert _run("Presenting Complaints & Updates", text) == text


# --- item 2 -----------------------------------------------------------------------------------


def test_a_clause_its_citation_does_not_state_is_written_as_the_clinic_record() -> None:
    out = _run("Risk Factors & Exposures", "Occasional ethanol consumption [S18 E1].")
    # TASK-1079 item 8 — one label for every clinic record.
    assert out == "Earlier record (2025-06-20): Occasional ethanol consumption."


def test_a_number_its_citation_lacks_gains_the_line_that_states_it() -> None:
    out = _run(
        "Treatment History & Response",
        "Metformin 1000 milligrams twice daily (increased from 500 milligrams twice daily) for "
        "diabetes [S88 E2].",
    )
    assert out == (
        "Metformin 1000 milligrams twice daily (increased from 500 milligrams twice daily) for "
        "diabetes [S88 E2, S7 E1]."
    )


def test_an_unsupported_citation_nothing_carries_is_removed_and_flagged() -> None:
    result = postprocess_note(
        PLAN,
        {_key("Risk Factors & Exposures"): "Smokes ten cigarettes a day [S57 E2]."},
        [_key("Risk Factors & Exposures")],
    )
    assert result.sections[_key("Risk Factors & Exposures")] == "Smokes ten cigarettes a day."
    [gap] = result.gaps
    assert gap.kind == "ungrounded"
    assert gap.section_key == _key("Risk Factors & Exposures")
    assert "S57" in gap.detail and "removed" in gap.detail


def test_a_supported_citation_is_kept() -> None:
    text = "Chest tightness for two days, mostly when climbing stairs [S2 E1]."
    assert _run("Presenting Complaints & Updates", text) == (
        "Encounter 1 (2026-10-18 11:29 UTC): Chest tightness for two days, mostly when climbing "
        "stairs [S2 E1]."
    )
    assert _run("Plan of Care – Current", "Review in four weeks [S72 E2].") == (
        "Review in four weeks [S72 E2]."
    )


# --- item 3 -----------------------------------------------------------------------------------


def test_a_ledger_fact_the_note_states_only_as_an_earlier_record_is_restored_to_its_home() -> None:
    sections = {
        _key("History of Illness"): "Earlier record (2026-03-03): ECG shows normal sinus rhythm.",
        _key("Investigations Compared"): "Not discussed",
        _key("Plan of Care – Current"): "Review in four weeks [S72 E2].",
        _key("Treatment History & Response"): "Allergic to penicillin [S5 E1].",
    }
    out, restored = restore_missing_facts(PLAN_FACTS, sections, list(sections))
    # E2-F1 and E2-F3 are critical; E2-F4 (amlodipine started) is a Today line the note leaves out.
    assert sorted(restored) == ["E2-F1", "E2-F3", "E2-F4"]
    assert out[_key("Investigations Compared")] == (
        "The patient's ECG is normal and the troponin is 12, which is normal [S57 E2]."
    )
    assert out[_key("Plan of Care – Current")] == (
        "Review in four weeks [S72 E2].\nMetformin increased from 500 mg to one thousand milligrams "
        "twice daily [S60 E2, S88 E2, S7 E1].\nStarting amlodipine 5mg once daily for the blood "
        "pressure [S61 E2]."
    )


def test_a_reading_the_current_encounter_states_is_written_into_an_empty_examination() -> None:
    plan = _plan(
        [PREVIOUS, ENCOUNTER_1, {**TODAY, "content": TODAY["content"].split("\n")[-1]}],
        ["Physical Examination", "Plan of Care"],
    )
    sections = {
        "physical_examination": "Not discussed",
        "plan_of_care": "ECG and troponin [S9 E1].",
    }
    out, _ = restore_missing_facts(plan, sections, list(sections))
    # TASK-1079 item 2 — the readings, never the composed row's lead.
    assert out["physical_examination"] == "BP 150/95 mmHg [S8 E1]."


def test_an_examination_that_states_the_reading_is_left_alone() -> None:
    plan = _plan(
        [ENCOUNTER_1, {**TODAY, "content": TODAY["content"].split("\n")[-1]}],
        ["Physical Examination"],
    )
    sections = {"physical_examination": "BP 150/95 mmHg [S8 E1]."}
    out, _ = restore_missing_facts(plan, sections, list(sections))
    assert out == sections


# --- item 4 -----------------------------------------------------------------------------------


def test_the_interval_section_states_the_minutes_since_the_previous_encounter() -> None:
    out = _run("Interval Since Last Visit", "4 weeks [S72 E2]")
    assert out == "6 minutes since Encounter 1 of this consultation."
    kept = "6 minutes since the first encounter."
    assert _run("Interval Since Last Visit", kept) == kept


# --- item 5 -----------------------------------------------------------------------------------


def test_a_patients_first_person_words_are_written_in_the_third_person() -> None:
    out = _run(
        "History of Illness",
        "Chest tightness for two days, mostly when I climb the stairs [S2 E1].",
    )
    assert out == "Chest tightness for two days, mostly when the patient climbs the stairs [S2 E1]."


def test_the_doctors_words_name_the_doctor_and_the_patient() -> None:
    out = _run(
        "Plan of Care – Current",
        "I am sending you for an ECG and a troponin blood test now [S9 E1].",
    )
    assert out == (
        "The doctor is sending the patient for an ECG and a troponin blood test now [S9 E1]."
    )


def test_a_roman_numeral_is_not_a_person() -> None:
    text = "Type I diabetes, stage I disease."
    assert _run("Past Medical & Surgical History", text) == text


def test_a_drug_at_its_new_dose_says_what_it_was_increased_from() -> None:
    out = _run(
        "Treatment History & Response",
        "Metformin 1000mg twice daily for my diabetes [S88 E2].",
    )
    assert out == (
        "Metformin 1000mg twice daily for their diabetes (increased from 500 mg) [S88 E2, S7 E1]."
    )


def test_an_uncited_negative_the_clinic_states_is_its_record_and_an_unspoken_one_is_flagged() -> (
    None
):
    assert _run("Family History", "No family history of asthma reported.") == (
        "Earlier record: No family history of asthma reported."
    )
    result = postprocess_note(
        PLAN,
        {_key("Family History"): "No history of smoking.\nNot discussed"},
        [_key("Family History")],
    )
    assert result.sections[_key("Family History")] == "Not discussed"
    [gap] = result.gaps
    assert gap.kind == "ungrounded" and "No history of smoking" in gap.detail
