"""TASK-1107 F2 / OD-2 — each section property of a plan call's schema says what THAT section holds.

The finalize schema gave every section the same generic description, while the consultation's
Document template carries one instruction per section (the Plan of Care one lists its groups). The
gateway composer now carries that instruction on the plan heading (optional — an old plan still
executes), and the schema property states it, followed by the empty-section marker sentence.

Hermetic — the plans come from the pinned fixture, the text call is stubbed.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.services.note_plan.executor import (
    MAX_SECTION_INSTRUCTION_CHARS,
    NoteCallRequest,
    NoteCallResult,
    execute_plan,
    section_response_format,
)
from harness.services.note_plan.models import NotePlanHeading, NotePlanV1
from harness.temporal.interpreter.compose_messages import EMPTY_SECTION_MARKER

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)

GENERIC = (
    "This section's note text, or exactly "
    f"{EMPTY_SECTION_MARKER} when no source states a fact for this heading."
)
MARKER_SENTENCE = (
    f"If no source states a fact for this heading, write exactly {EMPTY_SECTION_MARKER}"
    " — never null, and never leave the heading out."
)
GROUP_SENTENCE = (
    "Write each group that has content as its own labelled line group; "
    "a prescription made today belongs here."
)
PLAN_OF_CARE = (
    "- SOURCE: today's transcript only.\n"
    "* Treatment Orders*\n"
    "- Medications prescribed with: Name, Dosage, Route, Duration\n"
    "* Investigations Ordered*\n"
    "- List all tests/imaging with brief rationale.\n"
    "* Follow-up Arrangements*\n"
    "- Next review interval; Specialist referrals (if any)."
)


def _raw(name: str) -> dict[str, Any]:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == name)
    return json.loads(json.dumps(raw))


def _with_instructions(name: str, instructions: dict[str, str]) -> NotePlanV1:
    raw = _raw(name)
    for heading in raw["headings"]:
        if heading["key"] in instructions:
            heading["instruction"] = instructions[heading["key"]]
    return NotePlanV1.model_validate(raw)


def _props(fmt: dict[str, Any]) -> dict[str, Any]:
    return fmt["json_schema"]["schema"]["properties"]


def test_a_heading_carries_its_optional_instruction_on_the_wire() -> None:
    plan = _with_instructions("single_pass_two_encounters", {"plan": "Today's decisions only."})
    assert plan.headings[-1].instruction == "Today's decisions only."
    assert plan.to_wire()["headings"][-1] == {
        "key": "plan",
        "title": "Plan",
        "instruction": "Today's decisions only.",
    }
    # An old plan (no instruction) still parses and writes no instruction back.
    old = NotePlanV1.model_validate(_raw("single_pass_two_encounters"))
    assert all(h.instruction is None for h in old.headings)
    assert "instruction" not in old.to_wire()["headings"][0]


def test_the_property_description_is_the_heading_instruction_then_the_marker_sentence() -> None:
    headings = [
        NotePlanHeading(key="assessment", title="Assessment", instruction="Working diagnosis."),
        NotePlanHeading(key="plan", title="Plan"),
    ]
    fmt = section_response_format(["assessment", "plan"], headings)
    props = _props(fmt)

    assert props["assessment"] == {
        "type": "string",
        "description": f"Working diagnosis.\n{MARKER_SENTENCE}",
    }
    # No instruction → today's generic description, unchanged.
    assert props["plan"] == {"type": "string", "description": GENERIC}
    schema = fmt["json_schema"]["schema"]
    assert fmt["json_schema"]["strict"] is True
    assert schema["additionalProperties"] is False
    assert schema["required"] == ["assessment", "plan"]


def test_without_headings_every_property_keeps_the_generic_description() -> None:
    props = _props(section_response_format(["assessment", "plan"]))
    assert {key: prop["description"] for key, prop in props.items()} == {
        "assessment": GENERIC,
        "plan": GENERIC,
    }


def test_a_blank_instruction_falls_back_to_the_generic_description() -> None:
    headings = [NotePlanHeading(key="plan", title="Plan", instruction="   ")]
    assert _props(section_response_format(["plan"], headings))["plan"]["description"] == GENERIC


def test_a_plan_heading_whose_instruction_lists_groups_is_told_to_keep_them_in_the_field() -> None:
    headings = [
        NotePlanHeading(key="plan_of_care", title="Plan of Care", instruction=PLAN_OF_CARE),
        # Groups, but not a plan heading: no prescription sentence.
        NotePlanHeading(
            key="examination",
            title="Examination",
            instruction="* Inspection*\n- Swelling.\n* Palpation*\n- Tenderness.",
        ),
        # A plan heading whose instruction names no groups: none either.
        NotePlanHeading(key="plan", title="Plan", instruction="Today's decisions only."),
    ]
    props = _props(section_response_format(["plan_of_care", "examination", "plan"], headings))

    assert props["plan_of_care"]["description"] == (
        f"{PLAN_OF_CARE}\n{GROUP_SENTENCE}\n{MARKER_SENTENCE}"
    )
    assert GROUP_SENTENCE not in props["examination"]["description"]
    assert GROUP_SENTENCE not in props["plan"]["description"]


def test_a_long_instruction_is_cut_at_a_line_boundary_under_the_cap() -> None:
    line = "- " + "x" * 98  # 100 chars a line
    instruction = "\n".join([line] * 30)  # ~3 000 chars, far over the cap
    headings = [NotePlanHeading(key="plan", title="Plan", instruction=instruction)]
    description = _props(section_response_format(["plan"], headings))["plan"]["description"]

    body, _, tail = description.rpartition("\n")
    assert tail == MARKER_SENTENCE
    assert len(body) <= MAX_SECTION_INSTRUCTION_CHARS
    assert body.endswith("…")
    # Every kept line is whole.
    assert all(kept == line for kept in body.removesuffix("\n…").split("\n"))


async def test_every_call_and_the_repair_send_the_heading_instructions() -> None:
    plan = _with_instructions(
        "ledger_prior_section_groups_with_audio_and_draft",
        {"subjective": "What the patient reports today.", "plan": PLAN_OF_CARE},
    )
    seen: list[NoteCallRequest] = []

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        seen.append(request)
        # Omits every critical fact, so the repair runs too.
        return NoteCallResult(content=json.dumps(dict.fromkeys(request.section_keys, "Seen.")))

    await execute_plan(plan, system=None, user_prefix="P", generate=generate)

    assert [r.kind for r in seen] == ["call", "call", "repair"]
    for request in seen:
        assert request.response_format == section_response_format(
            request.section_keys, plan.headings
        )
    described = {
        key: prop["description"]
        for request in seen
        for key, prop in _props(request.response_format or {}).items()
    }
    assert described["subjective"].startswith("What the patient reports today.\n")
    assert described["plan"].startswith(PLAN_OF_CARE)
    assert seen[-1].kind == "repair"
    for key in seen[-1].section_keys:
        assert _props(seen[-1].response_format or {})[key]["description"] == described[key]
