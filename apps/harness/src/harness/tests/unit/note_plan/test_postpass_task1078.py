"""The final note's deterministic post-pass, TASK-1078 (e2e r7 L1/L2/L3, local stack).

The note STRUCTURE (the document template's sections, headings and order) is owner-frozen and is
never changed here: every rule below rewrites, moves or cites text between the sections the template
already has.

* V-2 — today's metformin change stored as "From the clinic record (2025-06-20): Treatment changes
  made in Encounter 2: Metformin increased …" (the label of the clause before, whose citation sat
  after its full stop), and "From the clinic record (2025-06-20):." with nothing after it; the
  superseded "Current medications include Metformin five hundred milligrams …" stated as current.
* Item 2 — the results block's clinic vitals ("HR 74 bpm [R1]") in today's examination sentence,
  past history (an allergy) unlabelled, and the raw "Previous visits include: 2026-03-03 · …"
  entry-header list.
* Item 3 — History of Illness carried only earlier records; today's story only under the complaint.
  (Superseded by TASK-1079 owner decision 8, round 9: the complaint is never copied in.)
* Item 4 — today's ECG / troponin result absent from the whole note.
* V-3 — "Vitals stated in this consultation: none. Every vital in the history and results blocks is
  an earlier record: …" (a composed directive row) written under Physical Examination.
* Item 6 — the complaint repeated once per audio loop with person / conjunction variants, a heading
  repeated as its own body's lead, one clause with eight citations, the follow-up copied into
  Patient Education, the dose change copied into Treatment History, and "come back with the results"
  missing from the plan.
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan
from harness.tests.unit.note_plan.test_postpass_task1076 import (
    ENCOUNTER_1,
    ENCOUNTER_2,
    PRE_SUMMARY,
)
from harness.tests.unit.note_plan.test_postpass_task1076 import PLAN as PLAN_R5
from harness.tests.unit.note_plan.test_postpass_task1076 import TODAY as TODAY_R5
from harness.tests.unit.note_plan.test_postpass_task1077 import CLINIC, PLAN_R6

NO_VITALS = (
    "Vitals stated in this consultation: none. Every vital in the history and results blocks is an "
    "earlier record: an examination heading writes one only with its date, as that record (for "
    'example "Clinic record (2025-06-20): BP 110/60 mmHg"), never as this visit\'s reading.'
)
RESULTS = {
    "key": "results",
    "role": "results",
    "label": "History (not this consultation) — Results",
    "content": "[R1] Measured vitals: HR 74 bpm · RR 18 /min · SpO2 98 % · recorded 2025-06-20",
}
VISIT = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new-visit, 2026-10-18 14:36 UTC) — the CURRENT visit",
    "content": "[S2 E1 Patient 00:02] Chest tightness for two days, mostly when I climb the stairs\n"
    "[S5 E1 Patient 00:10] I am allergic to penicillin, it gives me a rash\n"
    "[S8 E1 Doctor 00:21] Your blood pressure today is 150/95, which is high\n"
    "[S9 E1 Doctor 00:26] Your ECG is normal and the troponin is 12, which is normal\n"
    "[S10 E1 Doctor 00:31] Come back with the results next time",
}
TODAY = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative: this consultation's own allergies, medications and vitals",
    "content": "E1-F1 allergy: Allergic to penicillin, which gives a rash. [S5]\n"
    "Vitals stated in this consultation: BP 150/95 mmHg [S8 E1]",
}
TITLES = [
    "Risk Factors & Exposures",
    "Presenting Complaints",
    "History of Illness",
    "Past Medical & Surgical History",
    "Treatment History",
    "Medications & Allergies",
    "Physical Examination",
    "Investigations",
    "Plan of Care",
    "Patient Education & Consent",
]
PLAN_VISIT = _plan([CLINIC, RESULTS, VISIT, TODAY], TITLES)
PLAN_NO_VITALS = _plan(
    [
        CLINIC,
        VISIT,
        {**TODAY, "content": "E1-F1 allergy: Allergic to penicillin. [S5]\n" + NO_VITALS},
    ],
    TITLES,
)


def _post(sections: dict[str, str], plan=PLAN_VISIT) -> dict[str, str]:  # type: ignore[no-untyped-def]
    keyed = {_key(title): text for title, text in sections.items()}
    out = postprocess_note(plan, keyed, list(keyed)).sections
    return {title: out[_key(title)] for title in sections}


def _one(title: str, text: str, plan=PLAN_VISIT) -> str:  # type: ignore[no-untyped-def]
    return _post({title: text}, plan)[title]


# --- V-2: a clinic label never lands on today's statement ----------------------------------------


def test_a_clinic_label_never_carries_over_to_the_next_sentence() -> None:
    out = _one(
        "Treatment History & Response",
        "T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG 0-1-0. [S7 E1] Metformin increased from 500 mg "
        "to one thousand milligrams twice daily [S60 E2].",
        PLAN_R5,
    )
    assert out == (
        "Earlier record: T. NEBICARD 5MG 1-0-1, T. CLOPILET A 75MG 0-1-0. Metformin "
        "increased from 500 mg to one thousand milligrams twice daily [S60 E2, S7 E1]."
    )


def test_a_clinic_label_is_never_written_with_nothing_after_it() -> None:
    out = _one(
        "Risk Factors & Exposures",
        "Allergic to penicillin [S5 E1]. Occasional ethanol consumption [S7 E1].",
        PLAN_R5,
    )
    assert out == (
        "Allergic to penicillin [S5 E1]. Earlier record (2025-06-20): Occasional ethanol "
        "consumption."
    )
    assert "):." not in out and ": ." not in out


def test_an_empty_labelled_line_is_dropped() -> None:
    out = _one(
        "Physical Examination",
        "BP 150/95 mmHg [S8 E1]. From the clinic record (2025-06-20):. Earlier record "
        "(2025-06-20): Pupils BERL.",
    )
    assert out == "BP 150/95 mmHg [S8 E1]. Earlier record (2025-06-20): Pupils BERL."


def test_a_dose_a_change_superseded_is_never_stated_as_current() -> None:
    out = _one(
        "Treatment History & Response",
        "Current medications include metformin five hundred milligrams twice daily for diabetes "
        "[S7 E1].",
        PLAN_R5,
    )
    assert out == (
        "Medications include metformin five hundred milligrams twice daily for diabetes (since "
        "increased to 1000 mg) [S7 E1]."
    )


# --- item 2: clinic vitals and past history carry their record's label ---------------------------


def test_clinic_readings_cited_to_the_results_block_are_the_earlier_record() -> None:
    out = _one(
        "Physical Examination",
        "BP 150/95 mmHg [S8 E1], HR 74 bpm [R1], RR 18 /min [R1], SpO2 98 % [R1].",
    )
    assert out == (
        "BP 150/95 mmHg [S8 E1]. Earlier record (2025-06-20): HR 74 bpm [R1], RR 18 /min [R1], "
        "SpO2 98 % [R1]."
    )


def test_past_history_from_the_clinic_carries_its_date() -> None:
    out = _one(
        "Past Medical & Surgical History",
        "Allergic to allopurinol, causing swelling of lips and skin peeling.",
        PLAN_R6,
    )
    assert out == (
        "Earlier record (2025-06-20): Allergic to allopurinol, causing swelling of lips and skin "
        "peeling."
    )


def test_a_raw_list_of_clinic_entry_headers_is_not_note_text() -> None:
    out = _one(
        "History of Illness",
        "Chest tightness for two days [S2 E1]. Previous visits include: 2025-07-17 · BREAST AND "
        "ENDOCRINE SURGERY · Dr. X · PATIENT CASE SHEET, 2025-06-20 · ANAESTHESIA · Dr. Y · "
        "PATIENT CASE SHEET.",
    )
    assert out == "Chest tightness for two days [S2 E1]."


# --- item 3: today's story leads the history of illness ------------------------------------------


def test_a_history_of_illness_of_earlier_records_only_keeps_them_without_a_complaint_copy() -> None:
    # TASK-1079 owner decision 8 (round 9) supersedes item 3: the complaint is not copied in.
    out = _post(
        {
            "Presenting Complaints": "Chest tightness for two days, mostly when climbing the "
            "stairs [S2 E1].",
            "History of Illness": "Earlier record (2025-07-08): Total thyroidectomy.",
        }
    )
    assert out["History of Illness"] == "Earlier record (2025-07-08): Total thyroidectomy."
    assert out["Presenting Complaints"] == (
        "Chest tightness for two days, mostly when climbing the stairs [S2 E1]."
    )


# --- item 4: today's result is never lost --------------------------------------------------------


def test_a_result_moved_off_the_examination_is_kept_beside_a_clinic_result() -> None:
    # TASK-1079 round 10 #2 — the clinic record must exist: an "Earlier record" no record states
    # and the transcript does is this consultation's, so the sheet that states it is carried here.
    from harness.tests.unit.note_plan import test_postpass_task1077 as r6

    sheet = {
        **CLINIC,
        "content": "2026-03-03 · CARDIOLOGY · Dr. Z · PATIENT CASE SHEET\nECG normal, troponin 12."
        f"\n\n{CLINIC['content']}",
    }
    plan = _plan(
        [r6.SUMMARY, r6.PREVIOUS, sheet, ENCOUNTER_1, ENCOUNTER_2, r6.PREVIOUS_PLAN, r6.TODAY],
        r6.TITLES,
    )
    out = _post(
        {
            "Clinical Examination Updates": "The ECG is normal and the troponin is 12 [S57 E2].",
            "Investigations Compared": "Earlier record (2026-03-03): ECG normal, troponin 12.",
        },
        plan,
    )
    assert "[S57 E2]" in out["Investigations Compared"]
    assert "troponin is 12" in out["Investigations Compared"]


def test_a_result_the_transcript_states_and_the_note_leaves_out_is_restored() -> None:
    sections = {
        _key(
            "Investigations"
        ): "Earlier record (2025-07-17): Thyroglobulin antibodies 488.2 IU/mL.",
        _key("Plan of Care"): "Come back with the results next time [S10 E1].",
    }
    out, _ = restore_missing_facts(PLAN_VISIT, sections, list(sections))
    assert "troponin is 12" in out[_key("Investigations")]
    assert "[S9 E1]" in out[_key("Investigations")]


# --- V-3: a composed directive row never reaches the note ----------------------------------------


def test_the_no_vitals_directive_row_is_taken_out_of_the_examination() -> None:
    out = _one("Physical Examination", NO_VITALS, PLAN_NO_VITALS)
    assert out == "Not discussed"


def test_the_no_vitals_row_is_taken_out_and_the_examination_kept() -> None:
    out = _one(
        "Physical Examination",
        NO_VITALS + " Earlier record (2025-06-20): Pupils BERL.",
        PLAN_NO_VITALS,
    )
    assert out == "Earlier record (2025-06-20): Pupils BERL."


# --- item 6: repeats, heading leads, citation caps, copies, the plan's return ------------------


def test_the_complaint_repeated_once_per_audio_loop_is_written_once() -> None:
    out = _one(
        "Presenting Complaints",
        "Chest tightness for two days, mostly when climbing the stairs [S2 E1], chest tightness "
        "for two days, mostly when the patient climbs the stairs [S48 E1], and chest tightness for "
        "two days, mostly when the patient climbs the stairs [S71 E1].",
    )
    assert out == (
        "Chest tightness for two days, mostly when climbing the stairs [S2 E1, S48 E1, S71 E1]."
    )


def test_a_clause_differing_in_a_number_still_stays() -> None:
    text = "Pain for two days [S2 E1], pain for three days [S48 E1]."
    assert _one("Presenting Complaints", text) == text


def test_a_merged_citation_names_at_most_three_labels() -> None:
    out = _one(
        "Presenting Complaints",
        "Chest tightness [S2 E1], chest tightness [S4 E1], chest tightness [S6 E1], chest "
        "tightness [S12 E1], chest tightness [S20 E1].",
    )
    assert out == "Chest tightness [S2 E1, S4 E1, S6 E1]."


def test_a_section_heading_repeated_as_its_own_lead_is_taken_out() -> None:
    out = _one(
        "Review of Previous Plan & Adherence",
        "Review of Previous Plan & Adherence: ECG and troponin were ordered [S9 E1]; both are "
        "normal [S57 E2].",
        PLAN_R6,
    )
    assert out == "ECG and troponin were ordered [S9 E1]; both are normal [S57 E2]."


def test_the_follow_up_is_not_copied_into_patient_education() -> None:
    follow_up = "Review in four weeks and come earlier if the chest pain gets worse [S72 E2]."
    out = _post(
        {
            "Plan of Care – Current": follow_up,
            "Patient Education & Consent": follow_up,
        },
        PLAN_R6,
    )
    assert out["Plan of Care – Current"] == follow_up
    assert out["Patient Education & Consent"] == "Not discussed"


def test_a_dose_change_is_not_copied_into_treatment_history() -> None:
    change = "Amlodipine 5mg once daily was started for the blood pressure [S61 E2]."
    out = _post(
        {"Treatment History": change, "Medications & Allergies": change},
        _plan(
            [PRE_SUMMARY, ENCOUNTER_1, ENCOUNTER_2, TODAY_R5],
            ["Treatment History", "Medications & Allergies"],
        ),
    )
    assert out["Medications & Allergies"] == change
    assert out["Treatment History"] == "Not discussed"


def test_come_back_with_the_results_is_restored_into_the_plan() -> None:
    sections = {
        _key(
            "Investigations"
        ): "The ECG is normal and the troponin is 12, which is normal [S9 E1].",
        _key("Plan of Care"): "Repeat ECG if pain recurs [S9 E1].",
    }
    out, _ = restore_missing_facts(PLAN_VISIT, sections, list(sections))
    assert "[S10 E1]" in out[_key("Plan of Care")]
    assert "come back with the results" in out[_key("Plan of Care")].lower()
