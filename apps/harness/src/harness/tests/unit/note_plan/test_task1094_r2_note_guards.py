"""TASK-1094 round 2 lane R2-B — note guards from the round-1 local e2e (BREN new visit + revisit,
gemma-4-e2b; OD-6: no model change; Document templates frozen: post-pass only).

* M3 — "aspirin 75mg once daily after food" (started today) ended up only as "Advised to take Aspirin
  after breakfast" under Patient Education: the restore skipped because an education sentence NAMED
  the drug (and the "cites the line" check was dead: ``_labels`` was fed citation BODIES, which hold
  no brackets). A start is stated only by a sentence outside education that names the drug WITH its
  dose. The patient's denials — "No" answers to the doctor's questions — were in no section; a
  pertinent negative is stated only by a NEGATED sentence naming it, never by the word appearing
  anywhere (a pasted fragment said "fainting").
* Raw transcript dialogue pasted into sections ("Let them explain the medicines once more…
  metformin one-thousand twice") is not a clinical statement: it is removed and flagged.
* D8 — the coverage gap text carried its section title twice ("Diagnosis: Diagnosis: '…'") — the
  client renders the title itself — and a removed statement must read as removed.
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
    "Investigations",
    "Diagnosis",
    "Plan of Care",
    "Patient Education & Consent",
]
PC, HPI, MEDS, INV, DX, PLAN_KEY, EDU = (_key(title) for title in TITLES)
KEYS = [PC, HPI, MEDS, INV, DX, PLAN_KEY, EDU]

ENCOUNTER = {
    "key": "encounter_1",
    "role": "encounter_transcript",
    "label": "Encounter 1 transcript (new visit)",
    "content": "[S1 E1 Doctor 00:04] What brings you in today?\n"
    "[S2 E1 Patient 00:09] Chest pain when I walk fast or climb stairs, for two weeks.\n"
    "[S3 E1 Doctor 00:20] Does the pain come at rest or at night?\n"
    "[S4 E1 Patient 00:24] No, only when I walk fast or climb.\n"
    "[S5 E1 Doctor 00:30] Does it go to your arm? Any sweating, palpitations, or fainting?\n"
    "[S6 E1 Patient 00:35] No.\n"
    "[S7 E1 Doctor 01:10] I am starting you on aspirin 75 mg once daily after food, and review "
    "in 4 weeks.\n"
    "[S8 E1 Doctor 01:30] Let them explain the medicines once more, metformin one thousand "
    "twice.\n",
}
PLAN = _plan([ENCOUNTER], TITLES)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _note(over: dict[str, str] | None = None) -> dict[str, str]:
    base = {
        PC: "Chest pain on exertion for two weeks [S2 E1].",
        HPI: "Chest pain when walking fast or climbing stairs [S2 E1].",
        MEDS: "Not discussed",
        INV: "Not discussed",
        DX: "Stable angina suspected [S2 E1].",
        PLAN_KEY: "Review in 4 weeks [S7 E1].",
        EDU: "Advised to take Aspirin after breakfast [S7 E1].",
    }
    return {**base, **(over or {})}


# --- M3: the start lands in the plan with its dose ------------------------------------------------


def test_an_education_mention_without_dose_does_not_stand_in_for_the_start() -> None:
    out, _ = restore_missing_facts(PLAN, _note(), KEYS)

    plan = out[PLAN_KEY].lower()
    assert "aspirin 75 mg" in plan
    assert "[S7 E1]" in out[PLAN_KEY]
    # The education line stays as written.
    assert out[EDU] == _note()[EDU]


def test_the_restored_start_does_not_repeat_the_follow_up_the_plan_states() -> None:
    out, _ = restore_missing_facts(PLAN, _note(), KEYS)

    assert out[PLAN_KEY].lower().count("4 week") == 1


def test_a_start_the_plan_states_with_its_dose_is_not_written_twice() -> None:
    note = _note(
        {PLAN_KEY: "Aspirin 75 mg once daily after food started [S7 E1]. Review in 4 weeks."}
    )

    out, _ = restore_missing_facts(PLAN, note, KEYS)

    assert out[PLAN_KEY].lower().count("aspirin") == 1


# --- M3: the patient's "No" answers are pertinent negatives ---------------------------------------


def test_no_answers_to_the_doctors_questions_are_written_as_pertinent_negatives() -> None:
    out, _ = restore_missing_facts(PLAN, _note(), KEYS)

    pc = out[PC].lower()
    assert "rest or at night" in pc
    assert "arm" in pc
    assert "sweating" in pc and "palpitations" in pc and "fainting" in pc
    assert "S6 E1]" in out[PC] and "S4 E1]" in out[PC]


def test_a_word_named_outside_a_negation_does_not_stand_in_for_the_denial() -> None:
    note = _note({MEDS: "Palpitations, or fainting were asked about [S5 E1]."})

    out, _ = restore_missing_facts(PLAN, note, KEYS)

    assert "fainting" in out[PC].lower()


def test_a_denial_the_note_states_is_not_repeated() -> None:
    note = _note(
        {
            PC: "Chest pain on exertion for two weeks [S2 E1]. No pain at rest or at night; no "
            "radiation to the arm; no sweating, palpitations or fainting [S4 E1, S6 E1].",
        }
    )

    out, _ = restore_missing_facts(PLAN, note, KEYS)

    assert out[PC] == note[PC]


def test_a_yes_answer_is_no_denial() -> None:
    encounter = {
        **ENCOUNTER,
        "content": "[S1 E1 Doctor 00:04] Any sweating or fainting?\n"
        "[S2 E1 Patient 00:09] Yes, some sweating.\n",
    }
    plan = _plan([encounter], TITLES)
    note = _note({PC: "Chest pain [S2 E1]."})

    out, _ = restore_missing_facts(plan, note, KEYS)

    assert "no sweating" not in out[PC].lower()


# --- dialogue pasted into a section ---------------------------------------------------------------


def test_a_pasted_dialogue_line_is_removed_and_flagged() -> None:
    note = _note(
        {
            PLAN_KEY: "Review in 4 weeks [S7 E1]. Let them explain the medicines once more… metformin "
            "one-thousand twice [S8 E1].",
            MEDS: "Palpitations, or fainting… Only when the patient walks fast or climb. Yes [S5 E1].",
        }
    )

    result = postprocess_note(PLAN, note, KEYS)

    assert "Let them explain" not in result.sections[PLAN_KEY]
    assert "Review in 4 weeks" in result.sections[PLAN_KEY]
    assert "fainting…" not in result.sections[MEDS]
    assert any(gap.section_key == PLAN_KEY and "conversation" in gap.detail for gap in result.gaps)


def test_a_clinical_statement_citing_a_line_is_kept() -> None:
    note = _note({PLAN_KEY: "Aspirin 75 mg once daily after food started [S7 E1]."})

    result = postprocess_note(PLAN, note, KEYS)

    assert "Aspirin 75 mg once daily after food started" in result.sections[PLAN_KEY]


# --- D8: gap wording ------------------------------------------------------------------------------


def test_a_removed_statement_gap_neither_repeats_the_title_nor_reads_as_missing() -> None:
    note = _note({DX: "No history of smoking."})

    result = postprocess_note(PLAN, note, KEYS)

    details = [gap.detail for gap in result.gaps if gap.section_key == DX]
    assert details, result.gaps
    for detail in details:
        assert not detail.startswith("Diagnosis:")
        assert detail.startswith("Removed")
