"""The stored final note carries the deterministic post-pass (TASK-1074 item 4).

e2e r3 L3: the stored note's Presenting Complaints repeated one sentence thirteen times. The
executor now runs :func:`postprocess_sections` on the regenerated sections before they are merged,
so a same-section verbatim repeat reaches the stored note once, with every label its copies cited.
"""

from __future__ import annotations

from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.tests.unit.note_plan.test_coverage_task1045 import (
    COMPLETE_SECTIONS,
    COMPLETE_SOURCES,
    SINGLE,
    _answer,
    _plan,
)

REPEATED = {
    **COMPLETE_SECTIONS,
    "subjective": "Chest tightness for two days [S2]. Chest tightness for two days [S2].",
}


class _Scripted:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(
            content=self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        )


async def test_a_same_section_repeat_reaches_the_stored_note_once() -> None:
    answer = _answer(REPEATED, COMPLETE_SOURCES)

    execution = await execute_plan(
        _plan(SINGLE), system=None, user_prefix="P", generate=_Scripted(answer)
    )

    note = execution.document["case_note"]
    assert note.count("Chest tightness for two days") == 1
