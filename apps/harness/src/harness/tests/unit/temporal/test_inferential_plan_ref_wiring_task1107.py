"""TASK-1107 lane E2 — both inferential call sites hand the activity the run's NotePlan POINTER.

The activity fetches the plan itself and judges groundedness against its source blocks; the
workflow passes only the PHI-free ``NotePlanRef`` it was started with, as data (no new command,
no patch marker). A run without a plan passes ``None`` and keeps the transcript premise.

Hermetic: the REAL ``HarnessDocWorkflow`` runs in Temporal's time-skipping environment against
name-matched stub activities.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from temporalio import activity
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker

from harness.services.note_plan.models import NotePlanRef
from harness.services.text_client import TextGenerationResult
from harness.temporal.models import (
    ApprovalSignal,
    ExecuteNotePlanInput,
    ExecuteNotePlanResult,
    HarnessDocWorkflowInput,
    HarnessGateConfig,
)
from harness.temporal.workflows import HarnessDocWorkflow
from harness.tests.unit.temporal._harness_stubs import (
    _OK_NOTE,
    StubConfig,
    StubRecorder,
    make_stub_activities,
)

_REF = NotePlanRef(
    consultation_id="c-1", plan_id="0199a000-0000-7000-8000-000000000001", mode="final"
)


@activity.defn(name="execute_note_plan")
async def _execute_note_plan(payload: ExecuteNotePlanInput) -> ExecuteNotePlanResult:
    return ExecuteNotePlanResult(
        generation=TextGenerationResult(content=_OK_NOTE, model="m", provider="lmstudio"),
        coverage={"schema": "hope.coverage.v1", "status": "complete"},
    )


def _input(**kw: Any) -> HarnessDocWorkflowInput:
    base: dict[str, Any] = {
        "consultation_id": "c-1",
        "tenant_id": "t-1",
        "user_id": "u-1",
        "job_id": "job-1",
        "context_item_id": "ctx-t1",
        "transcript_text": "Patient has hypertension.",
    }
    base.update(kw)
    return HarnessDocWorkflowInput(**base)


async def _run(inp: HarnessDocWorkflowInput) -> StubRecorder:
    recorder = StubRecorder()
    async with await WorkflowEnvironment.start_time_skipping(
        data_converter=pydantic_data_converter
    ) as env:
        tq = f"harness-test-{uuid.uuid4()}"
        async with Worker(
            env.client,
            task_queue=tq,
            workflows=[HarnessDocWorkflow],
            activities=[
                *make_stub_activities(StubConfig(verdicts=["PASS"]), recorder),
                _execute_note_plan,
            ],
        ):
            handle = await env.client.start_workflow(
                HarnessDocWorkflow.run, inp, id=f"harness-doc-{uuid.uuid4()}", task_queue=tq
            )
            await handle.signal(
                HarnessDocWorkflow.approval,
                ApprovalSignal(
                    decision="SIGNED",
                    clinician_id="doc-1",
                    context_item_version_id="v-1",
                    attestation_hash="h-1",
                ),
            )
            await handle.result()
    return recorder


@pytest.mark.asyncio
async def test_the_in_loop_inferential_pass_carries_the_plan_pointer() -> None:
    recorder = await _run(_input(note_plan_ref=_REF))

    assert recorder.inferential_inputs, "the inferential pass never ran"
    assert all(i.note_plan_ref == _REF for i in recorder.inferential_inputs)


@pytest.mark.asyncio
async def test_the_optimistic_assurance_pass_carries_the_plan_pointer() -> None:
    gate = HarnessGateConfig(optimistic_delivery_enabled=True, max_regen=2)

    recorder = await _run(_input(note_plan_ref=_REF, gate=gate))

    assert recorder.inferential_inputs, "the assurance pass never ran"
    assert all(i.note_plan_ref == _REF for i in recorder.inferential_inputs)


@pytest.mark.asyncio
async def test_a_run_without_a_plan_passes_none() -> None:
    recorder = await _run(_input())

    assert recorder.inferential_inputs
    assert all(i.note_plan_ref is None for i in recorder.inferential_inputs)
