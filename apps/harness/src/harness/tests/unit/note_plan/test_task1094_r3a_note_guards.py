"""TASK-1094 round 3 lane R3-A — note post-pass guards from the round-2 local e2e (BREN new visit +
revisit, gemma-4-e2b; no model change; Document templates frozen: post-pass only).

1. SAFETY — a drug bound to a dose no source binds to it. The ASR heard "starting as in 75mg once
   daily" (aspirin misheard); the regenerated note wrote "Starting Metformin as in 75mg once daily",
   signed into the EMR with no flag. Every dosed drug statement must be supported by a source line
   (transcript, record, clinician edit — never the model-built ledger or the AI draft) that binds
   THAT dose to THAT drug; otherwise the claim is removed and a safety-critical (``with a dose``)
   gap is raised. A dose with no drug ("as in 75mg") is never a medication.
2. Dialogue — greetings, thanks, "Please sit down", "Yes, Dr." and near-verbatim transcript spans
   (a companion's "wife says …", spoken numbers "one-thousand") are not note content; an earlier
   encounter's complaint is not an investigation.
3. Denials — ASR writes the doctor's questions without "?" ("Any sweating, palpitations or
   fainting."), and a section holding the denial's words un-negated stood in for the denial.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

TITLES = [
    "Presenting Complaints",
    "History of Present Illness",
    "Medications & Allergies",
    "Investigations Compared",
    "Diagnosis",
    "Plan of Care",
    "Patient Education & Consent",
]
PC, HPI, MEDS, INV, DX, PLAN_KEY, EDU = (_key(title) for title in TITLES)
KEYS = [PC, HPI, MEDS, INV, DX, PLAN_KEY, EDU]

#: The gemma / ASR shape of the round-2 new visit: speaker labels, no question marks.
VISIT_1 = (
    "[S1 E1 Doctor 00:03] Good morning. Please sit down. What brings you in today.\n"
    "[S2 E1 Patient 00:08] Good morning, Doctor. I have chest pain when I walk fast, for two "
    "weeks.\n"
    "[S3 E1 Doctor 00:15] Does the pain come at rest or at night.\n"
    "[S4 E1 Patient 00:19] No, Doctor. Only when I walk fast.\n"
    "[S5 E1 Doctor 00:24] Any sweating, palpitations or fainting.\n"
    "[S6 E1 Patient 00:28] No.\n"
    "[S7 E1 Doctor 00:32] Any allergies.\n"
    "[S8 E1 Patient 00:35] Yes! Penicillin, I get a rash.\n"
    "[S9 E1 Doctor 00:40] What medicines are you taking now.\n"
    "[S10 E1 Patient 00:44] Metformin one-thousand twice a day and atorvastatin 10mg at night.\n"
    "[S11 E1 Doctor 01:00] I am starting as in 75mg once daily after food.\n"
    "[S12 E1 Doctor 01:10] Please come back today with the results. Thank you.\n"
    "[S13 E1 Patient 01:14] Thank you, Dr. Good morning.\n"
)
VISIT_2 = (
    "[S14 E2 Doctor 05:00] Please sit down.\n"
    "[S15 E2 Patient 05:03] Yes, Dr. It took some time at the lab… the reports are here.\n"
    "[S16 E2 Doctor 05:10] Your LDL is 130, a bit high.\n"
    "[S17 E2 Patient 05:20] My wife says mangoes are fine in small amounts.\n"
)


def _encounter(seq: int, content: str, label: str) -> dict[str, Any]:
    return {
        "key": f"encounter_{seq}",
        "role": "encounter_transcript",
        "label": f"Encounter {seq} transcript ({label})",
        "content": content,
    }


PLAN = _plan([_encounter(1, VISIT_1, "new visit")], TITLES)
REVISIT = _plan([_encounter(1, VISIT_1, "new visit"), _encounter(2, VISIT_2, "revisit")], TITLES)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _note(over: dict[str, str] | None = None) -> dict[str, str]:
    base = {
        PC: "Chest pain on exertion for two weeks [S2 E1].",
        HPI: "Chest pain when walking fast [S2 E1].",
        MEDS: "Metformin 1000 mg twice daily and atorvastatin 10 mg at night [S10 E1]. Allergy to "
        "penicillin [S8 E1].",
        INV: "Not discussed",
        DX: "Stable angina suspected [S2 E1].",
        PLAN_KEY: "Review with the results [S12 E1].",
        EDU: "Not discussed",
    }
    return {**base, **(over or {})}


def _dose_gaps(result: Any, key: str) -> list[str]:
    return [g.detail for g in result.gaps if g.section_key == key and "with a dose" in g.detail]


# --- 1. SAFETY: a drug bound to a dose no source binds to it --------------------------------------


def test_a_drug_bound_to_a_dose_no_source_binds_to_it_is_removed_and_flagged_safety() -> None:
    note = _note(
        {
            PLAN_KEY: "Starting Metformin as in 75mg once daily [S11 E1]. Review with the "
            "results [S12 E1]."
        }
    )

    result = postprocess_note(PLAN, note, KEYS)

    assert "75" not in result.sections[PLAN_KEY]
    assert "Review with the results" in result.sections[PLAN_KEY]
    details = _dose_gaps(result, PLAN_KEY)
    assert details, result.gaps
    # The gateway reads "with a dose" on an ungrounded gap as a medication gap: safety-critical.
    assert all(g.kind == "ungrounded" for g in result.gaps if g.section_key == PLAN_KEY)
    assert any("metformin" in d.lower() and "75 mg" in d for d in details)


def test_a_dose_with_no_drug_is_no_medication() -> None:
    note = _note(
        {PLAN_KEY: "Starting as in 75mg once daily [S11 E1]. Review with the results " "[S12 E1]."}
    )

    result = postprocess_note(PLAN, note, KEYS)

    assert "as in 75" not in result.sections[PLAN_KEY]
    assert _dose_gaps(result, PLAN_KEY)


def test_supported_bindings_stay_spoken_numbers_and_units_normalised() -> None:
    result = postprocess_note(PLAN, _note(), KEYS)

    assert "Metformin 1000 mg twice daily" in result.sections[MEDS]
    assert "atorvastatin 10 mg at night" in result.sections[MEDS]
    assert not _dose_gaps(result, MEDS)


def test_a_number_word_dose_supports_its_drug() -> None:
    content = "[S1 E1 Doctor 00:03] Start aspirin seventy-five milligrams once daily after food.\n"
    plan = _plan([_encounter(1, content, "new visit")], TITLES)
    note = _note({PLAN_KEY: "Aspirin 75mg once daily after food [S1 E1]."})

    result = postprocess_note(plan, note, KEYS)

    assert "Aspirin 75" in result.sections[PLAN_KEY]
    assert not _dose_gaps(result, PLAN_KEY)


def test_a_gram_dose_supports_the_same_dose_in_milligrams() -> None:
    content = "[S1 E1 Doctor 00:03] Increase metformin to 1 gram twice daily.\n"
    plan = _plan([_encounter(1, content, "new visit")], TITLES)
    note = _note({MEDS: "Metformin 1000 mg twice daily [S1 E1]."})

    result = postprocess_note(plan, note, KEYS)

    assert "Metformin 1000 mg twice daily" in result.sections[MEDS]
    assert not _dose_gaps(result, MEDS)


def test_a_dose_of_another_drug_on_the_same_line_does_not_support() -> None:
    content = "[S1 E1 Doctor 00:03] Continue metformin 500 mg twice daily and atorvastatin 10 mg.\n"
    plan = _plan([_encounter(1, content, "new visit")], TITLES)
    note = _note({MEDS: "Atorvastatin 500 mg daily [S1 E1]. Metformin 500 mg twice daily [S1 E1]."})

    result = postprocess_note(plan, note, KEYS)

    assert "Atorvastatin 500" not in result.sections[MEDS]
    assert "Metformin 500 mg twice daily" in result.sections[MEDS]
    assert any("atorvastatin" in d.lower() for d in _dose_gaps(result, MEDS))


def test_only_the_unsupported_part_of_a_multi_drug_sentence_goes() -> None:
    note = _note(
        {
            PLAN_KEY: "Continue atorvastatin 10 mg at night and start metformin 75 mg once daily "
            "[S10 E1, S11 E1]."
        }
    )

    result = postprocess_note(PLAN, note, KEYS)

    assert "atorvastatin 10 mg at night" in result.sections[PLAN_KEY]
    assert "75" not in result.sections[PLAN_KEY]
    assert _dose_gaps(result, PLAN_KEY)


def test_a_clinician_edit_supports_the_binding() -> None:
    edit = {
        "key": "draft_clinician",
        "role": "draft_clinician",
        "label": "Clinician's edits",
        "content": "Plan of Care: Aspirin 75 mg once daily after food.",
    }
    plan = _plan([_encounter(1, VISIT_1, "new visit"), edit], TITLES)
    note = _note({PLAN_KEY: "Aspirin 75 mg once daily after food [S11 E1]."})

    result = postprocess_note(plan, note, KEYS)

    assert "Aspirin 75 mg once daily" in result.sections[PLAN_KEY]
    assert not _dose_gaps(result, PLAN_KEY)


def test_the_model_built_ledger_does_not_support_the_binding() -> None:
    ledger = {
        "key": "ledger_1",
        "role": "encounter_ledger",
        "label": "Encounter 1 facts",
        "content": "E1-F3 medication: Metformin 75mg once daily [S11 E1]",
    }
    plan = _plan([_encounter(1, VISIT_1, "new visit"), ledger], TITLES)
    note = _note({PLAN_KEY: "Metformin 75 mg once daily [S11 E1]."})

    result = postprocess_note(plan, note, KEYS)

    assert "75" not in result.sections[PLAN_KEY]
    assert _dose_gaps(result, PLAN_KEY)


def test_the_restore_does_not_write_the_garbled_start_back() -> None:
    note = _note({PLAN_KEY: "Starting Metformin as in 75mg once daily [S11 E1]."})

    result = postprocess_note(PLAN, note, KEYS)
    out, _ = restore_missing_facts(PLAN, result.sections, KEYS)

    assert "as in 75" not in out[PLAN_KEY]
    assert "Metformin as in" not in out[PLAN_KEY]


# --- 2. dialogue and misfiling --------------------------------------------------------------------


def test_courtesies_and_turn_fragments_are_not_note_content() -> None:
    note = _note(
        {
            PLAN_KEY: "Please come back today with the results. Thank the patient, Dr. Good "
            "Morning [S12 E1, S13 E1]."
        }
    )

    result = postprocess_note(PLAN, note, KEYS)
    plan = result.sections[PLAN_KEY]

    assert "Please" not in plan
    assert "Thank" not in plan
    assert "Good Morning" not in plan
    assert "Dr." not in plan
    # The follow-up survives as a clinical statement.
    assert "come back today with the results" in plan.lower()
    assert any(g.section_key == PLAN_KEY and g.detail.startswith("Removed") for g in result.gaps)


def test_a_restored_return_line_carries_no_courtesy() -> None:
    note = _note({PLAN_KEY: "Not discussed"})

    out, _ = restore_missing_facts(PLAN, postprocess_note(PLAN, note, KEYS).sections, KEYS)

    assert "results" in out[PLAN_KEY].lower()
    assert "Please" not in out[PLAN_KEY]
    assert "Thank" not in out[PLAN_KEY]


def test_dialogue_pasted_into_the_investigations_is_removed() -> None:
    note = _note(
        {
            INV: "Please sit down. Yes, Dr. It took some time at the lab… the reports are here "
            "[S14 E2, S15 E2]. LDL 130 [S16 E2].",
        }
    )

    result = postprocess_note(REVISIT, note, KEYS)
    inv = result.sections[INV]

    assert "sit down" not in inv
    assert "Yes, Dr" not in inv
    assert "took some time" not in inv
    assert "LDL 130" in inv


def test_near_verbatim_transcript_spans_are_removed_and_flagged() -> None:
    note = _note(
        {
            PLAN_KEY: "Review with the results [S12 E1]. Their wife says mangoes are fine in small "
            "amounts [S17 E2]. -atorvastatin 10mg/night metformin one-thousand twice [S10 E1].",
        }
    )

    result = postprocess_note(REVISIT, note, KEYS)
    plan = result.sections[PLAN_KEY]

    assert "mangoes" not in plan
    assert "one-thousand" not in plan
    assert "Review with the results" in plan
    assert sum(g.section_key == PLAN_KEY for g in result.gaps) >= 2


def test_a_close_clinical_restatement_is_kept() -> None:
    note = _note({PC: "Chest pain when walking fast for two weeks [S2 E1]."})

    result = postprocess_note(PLAN, note, KEYS)

    assert "Chest pain when walking fast for two weeks" in result.sections[PC]


def test_a_clinical_please_instruction_is_written_as_advice() -> None:
    note = _note({EDU: "Please take the tablets after food [S11 E1]."})

    result = postprocess_note(PLAN, note, KEYS)

    assert "Please" not in result.sections[EDU]
    assert "take the tablets after food" in result.sections[EDU]


def test_an_earlier_encounters_complaint_is_not_an_investigation() -> None:
    note = _note(
        {
            PC: "Review of lipid results [S16 E2].",
            INV: "Chest pain on exertion for two weeks [S2 E1]. LDL 130 [S16 E2].",
        }
    )

    result = postprocess_note(REVISIT, note, KEYS)

    assert "Chest pain" not in result.sections[INV]
    assert "LDL 130" in result.sections[INV]
    assert any(g.section_key == INV for g in result.gaps)


# --- 3. denials -----------------------------------------------------------------------------------


def test_denials_to_questions_asr_wrote_without_question_marks_are_restored() -> None:
    out, _ = restore_missing_facts(PLAN, _note(), KEYS)

    pc = out[PC].lower()
    assert "no pain at rest or at night" in pc
    assert "sweating" in pc and "palpitations" in pc and "fainting" in pc


def test_a_section_holding_the_words_un_negated_does_not_stand_in_for_the_denial() -> None:
    note = _note(
        {
            HPI: "No fever. Chest pain comes on walking fast or climbing, worse at night, eases "
            "with rest [S2 E1].",
        }
    )

    out, _ = restore_missing_facts(PLAN, note, KEYS)

    assert "no pain at rest or at night" in out[PC].lower()


def test_an_is_there_question_with_a_doctor_prefixed_no_is_a_denial() -> None:
    content = (
        "[S1 E1 Doctor 00:03] Is there any swelling in the legs.\n"
        "[S2 E1 Patient 00:06] Doctor, no.\n"
    )
    plan = _plan([_encounter(1, content, "new visit")], TITLES)

    out, _ = restore_missing_facts(plan, _note({PC: "Chest pain [S2 E1]."}), KEYS)

    assert "no swelling in the legs" in out[PC].lower()
