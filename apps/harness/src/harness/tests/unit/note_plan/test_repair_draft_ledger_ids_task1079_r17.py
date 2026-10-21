"""TASK-1079 round 17 lane H1, F2 (composer side) — the repair is never handed a ledger id.

e2e r16: v1 wrote "E1-F24 plan: …" into Review of Previous Plan, and v3 carried four ledger-id
citations that resolve to no fact ("[E2-F68]", "[E2-F69]", "[E1-F34]", "[E1-F35]" — the model
writing a transcript label in the fact-id form). The executor's ONE repair hands the model its own
first-pass text back as the draft to edit, and that draft carried those ids verbatim: the repair is
asked to keep every sentence of it, so it echoes them. (The regression gap that NAMED "E1-F24" as
lost content is ``test_regen_guard_task1079_r17``.)

The draft a repair edits is the text as it would be stored: a citation that resolves cites its
transcript label, one that resolves to nothing is gone, and a ledger row prefix copied into the
prose is gone; the review sent with it no longer quotes a citation the draft no longer carries. No
model is called.
"""

from __future__ import annotations

import re
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.coverage import DRAFT_KEY
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.tests.unit.note_plan import r16_fixture_task1079_r17 as r16

FACT_ID = re.compile(r"\bE\d+-F\d+\b")
DRAFT_BLOCK = re.compile(
    rf'<<<EXTERNAL_DATA section="{DRAFT_KEY}">>>(?P<body>.*?)<<<END_EXTERNAL_DATA>>>', re.S
)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


class _Same:
    def __init__(self, answer: str) -> None:
        self.answer = answer
        self.requests: list[NoteCallRequest] = []

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.requests.append(request)
        return NoteCallResult(content=self.answer)


#: The first pass, with the round's ledger ids: a row prefix in the prose, a fact id that resolves
#: (E2-F9 — amlodipine, S82) and three that resolve to nothing.
FIRST_PASS = {
    **dict.fromkeys(r16.KEYS, "Not discussed"),
    r16.REVIEW: (
        "E1-F24 plan: It could also be something less serious [E1-F99]. But we must rule out the "
        "heart first [S36 E1]."
    ),
    r16.PLAN_KEY: (
        "Increasing Metformin to 1000mg twice daily [E2-F68]. Starting amlodipine 5mg once daily "
        "for the blood pressure [E2-F69]. Amlodipine 5mg once in the morning [E2-F9]."
    ),
}


async def test_the_repair_draft_carries_no_ledger_id() -> None:
    generate = _Same(r16.answer(FIRST_PASS))

    await execute_plan(r16.plan(), system=None, user_prefix="P", generate=generate)

    [repair] = [request for request in generate.requests if request.kind == "repair"]
    draft = DRAFT_BLOCK.search(repair.user)
    assert draft is not None
    assert not FACT_ID.search(draft.group("body"))
    assert "Amlodipine 5mg once in the morning [S82 E2]" in draft.group("body")
    assert "It could also be something less serious." in draft.group("body")


async def test_the_repair_review_never_quotes_an_id_the_draft_no_longer_cites() -> None:
    """The draft's unresolvable citations are gone, so a Fix line naming one ("Citation E2-F68 …
    does not resolve") would hand the model the id for nothing — it is not sent."""
    generate = _Same(r16.answer(FIRST_PASS))

    execution = await execute_plan(r16.plan(), system=None, user_prefix="P", generate=generate)

    [repair] = [request for request in generate.requests if request.kind == "repair"]
    assert not FACT_ID.search(repair.user)
    # The stored coverage still reports what was removed.
    assert [gap for gap in execution.coverage.gaps if "E2-F68" in gap.detail]
