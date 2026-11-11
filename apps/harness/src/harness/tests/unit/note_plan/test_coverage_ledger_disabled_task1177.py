"""TASK-1177 AC-7 — the fact ledger is OFF for the consultation.

The gateway's plan carries ``coverage.ledger == "disabled"`` (and no critical facts). The note is
then ``unchecked`` with ONE gap of kind ``ledger_disabled`` — information that the check was
switched off, not ``ledger_unavailable`` (which reads as a failure). A plan without the field is
today's plan, byte for byte. Hermetic: plans come from the pinned contract fixture.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.services.note_plan.coverage import check_coverage, gap_section_keys
from harness.services.note_plan.models import NotePlanV1

FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)

SECTIONS = {
    "subjective": "Chest tightness for two days.",
    "objective": "BP 152/94 mmHg.",
    "assessment": "Hypertension.",
    "plan": "Increase metformin to 1000 mg twice daily.",
}


def _plan(**coverage: Any) -> NotePlanV1:
    raw = next(
        case["plan"]
        for case in FIXTURE["notePlans"]
        if case["name"] == "single_pass_two_encounters"
    )
    raw = json.loads(json.dumps(raw))
    raw["coverage"].pop("criticalFacts", None)
    raw["coverage"].update(coverage)
    return NotePlanV1.model_validate(raw)


def test_ledger_off_is_unchecked_with_one_ledger_disabled_gap() -> None:
    plan = _plan(ledger="disabled")

    result = check_coverage(plan, SECTIONS, {})

    assert result.status == "unchecked"
    assert [g.kind for g in result.gaps][:1] == ["ledger_disabled"]
    assert "ledger_unavailable" not in [g.kind for g in result.gaps]
    assert gap_section_keys(plan, result) == []


def test_the_field_round_trips_on_the_wire() -> None:
    assert _plan(ledger="disabled").to_wire()["coverage"]["ledger"] == "disabled"


def test_no_field_is_todays_ledger_unavailable() -> None:
    result = check_coverage(_plan(), SECTIONS, {})

    assert result.status == "unchecked"
    assert [g.kind for g in result.gaps][:1] == ["ledger_unavailable"]
    assert "ledger" not in _plan().to_wire()["coverage"]
