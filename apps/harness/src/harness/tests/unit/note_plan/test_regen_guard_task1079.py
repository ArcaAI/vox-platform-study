"""A regenerated note never silently loses what the previous version stated (TASK-1079 N2-C).

e2e r8: regenerating the final note at the regenerate temperature floor on the small local model
varied the CONTENT, not just the wording — v2 wrote "Not discussed" for Treatment History and
Diagnosis, another v2 dropped the plan line "come back with the ECG/troponin results", another
dropped the ECG result from Investigations. A superseding run now compares each section it wrote
with the previous version's (``previousSections`` on the plan envelope): a section emptied, or
one that no longer states a term the previous version stated FROM THE SOURCES, is a coverage gap.
The one repair call is asked to restore it; what the repair still leaves out stays a gap, so the
note goes to review instead of losing content silently.

Hermetic: the plan is the pinned contract fixture, every text call is a scripted mock.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.api_client import NotePlanEnvelope
from harness.services.note_plan import regen_sampling
from harness.services.note_plan.coverage import strip_repair_directives
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.regen_guard import is_regression_gap, regression_gaps
from harness.tests.unit.note_plan.test_coverage_task1045 import FIXTURE, SINGLE, _answer, _plan

KEYS = ("subjective", "objective", "assessment", "plan")

#: v1 — the good previous version (every statement grounded in the fixture's sources).
V1 = {
    "subjective": "Chest tightness for two days [S2 E1].",
    "objective": "Troponin 12 ng/L, normal [R1]. ECG normal [S4 E2].",
    "assessment": "Chest tightness, cardiac causes excluded; ECG and troponin normal [S4 E2].",
    "plan": "Increase metformin to 1000 mg twice daily and review in four weeks [S5 E2].",
}

#: v2 — the degraded regenerate: Assessment emptied, Objective lost the ECG, a greeting added.
V2 = {
    "subjective": "Good morning. Chest tightness for two days [S2].",
    "objective": "Troponin 12 ng/L, normal [R1].",
    "assessment": "Not discussed",
    "plan": "Increase metformin to 1000 mg twice daily and review in four weeks [S5].",
}


#: v1 with a term only its Assessment states ("diabetes", in the pre-summary): when v2 empties the
#: Assessment, that term is gone from the WHOLE note, so the emptying is a loss, not a move.
V1_DIABETES = {**V1, "assessment": V1["assessment"].replace(".", "; known diabetes.")}


@pytest.fixture(autouse=True)
def _platform_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    # The regression guard's kill switch is read off the control plane; unset keeps it ON.
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _keys(gaps: list[Any]) -> list[str | None]:
    return [gap.section_key for gap in gaps]


# --- detection ----------------------------------------------------------------------------------


def test_a_section_the_regenerate_wrote_as_not_discussed_is_a_regression() -> None:
    gaps = regression_gaps(_plan(SINGLE), V1_DIABETES, V2, KEYS)

    assert "assessment" in _keys(gaps)
    [emptied] = [g for g in gaps if g.section_key == "assessment"]
    assert emptied.kind == "ungrounded"
    assert "Assessment" in emptied.detail
    assert "previous version of this note" in emptied.detail
    assert is_regression_gap(emptied)


def test_a_grounded_term_the_section_no_longer_states_is_a_regression() -> None:
    gaps = regression_gaps(_plan(SINGLE), V1, V2, KEYS)

    [dropped] = [g for g in gaps if g.section_key == "objective"]
    assert "ECG" in dropped.detail


def test_dropping_a_return_with_results_plan_line_is_a_regression() -> None:
    # TASK-1079 review H1: ECG and troponin are stated nowhere else in this note, so the dropped
    # plan line is a loss (were they still stated elsewhere, it would be a move — see the review
    # tests).
    rest = {
        "subjective": "Chest tightness for two days [S2 E1].",
        "objective": "Examination unremarkable.",
        "assessment": "Chest tightness [S2 E1].",
    }
    previous = {
        **rest,
        "plan": (
            "Increase metformin to 1000 mg twice daily [S5 E2]. "
            "Come back with the ECG and troponin results [S3 E1]."
        ),
    }
    current = {**rest, "plan": "Increase metformin to 1000 mg twice daily [S5]."}

    gaps = regression_gaps(_plan(SINGLE), previous, current, KEYS)

    assert _keys(gaps) == ["plan"]
    assert "troponin" in gaps[0].detail.lower()


def test_rewording_that_keeps_every_grounded_term_is_not_a_regression() -> None:
    current = {
        **V1,
        "assessment": "ECG and troponin normal; cardiac causes of the chest tightness excluded [S4].",
    }

    assert regression_gaps(_plan(SINGLE), V1, current, KEYS) == []


def test_dropping_what_no_source_states_is_not_a_regression() -> None:
    # v1 carried a greeting and an invented drug; the sources state neither, so a regenerate that
    # drops them is a correction, never a loss.
    previous = {
        **V1,
        "subjective": "Good morning. Chest tightness for two days [S2]. Takes rosuvastatin daily.",
    }

    assert regression_gaps(_plan(SINGLE), previous, V1, KEYS) == []


def test_a_term_only_the_previous_draft_block_states_is_not_grounded() -> None:
    plan = _plan(SINGLE)
    raw = plan.model_dump(by_alias=True)
    raw["blocks"] = [
        *raw["blocks"],
        {
            "key": "draft_ai",
            "role": "draft_ai",
            "label": "Previous AI draft",
            "content": "Subjective: Takes rosuvastatin daily.",
            "tokens": 8,
        },
    ]
    with_draft = plan.model_validate(raw)
    previous = {**V1, "subjective": "Chest tightness for two days [S2]. Takes rosuvastatin daily."}

    assert regression_gaps(with_draft, previous, V1, KEYS) == []


def test_only_the_sections_this_run_wrote_are_checked() -> None:
    assert regression_gaps(_plan(SINGLE), V1, V2, ("plan",)) == []


def test_no_previous_version_means_nothing_to_compare() -> None:
    assert regression_gaps(_plan(SINGLE), {}, V2, KEYS) == []


# --- the executor: detect, repair once, flag what stays lost ------------------------------------


class _Scripted:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.requests: list[NoteCallRequest] = []

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.requests.append(request)
        return NoteCallResult(content=self.answers.pop(0))


async def test_a_superseding_run_repairs_the_regressed_sections_from_the_sources() -> None:
    repaired = {
        "objective": "Troponin 12 ng/L, normal [R1]. ECG normal [S4 E2].",
        "assessment": (
            "Chest tightness, cardiac causes excluded; ECG and troponin normal; "
            "known diabetes [S4 E2]."
        ),
    }
    generate = _Scripted(_answer(V2, {}), _answer(repaired, {}))

    execution = await execute_plan(
        _plan(SINGLE),
        system=None,
        user_prefix="P",
        generate=generate,
        previous_sections=V1_DIABETES,
    )

    assert len(generate.requests) == 2
    repair = generate.requests[1]
    assert repair.kind == "repair"
    # TASK-1079 review M2: the pre-repair check reads the note as it will be stored, and the
    # post-pass already writes today's spoken ECG result back — only the emptied Assessment is
    # asked for.
    assert repair.section_keys == ("assessment",)
    assert "previous version of this note" in repair.user
    note = execution.document["case_note"]
    assert "ECG" in note
    assert "cardiac causes excluded" in note
    assert not [g for g in execution.coverage.gaps if is_regression_gap(g)]
    # The repair's own instruction wording never reaches the stored note.
    assert "previous version of this note" not in note


async def test_what_the_repair_still_leaves_out_is_flagged_for_review() -> None:
    generate = _Scripted(_answer(V2, {}), _answer({"assessment": "Not discussed"}, {}))

    execution = await execute_plan(
        _plan(SINGLE),
        system=None,
        user_prefix="P",
        generate=generate,
        previous_sections=V1_DIABETES,
    )

    flagged = [g for g in execution.coverage.gaps if is_regression_gap(g)]
    assert "assessment" in _keys(flagged)
    assert execution.coverage.status == "gaps"


async def test_a_first_run_without_a_previous_version_is_unchanged() -> None:
    generate = _Scripted(_answer(V1, {}))

    execution = await execute_plan(_plan(SINGLE), system=None, user_prefix="P", generate=generate)

    assert len(generate.requests) == 1
    assert not [g for g in execution.coverage.gaps if is_regression_gap(g)]


# --- the envelope carries the previous version --------------------------------------------------


def test_the_envelope_reads_previous_sections_off_the_wire() -> None:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == SINGLE)

    envelope = NotePlanEnvelope.from_wire(
        {
            "plan": raw,
            "preservedSections": [],
            "previousSections": [{"key": "plan", "content": "Review in four weeks [S5]."}],
        }
    )

    assert envelope.previous_sections == {"plan": "Review in four weeks [S5]."}


def test_an_envelope_without_previous_sections_has_none() -> None:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == SINGLE)

    envelope = NotePlanEnvelope.from_wire({"plan": raw, "preservedSections": []})

    assert envelope.previous_sections == {}


# --- TASK-1079 N2-B: the directive's content rule copied into a section is taken out ------------


def test_a_copied_content_rule_never_reaches_the_stored_note() -> None:
    copied = (
        "Review in four weeks [S5].\n"
        "Section text is clinical note text only: no greeting or small talk, no LaTeX.\n"
        'Keep every investigation result, and write "Not discussed" only under a heading nothing '
        "in the input speaks to."
    )

    text, removed = strip_repair_directives(copied)

    assert removed
    assert text == "Review in four weeks [S5]."


def test_the_tightened_not_discussed_clause_copied_into_a_section_is_taken_out() -> None:
    # TASK-1079 decision 4 — the rule now reads "only when no source states a fact for this heading".
    copied = (
        "Review in four weeks [S5].\n"
        'Keep every investigation result, and write "Not discussed" only when no source states a '
        "fact for this heading."
    )

    text, removed = strip_repair_directives(copied)

    assert removed
    assert text == "Review in four weeks [S5]."
