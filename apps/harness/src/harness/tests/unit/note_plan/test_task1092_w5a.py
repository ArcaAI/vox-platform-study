"""TASK-1092 wave-5 lane A — the round-19 rerun (``r19b_fixture_task1092``).

Every quoted text is the run's own (``note-R19BA-v1.md``, ``note-R19BB-v1.md``,
``note-R19BB-whole-regen.md`` / ``-v4.md``, and the coverage gaps of ``e2-R19BB.jsonl``). The
document templates are owner-frozen. No model is called.

N-R19-2 — a medicine started at encounter 1 or today labelled as an old clinic record: "Earlier record
          (2025-11-14): Take Aspirin 75mg once daily after food." (aspirin started at S33 E1),
          "Earlier record (2026-06-20): …, and Amlodipine 5mg once in the morning [S74 E2]"
          (amlodipine started today, S64 E2).
F3      — "Earlier record (2026-06-20): Atorvastatin ten milligrams at night, and Aspirin 75mg after
          breakfast [S74 E2]; Type 2 diabetes on metformin 500 mg BD; Advised diet control."
N5      — today's lines written under the "Encounter 1 (…):" label.
D9      — the bracketed "Review of previous plan (Encounter 1, …):" lead; "earlier records" gaps for
          generic words ("control, available, recent").
N-R19-3 — "Medications: Metformin 500 mg BD;: Metformin 500 mg BD for diabetes."
N-R19-5 — encounter 1: "Metformin 500 mg BD … and Atorvastatin 10 mg at night started [S16 E1]" (the
          patient's answer to "What medicines are you taking at the moment?").
N-R19-6 — "Citation [S71-S73 E2] … does not resolve; it was removed from the note."
N-R19-7 — "plan fact is not stated in the note: fruit frequency." beside "… one serving at a time;
          keep them occasional".
N-R19-8 — encounter 1's Education left with the orphan "Do not wait [S36 E1]." after the safety net
          went to the plan.
"""

from __future__ import annotations

import json
import re
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.coverage import check_coverage, strip_unknown_citations
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.postpass import postprocess_note
from harness.services.note_plan.regen_guard import regression_gaps
from harness.tests.unit.note_plan import r19b_fixture_task1092 as r19b

ASPIRIN_AS_RECORD = re.compile(r"Earlier record \([^)]*\):[^.\n]*Aspirin", re.I)
AMLODIPINE_AS_RECORD = re.compile(r"Earlier record \([^)]*\):[^.\n]*Amlodipine", re.I)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _post(sections: dict[str, str], plan: NotePlanV1 | None = None) -> dict[str, str]:
    return postprocess_note(plan or r19b.plan(), sections, list(sections)).sections


def _with_fact(plan: NotePlanV1, fact: dict[str, Any]) -> NotePlanV1:
    raw: dict[str, Any] = json.loads(json.dumps(plan.model_dump(by_alias=True)))
    raw["coverage"]["criticalFacts"] = [fact]
    return NotePlanV1.model_validate(raw)


# --- N-R19-2 — a statement of this consultation is never an earlier record ----------------------


@pytest.mark.parametrize(
    "written",
    [
        # As stored.
        "Earlier record (2025-11-14): Take Aspirin 75mg once daily after food.",
        # The record's "(from <date> record)" form, labelled after the label check ran.
        "Take Aspirin 75mg once daily after food (from 2025-11-14 record).",
    ],
)
def test_n_r19_2_aspirin_started_at_encounter_1_is_never_an_earlier_record(written: str) -> None:
    text = f"Please avoid climbing stairs quickly and heavy exercise [S38 E1]. {written}"
    out = _post({r19b.REVIEW: text})[r19b.REVIEW]
    assert not ASPIRIN_AS_RECORD.search(out), out
    assert "Take Aspirin 75mg once daily after food [S33 E1]" in out, out


@pytest.mark.parametrize(
    "written",
    [
        # As the model cited it: S75 ("at a vastet in 10 milligrams at night") does not name it.
        "Atorvastatin ten milligrams at night [S75 E2], and Amlodipine 5mg once in the morning "
        "[S74 E2].",
        # As stored.
        "Earlier record (2026-06-20): Atorvastatin ten milligrams at night, and Amlodipine 5mg once "
        "in the morning [S74 E2].",
    ],
)
def test_n_r19_2_amlodipine_started_today_is_never_an_earlier_record(written: str) -> None:
    out = _post({r19b.TH: f"Allergies: Penicillin with a rash [S14 E1]. {written}"})[r19b.TH]
    assert "Earlier record" not in out, out
    assert re.search(r"Amlodipine 5mg once in the morning \[[^\]]*S74 E2", out), out
    # Atorvastatin ten milligrams at night is encounter 1's own line, cited as such.
    assert re.search(r"Atorvastatin ten milligrams at night[^\[]*\[[^\]]*S16 E1", out), out


def test_n_r19_2_a_clinic_records_own_statement_keeps_its_label() -> None:
    text = (
        "Earlier record (2025-11-14): Known hypertension, was on amlodipine 5 mg once daily "
        "(stopped by patient in 2026)."
    )
    out = _post({r19b.TH: text})[r19b.TH]
    assert out.startswith("Earlier record (2025-11-14): Known hypertension"), out


# --- F3 — today's drugs split out of a mixed earlier-record sentence ----------------------------


def test_f3_todays_drugs_leave_the_earlier_record_clause() -> None:
    out = _post({r19b.TH: r19b.V1_TH})[r19b.TH]
    assert not ASPIRIN_AS_RECORD.search(out), out
    assert not re.search(r"Earlier record \([^)]*\):[^.\n]*Atorvastatin ten", out), out
    # The clinic record's own part keeps its label.
    assert "Earlier record (2026-06-20): Type 2 diabetes on metformin 500 mg BD" in out, out
    assert re.search(r"Aspirin 75mg after breakfast \[[^\]]*S74 E2", out), out
    assert "Advised diet control (since" not in out, out


# --- N5 — today's lines leave the Encounter 1 block ---------------------------------------------


def test_n5_todays_sentence_leaves_the_encounter_1_block() -> None:
    out = _post({r19b.COMPLAINTS: r19b.V3_COMPLAINTS})[r19b.COMPLAINTS]
    today = out.index("A little better since not climbing stairs")
    lead = out.index(r19b.E1_LEAD)
    assert today < lead, out
    assert out.index("For the last two days") > lead, out
    assert out.count("Encounter 1 (") == 1, out


# --- D9 — the bracketed review lead; generic words are no earlier-record terms -------------------


@pytest.mark.parametrize("text", [r19b.V1_REVIEW, r19b.V3_REVIEW])
def test_d9_the_bracketed_review_lead_is_stripped(text: str) -> None:
    out = _post({r19b.REVIEW: text})[r19b.REVIEW]
    assert "Review of previous plan" not in out, out
    assert f"{r19b.E1_LEAD}: Order" in out, out


def test_d9_generic_words_are_never_earlier_record_terms() -> None:
    previous = r19b.whole(
        **{r19b.PLAN_KEY: r19b.SECTION_REGEN_PLAN, r19b.TH: r19b.V1_TH, r19b.REVIEW: r19b.V1_REVIEW}
    )
    current = r19b.whole(
        **{r19b.PLAN_KEY: r19b.V3_PLAN, r19b.TH: r19b.V3_TH, r19b.REVIEW: r19b.V3_REVIEW}
    )
    gaps = regression_gaps(r19b.plan(), previous, current, r19b.KEYS)
    generic = re.compile(r"\b(?:control|available|recent)\b", re.I)
    assert not [g.detail for g in gaps if generic.search(g.detail)], [g.detail for g in gaps]


# --- N-R19-3 — one record block, no ";:" and no statement twice ---------------------------------


@pytest.mark.parametrize(
    "text",
    [
        r19b.V3_TH,
        "Earlier record (2026-06-20): Medications: Metformin 500 mg BD. Earlier record "
        "(2026-06-20): : Metformin 500 mg BD for diabetes.",
    ],
)
def test_n_r19_3_the_merged_record_is_clean_and_states_metformin_once(text: str) -> None:
    out = _post({r19b.TH: text})[r19b.TH]
    assert not re.search(r"[;:,]\s*:", out), out
    record = re.search(r"Earlier record \(2026-06-20\):[^\n]*?(?:\.\s|\.$)", out)
    assert record is not None, out
    assert record.group(0).lower().count("metformin 500 mg bd") == 1, out
    assert "Metformin 500 mg BD for diabetes" in record.group(0), out


# --- N-R19-5 — a medicine the patient already takes is not "started" ----------------------------


def test_n_r19_5_existing_medicines_are_not_written_as_started() -> None:
    out = _post({r19b.E1_TH: r19b.E1_TH_TEXT}, r19b.plan_e1())[r19b.E1_TH]
    assert "started" not in out.lower(), out
    assert (
        "Already taking Metformin 500 mg BD for type 2 diabetes and Atorvastatin 10 mg at night "
        "[S16 E1]."
    ) in out, out


def test_n_r19_5_a_medicine_started_at_this_visit_keeps_started() -> None:
    text = "Aspirin 75mg once daily after food started [S33 E1]."
    out = _post({r19b.MEDS: text}, r19b.plan_e1())[r19b.MEDS]
    assert out == text, out


# --- N-R19-6 — a range citation is expanded, never dropped --------------------------------------


def test_n_r19_6_a_range_citation_is_expanded() -> None:
    text = "Small portions of fruit are fine, one serving at a time [S71-S73 E2]."
    out, removed = strip_unknown_citations(r19b.plan(), text)
    assert removed == [], removed
    assert (
        out == "Small portions of fruit are fine, one serving at a time [S71 E2, S72 E2, S73 E2]."
    ), out


def test_n_r19_6_a_range_citation_is_no_unresolved_gap() -> None:
    text = "Small portions of fruit are fine, one serving at a time [S71-S73 E2]."
    coverage = check_coverage(r19b.plan(), r19b.whole(**{r19b.PLAN_KEY: text}), {})
    assert not [g for g in coverage.gaps if g.kind == "unresolved_citation"], [
        g.detail for g in coverage.gaps
    ]


class _Same:
    def __init__(self, answer: str) -> None:
        self.answer = answer

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(content=self.answer)


async def test_n_r19_6_the_stored_note_keeps_the_expanded_range() -> None:
    plan_text = (
        "Please cut down on sweets and rice, and walk 30 minutes daily on flat ground, not stairs "
        "[S69 E2]. Small portions of fruit are fine, one serving at a time; keep them occasional "
        "[S71-S73 E2]."
    )
    execution = await execute_plan(
        r19b.plan(),
        system=None,
        user_prefix="P",
        generate=_Same(json.dumps(r19b.whole(**{r19b.PLAN_KEY: plan_text}))),
    )
    note = execution.document["case_note"]
    cited = re.search(r"keep them occasional \[(?P<labels>[^\]]*)\]", note)
    assert cited is not None, note
    assert "S73 E2" in cited.group("labels"), note
    assert not [g for g in execution.coverage.gaps if "does not resolve" in g.detail], [
        g.detail for g in execution.coverage.gaps
    ]


# --- N-R19-7 — an advice fact paraphrased is stated -------------------------------------------

FRUIT_FACT = {
    "factId": "E2-F12",
    "encounterSeq": 2,
    "key": "plan:fruit",
    "kind": "plan",
    "anchors": ["fruit frequency"],
    "citations": ["S73"],
}


@pytest.mark.parametrize(
    "text",
    [
        r19b.V1_PLAN,
        # As the section regenerate and the whole regenerate wrote it: S73 never cited.
        r19b.SECTION_REGEN_PLAN,
        r19b.V3_PLAN,
    ],
)
def test_n_r19_7_fruit_advice_paraphrased_is_no_missing_fact(text: str) -> None:
    plan = _with_fact(r19b.plan(), FRUIT_FACT)
    coverage = check_coverage(plan, r19b.whole(**{r19b.PLAN_KEY: text}), {})
    assert not [g for g in coverage.gaps if g.kind == "missing_fact"], [
        g.detail for g in coverage.gaps
    ]


def test_n_r19_7_fruit_advice_left_out_is_still_missing() -> None:
    plan = _with_fact(r19b.plan(), FRUIT_FACT)
    text = "Please cut down on sweets and rice [S69 E2]."
    coverage = check_coverage(plan, r19b.whole(**{r19b.PLAN_KEY: text}), {})
    assert [g for g in coverage.gaps if g.kind == "missing_fact"], [g.detail for g in coverage.gaps]


# --- N-R19-8 — the orphan "Do not wait" goes back to its sentence -------------------------------


def test_n_r19_8_the_orphan_fragment_joins_its_safety_net_sentence() -> None:
    out = _post(
        {r19b.E1_PLAN: r19b.E1_PLAN_TEXT, r19b.E1_EDUCATION: r19b.E1_EDUCATION_TEXT},
        r19b.plan_e1(),
    )
    assert "Do not wait" not in out[r19b.E1_EDUCATION], out[r19b.E1_EDUCATION]
    assert (
        "go straight to the emergency department. Do not wait [S36 E1]." in out[r19b.E1_PLAN]
    ), out[r19b.E1_PLAN]
    assert out[r19b.E1_PLAN].count("Do not wait") == 1, out[r19b.E1_PLAN]
