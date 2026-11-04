"""BUG-098 real-model check — the post-pass keeps a model's list intact.

``gemma-4-e2b-it-qat`` answered a BULLETS section with ``1.`` items and ``Investigations:``
sub-headings. The post-pass read ``1.`` and ``Dr.`` as sentence ends, cited the pieces, and moved
the short ones into another section as orphan fragments.

Hermetic — the plan comes from the pinned fixture, the text call replays a fixed answer.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.postpass import (
    _CLAUSE_SENTENCE_END,
    _LINE_DATE,
    _normalise,
    _sentences,
    _tokens,
)
from harness.services.note_plan.section_form import bullet_lines

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)
#: One long dictated line, as in the check: every plan item cites it, so it restates anything short.
DICTATION = (
    "[S5 E2 Doctor 00:40] Dictating. One, chest tightness. Two, known diabetes. Investigations: "
    "peripheral smear review and repeat CBC in two weeks. Medications: tablet tranexamic acid five "
    "hundred milligrams as advised by Dr. Prema. Follow-up: review in six weeks."
)


def _plan() -> NotePlanV1:
    raw = next(c["plan"] for c in FIXTURE["notePlans"] if c["name"] == "template_section_forms")
    raw = json.loads(json.dumps(raw))
    block = next(b for b in raw["blocks"] if b["key"] == "encounter_2")
    block["content"] = f"[S4 E2 Doctor 00:02] Your ECG and troponin are normal.\n{DICTATION}"
    raw["coverage"]["criticalFacts"] = []
    return NotePlanV1.model_validate(raw)


ANSWER: dict[str, str] = {
    "subjective": (
        "1. Chest tightness for two days [S2 E1].\n"
        "2. Known type 2 diabetes on metformin [S4 E2].\n"
        "3. Tablet metformin continued [S4 E2]."
    ),
    "objective": "Your ECG and troponin are normal [S4 E2].",
    "assessment": "1. Chest tightness [S2 E1].\n2. Known diabetes [S5 E2].",
    "plan": (
        "Investigations:\n"
        "- Peripheral smear review [S5 E2].\n"
        "- Repeat CBC in two weeks [S5 E2].\n"
        "Medications:\n"
        "- Tablet tranexamic acid as advised by Dr. Prema [S5 E2].\n"
        "Follow-up:\n"
        "- Review in six weeks [S5 E2]."
    ),
}


async def _note() -> dict[str, Any]:
    plan = _plan()

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        body = {key: ANSWER[key] for key in request.section_keys}
        return NoteCallResult(content=json.dumps(body), stop_reason="stop")

    execution = await execute_plan(
        plan,
        system=plan.system,
        user_prefix="",
        generate=generate,
        allow_repair=lambda: False,
    )
    return execution.document


@pytest.mark.parametrize(
    "line",
    [
        "1. Chest tightness for two days [S2 E1].",
        "12. Chest tightness for two days [S2 E1].",
        "Tablet tranexamic acid as advised by Dr. Prema [S5 E2].",
        "Seen by Mrs. Menon [S5 E2].",
    ],
)
def test_a_list_number_or_a_title_does_not_end_a_sentence(line: str) -> None:
    assert [sentence.text for sentence in _sentences(line)] == [line]


@pytest.mark.parametrize(
    ("line", "count"),
    [
        ("Hb is 10. Platelets are 52 [R1].", 2),
        ("Dose was raised to 2. Review in 4 weeks.", 2),
    ],
)
def test_a_number_inside_a_line_still_ends_a_sentence(line: str, count: int) -> None:
    assert len(_sentences(line)) == count


async def test_a_numbered_list_keeps_its_numbers_uncited() -> None:
    note = (await _note())["case_note"]
    for line in note.splitlines():
        assert not line.strip(" -").split(" [")[0].isdigit(), line
    assert "1. " in note
    assert "2. " in note


async def test_a_sub_heading_stays_a_bare_line_in_its_own_section() -> None:
    note = (await _note())["case_note"]
    plan_section = note[note.index("## Plan") :]
    for heading in ("Investigations:", "Medications:", "Follow-up:"):
        assert f"\n{heading}\n" in plan_section
        assert note.count(heading) == 1, heading


async def test_a_doctors_name_is_not_cut_or_moved() -> None:
    note = (await _note())["case_note"]
    plan_section = note[note.index("## Plan") :]
    assert "as advised by Dr. Prema [S5 E2]" in plan_section
    assert "Prema" not in note[: note.index("## Plan")]


def test_a_list_number_is_not_a_word_of_the_sentence() -> None:
    assert _tokens("2. Gum bleeding on brushing") == _tokens("Gum bleeding on brushing")
    assert _tokens(_normalise("2. Gum bleeding")) == _tokens("Gum bleeding")
    assert "2" in _tokens("Gum bleeding for 2 weeks")


@pytest.mark.parametrize("item", ["2. Gum bleeding:", "2. Gum bleeding on brushing:"])
async def test_a_list_items_group_line_is_not_labelled_an_earlier_record(item: str) -> None:
    plan = _plan()
    raw = plan.to_wire()
    block = next(b for b in raw["blocks"] if b["key"] == "pre_summary")
    block["label"] = "History (not this consultation): clinic note 2026-10-29"
    block["content"] = "Bruises for about 2 weeks and gum bleeding on brushing."
    plan = NotePlanV1.model_validate(raw)

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        body = {key: ANSWER[key] for key in request.section_keys}
        body["assessment"] = f"{item}\n- Stable [S4 E2]."
        return NoteCallResult(content=json.dumps(body), stop_reason="stop")

    execution = await execute_plan(
        plan,
        system=plan.system,
        user_prefix="",
        generate=generate,
        allow_repair=lambda: False,
    )
    assert f"{item}\n" in execution.document["case_note"]


@pytest.mark.parametrize(
    "line",
    [
        "New isolated thrombocytopenia,? immune thrombocytopenia [S8 E1].",
        "New isolated thrombocytopenia, ? immune thrombocytopenia [S8 E1].",
    ],
)
def test_a_query_mark_of_doubt_does_not_end_a_sentence(line: str) -> None:
    assert [sentence.text for sentence in _sentences(line)] == [line]


def test_a_real_question_still_ends_a_sentence() -> None:
    assert len(_sentences("Any bleeding? No bleeding reported [S1 E1].")) == 2


def test_the_clause_labeller_does_not_end_a_sentence_after_a_title() -> None:
    assert not _CLAUSE_SENTENCE_END.search("Refer to the clinic (Dr. Sanjay Varma) for work-up")
    assert _CLAUSE_SENTENCE_END.search("Stable today. Refer to the clinic")


@pytest.mark.parametrize(
    ("row", "date"),
    [
        ("Haemoglobin: 10.6 g/dL (ref 12.0-15.0) [L] — 2026-10-29", "2026-10-29"),
        ("Haemoglobin: 10.6 g/dL (ref 12.0-15.0)", None),
        ("Haemoglobin 10.6 on 29/10/2026", "29/10/2026"),
        ("Haemoglobin 10.6 on 29.10.2026", "29.10.2026"),
    ],
)
def test_a_reference_range_is_not_a_date(row: str, date: str | None) -> None:
    found = _LINE_DATE.search(row)
    assert (found.group(0) if found else None) == date


def test_the_formatter_leaves_a_numbered_list_and_its_sub_headings_alone() -> None:
    body = "Allergies:\n1. First item [S1].\n2. Second item [S2]."
    assert bullet_lines(body) == body
