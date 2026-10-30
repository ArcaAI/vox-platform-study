"""TASK-1107 lane E2 (finding 1) — the groundedness premise is what the note was written FROM.

The note composer feeds the model results ``[R<n>]``, uploaded-audio transcripts ``[A<n>]``,
the fact ledger, earlier-encounter background and the clinician's kept sections — not just the
conversation. A statement sourced from any of them is grounded, so the judge's premise is the
plan's own data blocks. The previous AI draft is the note's own earlier output, never a source.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.services.note_plan.judge_premise import judge_premise
from harness.services.note_plan.models import NotePlanV1

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)


def _plan(name: str) -> NotePlanV1:
    raw: dict[str, Any] = next(c["plan"] for c in FIXTURE["notePlans"] if c["name"] == name)
    return NotePlanV1.model_validate(json.loads(json.dumps(raw)))


def test_the_premise_carries_every_source_block_the_model_saw() -> None:
    plan = _plan("ledger_prior_section_groups_with_audio_and_draft")

    premise = judge_premise(plan)

    for block in plan.blocks:
        if block.role == "draft_ai":
            continue
        assert block.content.strip() in premise
        assert block.label in premise
    assert "[A1] Telephone follow-up: blood pressure 150/95 at home." in premise
    assert "E1-F4 allergy: Allergic to penicillin." in premise


def test_results_and_pre_summary_are_sources() -> None:
    premise = judge_premise(_plan("single_pass_two_encounters"))

    assert "[R1] Troponin 12 ng/L (normal)." in premise
    assert "Known type 2 diabetes on metformin." in premise


def test_the_previous_ai_draft_is_never_a_source() -> None:
    plan = _plan("ledger_prior_section_groups_with_audio_and_draft")
    draft = next(b for b in plan.blocks if b.role == "draft_ai")

    assert draft.label not in judge_premise(plan)


def test_a_plan_with_only_an_ai_draft_has_no_premise() -> None:
    plan = _plan("section_regen_plan_only")
    plan = plan.model_copy(update={"blocks": [b for b in plan.blocks if b.role == "draft_ai"]})

    assert judge_premise(plan) == ""
