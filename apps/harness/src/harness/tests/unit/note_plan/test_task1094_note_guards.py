"""TASK-1094 lane B — note guards from the TASK-1093 local e2e (gemma-4-e2b, OD-6: no model change).

* B2 — the revisit note ended "Prepared by: Sophia Lee": a signatory no transcript line, no clinic
  record and no encounter metadata names. A person's name the sources do not state is not note text:
  a signatory line goes, a titled name ("Dr. Sophia Lee") becomes its role, and the post-pass says so.
* M2 — a regenerate wrote a statement the previous (clinician-edited) version kept under Patient
  Demographics back into Patient Demographics. A restored statement is anchored to the section of the
  note that cites its source lines; it is never written into a demographics section, and one with no
  anchor stays a gap for review instead.
* M3 — the new-visit note left out the new aspirin prescription and the patient's denials. The
  current encounter's spoken medication start and the patient's pertinent negatives are written back
  from their lines, cited, when the note states neither (Document templates are frozen: post-pass).

Hermetic: plans are built in memory; no text call is made.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.services.note_plan.regen_guard import regression_gaps, restore_lost_statements
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

TITLES = [
    "Patient Demographics",
    "History of Present Illness",
    "Plan of Care",
]
DEMO, HPI, PLAN_KEY = (_key(title) for title in TITLES)
KEYS = [DEMO, HPI, PLAN_KEY]

ENCOUNTER = {
    "key": "encounter_2",
    "role": "encounter_transcript",
    "label": "Encounter 2 transcript (revisit)",
    "content": "[S1 E2 Doctor 00:04] What brings you in today? Any chest pain or breathlessness?\n"
    "[S2 E2 Patient 00:09] Tiredness for two weeks. No chest pain, no breathlessness.\n"
    "[S3 E2 Doctor 00:30] Your sugars are high. I am sending you for an HbA1c test.\n"
    "[S4 E2 Doctor 00:50] I am starting you on aspirin 75 mg once daily.\n"
    "[S5 E2 Doctor 01:10] Dr. Rao will see you in the diabetes clinic.",
}
PLAN = _plan([ENCOUNTER], TITLES)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


# --- B2: a person no source names ---------------------------------------------------------------


def test_an_invented_signatory_line_is_removed_and_flagged() -> None:
    note = {
        DEMO: "Not discussed",
        HPI: "Tiredness for two weeks [S2 E2].",
        PLAN_KEY: "HbA1c test ordered [S3 E2].\nPrepared by: Sophia Lee",
    }

    result = postprocess_note(PLAN, note, KEYS)

    assert "Sophia" not in result.sections[PLAN_KEY]
    assert "HbA1c test ordered [S3 E2]." in result.sections[PLAN_KEY]
    assert any("name" in gap.detail and gap.section_key == PLAN_KEY for gap in result.gaps)


def test_an_inline_signatory_sentence_is_removed() -> None:
    note = {PLAN_KEY: "HbA1c test ordered [S3 E2]. Signed by Dr. Sophia Lee."}

    out = postprocess_note(PLAN, note, [PLAN_KEY]).sections[PLAN_KEY]

    assert "Sophia" not in out
    assert "HbA1c test ordered [S3 E2]." in out


def test_an_invented_titled_name_in_a_sentence_becomes_its_role() -> None:
    note = {PLAN_KEY: "Dr. Sophia Lee advised an HbA1c test [S3 E2]."}

    out = postprocess_note(PLAN, note, [PLAN_KEY]).sections[PLAN_KEY]

    assert "Sophia" not in out
    assert "HbA1c test [S3 E2]" in out


def test_a_name_the_transcript_states_is_kept() -> None:
    note = {PLAN_KEY: "Referred to Dr. Rao in the diabetes clinic [S5 E2]."}

    result = postprocess_note(PLAN, note, [PLAN_KEY])

    assert "Dr. Rao" in result.sections[PLAN_KEY]
    assert not any("name" in gap.detail for gap in result.gaps)


def test_a_signatory_naming_a_service_is_not_a_person() -> None:
    note = {PLAN_KEY: "HbA1c test ordered [S3 E2].\nConsultant: Diabetes Clinic"}

    result = postprocess_note(PLAN, note, [PLAN_KEY])

    assert "Consultant: Diabetes Clinic" in result.sections[PLAN_KEY]
    assert not any("name" in gap.detail for gap in result.gaps)


def test_a_name_only_the_previous_ai_draft_states_is_not_a_source() -> None:
    draft = {
        "key": "draft_ai",
        "role": "draft_ai",
        "label": "Previous AI draft",
        "content": "Plan of Care\nPrepared by: Sophia Lee",
    }
    plan = _plan([ENCOUNTER, draft], TITLES)
    note = {PLAN_KEY: "HbA1c test ordered [S3 E2].\nPrepared by: Sophia Lee"}

    assert "Sophia" not in postprocess_note(plan, note, [PLAN_KEY]).sections[PLAN_KEY]


# --- M2: a restored statement goes to its source's section, never demographics ------------------


def test_a_lost_statement_kept_under_demographics_is_restored_into_the_section_citing_its_line() -> (
    None
):
    previous = {
        DEMO: "Sugars are high [S3 E2].",
        HPI: "Tiredness for two weeks [S2 E2].",
        PLAN_KEY: "HbA1c test ordered [S3 E2].",
    }
    current = {
        DEMO: "Not discussed",
        HPI: "Tiredness for two weeks [S2 E2].",
        PLAN_KEY: "HbA1c test ordered [S3 E2].",
    }

    restored = restore_lost_statements(PLAN, previous, current, KEYS)

    assert DEMO not in restored
    assert restored == {PLAN_KEY: "HbA1c test ordered [S3 E2]. Sugars are high [S3 E2]."}
    assert regression_gaps(PLAN, previous, {**current, **restored}, KEYS) == []


def test_a_demographics_statement_with_no_anchor_is_not_written_into_demographics() -> None:
    previous = {DEMO: "Sugars are high [S3 E2].", HPI: "Tiredness for two weeks [S2 E2]."}
    current = {DEMO: "Not discussed", HPI: "Tiredness for two weeks [S2 E2].", PLAN_KEY: ""}

    restored = restore_lost_statements(PLAN, previous, current, KEYS)

    assert DEMO not in restored


def test_a_lost_statement_in_a_clinical_section_still_returns_to_that_section() -> None:
    previous = {HPI: "Tiredness for two weeks [S2 E2]. Sugars are high [S3 E2]."}
    current = {DEMO: "Not discussed", HPI: "Tiredness for two weeks [S2 E2].", PLAN_KEY: ""}

    restored = restore_lost_statements(PLAN, previous, current, KEYS)

    assert restored == {HPI: "Tiredness for two weeks [S2 E2]. Sugars are high [S3 E2]."}


# --- M3: a new prescription and the patient's denials are not dropped ----------------------------


def test_a_spoken_medication_start_the_note_omits_is_written_into_the_plan() -> None:
    note = {
        DEMO: "Not discussed",
        HPI: "Tiredness for two weeks [S2 E2]. No chest pain or breathlessness [S2 E2].",
        PLAN_KEY: "HbA1c test ordered [S3 E2].",
    }

    out, _ = restore_missing_facts(PLAN, note, KEYS)

    assert "aspirin 75 mg" in out[PLAN_KEY].lower()
    assert "[S4 E2]" in out[PLAN_KEY]
    assert out[HPI] == note[HPI]


def test_a_medication_start_the_note_states_is_not_written_twice() -> None:
    note = {
        HPI: "Tiredness for two weeks [S2 E2]. No chest pain or breathlessness [S2 E2].",
        PLAN_KEY: "HbA1c test ordered [S3 E2]. Aspirin 75 mg once daily started [S4 E2].",
    }

    out, _ = restore_missing_facts(PLAN, note, [HPI, PLAN_KEY])

    assert out[PLAN_KEY].lower().count("aspirin") == 1


def test_the_patients_denials_the_note_omits_are_written_into_the_illness_history() -> None:
    note = {
        DEMO: "Not discussed",
        HPI: "Tiredness for two weeks [S2 E2].",
        PLAN_KEY: "HbA1c test ordered [S3 E2]. Aspirin 75 mg once daily started [S4 E2].",
    }

    out, _ = restore_missing_facts(PLAN, note, KEYS)

    hpi = out[HPI].lower()
    assert "no chest pain" in hpi and "no breathlessness" in hpi
    assert "[S2 E2]" in out[HPI]
    assert out[DEMO] == "Not discussed"


def test_a_denial_the_note_already_states_is_not_repeated() -> None:
    note = {
        HPI: "Tiredness for two weeks [S2 E2]. Denies chest pain and breathlessness [S2 E2].",
        PLAN_KEY: "HbA1c test ordered [S3 E2]. Aspirin 75 mg once daily started [S4 E2].",
    }

    out, _ = restore_missing_facts(PLAN, note, [HPI, PLAN_KEY])

    assert out[HPI] == note[HPI]


def test_an_answer_that_is_no_denial_is_never_written() -> None:
    encounter = {
        **ENCOUNTER,
        "content": "[S1 E2 Doctor 00:04] Do you know your last sugar reading?\n"
        "[S2 E2 Patient 00:09] I don't know. No problem with the tablets.",
    }
    plan = _plan([encounter], TITLES)
    note = {HPI: "Tiredness for two weeks.", PLAN_KEY: "Review in four weeks."}

    out, _ = restore_missing_facts(plan, note, [HPI, PLAN_KEY])

    assert out[HPI] == note[HPI]
