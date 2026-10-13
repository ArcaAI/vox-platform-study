"""The repair directive says each thing once.

Live repair (cluster, ArcaAI, consultation 01a133e1…, encounter 1): two facts citing the same line
quoted that line twice ("order [S18]" and "plan [S18]"), eight "Citation [pre_summary] in <section>
does not resolve." lines repeated the same correction per section, and seven "<n> mg in Treatment
History is not supported" lines did the same per value. The plan's Today block restates a fact
with the transcript label it cites, so a quote gathered from every line carrying the label would
also repeat the fact. Hermetic: the plan is the pinned contract fixture plus a Today block.
"""

from __future__ import annotations

import json
from pathlib import Path

from harness.services.note_plan.coverage import repair_directive
from harness.services.note_plan.models import CoverageGap, CoverageResultV1, NotePlanV1

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)
S5_LINE = "Increase metformin to 1000 mg twice daily and review in four weeks."


def _plan() -> NotePlanV1:
    raw = json.loads(
        json.dumps(
            next(
                case["plan"]
                for case in FIXTURE["notePlans"]
                if case["name"] == "single_pass_two_encounters"
            )
        )
    )
    raw["blocks"].append(
        {
            "key": "today",
            "role": "encounter_ledger",
            "label": "Today — authoritative",
            "content": "E2-F2 dose_change: Metformin increased to 1000 mg twice daily. [S5]",
            "tokens": 20,
        }
    )
    return NotePlanV1.model_validate(raw)


def _result(gaps: list[CoverageGap]) -> CoverageResultV1:
    return CoverageResultV1(status="gaps", repair_passes=0, gaps=gaps)


def test_facts_citing_the_same_line_quote_it_once_from_the_transcript_line() -> None:
    plan = _plan()
    gaps = [
        CoverageGap(kind="missing_fact", fact_id="E2-F2", section_key="plan", detail="x"),
        CoverageGap(kind="missing_fact", fact_id="E2-F3", section_key="plan", detail="x"),
    ]
    lines = repair_directive(plan, _result(gaps), ["plan"]).splitlines()

    # The fact lines sit inside the repair_review EXTERNAL_DATA block, last before its end marker.
    assert lines[-1] == "<<<END_EXTERNAL_DATA>>>"
    assert lines[-2] == f'- dose change, follow up [S5]: "{S5_LINE}"'
    assert sum(S5_LINE in line for line in lines) == 1
    # The Today block's restatement is not quoted as the source line.
    assert not any("Metformin increased" in line for line in lines)


def test_unresolved_citations_are_one_fix_per_label() -> None:
    plan = _plan()
    gaps = [
        CoverageGap(
            kind="unresolved_citation",
            section_key=key,
            detail=f"Citation [pre_summary] in {title} does not resolve.",
        )
        for key, title in (("subjective", "Subjective"), ("plan", "Plan"))
    ] + [
        CoverageGap(
            kind="unresolved_citation",
            section_key="plan",
            detail="Citation [previous_visits] in Plan does not resolve.",
        )
    ]
    lines = repair_directive(plan, _result(gaps), ["subjective", "plan"]).splitlines()
    fixes = [line for line in lines if line.startswith("- Fix:")]

    assert fixes == [
        "- Fix: Citation [pre_summary] in Subjective, Plan does not resolve.",
        "- Fix: Citation [previous_visits] in Plan does not resolve.",
    ]


def test_unsupported_numbers_are_one_fix_per_section() -> None:
    plan = _plan()
    gaps = [
        CoverageGap(
            kind="number_mismatch",
            section_key="plan",
            detail=f"{value} in Plan is not supported by the sources it cites.",
        )
        for value in ("5 mg", "75 mg", "20 mg")
    ]
    lines = repair_directive(plan, _result(gaps), ["plan"]).splitlines()
    fixes = [line for line in lines if line.startswith("- Fix:")]

    assert fixes == ["- Fix: 5 mg, 75 mg, 20 mg in Plan are not supported by the sources it cites."]


def test_other_fix_lines_are_kept_once_each() -> None:
    plan = _plan()
    detail = "Plan states BP 110/60 from an earlier reading but not this visit's BP 152/94."
    gaps = [
        CoverageGap(kind="ungrounded", section_key="plan", detail=detail),
        CoverageGap(kind="ungrounded", section_key="plan", detail=detail),
    ]
    lines = repair_directive(plan, _result(gaps), ["plan"]).splitlines()

    assert [line for line in lines if line.startswith("- Fix:")] == [f"- Fix: {detail}"]
