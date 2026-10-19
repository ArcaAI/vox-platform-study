"""TASK-1079 P1 (owner-approved) — the empty-section marker is one contract (Python half).

Platform rule 4 used to say "leave it out", the finalizer prompt "exactly the line `Not discussed`",
and the note-plan section schema REQUIRED every key: three answers, and the marker was the only one
the schema allowed. All of them now name the marker pinned in
``tests/contracts/compose-messages.fixture.json#platformRules.emptySectionMarker`` — the TypeScript
half is ``tests/contracts/empty-section-marker.contract.test.ts``. The schema states it on every
section property, and every harness spelling of the marker is the same constant.
"""

from __future__ import annotations

import json
from pathlib import Path

from harness.services.note_plan import merge, postpass
from harness.services.note_plan.executor import section_response_format
from harness.temporal.interpreter import compose_messages
from harness.temporal.interpreter.nodes import core

_FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7]
        / "tests"
        / "contracts"
        / "compose-messages.fixture.json"
    ).read_text(encoding="utf-8")
)
MARKER = _FIXTURE["platformRules"]["emptySectionMarker"]


def test_the_fixture_pins_the_marker_and_the_python_constant_mirrors_it() -> None:
    assert MARKER == "Not discussed"
    assert compose_messages.EMPTY_SECTION_MARKER == MARKER


def test_platform_rule_4_names_the_marker() -> None:
    rule_4 = next(
        line for line in compose_messages.platform_rules().splitlines() if line.startswith("4. ")
    )
    assert f"write only `{MARKER}` under it" in rule_4
    assert "leave it out rather than" not in rule_4
    assert compose_messages.PLATFORM_RULES_VERSION == _FIXTURE["platformRules"]["version"] == "2"


def test_every_section_property_of_the_schema_states_the_marker() -> None:
    schema = section_response_format(["assessment", "plan"])["json_schema"]["schema"]
    for key in ("assessment", "plan"):
        prop = schema["properties"][key]
        assert prop["type"] == "string"
        assert f"exactly {MARKER}" in prop["description"]
        assert "no source states a fact for this heading" in prop["description"]
    assert schema["required"] == ["assessment", "plan"]


def test_every_harness_spelling_of_the_marker_is_the_contract() -> None:
    assert merge.NOT_DISCUSSED_MARKER == MARKER
    assert postpass._NOT_DISCUSSED == MARKER
    assert core._NOT_DISCUSSED_MARKER == MARKER
