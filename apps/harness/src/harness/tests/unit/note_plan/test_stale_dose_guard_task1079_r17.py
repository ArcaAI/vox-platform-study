"""TASK-1079 round 17 lane H1, F1 (SAFETY) — a stored note never states a replaced dose as current.

e2e r16 scripted revisit, whole regenerate (v3, ``note-R16B-whole-regen.md``): Treatment History &
Response read "Current medications include Metformin 500 mg BD for diabetes and Atorvastatin 10 mg
at night [S20 E1]" although this visit raised metformin to 1000 mg (S68) and restated it (S82).
The coverage check raised the safety-critical gap ("states metformin 500 mg as current; this visit
changed it to 1000 mg [S82 E2]") and the note was stored with it:

* the regenerate's one repair did not fix it;
* the post-pass's "since increased" rule reads a change only off a ``dose_change`` fact, and this
  visit's ledger carried the new dose as a ``medication`` fact (S82), so it never fired;
* the write-back (``regen_guard``) was not the source — it refuses the superseded 500 mg.

After the repair, code now marks every sentence the coverage check would call stale as replaced,
in place: "Medications include Metformin 500 mg BD for diabetes (since increased to 1000 mg) and
Atorvastatin 10 mg at night [S20 E1]" — the old dose is kept as history, never as current, and the
gap that sentence raised closes. No model is called.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.stale_doses import mark_stale_doses, stale_dose_details
from harness.tests.unit.note_plan import r16_fixture_task1079_r17 as r16

STALE = "as current; this visit changed it to"
MARKED_TH = (
    "Allergies: Penicillin with a rash [S18 E1]. Medications include Metformin 500 mg BD for "
    "diabetes (since increased to 1000 mg) and Atorvastatin 10 mg at night [S20 E1]. Earlier "
    "record (2026-03-03): Patient reports occasional dizziness; Neurological exam within normal "
    "limits; Advised MRI Brain; MRI not done."
)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


class _Same:
    """Every call (the plan call and its one repair) answers the same sections."""

    def __init__(self, answer: str) -> None:
        self.answer = answer
        self.requests: list[NoteCallRequest] = []

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.requests.append(request)
        return NoteCallResult(content=self.answer)


# --- the exact round-16 shape, through the executor ----------------------------------------------


async def test_the_r16_whole_regenerate_never_stores_metformin_500_mg_as_current() -> None:
    v3 = {
        **dict.fromkeys(r16.KEYS, "Not discussed"),
        **r16.V2,
        r16.TH: r16.V3_TH,
        r16.PLAN_KEY: r16.V3_PLAN,
    }
    generate = _Same(r16.answer(v3))

    execution = await execute_plan(
        r16.plan(),
        system=None,
        user_prefix="P",
        generate=generate,
        previous_sections=r16.V2,
    )

    note = execution.document["case_note"]
    assert "Current medications include Metformin 500 mg" not in note
    assert "Metformin 500 mg BD for diabetes (since increased to 1000 mg)" in note
    assert not [gap for gap in execution.coverage.gaps if STALE in gap.detail]


# --- the guard ------------------------------------------------------------------------------------


def test_the_coverage_check_calls_the_r16_sentence_stale() -> None:
    assert stale_dose_details(r16.plan(), {r16.TH: r16.V3_TH}, [r16.TH]) == [
        "Treatment History & Response states metformin 500 mg as current; this visit changed it "
        "to 1000 mg [S82 E2]."
    ]


def test_the_stale_sentence_is_marked_as_replaced_and_its_gap_closes() -> None:
    sections, closed = mark_stale_doses(r16.plan(), {r16.TH: r16.V3_TH}, [r16.TH])

    assert sections == {r16.TH: MARKED_TH}
    assert closed == set(stale_dose_details(r16.plan(), {r16.TH: r16.V3_TH}, [r16.TH]))
    assert stale_dose_details(r16.plan(), sections, [r16.TH]) == []


def test_a_list_called_current_loses_the_word_and_keeps_its_citation() -> None:
    text = "Current medications: Metformin 500 mg twice daily [S20 E1]."

    sections, _ = mark_stale_doses(r16.plan(), {r16.TH: text}, [r16.TH])

    assert sections[r16.TH] == (
        "Medications: Metformin 500 mg twice daily (since increased to 1000 mg) [S20 E1]."
    )


def test_a_dated_record_and_an_encounter_labelled_statement_are_left_alone() -> None:
    """v2's Treatment History states the 500 mg only under its dated labels — no gap, no change."""
    assert stale_dose_details(r16.plan(), {r16.TH: r16.V2[r16.TH]}, [r16.TH]) == []
    assert mark_stale_doses(r16.plan(), {r16.TH: r16.V2[r16.TH]}, [r16.TH]) == ({}, set())


def test_a_sentence_stating_the_current_dose_is_left_alone() -> None:
    plan_text = "Increasing Metformin to 1000mg twice daily [S68 E2]."

    assert mark_stale_doses(r16.plan(), {r16.PLAN_KEY: plan_text}, [r16.PLAN_KEY]) == ({}, set())


def test_only_the_sections_asked_for_are_marked() -> None:
    assert mark_stale_doses(r16.plan(), {r16.TH: r16.V3_TH}, [r16.PLAN_KEY]) == ({}, set())
