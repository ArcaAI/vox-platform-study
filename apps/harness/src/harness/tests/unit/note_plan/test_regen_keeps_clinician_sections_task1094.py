"""A regenerate builds on the clinician's edits (TASK-1094 round 3, lane R3-B).

Local e2e r2: the clinician edited Presenting Complaints ("CLINICIAN EDIT: denies pain radiating
…"), saved the draft, pressed Regenerate — and v3 dropped the edit; the only trace was a regression
gap that the section "no longer states … sweating". The gateway now hands a full regenerate a
``final`` plan that PRESERVES every clinician-edited section (owner: kept word for word, citations
included, unless the request explicitly targets that section). Here: such a plan parses, the stored
note carries the clinician's text verbatim even when the model answers with its own version of the
section, and the regenerate guard never reports a preserved section as lost.

Also: a regenerate-loss gap starts with "Removed" — ALaaS files details starting "Removed" under
"removed" (not "may be missing").

Hermetic: the plan is the pinned contract fixture, every text call is a scripted mock.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
from pydantic import ValidationError

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.regen_guard import (
    is_regression_gap,
    regression_gaps,
    restore_lost_statements,
)
from harness.tests.unit.note_plan.test_coverage_task1045 import FIXTURE, SINGLE, _plan
from harness.tests.unit.note_plan.test_regen_guard_r12_task1079 import _sugars_plan
from harness.tests.unit.note_plan.test_regen_guard_task1079 import V1

KEEP = "final_regenerate_keeps_clinician_sections"
KEYS = ("subjective", "objective", "assessment", "plan")

#: The clinician's saved edit (v2) of Subjective — the section the regenerate must keep.
EDITED = "Chest tightness for two days [S2 E1]. CLINICIAN EDIT: denies pain radiating to the arm."
#: The previous version (v2): Subjective edited by the clinician, the rest the AI's.
V2 = {
    "subjective": EDITED,
    "objective": "Troponin 12 ng/L, normal [R1]. ECG normal [S4 E2].",
    "assessment": "Chest tightness, cardiac causes excluded; ECG and troponin normal [S4 E2].",
    "plan": "Increase metformin to 1000 mg twice daily and review in four weeks [S5 E2].",
}


@pytest.fixture(autouse=True)
def _platform_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    # The regression guard's kill switch is read off the control plane; unset keeps it ON.
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _raw(name: str) -> dict[str, Any]:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == name)
    return json.loads(json.dumps(raw))


# --- the contract --------------------------------------------------------------------------------


def test_a_final_plan_may_preserve_the_clinician_edited_sections() -> None:
    plan = _plan(KEEP)
    assert plan.mode == "final"
    assert plan.preserve is not None
    assert plan.preserve.section_keys == ["subjective"]
    assert [c.section_keys for c in plan.calls] == [["objective", "assessment", "plan"]]


def test_a_final_plan_must_still_write_or_preserve_every_heading() -> None:
    raw = _raw(KEEP)
    raw["preserve"]["sectionKeys"] = []
    with pytest.raises(ValidationError, match="every heading"):
        NotePlanV1.model_validate(raw)


def test_a_final_plan_never_both_preserves_and_writes_a_heading() -> None:
    raw = _raw(KEEP)
    raw["preserve"]["sectionKeys"] = ["subjective", "plan"]
    with pytest.raises(ValidationError, match="both preserves and regenerates"):
        NotePlanV1.model_validate(raw)


# --- the stored note -----------------------------------------------------------------------------


async def test_the_regenerate_keeps_the_clinician_section_word_for_word() -> None:
    plan = _plan(KEEP)
    requests: list[NoteCallRequest] = []

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        requests.append(request)
        # The model answers with its OWN version of the clinician's section too.
        note = "\n\n".join(
            [
                "## Subjective\nChest tightness for two days with sweating [S2].",
                f"## Objective\n{V2['objective']}",
                f"## Assessment\n{V2['assessment']}",
                f"## Plan\n{V2['plan']}",
            ]
        )
        return NoteCallResult(content=json.dumps({"case_note": note}), stats={})

    execution = await execute_plan(
        plan,
        system=None,
        user_prefix="P",
        generate=generate,
        preserved_sections={"subjective": EDITED},
        previous_sections=V2,
    )

    assert [r.section_keys for r in requests] == [("objective", "assessment", "plan")]
    note = execution.document["case_note"]
    assert f"## Subjective\n{EDITED}" in note
    assert "with sweating" not in note
    assert execution.regenerated_keys == ("objective", "assessment", "plan")
    assert not [g for g in execution.coverage.gaps if g.section_key == "subjective"]


# --- the regenerate guard ------------------------------------------------------------------------


def test_a_preserved_section_is_never_reported_lost() -> None:
    # Even when a caller names it: a preserved section is the clinician's text, not this run's.
    current = {
        **V2,
        "subjective": "Not discussed",
        "assessment": "Cardiac causes excluded; ECG and troponin normal [S4 E2].",
    }
    # Control: on a plan that WROTE Subjective, its emptying is a loss.
    assert "subjective" in [
        g.section_key for g in regression_gaps(_plan(SINGLE), V2, current, KEYS)
    ]
    assert "subjective" not in [
        g.section_key for g in regression_gaps(_plan(KEEP), V2, current, KEYS)
    ]


def _keeping(plan: NotePlanV1, key: str) -> NotePlanV1:
    """``plan`` as a full regenerate that preserves the clinician's ``key``."""
    raw = plan.model_dump(by_alias=True)
    raw["calls"] = [{**raw["calls"][0], "sectionKeys": [k for k in KEYS if k != key]}]
    raw["preserve"] = {"contextItemId": "draft-1", "versionNumber": 2, "sectionKeys": [key]}
    return NotePlanV1.model_validate(raw)


def test_a_preserved_section_is_never_written_back_by_the_guard() -> None:
    plan = _sugars_plan()
    previous = {**V1, "assessment": V1["assessment"] + " Sugars are high [S6 E2]."}
    # Control: on a plan that WROTE the Assessment, the lost statement is written back.
    assert "assessment" in restore_lost_statements(plan, previous, V1, KEYS)
    assert restore_lost_statements(_keeping(plan, "assessment"), previous, V1, KEYS) == {}


def test_a_regenerate_loss_starts_with_removed() -> None:
    # The ECG is gone from the WHOLE note (a loss, not a move to another section).
    current = {
        **V2,
        "objective": "Troponin 12 ng/L, normal [R1].",
        "assessment": "Chest tightness, cardiac causes excluded; troponin normal [S4 E2].",
    }
    [gap] = [
        g for g in regression_gaps(_plan(SINGLE), V2, current, KEYS) if g.section_key == "objective"
    ]
    assert gap.detail.startswith("Removed from Objective:")
    assert "ECG" in gap.detail
    assert is_regression_gap(gap)


def test_an_emptied_section_starts_with_removed() -> None:
    previous = {**V2, "assessment": V2["assessment"].replace(".", "; known diabetes.")}
    current = {**V2, "assessment": "Not discussed"}
    [gap] = [
        g
        for g in regression_gaps(_plan(SINGLE), previous, current, KEYS)
        if g.section_key == "assessment"
    ]
    assert gap.detail.startswith("Removed from Assessment:")
    assert is_regression_gap(gap)
