"""TASK-1096 lane P1 — source-line provenance and clinical-only restores (TASK-1095 report §4.3,
§4.6, §6.1; owner decision OD-1: speech that cannot be written as a clinical statement is not
restored and raises a coverage gap).

D1 — the same-day prequel note cites its OWN consultation's transcript labels ("[S3 E1]"), which
collide with this encounter's labels. The spoken restorers read "the line S3" off the label map and
got the morning note's complaint paragraph (with its inverted "Palpitations were noted") instead of
this encounter's speech, and wrote it into Investigations Compared.

D4 — restorers wrote raw speech: "It took some time at the lab but it is done. Good.", "Please cut
down on sweets…", "Tell us if it continues".

Fixture: the captured r3-790096-revisit plan (synthetic patient), sections empty — the report's
offline repro.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.coverage import _source_lines, _source_texts, spoken_rows
from harness.services.note_plan.models import CoverageGap, NotePlanV1
from harness.services.note_plan.postpass import restore_missing_facts
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan

_FIXTURE = Path(__file__).with_name("task1095_r3_790096_revisit_plan.json")
REVISIT = NotePlanV1.model_validate(json.loads(_FIXTURE.read_text(encoding="utf-8"))["plan"])
KEYS = [h.key for h in REVISIT.headings]

#: Text only the same-day prequel note carries — never this encounter's speech.
PREQUEL_ONLY = (
    "tightness in chest occurring when climbing",
    "Palpitations were noted",
    "goes away when the patient sits down",
    "come back to them today with the result",
)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _restored(gaps: list[CoverageGap] | None = None) -> tuple[dict[str, str], list[str]]:
    return restore_missing_facts(REVISIT, dict.fromkeys(KEYS, ""), KEYS, gaps=gaps)


# --- provenance -----------------------------------------------------------------------------------


def test_source_lines_carry_their_provenance() -> None:
    lines, _ = _source_lines(REVISIT)

    kinds = {line.provenance for line in lines["S3"]}
    assert {"transcript", "same_day_prequel"} <= kinds
    assert all(line.provenance == "ledger" for line in lines["E1-F7"])
    # The label map the coverage check reads is unchanged: every line, whatever its source.
    texts, _ = _source_texts(REVISIT)
    assert texts["S3"] == [line.text for line in lines["S3"]]


def test_spoken_rows_are_this_encounters_transcript_only() -> None:
    rows = spoken_rows(REVISIT)

    assert rows["S3"].startswith("[S3 E1 Patient Mic 00:11] the troponin is 12")
    assert rows["S9"].startswith("[S9 E1 Doctor 02:43] Review in 4 weeks")
    assert not any("Palpitations were noted" in row for row in rows.values())


# --- D1: the prequel is never today's speech ------------------------------------------------------


def test_investigations_never_receive_the_prequel_note() -> None:
    out, _ = _restored()

    inv = out["investigations_compared"]
    for text in PREQUEL_ONLY:
        assert text not in inv
    # A genuinely spoken result of THIS encounter, on the colliding label S3, is still restored.
    assert "troponin is 12" in inv
    assert "[S3 E1]" in inv
    assert "ECG is normal" in inv


def test_no_section_states_the_prequel_as_today() -> None:
    out, _ = _restored()

    note = "\n".join(out.values())
    for text in PREQUEL_ONLY:
        assert text not in note


def test_the_follow_up_is_restored_from_this_encounters_line() -> None:
    out, _ = _restored()

    assert "Review in 4 weeks with a fasting sugar [S9 E1]" in out["follow_up_monitoring_strategy"]


_PREQUEL_PLAN_TITLES = ["Investigations Compared", "Plan of Care"]
_PREQUEL = (
    "### Earlier visit today (02:13 UTC, status CLOSED_COMPLETE)\n"
    "## Presenting Complaints\n"
    "Palpitations were noted [S2 E1]. Chest tightness on stairs [S3 E1].\n"
)
_TODAY_TRANSCRIPT = (
    "[S1 E1 Doctor 00:00] Welcome back.\n"
    "[S2 E1 Doctor 00:05] I am referring you for an echo next week.\n"
    "[S3 E1 Doctor 00:09] Good. Your ECG is normal.\n"
)


def _with_prequel() -> NotePlanV1:
    return _plan(
        [
            {
                "key": "same_day_prequel",
                "role": "pre_summary",
                "label": "History (not this consultation) — Earlier visit(s) today",
                "content": _PREQUEL,
            },
            {
                "key": "encounter_1",
                "role": "encounter_transcript",
                "label": "Encounter 1 transcript (revisit)",
                "content": _TODAY_TRANSCRIPT,
            },
        ],
        _PREQUEL_PLAN_TITLES,
    )


def test_spoken_order_and_result_on_colliding_labels_come_from_this_encounter() -> None:
    plan = _with_prequel()
    keys = [_key(title) for title in _PREQUEL_PLAN_TITLES]

    out, _ = restore_missing_facts(plan, dict.fromkeys(keys, ""), keys)

    note = "\n".join(out.values())
    assert "Palpitations" not in note
    assert "Chest tightness" not in note
    assert "echo next week [S2 E1]" in out[_key("Plan of Care")]
    assert "ECG is normal [S3 E1]" in out[_key("Investigations Compared")]
    assert "Good" not in out[_key("Investigations Compared")]


# --- D4: only clinical statements are restored ----------------------------------------------------


def test_restored_results_carry_no_conversation() -> None:
    out, _ = _restored()

    inv = out["investigations_compared"]
    assert "It took some time at the lab" not in inv
    assert "Good." not in inv
    assert "That is a relief" not in inv
    assert "I have not been careful" not in inv


def test_restored_plan_rows_are_advice_never_raw_speech() -> None:
    out, restored = _restored()

    plan = out["plan_of_care_current"]
    assert "Please" not in plan
    assert "Advised to cut down on sweets and rice" in plan
    # "tell us if it continues" cannot be written as a clinical statement: not restored.
    assert "Tell us" not in plan
    assert "E1-F18" not in restored


def test_a_question_and_its_answer_are_not_restored() -> None:
    out, restored = _restored()

    note = "\n".join(out.values())
    assert "as the patient said" not in note
    assert "as you said" not in note
    assert "E1-F6" not in restored


# --- OD-1: what is not restored is raised ----------------------------------------------------------

TITLES = ["Investigations", "Medications", "Plan of Care"]
INV, MEDS, PLAN_KEY = (_key(title) for title in TITLES)

_TRANSCRIPT = (
    "[S1 E1 Doctor 00:00] Good morning.\n"
    "[S2 E1 Doctor 00:05] Did the ECG come back normal? Okay, we will check.\n"
    "[S3 E1 Patient 00:09] I take metformin.\n"
)
_LEDGER = (
    "E1-F1 medication: Did you take the metformin? Yes, as you said. [S3]\n"
    "E1-F2 medication: Metformin 500 mg twice daily. [S3]\n"
)


def _synthetic() -> NotePlanV1:
    return _plan(
        [
            {
                "key": "encounter_1",
                "role": "encounter_transcript",
                "label": "Encounter 1 transcript (new visit)",
                "content": _TRANSCRIPT,
            },
            {"key": "today", "role": "encounter_ledger", "label": "Today", "content": _LEDGER},
        ],
        TITLES,
    )


def test_an_unrestorable_today_line_raises_a_gap_instead() -> None:
    plan = _synthetic()
    gaps: list[CoverageGap] = []

    out, restored = restore_missing_facts(
        plan, dict.fromkeys((INV, MEDS, PLAN_KEY), ""), [INV, MEDS, PLAN_KEY], gaps=gaps
    )

    note = "\n".join(out.values())
    assert "as you said" not in note and "as the patient said" not in note
    assert "E1-F1" not in restored
    # The clean statement is still restored.
    assert "Metformin 500 mg twice daily" in note
    assert any(g.fact_id == "E1-F1" and g.kind == "missing_fact" for g in gaps)


def test_an_unrestorable_spoken_result_raises_a_gap_instead() -> None:
    plan = _synthetic()
    gaps: list[CoverageGap] = []

    out, _ = restore_missing_facts(
        plan, dict.fromkeys((INV, MEDS, PLAN_KEY), ""), [INV, MEDS, PLAN_KEY], gaps=gaps
    )

    assert "ECG" not in out[INV]
    assert any(g.section_key == INV and g.segment_ids == ["id-S2"] for g in gaps)


def test_gaps_are_optional() -> None:
    plan = _synthetic()

    out, _ = restore_missing_facts(
        plan, dict.fromkeys((INV, MEDS, PLAN_KEY), ""), [INV, MEDS, PLAN_KEY]
    )

    assert "ECG" not in out[INV]


# --- executor: the restore's gaps reach the stored coverage ----------------------------------------


async def test_the_executor_stores_the_restore_gap() -> None:
    from harness.services.note_plan.executor import execute_plan
    from harness.tests.unit.note_plan.test_coverage_task1045 import FIXTURE, SINGLE
    from harness.tests.unit.note_plan.test_executor_postpass_task1076 import (
        LEDGER_BLOCK,
        SECTIONS,
        _answer,
        _Same,
    )
    from harness.tests.unit.note_plan.test_executor_postpass_task1076 import (
        _plan as _executor_plan,
    )

    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == SINGLE)
    ledger = {
        **LEDGER_BLOCK,
        "content": LEDGER_BLOCK["content"]
        + "\nE2-F9 medication: Did you take the aspirin? Yes, as you said. [S5]",
    }
    plan = _executor_plan(SINGLE, blocks=[*raw["blocks"], ledger])

    execution = await execute_plan(
        plan, system=None, user_prefix="P", generate=_Same(_answer(SECTIONS, {}))
    )

    assert "as you said" not in execution.document["case_note"]
    assert any(
        gap.fact_id == "E2-F9" and gap.detail.startswith("Not written into the note")
        for gap in execution.coverage.gaps
    )


# --- extension 1: the diagnosis restatement reads this encounter's line ----------------------------


def test_a_known_diagnosis_split_reads_this_encounters_line_not_the_prequel() -> None:
    from harness.services.note_plan.postpass import postprocess_note
    from harness.tests.unit.note_plan import test_postpass_task1079_r13 as r13

    prequel = {
        "key": "same_day_prequel",
        "role": "pre_summary",
        "label": "History (not this consultation) — Earlier visit(s) today",
        "content": "## Diagnosis\nPalpitations were noted [S8 E1]. Sugar is uncontrolled [S9 E1].\n",
    }
    plan = _plan(
        [r13.CLINIC, r13.PRE_SUMMARY, prequel, r13.RESULTS_E1, r13.E1_CURRENT, r13.TODAY_E1],
        r13.E1_TITLES,
    )
    key = _key("Diagnosis")

    out = postprocess_note(plan, {key: "Hypertension (known) which is high [S9 E1]"}, [key])

    text = out.sections[key]
    assert "Palpitations" not in text and "uncontrolled" not in text.lower()
    assert "high blood pressure" in text.lower()


# --- extension 2: a clinician's "I am increasing …" is the clinician's action ---------------------

_CLINICIAN_TRANSCRIPT = (
    "[S1 E1 Doctor 00:00] Your sugars are high.\n"
    "[S2 E1 Doctor 00:05] Because the sugars are high, I am increasing Metformin to 1000mg twice "
    "daily.\n"
    "[S3 E1 Doctor 00:09] For the blood pressure, I am starting amlodipine 5mg once daily.\n"
    "[S4 E1 Patient 00:12] I am taking atorvastatin 10mg at night.\n"
)
_CLINICIAN_LEDGER = (
    "E1-F1 dose_change: I am increasing Metformin to 1000mg twice daily. [S2]\n"
    "E1-F2 dose_change: I am starting amlodipine 5mg once daily. [S3]\n"
    "E1-F3 medication: I am taking atorvastatin 10mg at night. [S4]\n"
)


def _clinician_plan() -> NotePlanV1:
    return _plan(
        [
            {
                "key": "encounter_1",
                "role": "encounter_transcript",
                "label": "Encounter 1 transcript (new visit)",
                "content": _CLINICIAN_TRANSCRIPT,
            },
            {
                "key": "today",
                "role": "encounter_ledger",
                "label": "Today",
                "content": _CLINICIAN_LEDGER,
            },
        ],
        TITLES,
    )


def test_a_clinicians_statement_is_restored_as_the_clinicians_action() -> None:
    plan = _clinician_plan()
    keys = [INV, MEDS, PLAN_KEY]

    out, _ = restore_missing_facts(plan, dict.fromkeys(keys, ""), keys)

    note = "\n".join(out.values())
    assert "The patient is increasing" not in note
    assert "The patient is starting" not in note
    assert "Metformin increased to 1000mg twice daily" in note
    assert "Started amlodipine 5mg once daily" in note
    # The patient's own statement stays the patient's.
    assert "The patient is taking atorvastatin 10mg at night" in note


def test_clinician_action_rewrites() -> None:
    from harness.services.note_plan.postpass import _clinician_action

    assert _clinician_action("I am increasing Metformin to 1000mg twice daily") == (
        "Metformin increased to 1000mg twice daily"
    )
    assert _clinician_action("I am starting you on aspirin 75 mg once daily") == (
        "Started aspirin 75 mg once daily"
    )
    assert _clinician_action("I am also referring you for a treadmill stress test next week") == (
        "Referred for a treadmill stress test next week"
    )
    assert _clinician_action(
        "Because the sugars are high, I am increasing Metformin to 1000mg twice daily"
    ) == ("Because the sugars are high, Metformin increased to 1000mg twice daily")
    assert _clinician_action("Small portions of fruit are fine") == (
        "Small portions of fruit are fine"
    )
