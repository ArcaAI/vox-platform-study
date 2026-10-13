"""A new run schedules ``interpreter.load_live_outputs`` with the widened start-to-close.

The gateway's note-plan wait is a setting of up to 60 s and the harness read timeout sits above it,
so the activity's start-to-close must sit above the read. The widened value is gated by a patch
marker: an execution recorded before it keeps its 30 s schedule on replay.
"""

from __future__ import annotations

import uuid

import pytest
from temporalio import activity
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker

from harness.services.api_client import LIVE_HANDOFF_READ_TIMEOUT_S
from harness.temporal.interpreter import workflow as interpreter_workflow
from harness.temporal.interpreter.models import (
    InterpreterInput,
    LiveOutputsRequest,
    LiveOutputsResult,
    RunSubject,
)
from harness.temporal.interpreter.workflow import WorkflowInterpreter
from harness.tests.unit.temporal.interpreter import test_task932_live_handoff as base
from harness.tests.unit.temporal.interpreter.test_core_interpreter import _TENANT, _store

pytestmark = pytest.mark.usefixtures("interpreter_scaffolding")

_TIMEOUTS: list[float] = []


@activity.defn(name="interpreter.load_live_outputs")
async def _timed_load_live_outputs(request: LiveOutputsRequest) -> LiveOutputsResult:
    timeout = activity.info().start_to_close_timeout
    _TIMEOUTS.append(timeout.total_seconds() if timeout else 0.0)
    return LiveOutputsResult(ended=True, outputs={"n_summary": {"text": "note"}})


_ACTIVITIES = [
    *[a for a in base._ACTIVITIES if a is not base.stub_load_live_outputs],
    _timed_load_live_outputs,
]


@pytest.mark.asyncio
async def test_a_new_run_schedules_the_handoff_read_with_the_widened_timeout() -> None:
    _TIMEOUTS.clear()
    ref = await _store(base._consultation_graph())
    run_id = str(uuid.uuid4())
    async with await WorkflowEnvironment.start_time_skipping(
        data_converter=pydantic_data_converter
    ) as env:
        tq = f"handoff-timeout-{uuid.uuid4()}"
        async with Worker(
            env.client, task_queue=tq, workflows=base._WORKFLOWS, activities=_ACTIVITIES
        ):
            await env.client.execute_workflow(
                WorkflowInterpreter.run,
                InterpreterInput(
                    session_id="s-1",
                    workflow_version_id="v-1",
                    config_ref=ref,
                    tenant_id=_TENANT,
                    run_id=run_id,
                    payload={"consultationId": base._CONSULTATION},
                    subject=RunSubject(consultationId=base._CONSULTATION),
                ),
                id=f"wf-handoff-timeout-{run_id}",
                task_queue=tq,
            )

    assert _TIMEOUTS, "the handoff was never read"
    assert _TIMEOUTS[0] == interpreter_workflow._LIVE_OUTPUTS_TIMEOUT.total_seconds()
    assert _TIMEOUTS[0] > LIVE_HANDOFF_READ_TIMEOUT_S
    # The pre-marker schedule an in-flight execution replays with is unchanged.
    assert interpreter_workflow._LIVE_OUTPUTS_TIMEOUT_LEGACY.total_seconds() == 30.0
