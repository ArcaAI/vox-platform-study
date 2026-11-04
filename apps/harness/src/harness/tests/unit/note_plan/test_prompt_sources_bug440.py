"""BUG-440: the coverage report says what the note's prompt held.

QC must be able to verify that the prompt held every same-day encounter. Citations in the note
cannot prove it, because an uncited visit looks the same as a missing one. The plan knows, so the
executor copies ``plan.sources`` onto the coverage it hands on: ids and counts only.
"""

from __future__ import annotations

import json
from typing import Any

from structlog.testing import capture_logs

from harness.services.note_plan.executor import execute_plan
from harness.services.note_plan.models import NotePlanV1
from harness.tests.unit.note_plan.test_executor_followups_task1045 import (
    COMPLETE,
    GAPPY,
    _raw,
    _Scripted,
)

EVENT = "harness.note_plan.prompt_sources"
SECRET_VISIT_TYPE = "visit-type-must-not-travel"

EXPECTED = {
    "encounters": [
        {"seq": 1, "segmentCount": 3, "rendered": "ledger_cited"},
        {"seq": 2, "segmentCount": 2, "rendered": "verbatim"},
    ],
    "resultCount": 1,
    "attachmentTranscriptCount": 2,
}


def _raw_with_sources() -> dict[str, Any]:
    raw = _raw()
    raw["sources"]["encounters"][0]["rendered"] = "ledger_cited"
    raw["sources"]["encounters"][0]["visitType"] = SECRET_VISIT_TYPE
    raw["sources"]["attachmentTranscripts"] = [
        {"contextItemId": "0199a000-0000-7000-8000-0000000000a2", "versionNumber": 1},
        {"contextItemId": "0199a000-0000-7000-8000-0000000000a3", "versionNumber": 1},
    ]
    return raw


async def test_the_coverage_on_the_wire_says_what_the_prompt_held() -> None:
    plan = NotePlanV1.model_validate(_raw_with_sources())

    execution = await execute_plan(plan, system=None, user_prefix="P", generate=_Scripted(COMPLETE))

    assert execution.coverage.to_wire()["promptSources"] == EXPECTED


async def test_it_survives_the_repair_recheck() -> None:
    plan = NotePlanV1.model_validate(_raw_with_sources())

    execution = await execute_plan(
        plan, system=None, user_prefix="P", generate=_Scripted(GAPPY, COMPLETE)
    )

    assert len(execution.records) == 2
    assert execution.coverage.to_wire()["promptSources"] == EXPECTED


async def test_it_is_set_when_the_check_could_not_run() -> None:
    raw = _raw_with_sources()
    raw["coverage"]["criticalFacts"] = None

    execution = await execute_plan(
        NotePlanV1.model_validate(raw), system=None, user_prefix="P", generate=_Scripted(COMPLETE)
    )

    assert execution.coverage.status == "unchecked"
    assert execution.coverage.to_wire()["promptSources"] == EXPECTED


async def test_it_carries_no_text_of_the_prompt() -> None:
    raw = _raw_with_sources()
    plan = NotePlanV1.model_validate(raw)

    execution = await execute_plan(plan, system=None, user_prefix="P", generate=_Scripted(COMPLETE))

    sources = execution.coverage.to_wire()["promptSources"]
    serialised = json.dumps(sources)
    assert SECRET_VISIT_TYPE not in serialised
    for block in raw["blocks"]:
        assert block["content"] not in serialised
    assert set(sources) == {"encounters", "resultCount", "attachmentTranscriptCount"}
    for encounter in sources["encounters"]:
        assert set(encounter) == {"seq", "segmentCount", "rendered"}


async def test_one_structured_event_says_it_with_ids_and_counts_only() -> None:
    raw = _raw_with_sources()
    plan = NotePlanV1.model_validate(raw)

    with capture_logs() as events:
        await execute_plan(plan, system=None, user_prefix="P", generate=_Scripted(COMPLETE))

    matching = [event for event in events if event["event"] == EVENT]
    assert len(matching) == 1
    event = matching[0]
    assert event["consultation_id"] == plan.consultation_id
    assert event["plan_id"] == plan.plan_id
    assert event["encounters"] == [
        {"seq": 1, "segment_count": 3, "rendered": "ledger_cited"},
        {"seq": 2, "segment_count": 2, "rendered": "verbatim"},
    ]
    assert event["result_count"] == 1
    assert event["attachment_transcript_count"] == 2
    serialised = json.dumps(event, default=str)
    assert SECRET_VISIT_TYPE not in serialised
    for block in raw["blocks"]:
        assert block["content"] not in serialised
