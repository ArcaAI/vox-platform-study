"""A citation the model made up never reaches the stored note.

Live (consultation 01a1342c…, encounter 1): the first pass cited ``[E1-F19]`` — a fact id no input
carries — the repair was told to fix it and kept it, and the persisted note still carried it. The
executor now takes such a citation out of the note after the last coverage check; the coverage
report still lists it, and says it was removed.

TASK-1079 r17 D7 (owner decision 2026-10-21): an invented FACT id is stripped silently — no gap, no
repair. An invented segment label is still reported, repaired for, and removed.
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

INVENTED = {
    **COMPLETE_SECTIONS,
    "plan": "Increase metformin to 1000 mg twice daily and review in four weeks [S5, E9-F19].",
}
INVENTED_SEGMENT = {
    **COMPLETE_SECTIONS,
    "plan": "Increase metformin to 1000 mg twice daily and review in four weeks [S5, S99].",
}


class _Scripted:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.requests: list[NoteCallRequest] = []

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.requests.append(request)
        return NoteCallResult(content=self.answers.pop(0))


async def test_an_invented_fact_id_is_stripped_from_the_note_silently() -> None:
    answer = _answer(INVENTED, COMPLETE_SOURCES)
    generate = _Scripted(answer, answer)

    execution = await execute_plan(_plan(SINGLE), system=None, user_prefix="P", generate=generate)

    # No repair is asked for it, and the coverage does not report it.
    assert generate.requests
    assert all(request.kind != "repair" for request in generate.requests)
    note = execution.document["case_note"]
    assert "E9-F19" not in note
    assert "review in four weeks [S5 E2]." in note
    assert [g for g in execution.coverage.gaps if g.kind == "unresolved_citation"] == []
    assert execution.coverage.citations.unresolved == []


async def test_an_invented_segment_label_is_stripped_from_the_note_and_reported_removed() -> None:
    answer = _answer(INVENTED_SEGMENT, COMPLETE_SOURCES)
    generate = _Scripted(answer, answer)

    execution = await execute_plan(_plan(SINGLE), system=None, user_prefix="P", generate=generate)

    # The repair was asked to fix it, and kept it.
    assert generate.requests[-1].kind == "repair"
    assert "Citation S99 in" in generate.requests[-1].user
    note = execution.document["case_note"]
    assert "S99" not in note
    assert "review in four weeks [S5 E2]." in note
    [gap] = [g for g in execution.coverage.gaps if g.kind == "unresolved_citation"]
    assert gap.detail.endswith("does not resolve; it was removed from the note.")
    assert execution.coverage.citations.unresolved == ["S99"]
