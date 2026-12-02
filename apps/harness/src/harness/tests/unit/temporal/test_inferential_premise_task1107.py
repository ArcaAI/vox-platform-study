"""TASK-1107 lane E2 — ``run_inferential_sensors`` judges the note against what it was written FROM.

Finding 1: a NotePlan run's note was composed from results, uploaded-audio transcripts, the fact
ledger, earlier encounters and the clinician's kept sections — so the groundedness premise is the
plan's source blocks, fetched INSIDE the activity by the PHI-free ``note_plan_ref`` (nothing new
crosses Temporal history inline), gated on the judge's egress transport, and the transcript is
the fallback when there is no usable plan.

Finding 2: the statements carry the plan's section KEY, so the decision names the section to
regenerate. Finding 3: the live assurance feed labels each statement by its template section
(configuration, never note text).

The REAL activity body runs in a Temporal ``ActivityEnvironment``; the judge, the safety screen
and the two apps/api clients are monkeypatched.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from temporalio.testing import ActivityEnvironment

from harness.services.api_client import ApiServiceError, NotePlanEnvelope
from harness.services.note_plan.models import NotePlanRef
from harness.temporal import activities
from harness.temporal.models import RunInferentialSensorsInput

_FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[7] / "tests" / "contracts" / "note-plan.fixture.json"
    ).read_text(encoding="utf-8")
)
_TENANT = "0199a000-0000-7000-8000-0000000000e1"
_CONSULTATION = "0199a000-0000-7000-8000-0000000000c1"


def _raw_plan(name: str) -> dict[str, Any]:
    raw = next(c["plan"] for c in _FIXTURE["notePlans"] if c["name"] == name)
    return json.loads(json.dumps(raw))


_SINGLE = _raw_plan("single_pass_two_encounters")
_TEMPLATE = _raw_plan("latency_groups_parallel")
_TRANSCRIPT = "Doctor: What brings you in? Patient: Chest tightness."


def _ref(raw: dict[str, Any]) -> NotePlanRef:
    return NotePlanRef(consultation_id=raw["consultationId"], plan_id=raw["planId"], mode="final")


class _PremiseJudge:
    """Records each premise; says ``unsupported`` for any hypothesis naming a marker."""

    model = "stub-judge"

    def __init__(self, *, unsupported: tuple[str, ...] = ()) -> None:
        self.premises: list[str] = []
        self._unsupported = unsupported

    async def complete(self, messages: list[dict[str, str]], **kwargs: Any) -> str:
        user = messages[-1]["content"]
        premise, hypothesis = user.split("\n\nHYPOTHESIS:\n", 1)
        self.premises.append(premise.removeprefix("PREMISE:\n"))
        bad = any(marker in hypothesis.lower() for marker in self._unsupported)
        return '{"supported": false}' if bad else '{"supported": true}'


class _FakeScreen:
    model = "screen-fake"

    async def screen(self, text: str) -> dict[str, bool]:
        return {}


class _Api:
    def __init__(self, plan: dict[str, Any] | None = None, *, error: Exception | None = None):
        self._plan = plan
        self._error = error
        self.calls: list[tuple[str, str, str]] = []

    async def get_note_plan(self, consultation_id: str, plan_id: str, *, tenant_id: str):
        self.calls.append((consultation_id, plan_id, tenant_id))
        if self._error is not None:
            raise self._error
        assert self._plan is not None
        return NotePlanEnvelope.from_wire(self._plan)


class _Progress:
    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []

    async def report_assurance_event(self, consultation_id: str, **kwargs: Any) -> Any:
        self.events.append({"consultation_id": consultation_id, **kwargs})


@pytest.fixture
def env() -> ActivityEnvironment:
    return ActivityEnvironment()


def _wire(monkeypatch, judge: _PremiseJudge, api: _Api, progress: _Progress | None = None):
    monkeypatch.setattr(activities, "_build_runtime_judge", lambda *a, **k: judge)
    monkeypatch.setattr(activities, "_safety_screen_client", lambda s, t: _FakeScreen())
    monkeypatch.setattr(activities, "_api_client", lambda settings: api)
    if progress is not None:
        monkeypatch.setattr(activities, "_progress_api_client", lambda settings: progress)


def _input(**kw: Any) -> RunInferentialSensorsInput:
    base: dict[str, Any] = {
        "tenant_id": _TENANT,
        "consultation_id": _CONSULTATION,
        "note_text": "## Assessment\nTroponin 12 ng/L is normal.",
        "transcript_text": _TRANSCRIPT,
        "judge_provider": "openai_compat",
        "judge_model": "stub-judge",
        # TASK-1188 J2 — local because the candidate says so (the transport name no longer does).
        "judge_locality": "local",
    }
    base.update(kw)
    return RunInferentialSensorsInput(**base)


@pytest.mark.asyncio
async def test_a_plan_run_judges_against_the_plans_source_blocks(env, monkeypatch) -> None:
    judge = _PremiseJudge()
    api = _Api(_SINGLE)
    _wire(monkeypatch, judge, api)

    result = await env.run(activities.run_inferential_sensors, _input(note_plan_ref=_ref(_SINGLE)))

    assert api.calls == [(_SINGLE["consultationId"], _SINGLE["planId"], _TENANT)]
    assert judge.premises, "the groundedness judge was never called"
    premise = judge.premises[0]
    assert "[R1] Troponin 12 ng/L (normal)." in premise
    assert "Known type 2 diabetes on metformin." in premise
    assert result.guardrail_decisions["groundedness"]["decision"] == "PASS"


@pytest.mark.asyncio
async def test_without_a_plan_the_transcript_is_the_premise(env, monkeypatch) -> None:
    judge = _PremiseJudge()
    api = _Api(_SINGLE)
    _wire(monkeypatch, judge, api)

    await env.run(activities.run_inferential_sensors, _input())

    assert api.calls == []
    assert judge.premises == [_TRANSCRIPT]


@pytest.mark.asyncio
async def test_a_plan_of_another_tenant_is_never_a_premise(env, monkeypatch) -> None:
    judge = _PremiseJudge()
    foreign = {**_SINGLE, "tenantId": "0199a000-0000-7000-8000-0000000000ff"}
    _wire(monkeypatch, judge, _Api(foreign))

    await env.run(activities.run_inferential_sensors, _input(note_plan_ref=_ref(_SINGLE)))

    assert judge.premises == [_TRANSCRIPT]


@pytest.mark.asyncio
async def test_an_unreachable_plan_falls_back_to_the_transcript(env, monkeypatch) -> None:
    judge = _PremiseJudge()
    _wire(monkeypatch, judge, _Api(error=ApiServiceError("gateway down")))

    result = await env.run(activities.run_inferential_sensors, _input(note_plan_ref=_ref(_SINGLE)))

    assert judge.premises == [_TRANSCRIPT]
    assert result.guardrail_decisions["groundedness"]["decision"] == "PASS"


@pytest.mark.asyncio
async def test_an_ungrounded_statement_names_the_template_section_key(env, monkeypatch) -> None:
    judge = _PremiseJudge(unsupported=("chest",))
    _wire(monkeypatch, judge, _Api(_TEMPLATE))
    note = (
        "## Chief Complaint\nChest tightness for two days.\n\n"
        "## Assessment\nTroponin 12 ng/L is normal."
    )

    result = await env.run(
        activities.run_inferential_sensors,
        _input(note_text=note, note_plan_ref=_ref(_TEMPLATE)),
    )

    decision = result.guardrail_decisions["groundedness"]
    assert decision["sections"] == ["chief_complaint"]
    # Finding 6: statements the judge could not decide are reported, never flagged.
    assert decision["undetermined"] == []


@pytest.mark.asyncio
async def test_the_live_feed_labels_statements_by_template_section_only(env, monkeypatch) -> None:
    judge = _PremiseJudge()
    progress = _Progress()
    _wire(monkeypatch, judge, _Api(_TEMPLATE), progress)
    note = (
        "## Chief Complaint\nChest tightness for two days.\n\n"
        "## Assessment\nTroponin 12 ng/L is normal. ECG shows sinus rhythm."
    )

    await env.run(
        activities.run_inferential_sensors,
        _input(note_text=note, note_plan_ref=_ref(_TEMPLATE), live_assurance=True),
    )

    labels = sorted(event["label"] for event in progress.events)
    assert labels == [
        "Assessment · statement 1",
        "Assessment · statement 2",
        "Chief Complaint · statement 1",
    ]
    # A label is configuration (the template heading) plus an ordinal — never note text.
    assert not any("tightness" in label.lower() or "troponin" in label.lower() for label in labels)
