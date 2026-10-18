"""The stored final note carries what the ledger holds and the repair left out (TASK-1076 item 3).

e2e r5 L3 B: the repair was asked for the metformin increase and the follow-up and the stored note
still had neither (13 coverage gaps; the facts only in the code-built Today box). One repair call is
all the plan allows, and a small model ignored it. The executor now writes a critical fact still
missing after the repair into its home section from the ledger, cited, and the coverage it stores
no longer reports the gap that restore closed.
"""

from __future__ import annotations

from typing import Any

from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.tests.unit.note_plan.test_coverage_task1045 import (
    FIXTURE,
    SINGLE,
    _answer,
    _plan,
)

LEDGER_BLOCK: dict[str, Any] = {
    "key": "today",
    "role": "encounter_ledger",
    "label": "Today — authoritative",
    "content": "E2-F2 dose_change: Increase metformin to 1000 mg twice daily. [S5]\n"
    "E2-F3 follow_up: Review in four weeks. [S5]",
    "tokens": 20,
}

SECTIONS = {
    "subjective": "Chest tightness for two days [S2].",
    "objective": "Troponin 12 ng/L, normal [R1].",
    "assessment": "Chest tightness, cardiac causes excluded [S4].",
    "plan": "Increase metformin to 1000 mg twice daily [S5].",
}


class _Same:
    def __init__(self, answer: str) -> None:
        self.answer = answer
        self.calls = 0

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.calls += 1
        return NoteCallResult(content=self.answer)


def _with_ledger() -> Any:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == SINGLE)
    return _plan(SINGLE, blocks=[*raw["blocks"], LEDGER_BLOCK])


async def test_a_fact_the_repair_left_out_is_written_from_the_ledger_and_its_gap_closes() -> None:
    generate = _Same(_answer(SECTIONS, {}))

    execution = await execute_plan(_with_ledger(), system=None, user_prefix="P", generate=generate)

    assert generate.calls == 2  # the first pass and its one repair, both without the follow-up
    note = execution.document["case_note"]
    assert "Review in four weeks [S5 E2]." in note
    assert execution.coverage.critical_facts.missing == []
    assert not [gap for gap in execution.coverage.gaps if gap.kind == "missing_fact"]
