"""TASK-1069 S1 — the model writes the note SECTIONS only; code derives ``sources`` / ``redactions``.

Measured (TASK-1069 §3): of a finalize answer's output tokens, sections were 41 %, ``sources`` 38 %
and ``redactions`` 22 %, and the reasoning-off leak (R-1) appeared only on calls shaped with
sources/redactions. So each plan call is constrained to its section keys alone, and the finalizer
output keeps its ``{case_note, redactions, sources}`` shape by deriving the other two from the
STORED note text:

* ``sources`` — per section, the ordered unique segment labels its stored citations name (after
  unknown citations are stripped and fact ids are expanded to the lines they cite);
* ``redactions`` — one ``{text: "", label}`` per redaction placeholder (``[NAME]``) in the merged
  note: the label only, never the identifier it replaced.

Hermetic — the plan comes from the pinned contract fixture and Text is stubbed.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.services.note_plan.coverage import cited_labels, redaction_placeholders
from harness.services.note_plan.executor import (
    NoteCallRequest,
    NoteCallResult,
    execute_plan,
    section_response_format,
)
from harness.services.note_plan.models import NotePlanV1

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)

GROUPS = "ledger_prior_section_groups_with_audio_and_draft"


def _plan(name: str) -> NotePlanV1:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == name)
    return NotePlanV1.model_validate(json.loads(json.dumps(raw)))


#: Section-only answers, citing inline as the finalizer prompt asks ("Every statement ends with the
#: label of its source line"). ``[E1-F4]`` is a ledger fact citing S7; ``[S999]`` is invented.
SECTION_TEXT = {
    "subjective": "Allergic to penicillin [E1-F4]. Seen with [NAME].",
    "objective": "Home blood pressure 150/95 [A1].",
    "assessment": "Hypertension [S420] [S999].",
    "plan": "Start amlodipine 5 mg once daily [S420]; contact [NAME] on [PHONE].",
}


def _sections_only(request: NoteCallRequest) -> str:
    return json.dumps({key: SECTION_TEXT[key] for key in request.section_keys})


async def _run(content_of: Any) -> tuple[Any, list[NoteCallRequest]]:
    plan = _plan(GROUPS)
    requests: list[NoteCallRequest] = []

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        requests.append(request)
        return NoteCallResult(content=content_of(request), stats={})

    execution = await execute_plan(plan, system="SYS", user_prefix="P", generate=generate)
    return execution, requests


# ---------------------------------------------------------------------------------------------
# The per-call schema
# ---------------------------------------------------------------------------------------------


def test_each_call_is_constrained_to_its_section_keys_alone() -> None:
    fmt = section_response_format(["assessment", "plan"])

    assert fmt["type"] == "json_schema"
    assert fmt["json_schema"]["strict"] is True
    schema = fmt["json_schema"]["schema"]
    assert schema["additionalProperties"] is False
    # TASK-1079 P1 — each property also states the empty-section marker (its description).
    assert {k: v["type"] for k, v in schema["properties"].items()} == {
        "assessment": "string",
        "plan": "string",
    }
    assert schema["required"] == ["assessment", "plan"]


def test_a_section_key_named_like_the_old_finalizer_fields_is_still_just_a_section() -> None:
    schema = section_response_format(["sources"])["json_schema"]["schema"]
    assert {k: v["type"] for k, v in schema["properties"].items()} == {"sources": "string"}
    assert schema["required"] == ["sources"]


async def test_no_plan_call_asks_the_model_for_sources_or_redactions() -> None:
    _, requests = await _run(_sections_only)

    assert requests
    for request in requests:
        assert request.response_format is not None
        properties = request.response_format["json_schema"]["schema"]["properties"]
        assert set(properties) == set(request.section_keys)


# ---------------------------------------------------------------------------------------------
# The derived document
# ---------------------------------------------------------------------------------------------


async def test_sources_are_the_stored_segment_labels_of_each_section_in_template_order() -> None:
    execution, _ = await _run(_sections_only)

    assert execution.document["sources"] == [
        # The fact id is expanded to the transcript line it cites.
        {"sectionKey": "subjective", "refs": ["S7"]},
        {"sectionKey": "objective", "refs": ["A1"]},
        # The invented label was stripped from the note, so it is not a source either.
        {"sectionKey": "assessment", "refs": ["S420"]},
        {"sectionKey": "plan", "refs": ["S420"]},
    ]
    note = execution.document["case_note"]
    assert "[S7 E1]" in note and "E1-F4" not in note and "S999" not in note


async def test_redactions_are_the_placeholders_in_the_note_by_label_never_by_value() -> None:
    execution, _ = await _run(_sections_only)

    assert execution.document["redactions"] == [
        {"text": "", "label": "NAME"},
        {"text": "", "label": "NAME"},
        {"text": "", "label": "PHONE"},
    ]


async def test_coverage_still_reads_every_inline_citation() -> None:
    execution, _ = await _run(_sections_only)
    coverage = execution.coverage

    # Every critical fact is present and the cited numbers are supported.
    assert coverage.critical_facts is not None and coverage.critical_facts.missing == []
    assert coverage.numbers is not None and coverage.numbers.unsupported == 0
    # The citations the sections wrote are counted: E1-F4, A1, S420 x2 resolve; S999 does not.
    assert coverage.citations is not None
    assert coverage.citations.total == 5
    assert coverage.citations.resolved == 4
    assert coverage.citations.unresolved == ["S999"]


async def test_a_note_citing_nothing_has_no_sources_and_no_redactions() -> None:
    execution, _ = await _run(
        lambda request: json.dumps(dict.fromkeys(request.section_keys, "Seen."))
    )
    # TASK-1076 item 3 — the critical facts the note left out are restored from the ledger, cited;
    # the only sources are those restored sentences' labels, read off the stored text.
    note = execution.document["case_note"]
    for source in execution.document["sources"]:
        assert all(f"{ref} E" in note for ref in source["refs"])
    assert "Seen." in note
    assert execution.document["redactions"] == []
    assert set(execution.document) == {"case_note", "redactions", "sources"}


def test_coverage_reads_labels_and_cited_names_but_never_a_placeholder() -> None:
    text = "HR 88 bpm [S4 E1, E1-F2]. Seen with [NAME] [Clinic Vitals]. See [notes](x) [Today]."
    assert cited_labels(text) == ["S4", "E1-F2", "[Clinic Vitals]", "[Today]"]
    assert redaction_placeholders(text) == ["NAME"]


# ---------------------------------------------------------------------------------------------
# Backward compatibility — a model that still writes the old fields
# ---------------------------------------------------------------------------------------------


async def test_a_model_returning_its_own_sources_and_redactions_is_ignored_not_failed() -> None:
    def old_shape(request: NoteCallRequest) -> str:
        note = "\n\n".join(f"## {key.title()}\n{SECTION_TEXT[key]}" for key in request.section_keys)
        return json.dumps(
            {
                "case_note": note,
                # The identifier it replaced — PHI that must never reach the stored document.
                "redactions": [{"text": "John Smith", "label": "NAME"}],
                "sources": [{"sectionKey": key, "ids": ["S12345"]} for key in request.section_keys],
            }
        )

    execution, _ = await _run(old_shape)
    derived, _ = await _run(_sections_only)

    assert execution.document == derived.document
    assert "John Smith" not in json.dumps(execution.document)
    assert execution.coverage == derived.coverage
