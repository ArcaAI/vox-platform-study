"""The repair's instructions never reach the stored note (live verify run V1f, encounter 3).

Live failure (consultation 01a134fc…, NOTE@3): the repair prompt handed back the four gap sections
as "Previous draft:" and then, with no delimiter, the list "Add these facts: - plan [S24]: "…"
- Fix: Citation [E1 E1] …". The model took the list for the rest of the last section and wrote it
into "Prepared By & Signatories" verbatim; the two facts it asked for were never written, and —
because the copied list quoted them with their labels — the coverage counted them as present.

Three things are pinned here:

* the repair directive fences the draft and the instructions, each in its own delimited block, and
  says the instructions are never note text;
* a deterministic guard takes any copied instruction text out of a section before the coverage is
  checked, so the facts it quoted are reported missing, and a gap says what was removed;
* ``[E1 E1]`` — shaped like a segment label but naming none — is invented: taken out of the note and
  reported, like an invented fact id.

Fixture ``live_repair_leak_v1f_task1066.json``: blocks and the repair directive exactly as the live
repair prompt rendered them, the first-pass drafts it was handed, the note as persisted and the live
gap list. The critical facts and the ``sources`` refs are not in the evidence; they are
reconstructed from the Today block and the repair directive's own fact lines.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from harness.services.note_plan import coverage
from harness.services.note_plan.coverage import (
    check_coverage,
    gap_section_keys,
    repair_directive,
    strip_repair_directives,
)
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1

LIVE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_repair_leak_v1f_task1066.json").read_text("utf-8")
)
_BASE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_two_encounter_plan_task1045.json").read_text("utf-8")
)


def _key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")


def _fact(fact_id: str, key: str, kind: str, anchors: list[str], *cites: str) -> dict:
    return {
        "factId": fact_id,
        "encounterSeq": int(fact_id[1]),
        "key": key,
        "kind": kind,
        "anchors": anchors,
        "numbers": [],
        "citations": list(cites),
    }


#: The two facts the live repair asked for (its own fact lines), and the Today block's statements.
PLAN_S24 = _fact("E1-F22", "plan:return_with_results", "plan", ["emergency department"], "S24")
ORDER_S18 = _fact("E1-F11", "order:tests", "order", ["lipid profile"], "S18", "S42")
FACTS = [
    _fact("E1-F6", "allergy:penicillin", "allergy", ["penicillin"], "S7", "S32"),
    _fact("E1-F20", "medication:aspirin", "medication", ["aspirin"], "S21", "S44"),
    PLAN_S24,
    ORDER_S18,
]

TITLES = list(LIVE["noteEnc3"])
KEYS = [_key(title) for title in TITLES]
BY_KEY = dict(zip(KEYS, TITLES, strict=True))


def _plan() -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    raw["blocks"] = [{**block, "tokens": 10} for block in LIVE["blocksEnc3"]]
    raw["headings"] = [{"key": key, "title": title} for key, title in BY_KEY.items()]
    raw["calls"] = [
        {
            "callId": "c1",
            "sectionKeys": KEYS,
            "directive": "Write all sections.",
            "maxTokens": 1792,
            "promptTokens": 3000,
        }
    ]
    labels = {
        m.group(1)
        for block in LIVE["blocksEnc3"]
        for m in re.finditer(r"^\[([SR]\d+)[\s\]]", block["content"], re.M)
    }
    raw["coverage"] = {
        "criticalFacts": FACTS,
        "sourceIds": {label: {"id": f"id-{label}", "v": 1, "kind": "segment"} for label in labels},
    }
    return NotePlanV1.model_validate(raw)


PLAN = _plan()
STORED = {_key(title): text for title, text in LIVE["noteEnc3"].items()}
DRAFTS = {_key(title): text for title, text in LIVE["repairDraftsEnc3"].items()}
#: The first pass: the stored note, with the four gap sections as the repair was handed them.
FIRST_PASS = {**STORED, **DRAFTS}
#: The repair's answer: the four sections as stored (the examination one before its invented
#: citations were stripped — the draft it kept).
REPAIRED = {key: STORED[key] for key in DRAFTS} | {
    "clinical_examination_updates": DRAFTS["clinical_examination_updates"]
}
SOURCES = {
    "clinical_examination_updates": ["S17 E1", "[Details section]"],
    "prepared_by_signatories": ["[E1 E1]"],
}
LEAKED = STORED["prepared_by_signatories"]


def _answer(sections: dict[str, str], sources: dict[str, list[str]]) -> str:
    return json.dumps(
        {
            "case_note": "\n\n".join(f"## {BY_KEY[k]}\n{v}" for k, v in sections.items()),
            "redactions": [],
            "sources": [{"sectionKey": k, "refs": v} for k, v in sources.items()],
        }
    )


class _Scripted:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.requests: list[NoteCallRequest] = []

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.requests.append(request)
        return NoteCallResult(content=self.answers.pop(0))


# --- The evidence is what the live run recorded ----------------------------------------------------


def test_the_fixture_is_the_live_leak() -> None:
    assert LEAKED.startswith(
        "Prepared By: Dr. Menon [E1 E1]. Signatories: Not specified. Add these"
    )
    assert "Fix: Citation [E1 E1] in Prepared By & Signatories does not resolve." in LEAKED
    # The live directive: the draft's last section runs straight into the instruction list.
    assert (
        "Signatories: Not specified.\nAdd these facts:\n- plan [S24]" in LIVE["repairDirectiveEnc3"]
    )


# --- W6-6: the directive fences the draft and the instructions --------------------------------------


def _directive() -> list[str]:
    result = check_coverage(PLAN, FIRST_PASS, SOURCES)
    keys = gap_section_keys(PLAN, result)
    return repair_directive(PLAN, result, keys, {k: FIRST_PASS[k] for k in keys}).splitlines()


def test_the_repair_fences_the_draft_and_the_instructions_in_separate_blocks() -> None:
    lines = _directive()

    draft_open = lines.index('<<<EXTERNAL_DATA section="previous_draft">>>')
    draft_close = lines.index("<<<END_EXTERNAL_DATA>>>")
    instructions_open = lines.index('<<<EXTERNAL_DATA section="repair_review">>>')
    assert draft_open < draft_close < instructions_open
    assert lines[-1] == "<<<END_EXTERNAL_DATA>>>"

    draft = lines[draft_open + 2 : draft_close]
    assert "## Prepared By & Signatories" in draft
    assert draft[-1] == DRAFTS["prepared_by_signatories"]
    assert not any(line.startswith(("- ", "Add these facts")) for line in draft)

    instructions = lines[instructions_open + 1 : -1]
    assert any(line.startswith("- plan [S24]: ") for line in instructions)
    assert any(line.startswith("- Fix: Citation [E1 E1]") for line in instructions)
    assert not any(line.startswith("## ") for line in instructions)


def test_the_repair_says_the_instructions_are_never_note_text() -> None:
    preamble = " ".join(
        _directive()[: _directive().index('<<<EXTERNAL_DATA section="previous_draft">>>')]
    )

    assert "not note text" in preamble
    assert "belongs in any section" in preamble


# --- W6-6: the guard ------------------------------------------------------------------------------


def test_the_live_leaked_instructions_are_taken_out_of_the_section() -> None:
    cleaned, removed = strip_repair_directives(LEAKED)

    assert cleaned == "Prepared By: Dr. Menon [E1 E1]. Signatories: Not specified."
    assert removed


def test_instructions_copied_line_by_line_are_taken_out_and_the_draft_kept() -> None:
    copied = (
        "Continue Amlodipine 10mg [S64, S68].\n"
        "Add these facts:\n"
        '- plan [S24]: "please come back with the test results"\n'
        "- Fix: Citation [Details section] in Clinical Examination Updates does not resolve.\n"
        "<<<END_REPAIR_INSTRUCTIONS>>>"
    )

    assert strip_repair_directives(copied) == ("Continue Amlodipine 10mg [S64, S68].", True)


def test_each_kind_of_instruction_line_is_recognised() -> None:
    for leaked in (
        "Fix: 5 mg in Plan is not supported by the sources it cites.",
        "Rewrite only these sections: Plan.",
        "Previous draft:",
        '- order [S18] [S42]: "I am going to order an ECG"',
        "<<<PREVIOUS_DRAFT>>>",
        "Clinical Examination Updates states pulse 89 as this visit's reading, but encounter 1's "
        "transcript states pulse 88 [S17 E1].",
    ):
        cleaned, removed = strip_repair_directives(f"Review in 4 weeks [S64]. {leaked}")
        assert (cleaned, removed) == ("Review in 4 weeks [S64].", True), leaked


def test_clinical_text_is_left_as_written() -> None:
    for text in (
        "Fixed-dose combination of amlodipine 10mg [S64]. Fixation of the fracture planned [S9].",
        "Patient asked to add these tablets to her pillbox [S14].",
        "- Aspirin 75mg once daily [S21]\n- Statin 40mg at night [S21]",
        "Not discussed",
    ):
        assert strip_repair_directives(text) == (text, False)


async def test_the_executor_stores_the_note_without_the_instructions_and_reports_the_facts() -> (
    None
):
    generate = _Scripted(_answer(FIRST_PASS, SOURCES), _answer(REPAIRED, SOURCES))

    execution = await execute_plan(PLAN, system=None, user_prefix="P", generate=generate)

    assert generate.requests[1].kind == "repair"
    note = execution.document["case_note"]
    for leaked in (
        "Add these facts",
        "Fix:",
        "does not resolve",
        "[E1 E1]",
    ):
        assert leaked not in note, leaked
    # TASK-1079 P restored "come back with the test results" (encounter 1) from any encounter;
    # TASK-1079 decision 10 skips it here — encounters 2 and 3 state the ECG and troponin results.
    assert "come back with the test results" not in note
    # Round 17 D14 (owner decision 2026-10-21): the same line's emergency safety net still holds and
    # is written on its own, cited to it — so E1-F22 (anchor "emergency department") is present.
    assert (
        "Go to the emergency department if the pain lasts more than 50 15 minutes [S24 E1]." in note
    )
    assert (
        "## Prepared By & Signatories\nPrepared By: Dr. Menon. Signatories: Not specified." in note
    )

    gaps = execution.coverage.gaps
    missing = {g.fact_id for g in gaps if g.kind == "missing_fact"}
    assert ORDER_S18["factId"] in missing
    assert PLAN_S24["factId"] not in missing
    [leak] = [g for g in gaps if g.kind == "ungrounded" and "instructions" in g.detail]
    assert leak.section_key == "prepared_by_signatories"
    assert leak.detail == (
        "Prepared By & Signatories repeated the repair instructions as note text; they were "
        "removed from the note."
    )
    assert execution.coverage.status == "gaps"


# --- Z1-8: a label-shaped citation that names nothing --------------------------------------------


def test_a_label_shaped_citation_naming_nothing_is_stripped() -> None:
    text, removed = coverage.strip_unknown_citations(
        PLAN,
        "Prepared By: Dr. Menon [E1 E1]. Seen [S E1]. Reviewed [E3]. BP 152/94 mmHg [S17 E1]. "
        "Prepared by [NAME] [ID].",
    )

    assert text == (
        "Prepared By: Dr. Menon. Seen. Reviewed. BP 152/94 mmHg [S17 E1]. Prepared by [NAME] [ID]."
    )
    assert removed == ["E1 E1", "S E1", "E3"]


def test_a_label_shaped_citation_written_only_in_the_text_is_reported() -> None:
    sections = {**STORED, "prepared_by_signatories": "Prepared By: Dr. Menon [E1 E1]."}
    result = check_coverage(PLAN, sections, {})

    assert [g.detail for g in result.gaps if g.kind == "unresolved_citation"] == [
        "Citation [E1 E1] in Prepared By & Signatories does not resolve."
    ]
    _, removed = coverage.strip_unknown_citations(PLAN, sections["prepared_by_signatories"])
    [gap] = [
        g
        for g in coverage.mark_stripped_citations(result, removed).gaps
        if g.kind == "unresolved_citation"
    ]
    assert gap.detail.endswith("does not resolve; it was removed from the note.")


def test_a_label_shaped_citation_cited_in_the_text_and_the_refs_is_reported_once() -> None:
    sections = {**STORED, "prepared_by_signatories": "Prepared By: Dr. Menon [E1 E1]."}
    result = check_coverage(PLAN, sections, {"prepared_by_signatories": ["E1 E1"]})

    assert len([g for g in result.gaps if g.kind == "unresolved_citation"]) == 1
