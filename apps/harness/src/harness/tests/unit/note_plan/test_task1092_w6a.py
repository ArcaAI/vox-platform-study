"""TASK-1092 wave-6 lane A — round 20 (``r20_fixture_task1092``).

Every quoted text is the run's own (``note-R20AA-v1.md``, ``note-R20AB-section-regen.md``,
``note-R20AB-whole-regen.md``, the coverage gaps of ``e2-R20AB.jsonl``). The document templates are
owner-frozen; the rules enforced here are read from the template text itself. No model is called.

R20-1 — encounter 1 Diagnosis: "heart must be not suspected at this time; tests ordered [S39 E1]"
        for "But we must rule out the heart first"; and "Earlier record: No specific diagnosis stated
        in this encounter."
R20-4 — the whole regenerate lost today's advice (the lift / stairs, work, amlodipine side effects,
        metformin GI advice, aspirin tolerance); the guard named only "office" / "vastet" (D9).
R20-6 — "Occasional breathlessness at night [S51 E1]" (S51 is the stairs advice).
R20-7 — "Please come back to them today with the results [S52 E1]" (S52: "come back to me").
F4    — "The patient was advised, 'Fine, at a vastet in ten milligrams at night'" and "It is safe
        with metformin and atorvastatin." under the medications / treatment history.
Template content rules (owner decision 2026-10-22) — a today-only section carries only the current
        encounter's content; the interval names the date it runs from; every investigation value
        carries its date.
"""

from __future__ import annotations

import json
import re
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.services.note_plan.regen_guard import regression_gaps, restore_lost_statements
from harness.services.note_plan.template_rules import enforce_template_rules, section_rules
from harness.tests.unit.note_plan import r20_fixture_task1092 as r20


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _post_e1(sections: dict[str, str]) -> dict[str, str]:
    return postprocess_note(r20.plan_e1(), sections, list(sections)).sections


def _post(sections: dict[str, str]) -> dict[str, str]:
    return postprocess_note(r20.plan(), sections, list(sections)).sections


# --- R20-1 — "must rule out" is an intent, never a claim that it is excluded --------------------


@pytest.mark.parametrize(
    "written",
    [
        "heart must be ruled out at this time",
        "heart must be ruled out first",
        "the heart needs to be ruled out",
        "cardiac cause to be ruled out",
    ],
)
def test_r20_1_a_must_rule_out_is_never_rewritten(written: str) -> None:
    text = f"Tightness on exertion could be angina or something less serious; {written} [S39 E1]."
    out = _post_e1({r20.E1_DIAGNOSIS: text})[r20.E1_DIAGNOSIS]
    assert "not suspected" not in out, out
    assert written in out, out


def test_r20_1_the_stored_inversion_is_repaired() -> None:
    out = _post_e1({r20.E1_DIAGNOSIS: r20.E1_V1[r20.E1_DIAGNOSIS]})[r20.E1_DIAGNOSIS]
    assert "not suspected" not in out, out
    assert "heart must be ruled out; tests ordered [S39 E1]" in out, out


def test_r20_1_a_claim_without_an_intent_still_reads_not_suspected() -> None:
    text = "Heart attack ruled out at this time pending tests [S42 E1, S43 E1]."
    out = _post_e1({r20.E1_DIAGNOSIS: text})[r20.E1_DIAGNOSIS]
    assert "not suspected at this time; tests ordered" in out, out


@pytest.mark.parametrize(
    "meta",
    [
        "Earlier record: No specific diagnosis stated in this encounter.",
        "No specific diagnosis stated in this encounter.",
        "Earlier record: No specific diagnosis stated in this encounter [S39 E1].",
    ],
)
def test_r20_1_the_meta_line_goes(meta: str) -> None:
    text = f"Tightness on exertion could be angina or something less serious [S39 E1]. {meta}"
    out = _post_e1({r20.E1_DIAGNOSIS: text})[r20.E1_DIAGNOSIS]
    assert "No specific diagnosis" not in out, out
    assert out.startswith("Tightness on exertion could be angina"), out


# --- R20-7 — the clinician's "me" is never "them" -----------------------------------------------


def test_r20_7_a_clinician_cited_me_is_never_them() -> None:
    text = "Please come back to me today with the results [S52 E1, S53 E1]."
    out = _post_e1({r20.E1_PLAN: text})[r20.E1_PLAN]
    assert "them" not in out, out
    # TASK-1094 R3-A — the imperative said to the patient is written as the advice it records.
    assert "Advised to come back today with the results [S52 E1" in out, out


def test_r20_7_the_restored_return_is_never_them() -> None:
    plan_text = (
        "Ordering ECG and a troponin blood test today, and an HbA1c for diabetes [S43 E1]. "
        "Starting Aspirin 75mg once daily after food [S44 E1]."
    )
    sections = r20.whole_e1(**{r20.E1_PLAN: plan_text})
    out, _ = restore_missing_facts(r20.plan_e1(), sections, list(sections))
    assert "come back" in out[r20.E1_PLAN], out[r20.E1_PLAN]
    assert "them" not in out[r20.E1_PLAN], out[r20.E1_PLAN]


def test_r20_7_the_stored_them_is_repaired() -> None:
    out = _post_e1({r20.E1_PLAN: r20.E1_V1[r20.E1_PLAN]})[r20.E1_PLAN]
    assert "them" not in out, out
    assert "Advised to come back today with the results [S52 E1]" in out, out


# --- R20-6 — a citation that shares no word with its sentence is re-cited -------------------------


def test_r20_6_breathlessness_is_recited_to_the_lines_that_state_it() -> None:
    out = _post_e1({r20.E1_COMPLAINTS: r20.E1_V1[r20.E1_COMPLAINTS]})[r20.E1_COMPLAINTS]
    assert "S51 E1" not in out, out
    cite = re.search(r"Occasional breathlessness at night \[([^\]]*)\]", out)
    assert cite is not None, out
    assert set(cite.group(1).split(", ")) <= {"S31 E1", "S35 E1"}, out


# --- F4 — answers and acknowledgements out of the medications / treatment sections ---------------


def test_f4_the_drug_safety_answer_moves_to_education_word_for_word() -> None:
    out = _post_e1({r20.MEDS: r20.E1_V1[r20.MEDS], r20.E1_EDUCATION: r20.E1_V1[r20.E1_EDUCATION]})
    assert "safe with" not in out[r20.MEDS], out[r20.MEDS]
    assert "It is safe with metformin and atorvastatin [S47 E1]." in out[r20.E1_EDUCATION], out


def test_f4_the_acknowledgement_is_no_advice_and_no_second_medication_line() -> None:
    out = _post_e1({r20.MEDS: r20.E1_V1[r20.MEDS]})[r20.MEDS]
    assert "advised" not in out.lower(), out
    assert "vastet" not in out, out
    # The medication it acknowledges stays, as the patient stated it.
    assert "Atorvastatin ten milligrams at night [S22 E1]" in out, out


def test_f4_the_ledger_acknowledgement_is_never_restored_beside_its_medication() -> None:
    meds = (
        "Allergic to Penicillin with a rash [S20 E1]. Current medications include Metformin five "
        "hundred milligrams twice a day for diabetes and Atorvastatin ten milligrams at night "
        "[S22 E1]."
    )
    sections = r20.whole_e1(**{r20.MEDS: meds})
    out, _ = restore_missing_facts(r20.plan_e1(), sections, list(sections))
    assert "vastet" not in out[r20.MEDS], out[r20.MEDS]


def test_f4_the_revisit_treatment_history_keeps_no_answer() -> None:
    out = _post({r20.TH: r20.V1[r20.TH], r20.EDUCATION: r20.V1[r20.EDUCATION]})
    assert "safe with" not in out[r20.TH], out[r20.TH]
    # The acknowledgement's answer word goes; its statement keeps the dose no other sentence of the
    # section states, word for word (owner rule: no word is dropped for being an acknowledgement).
    assert not re.search(r"\bFine\b", out[r20.TH]), out[r20.TH]
    assert "At a vastet in ten milligrams at night [S25 E1]." in out[r20.TH], out[r20.TH]
    assert "It is safe with metformin and atorvastatin [S47 E1]." in out[r20.EDUCATION], out


# --- R20-4 / D9 — lost advice is a regression and is written back --------------------------------

#: The previous version with today's advice the stored notes carried in the live note (the lines
#: are the transcript's own: S66–67, S71, S77, S89).
PREVIOUS = {
    **r20.V2,
    r20.REVIEW: r20.V2[r20.REVIEW]
    + " Aspirin taken after breakfast as advised, with no stomach upset [S66 E2, S67 E2].",
    r20.PLAN_KEY: r20.V2[r20.PLAN_KEY] + " He can go to work [S71 E2].",
    r20.EDUCATION: r20.V2[r20.EDUCATION]
    + " Some people get mild ankle swelling or dizziness at first with amlodipine; if it is bad, "
    "call the clinic [S77 E2]. If diarrhea or stomach pain occurs with the higher Metformin dose, "
    "take it in the middle of the meal and tell the clinic if it continues [S89 E2].",
}


def test_r20_4_lost_advice_is_a_regression() -> None:
    gaps = regression_gaps(r20.plan(), PREVIOUS, r20.V3, r20.KEYS)
    details = " ".join(g.detail for g in gaps)
    for lost in ("lift", "go to work", "ankle swelling", "middle of the meal", "stomach upset"):
        assert lost in details, details


def test_r20_4_lost_advice_is_written_back_as_stated() -> None:
    restored = restore_lost_statements(r20.plan(), PREVIOUS, r20.V3, r20.KEYS)
    education = restored.get(r20.EDUCATION, "")
    assert "use lift for now, and no rushing on the stairs until the stress test [S72 E2]" in (
        education
    ), restored
    assert "call the clinic [S77 E2]" in education, restored
    assert "take it in the middle of the meal" in education, restored
    assert "He can go to work [S71 E2]." in restored.get(r20.PLAN_KEY, ""), restored
    assert "no stomach upset [S66 E2, S67 E2]" in restored.get(r20.REVIEW, ""), restored


def test_r20_4_advice_still_stated_is_no_regression() -> None:
    gaps = regression_gaps(r20.plan(), PREVIOUS, PREVIOUS, r20.KEYS)
    assert not gaps, [g.detail for g in gaps]


def test_d9_a_word_whose_statement_survived_is_no_lost_term() -> None:
    gaps = regression_gaps(r20.plan(), r20.V2, r20.V3, r20.KEYS)
    details = " ".join(g.detail for g in gaps)
    assert not re.search(r"\b(?:office|vastet)\b", details), details


# --- template content rules, read from the frozen template ---------------------------------------


def test_the_rules_are_read_from_the_template() -> None:
    rules = section_rules(r20.plan(), r20.TEMPLATE_REVISIT)
    today_only = {key for key, rule in rules.items() if rule.today_only}
    assert today_only == {
        r20.COMPLAINTS,
        r20.EXAM,
        r20.FINDINGS,
        r20.PLAN_KEY,
        r20.FOLLOW_UP,
        r20.EDUCATION,
    }
    assert rules[r20.INTERVAL].names_interval_date
    assert rules[r20.INVESTIGATIONS].dates_values
    assert not rules[r20.REVIEW].today_only and not rules[r20.TH].today_only


def test_no_template_text_means_no_rule() -> None:
    out = enforce_template_rules(r20.plan(), dict(r20.V3), r20.KEYS, None)
    assert out == r20.V3


@pytest.mark.parametrize(
    "key",
    ["COMPLAINTS", "EXAM", "FINDINGS", "EDUCATION"],
)
def test_a_today_only_section_carries_no_earlier_encounter(key: str) -> None:
    section = getattr(r20, key)
    out = enforce_template_rules(r20.plan(), dict(r20.V3), r20.KEYS, r20.TEMPLATE_REVISIT)
    assert "Encounter 1" not in out[section], out[section]
    assert not re.search(r"\bE1\b", out[section]), out[section]
    # The current encounter's statements stay, as written.
    for sentence in re.split(r"(?<=\.)\s+", r20.V3[section]):
        if "E2" in sentence and "Encounter 1" not in sentence and "E1" not in sentence:
            assert sentence in out[section], (sentence, out[section])


def test_the_whole_regenerate_today_only_sections_as_enforced() -> None:
    out = enforce_template_rules(r20.plan(), dict(r20.V3), r20.KEYS, r20.TEMPLATE_REVISIT)
    assert out[r20.COMPLAINTS] == (
        "A little better since this morning; has not climbed stairs since then [S63 E2]. Only a "
        "little tightness when walking fast from the parking area, which went away in a minute "
        "[S65 E2]."
    )
    assert out[r20.EXAM] == ("Blood pressure measured at 146/90 mmHg and pulse is 82 bpm [R4].")
    assert out[r20.FINDINGS] == (
        "Chest tightness improved slightly since this morning [S62 E2]. No black stools or "
        "bleeding gums since starting Aspirin [S68 E2]."
    )


def test_a_today_only_section_left_with_nothing_reads_not_discussed() -> None:
    sections = {
        **r20.V3,
        r20.FOLLOW_UP: (
            "Encounter 1 (2026-10-22 10:58 UTC): Please come back today with the results [S52 E1]."
        ),
    }
    out = enforce_template_rules(r20.plan(), sections, r20.KEYS, r20.TEMPLATE_REVISIT)
    assert out[r20.FOLLOW_UP] == "Not discussed"


def test_sections_that_permit_the_prior_record_are_untouched() -> None:
    out = enforce_template_rules(r20.plan(), dict(r20.V3), r20.KEYS, r20.TEMPLATE_REVISIT)
    assert out[r20.REVIEW] == r20.V3[r20.REVIEW]
    assert out[r20.TH] == r20.V3[r20.TH]


def test_an_earlier_record_in_a_today_only_section_moves_to_a_section_that_permits_it() -> None:
    out = enforce_template_rules(r20.plan_e1(), dict(r20.E1_V1), r20.E1_KEYS, r20.TEMPLATE_NEW)
    hoi = r20.E1_KEYS[5]  # History of Illness — "SOURCE: today's transcript only."
    past = r20.E1_KEYS[6]  # Past Medical & Surgical History — the prior record, dated.
    record = (
        "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily "
        "(stopped by patient in 2026)."
    )
    assert "Earlier record" not in out[hoi], out[hoi]
    assert record in out[past], out[past]


def test_the_interval_names_the_date_it_runs_from() -> None:
    out = enforce_template_rules(r20.plan(), dict(r20.V3), r20.KEYS, r20.TEMPLATE_REVISIT)
    assert out[r20.INTERVAL] == "6 minutes since Encounter 1 (2026-10-22 10:58 UTC)."


def test_every_investigation_value_carries_its_date() -> None:
    out = enforce_template_rules(r20.plan(), dict(r20.V3), r20.KEYS, r20.TEMPLATE_REVISIT)
    text = out[r20.INVESTIGATIONS]
    for sentence in re.split(r"(?<=\.)\s+", text):
        assert "(2026-10-22)" in sentence, text
    assert "HbA1c: 9.2% (2026-10-22) [R1, S59 E2]." in text, text


def test_a_dated_value_is_not_dated_twice() -> None:
    sections = {
        **r20.V3,
        r20.INVESTIGATIONS: "Earlier record (2026-06-20): HbA1c 7.8 %. HbA1c: 9.2% [R1].",
    }
    out = enforce_template_rules(r20.plan(), sections, r20.KEYS, r20.TEMPLATE_REVISIT)
    assert out[r20.INVESTIGATIONS] == (
        "Earlier record (2026-06-20): HbA1c 7.8 %. HbA1c: 9.2% (2026-10-22) [R1]."
    )


# --- the executor enforces the template it writes with -------------------------------------------


def _section(case_note: str, title: str) -> str:
    m = re.search(rf"^## {re.escape(title)}\n(?P<body>.*?)(?=^## |\Z)", case_note, re.M | re.S)
    assert m is not None, case_note
    return m.group("body").strip()


async def _execute(
    previous: dict[str, str] | None = None,
) -> Any:
    from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(content=json.dumps({k: r20.V3[k] for k in request.section_keys}))

    return await execute_plan(
        r20.plan(),
        system=r20.TEMPLATE_REVISIT,
        user_prefix="P",
        generate=generate,
        previous_sections=previous,
    )


async def test_the_executor_stores_today_only_sections_without_earlier_encounters() -> None:
    execution = await _execute()
    note = execution.document["case_note"]
    for title in (
        "Presenting Complaints & Updates",
        "Clinical Examination Updates",
        "New Findings & Complications",
        "Patient Education & Consent",
    ):
        body = _section(note, title)
        assert "Encounter 1" not in body and not re.search(r"\bE1\b", body), (title, body)
    assert _section(note, "Interval Since Last Visit") == (
        "6 minutes since Encounter 1 (2026-10-22 10:58 UTC)."
    )
    assert "HbA1c: 9.2% (2026-10-22) [R1, S59 E2]." in _section(note, "Investigations Compared")


async def test_what_the_template_takes_out_of_the_previous_version_is_no_regression() -> None:
    execution = await _execute(previous=dict(r20.V2))
    gaps = [g.detail for g in execution.coverage.gaps if g.section_key == r20.COMPLAINTS]
    assert not [g for g in gaps if "previous version" in g], gaps
