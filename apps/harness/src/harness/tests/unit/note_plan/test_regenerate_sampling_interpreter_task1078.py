"""TASK-1078 (owner-approved) — a GOVERNED regenerate must be able to produce a different note.

The harness-doc lane carries ``superseding`` (``test_regenerate_sampling_task1078``). A governed
consultation regenerates through ``ConsultationWorkflowDispatchService.supersedeGoverningRun``,
which starts a fresh INTERPRETER run with no such flag, so its ``core.agent`` finalizer sent the
agent's assembled temperature (0) and a deterministic local model wrote the same note again. The
gateway now sends ``superseding: true`` on that start; the walk stamps it on each node's activity
input (data only, no new command); the note-plan finalizer raises its plan calls' temperature to
the platform floor ``notePlan.regenerate.temperatureFloor``. A first run is unchanged.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.models import NotePlanV1
from harness.temporal.interpreter import workflow as wf
from harness.temporal.interpreter.models import InterpreterInput
from harness.tests.unit.api.test_task1038_interpreter_start import _start
from harness.tests.unit.note_plan.test_executor_task1045 import (
    _GOV_CONSULTATION,
    _GOV_TENANT,
    GROUPS,
    _answer,
    _CapTraj,
    _env,
    _raw,
    _Text,
    activities,
)
from harness.tests.unit.note_plan.test_finalizer_plan_from_handoff_task1045 import _GovApi, _input
from harness.tests.unit.temporal.interpreter.test_task1050_guardrail_hold_workflow import (
    _OK,
    FakeWorkflow,
    _inp,
    _node,
)


def _floor(monkeypatch, value: Any) -> None:  # type: ignore[no-untyped-def]
    async def _setting(key: str) -> Any:
        assert key == regen_sampling.REGENERATE_TEMPERATURE_FLOOR_KEY
        return value

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


# --- the start --------------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_start_carries_superseding_onto_the_workflow_input() -> None:
    wf_input, _, _ = await _start(superseding=True)
    assert wf_input.superseding is True


@pytest.mark.asyncio
async def test_a_start_without_it_is_a_first_run() -> None:
    wf_input, _, _ = await _start()
    assert wf_input.superseding is False


def test_an_input_recorded_before_the_field_reads_false() -> None:
    assert _inp().superseding is False


# --- the walk ---------------------------------------------------------------------------------


@pytest.fixture
def interpreter_for(monkeypatch: pytest.MonkeyPatch):
    def _make(fake: FakeWorkflow) -> wf.WorkflowInterpreter:
        monkeypatch.setattr(wf, "workflow", fake)
        interpreter = wf.WorkflowInterpreter()
        interpreter._run_id = "run-1"
        interpreter._v2 = True
        interpreter._seq = 32
        return interpreter

    return _make


@pytest.mark.asyncio
async def test_a_superseding_run_stamps_its_node_calls(interpreter_for) -> None:
    fake = FakeWorkflow(results=[_OK])
    superseding = InterpreterInput.model_validate({**_inp().model_dump(), "superseding": True})
    await interpreter_for(fake)._dispatch_node_inner(_node(), superseding, 0)
    (call,) = fake.node_inputs
    assert call.superseding is True


@pytest.mark.asyncio
async def test_a_first_run_leaves_the_field_unset(interpreter_for) -> None:
    fake = FakeWorkflow(results=[_OK])
    await interpreter_for(fake)._dispatch_node_inner(_node(), _inp(), 0)
    (call,) = fake.node_inputs
    assert call.superseding is None
    # Unset ⇒ excluded from the dumped payload: a first run's activity input is byte-identical.
    assert "superseding" not in call.model_dump(exclude_none=True)


# --- the finalizer ----------------------------------------------------------------------------


async def _finalizer_temperatures(monkeypatch, *, superseding: bool) -> list[Any]:  # type: ignore[no-untyped-def]
    from harness.temporal.interpreter.nodes import core

    raw = _raw(GROUPS)
    raw["tenantId"] = _GOV_TENANT
    raw["consultationId"] = _GOV_CONSULTATION
    plan = NotePlanV1.model_validate(raw)
    text = _Text(
        script={
            plan.calls[0].directive: [_answer(["subjective", "objective"])],
            plan.calls[1].directive: [_answer(["assessment", "plan"])],
        }
    )

    async def _persist_draft(_payload: Any) -> Any:
        from harness.services.api_client import DraftResponse

        return DraftResponse(context_item_id="ctx-1", version_number=1)

    monkeypatch.setattr(core, "_api_client", lambda _s: _GovApi(raw))
    monkeypatch.setattr(core, "_text_client", lambda _s: text)
    monkeypatch.setattr(activities, "_trajectory_api_client", lambda _s: _CapTraj())
    monkeypatch.setattr(activities, "persist_draft", _persist_draft)

    ref = {"consultationId": _GOV_CONSULTATION, "mode": "final", "planId": raw["planId"]}
    seeded = {"text": "", "note_plan_ref": ref}
    payload = _input(bound={"in": ""}, nodes={"n_summary_new": seeded, "n_summary_revisit": seeded})
    if superseding:
        payload = payload.model_copy(update={"superseding": True})
    result = await _env().run(core.interpreter_core_agent, payload)
    assert result.status == "SUCCEEDED", result.reason
    return [call["temperature"] for call in text.calls]


@pytest.mark.asyncio
async def test_the_governed_finalizer_of_a_superseding_run_samples_at_the_floor(
    monkeypatch,
) -> None:
    _floor(monkeypatch, None)
    assert await _finalizer_temperatures(monkeypatch, superseding=True) == [0.15, 0.15]


@pytest.mark.asyncio
async def test_the_governed_finalizer_of_a_first_run_keeps_the_agent_temperature(
    monkeypatch,
) -> None:
    _floor(monkeypatch, 0.5)
    assert await _finalizer_temperatures(monkeypatch, superseding=False) == [0, 0]
