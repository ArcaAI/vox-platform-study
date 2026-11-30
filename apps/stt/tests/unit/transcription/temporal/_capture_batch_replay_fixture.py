"""Capture the replay fixture for `BatchTranscriptionWorkflow` (TASK-1184 W5).

Run from ``apps/stt`` ONLY when the workflow's command sequence changes, behind a
``workflow.patched`` gate. Keep the old fixture and add the new one beside it, so the
replay test proves BOTH eras replay::

    conda run -n arcaenv python -m tests.unit.transcription.temporal._capture_batch_replay_fixture

From a WORKTREE, prefix ``PYTHONPATH=$PWD/src``: without it the editable install
imports the PRIMARY checkout's workflow and records the wrong definition.

``--failed`` captures the FAILURE path instead (the activity raises a non-retryable
error), into ``batch_transcription_v2_failed_history.json`` by default: the run with
the terminal failure report (``workflow.patched``). ``..._v1_failed_history.json`` was
captured the same way on 2026-11-25 from the definition BEFORE that report.

Provenance: the time-skipping test server, stub activities (no I/O), synthetic ids.
The history holds identifiers only (claim-check), so the fixture carries no PHI.
"""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

from temporalio import activity
from temporalio.client import WorkflowFailureError
from temporalio.exceptions import ApplicationError
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker

from stt.transcription.temporal.models import (
    ACTIVITY_NAME,
    REPORT_FAILURE_ACTIVITY_NAME,
    TIMEOUTS_ACTIVITY_NAME,
    BatchActivityTimeouts,
    BatchTranscriptionInput,
    ReportBatchJobFailedInput,
    TranscribeAudioInput,
    TranscribeAudioResult,
    task_queue_for_pool,
)
from stt.transcription.temporal.sandbox import batch_workflow_runner
from stt.transcription.temporal.workflows import BatchTranscriptionWorkflow

OUT = Path(__file__).parent / "fixtures" / "batch_transcription_v1_history.json"
OUT_FAILED = Path(__file__).parent / "fixtures" / "batch_transcription_v2_failed_history.json"


@activity.defn(name=TIMEOUTS_ACTIVITY_NAME)
async def _timeouts() -> BatchActivityTimeouts:
    return BatchActivityTimeouts(start_to_close_seconds=600)


@activity.defn(name=ACTIVITY_NAME)
async def _transcribe(inp: TranscribeAudioInput) -> TranscribeAudioResult:
    return TranscribeAudioResult(job_id=inp.job_id, outcome="completed")


@activity.defn(name=ACTIVITY_NAME)
async def _transcribe_fails(inp: TranscribeAudioInput) -> TranscribeAudioResult:
    raise ApplicationError("ValidationError", type="ValidationError", non_retryable=True)


@activity.defn(name=REPORT_FAILURE_ACTIVITY_NAME)
async def _report(inp: ReportBatchJobFailedInput) -> bool:
    return True


def _scrub_stack_traces(raw: str) -> str:
    """Failure events carry the capturing host's stack trace (local paths). Replay never reads it."""
    doc = json.loads(raw)

    def walk(node: object) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "stackTrace" and isinstance(value, str):
                    node[key] = ""
                else:
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(doc)
    return json.dumps(doc, indent=2)


async def capture(out: Path = OUT, *, failed: bool = False) -> Path:
    inp = BatchTranscriptionInput(
        job_id="00000000-0000-7000-8000-000000001184",
        tenant_id="00000000-0000-7000-8000-00000000000a",
        pool="default",
        request_id="replay-fixture",
    )
    queue = task_queue_for_pool(inp.pool)
    async with await WorkflowEnvironment.start_time_skipping() as env:
        async with Worker(
            env.client,
            task_queue=queue,
            workflows=[BatchTranscriptionWorkflow],
            activities=[_timeouts, _report, _transcribe_fails if failed else _transcribe],
            workflow_runner=batch_workflow_runner(),
        ):
            handle = await env.client.start_workflow(
                BatchTranscriptionWorkflow.run, inp, id=inp.job_id, task_queue=queue
            )
            try:
                await handle.result()
            except WorkflowFailureError:
                if not failed:
                    raise
            history = await handle.fetch_history()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(_scrub_stack_traces(history.to_json()), encoding="utf-8")
    return out


if __name__ == "__main__":
    is_failed = "--failed" in sys.argv[1:]
    args = [a for a in sys.argv[1:] if a != "--failed"]
    default = OUT_FAILED if is_failed else OUT
    print(asyncio.run(capture(Path(args[0]) if args else default, failed=is_failed)))
