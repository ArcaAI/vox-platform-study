"""TASK-1124 AC-8 — finalisation reports a side the cited segments contradict, and the note is unchanged.

The strings are synthetic. No real patient appears here.
"""

from __future__ import annotations

import json
from typing import Any

from harness.services.note_plan.critical_term_flags import with_laterality_flags
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import CoverageResultV1, NotePlanV1
from harness.tests.unit.note_plan.test_coverage_task1045 import (
    COMPLETE_SECTIONS,
    COMPLETE_SOURCES,
    FIXTURE,
    SINGLE,
    _answer,
)

VOCABULARY = {
    "leftTerms": ["left"],
    "rightTerms": ["right"],
    "bodyPartTerms": ["knee"],
    "maxGapTokens": 1,
}
ANSWER = _answer(
    {**COMPLETE_SECTIONS, "subjective": "left knee tightness for two days. [S2 E1]"}, COMPLETE_SOURCES
)


def _plan(vocabulary: dict[str, Any] | None) -> NotePlanV1:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == SINGLE)
    raw = json.loads(json.dumps(raw).replace("Chest tightness", "right knee tightness"))
    if vocabulary is not None:
        raw["lateralityVocabulary"] = vocabulary
    return NotePlanV1.model_validate(raw)


async def _run(plan: NotePlanV1) -> Any:
    async def generate(_request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(content=ANSWER)

    return await execute_plan(plan, system=None, user_prefix="P", generate=generate)


async def test_the_conflict_reaches_the_coverage_report() -> None:
    execution = await _run(_plan(VOCABULARY))
    flags = execution.coverage.to_wire()["lateralityFlags"]
    assert [(f["kind"], f["text"], f["labels"]) for f in flags] == [
        ("laterality_conflict", "left knee", ["S2"])
    ]
    assert "left knee tightness for two days" in execution.document["case_note"]


async def test_the_note_and_the_coverage_status_are_identical_with_the_check_on_and_off() -> None:
    on = await _run(_plan(VOCABULARY))
    off = await _run(_plan(None))
    assert on.document == off.document
    assert on.coverage.status == off.coverage.status
    assert on.coverage.gaps == off.coverage.gaps


async def test_no_row_means_no_flags_and_no_wire_key() -> None:
    execution = await _run(_plan(None))
    assert "lateralityFlags" not in execution.coverage.to_wire()


def _coverage() -> CoverageResultV1:
    return CoverageResultV1(status="complete", repair_passes=0)


def test_a_malformed_row_loses_its_flags_not_the_note() -> None:
    plan = _plan(None).model_copy(update={"laterality_vocabulary": {"leftTerms": ["left"]}})
    coverage = _coverage()
    assert with_laterality_flags(coverage, "left knee [S2]", plan) is coverage


def test_a_clean_note_adds_nothing() -> None:
    plan = _plan(VOCABULARY)
    coverage = _coverage()
    assert with_laterality_flags(coverage, "right knee tightness [S2]", plan) is coverage
