"""BUG-098 — a section the Document template sets to BULLETS is stored as bullet lines.

The plan's headings carry the form; the section's schema description asks for one item per line,
and ``format_bullet_sections`` guarantees the shape on the note as it is stored. Splitting must not
lose an earlier-record label (OD-1) or separate a clause from the citation that supports it (OD-2).

Hermetic — the plans come from the pinned fixture, the text call is stubbed.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from harness.services.note_plan.executor import (
    SECTION_NOT_GENERATED_MARKER,
    NoteCallRequest,
    NoteCallResult,
    execute_plan,
    section_response_format,
)
from harness.services.note_plan.merge import NOT_DISCUSSED_MARKER
from harness.services.note_plan.models import NotePlanHeading, NotePlanV1
from harness.services.note_plan.section_form import bullet_lines, format_bullet_sections

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)
BULLET_SENTENCE = 'Write each item on its own line starting with "- ".'


def _raw(name: str) -> dict[str, Any]:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == name)
    return json.loads(json.dumps(raw))


def _forms_plan() -> NotePlanV1:
    return NotePlanV1.model_validate(_raw("template_section_forms"))


def _plan_without_forms() -> NotePlanV1:
    raw = _raw("template_section_forms")
    for heading in raw["headings"]:
        heading.pop("form", None)
    return NotePlanV1.model_validate(raw)


def _props(fmt: dict[str, Any]) -> dict[str, Any]:
    return fmt["json_schema"]["schema"]["properties"]


def test_a_heading_carries_its_optional_form_on_the_wire() -> None:
    plan = _forms_plan()
    forms = {heading.key: heading.form for heading in plan.headings}
    assert forms["subjective"] == "BULLETS"
    assert forms["objective"] is None
    wire = {heading["key"]: heading for heading in plan.to_wire()["headings"]}
    assert wire["subjective"]["form"] == "BULLETS"
    assert "form" not in wire["objective"]


def test_only_a_bullets_section_is_asked_for_one_item_per_line() -> None:
    headings = [
        NotePlanHeading(key="a", title="A", form="BULLETS"),
        NotePlanHeading(key="b", title="B", form="BULLETS", instruction="Complaints."),
        NotePlanHeading(key="c", title="C", instruction="Prose."),
        NotePlanHeading(key="d", title="D"),
    ]
    with_form = _props(section_response_format(["a", "b", "c", "d"], headings))
    without_form = _props(
        section_response_format(
            ["a", "b", "c", "d"],
            [heading.model_copy(update={"form": None}) for heading in headings],
        )
    )
    assert BULLET_SENTENCE in with_form["a"]["description"]
    assert with_form["b"]["description"].startswith(f"Complaints.\n{BULLET_SENTENCE}\n")
    assert with_form["c"] == without_form["c"]
    assert with_form["d"] == without_form["d"]


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        pytest.param(
            "New bruises. Gum bleeding.", "- New bruises.\n- Gum bleeding.", id="sentences"
        ),
        pytest.param("Heavy periods; Tiredness", "- Heavy periods\n- Tiredness", id="semicolons"),
        pytest.param(
            "Tab. Amlodipine 5 mg daily. Review in 2 weeks.",
            "- Tab. Amlodipine 5 mg daily.\n- Review in 2 weeks.",
            id="abbreviation-is-no-sentence-end",
        ),
        # AC-4 — what the model already marked keeps its marker and order.
        pytest.param("2. Second\n1. First", "2. Second\n1. First", id="numbered-kept"),
        pytest.param("- A; B\n* C\n• D", "- A; B\n* C\n• D", id="marked-kept"),
        # A label line stays a sub-heading; a line break stays one.
        pytest.param("Allergies:\nNone known", "Allergies:\n- None known", id="sub-heading"),
        # OD-1 — every item keeps the earlier-record label.
        pytest.param(
            "Earlier record (2026-10-30): Heavy periods; Tiredness",
            "- Earlier record (2026-10-30): Heavy periods\n- Earlier record (2026-10-30): Tiredness",
            id="dated-label-repeats",
        ),
        pytest.param(
            "Earlier record: Heavy periods; Tiredness",
            "- Earlier record: Heavy periods\n- Earlier record: Tiredness",
            id="undated-label-repeats",
        ),
        pytest.param(
            "Power 5/5 all limbs. Earlier record (2026-10-13): Gait normal",
            "- Power 5/5 all limbs.\n- Earlier record (2026-10-13): Gait normal",
            id="label-belongs-to-its-sentence",
        ),
        # Any other lead keeps its clauses together: it may govern all of them.
        pytest.param(
            "Vitals: BP 120/80; HR 80", "- Vitals: BP 120/80; HR 80", id="other-label-whole"
        ),
        # OD-2 — a citation closing several clauses keeps them together.
        pytest.param("A; B [R2]", "- A; B [R2]", id="one-citation-whole"),
        pytest.param("A [S1]; B [S2]", "- A [S1]\n- B [S2]", id="own-citations-split"),
        pytest.param("A [S1]; B", "- A [S1]\n- B", id="uncited-tail-splits"),
        pytest.param("A; B [R1]; C; D", "- A; B [R1]\n- C\n- D", id="run-stays-with-citation"),
        pytest.param(
            "Mild pallor [R1] (clinic record, not this visit's reading); No bruises",
            "- Mild pallor [R1] (clinic record, not this visit's reading)\n- No bruises",
            id="tail-after-citation-stays",
        ),
        # A semicolon inside a citation or parentheses is no boundary.
        pytest.param("A [S1; S2]; B", "- A [S1; S2]\n- B", id="semicolon-in-citation"),
        pytest.param("Tab X (am; pm); B", "- Tab X (am; pm)\n- B", id="semicolon-in-parens"),
        # A citation the sentence splitter left behind goes back to its sentence.
        pytest.param(
            "A happened. [S1] B happened.", "- A happened. [S1]\n- B happened.", id="lead-cite"
        ),
        pytest.param("A happened. [S1]", "- A happened. [S1]", id="only-cite"),
    ],
)
def test_bullet_lines(body: str, expected: str) -> None:
    assert bullet_lines(body) == expected
    # AC-8 — idempotent.
    assert bullet_lines(expected) == expected


def test_the_hematology_evidence_line_keeps_its_label_and_citation() -> None:
    body = (
        "Earlier record (2026-10-30): Heavy periods continue; Tiredness; "
        "Mild pallor and petechiae on shins [R1] (clinic record, not this visit's reading); "
        "No fresh bruises; Gums are dry and clean, no oozing"
    )
    assert bullet_lines(body).splitlines() == [
        "- Earlier record (2026-10-30): Heavy periods continue; Tiredness; "
        "Mild pallor and petechiae on shins [R1] (clinic record, not this visit's reading)",
        "- Earlier record (2026-10-30): No fresh bruises",
        "- Earlier record (2026-10-30): Gums are dry and clean, no oozing",
    ]


def test_only_written_bullets_sections_change() -> None:
    plan = _forms_plan()
    generated = {
        "subjective": "Bruises. Bleeding.",
        "objective": "Pallor. Petechiae.",
        "plan": NOT_DISCUSSED_MARKER,
    }
    formatted = format_bullet_sections(plan, generated, ["subjective", "objective", "plan"])
    assert formatted == {"subjective": "- Bruises.\n- Bleeding."}
    # A BULLETS section this run did not write is left alone.
    assert format_bullet_sections(plan, {"subjective": "Bruises. Bleeding."}, []) == {}


def test_the_not_discussed_marker_is_never_a_bullet() -> None:
    assert bullet_lines(NOT_DISCUSSED_MARKER) == NOT_DISCUSSED_MARKER


async def _execute(plan: NotePlanV1, sections: dict[str, str], **kwargs: Any) -> Any:
    async def generate(request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(
            content=json.dumps({key: sections.get(key, "Seen.") for key in request.section_keys})
        )

    return await execute_plan(plan, system=None, user_prefix="P", generate=generate, **kwargs)


SECTIONS = {
    "subjective": "New bruises for two weeks [S1 E1]; Gum bleeding [S2 E1]. Tired since March.",
    "objective": "Pallor noted [S1 E1]. Petechiae on shins [S2 E1].",
    "assessment": "Thrombocytopenia [S1 E1].",
    "plan": "Repeat the count. Review in one week.",
}


async def test_the_stored_note_has_bullets_and_the_same_citations() -> None:
    bulleted = (await _execute(_forms_plan(), SECTIONS)).document
    plain = (await _execute(_plan_without_forms(), SECTIONS)).document

    note = bulleted["case_note"]
    subjective = note.split("## Subjective\n")[1].split("\n\n")[0].splitlines()
    assert subjective and all(line.startswith("- ") for line in subjective)
    objective = note.split("## Objective\n")[1].split("\n\n")[0]
    assert "- " not in objective
    # AC-6 — the same labels are cited, section by section.
    assert bulleted["sources"] == plain["sources"]
    assert bulleted["redactions"] == plain["redactions"]


async def test_a_plan_with_no_form_writes_no_bullets() -> None:
    note = (await _execute(_plan_without_forms(), SECTIONS)).document["case_note"]
    assert not [line for line in note.splitlines() if line.startswith("- ")]


async def test_a_regenerate_over_a_bulleted_previous_loses_nothing_and_repeats_nothing() -> None:
    first = await _execute(_forms_plan(), SECTIONS)
    previous = {
        "subjective": first.document["case_note"].split("## Subjective\n")[1].split("\n\n")[0],
        "plan": first.document["case_note"].split("## Plan\n")[1].split("\n\n")[0],
    }
    again = await _execute(_forms_plan(), SECTIONS, previous_sections=previous)
    assert again.document["case_note"] == first.document["case_note"]


def _all_bullets(name: str) -> NotePlanV1:
    raw = _raw(name)
    for heading in raw["headings"]:
        heading["form"] = "BULLETS"
    return NotePlanV1.model_validate(raw)


async def test_a_failed_group_keeps_its_placeholder_line_unmarked() -> None:
    plan = _all_bullets("latency_groups_parallel")
    failed = plan.calls[-1]

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        if request.call_id == failed.call_id:
            raise RuntimeError("engine down")
        return NoteCallResult(content=json.dumps(dict.fromkeys(request.section_keys, "Seen.")))

    execution = await execute_plan(
        plan,
        system=None,
        user_prefix="P",
        generate=generate,
        allow_repair=lambda: False,
    )
    note = execution.document["case_note"]
    assert note.count(f"\n{SECTION_NOT_GENERATED_MARKER}") == len(failed.section_keys)
    assert f"- {SECTION_NOT_GENERATED_MARKER}" not in note


async def test_a_preserved_section_is_carried_verbatim() -> None:
    plan = _all_bullets("section_regen_plan_only")
    assert plan.preserve is not None
    preserved = dict.fromkeys(plan.preserve.section_keys, "Clinician wrote this. And this.")
    execution = await _execute(plan, {}, preserved_sections=preserved)
    assert execution.document["case_note"].count("\nClinician wrote this. And this.") == len(
        preserved
    )
