"""TASK-1184 W5 — `BatchTranscriptionWorkflow` on the Temporal time-skipping server.

What is pinned here:
- the activity runs on ``stt-batch-<pool>`` with ``heartbeat_timeout`` 60 s and the
  ``start_to_close`` the worker's ``transcription_timeout_seconds`` gives it;
- the retry policy is bounded, and a non-retryable error ends the job after one attempt;
- the payloads are claim-check only (identifiers, never audio or text);
- REPLAY: a history recorded by this definition replays on the current code. Any
  change to the command sequence must be ``workflow.patched``-gated, or this fails.
- TERMINAL FAILURE REPORT (lab E-17 T0, 2026-11-25): a workflow that ends failed or
  cancelled reports the job FAILED through ``report_batch_job_failed`` exactly once,
  so the job row never strands at QUEUED; the original failure still ends the workflow.
"""

from __future__ import annotations

import asyncio
import dataclasses
import uuid
from datetime import timedelta
from pathlib import Path

import pytest
from temporalio import activity
from temporalio.client import WorkflowFailureError, WorkflowHistory
from temporalio.exceptions import ActivityError, ApplicationError, CancelledError
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Replayer, Worker

from stt.core.exceptions import NON_RETRYABLE_EXCEPTIONS
from stt.transcription.temporal.models import (
    ACTIVITY_NAME,
    CLAIM_CHECK_FIELDS,
    NON_RETRYABLE_ERROR_TYPES,
    REPORT_FAILURE_ACTIVITY_NAME,
    TIMEOUTS_ACTIVITY_NAME,
    BatchActivityTimeouts,
    BatchCheckpoint,
    BatchTranscriptionInput,
    ReportBatchJobFailedInput,
    TranscribeAudioInput,
    TranscribeAudioResult,
    task_queue_for_pool,
)
from stt.transcription.temporal.sandbox import batch_workflow_runner
from stt.transcription.temporal.workflows import (
    BATCH_RETRY_POLICY,
    HEARTBEAT_TIMEOUT,
    REPORT_FAILURE_RETRY_POLICY,
    BatchTranscriptionWorkflow,
)

FIXTURES = Path(__file__).parent / "fixtures"
REPLAY_FIXTURE = FIXTURES / "batch_transcription_v1_history.json"
#: A FAILED run recorded by the definition from before the failure report (2026-11-25).
REPLAY_FIXTURE_V1_FAILED = FIXTURES / "batch_transcription_v1_failed_history.json"
#: The same failed run on the current definition: patch marker + `report_batch_job_failed`.
REPLAY_FIXTURE_V2_FAILED = FIXTURES / "batch_transcription_v2_failed_history.json"


def _input(pool: str = "a6000") -> BatchTranscriptionInput:
    return BatchTranscriptionInput(
        job_id=f"job-{uuid.uuid4()}", tenant_id="t-1", pool=pool, request_id="req-1"
    )


@activity.defn(name=TIMEOUTS_ACTIVITY_NAME)
async def _fixed_timeouts() -> BatchActivityTimeouts:
    return BatchActivityTimeouts(start_to_close_seconds=600)


class _Recorder:
    def __init__(
        self,
        fail_with: BaseException | None = None,
        report_fails_with: BaseException | None = None,
    ) -> None:
        self.infos: list[activity.Info] = []
        self.inputs: list[TranscribeAudioInput] = []
        self.fail_with = fail_with
        self.reports: list[ReportBatchJobFailedInput] = []
        self.report_fails_with = report_fails_with

    def report_activity(self):  # noqa: ANN201 — the decorated callable
        @activity.defn(name=REPORT_FAILURE_ACTIVITY_NAME)
        async def report_batch_job_failed(inp: ReportBatchJobFailedInput) -> bool:
            self.reports.append(inp)
            if self.report_fails_with is not None:
                raise self.report_fails_with
            return True

        return report_batch_job_failed

    def activity(self):  # noqa: ANN201 — the decorated callable
        @activity.defn(name=ACTIVITY_NAME)
        async def transcribe_audio(inp: TranscribeAudioInput) -> TranscribeAudioResult:
            self.infos.append(activity.info())
            self.inputs.append(inp)
            if self.fail_with is not None:
                raise self.fail_with
            return TranscribeAudioResult(job_id=inp.job_id, outcome="completed")

        return transcribe_audio


async def _run(env: WorkflowEnvironment, recorder: _Recorder, inp: BatchTranscriptionInput):
    queue = task_queue_for_pool(inp.pool)
    async with Worker(
        env.client,
        task_queue=queue,
        workflows=[BatchTranscriptionWorkflow],
        activities=[recorder.activity(), recorder.report_activity(), _fixed_timeouts],
        workflow_runner=batch_workflow_runner(),
    ):
        return await env.client.execute_workflow(
            BatchTranscriptionWorkflow.run, inp, id=inp.job_id, task_queue=queue
        )


class TestSchedule:
    async def test_activity_runs_on_the_pool_queue_with_the_heartbeat_and_timeouts(self):
        recorder = _Recorder()
        inp = _input("a6000")
        async with await WorkflowEnvironment.start_time_skipping() as env:
            result = await _run(env, recorder, inp)

        assert result == TranscribeAudioResult(job_id=inp.job_id, outcome="completed")
        info = recorder.infos[0]
        assert info.task_queue == "stt-batch-a6000"
        assert info.heartbeat_timeout == timedelta(seconds=60)
        assert info.start_to_close_timeout == timedelta(seconds=600)
        assert recorder.inputs[0] == TranscribeAudioInput(
            job_id=inp.job_id, tenant_id="t-1", request_id="req-1"
        )

    async def test_a_non_retryable_error_ends_after_one_attempt(self):
        recorder = _Recorder(
            fail_with=ApplicationError("no spec", type="RESOLVED_SPEC_REQUIRED", non_retryable=True)
        )
        async with await WorkflowEnvironment.start_time_skipping() as env:
            with pytest.raises(WorkflowFailureError) as excinfo:
                await _run(env, recorder, _input())

        assert len(recorder.infos) == 1
        cause = excinfo.value.cause
        assert isinstance(cause, ActivityError)
        assert isinstance(cause.cause, ApplicationError)
        assert cause.cause.type == "RESOLVED_SPEC_REQUIRED"

    async def test_a_retryable_error_is_retried_up_to_the_bound(self):
        recorder = _Recorder(fail_with=ApplicationError("engine down", type="ModelError"))
        async with await WorkflowEnvironment.start_time_skipping() as env:
            with pytest.raises(WorkflowFailureError):
                await _run(env, recorder, _input())

        assert len(recorder.infos) == BATCH_RETRY_POLICY.maximum_attempts
        assert [i.attempt for i in recorder.infos] == list(
            range(1, BATCH_RETRY_POLICY.maximum_attempts + 1)
        )


class TestTerminalFailureReport:
    """Lab E-17 T0: the workflow FAILED in 240 ms and the job row stayed QUEUED for 35+ min."""

    async def test_a_successful_run_reports_nothing(self):
        recorder = _Recorder()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            await _run(env, recorder, _input())

        assert recorder.reports == []

    async def test_a_non_retryable_error_reports_the_job_failed_once(self):
        recorder = _Recorder(
            fail_with=ApplicationError(
                "ValidationError", type="ValidationError", non_retryable=True
            )
        )
        inp = _input()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            with pytest.raises(WorkflowFailureError) as excinfo:
                await _run(env, recorder, inp)

        assert recorder.reports == [
            ReportBatchJobFailedInput(
                job_id=inp.job_id, tenant_id="t-1", error_code="ValidationError"
            )
        ]
        # The workflow still ends with the ORIGINAL failure, not the report's outcome.
        cause = excinfo.value.cause
        assert isinstance(cause, ActivityError)
        assert isinstance(cause.cause, ApplicationError)
        assert cause.cause.type == "ValidationError"

    async def test_exhausted_retries_report_the_job_failed_once(self):
        recorder = _Recorder(fail_with=ApplicationError("engine down", type="ModelError"))
        async with await WorkflowEnvironment.start_time_skipping() as env:
            with pytest.raises(WorkflowFailureError):
                await _run(env, recorder, _input())

        assert len(recorder.infos) == BATCH_RETRY_POLICY.maximum_attempts
        assert [r.error_code for r in recorder.reports] == ["ModelError"]

    async def test_an_activity_timeout_reports_the_job_failed(self):
        @activity.defn(name=TIMEOUTS_ACTIVITY_NAME)
        async def short_timeouts() -> BatchActivityTimeouts:
            return BatchActivityTimeouts(start_to_close_seconds=1)

        @activity.defn(name=ACTIVITY_NAME)
        async def hangs(inp: TranscribeAudioInput) -> TranscribeAudioResult:
            await asyncio.sleep(3)
            return TranscribeAudioResult(job_id=inp.job_id, outcome="completed")

        recorder = _Recorder()
        inp = _input()
        queue = task_queue_for_pool(inp.pool)
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client,
                task_queue=queue,
                workflows=[BatchTranscriptionWorkflow],
                activities=[hangs, recorder.report_activity(), short_timeouts],
                workflow_runner=batch_workflow_runner(),
            ):
                with pytest.raises(WorkflowFailureError):
                    await env.client.execute_workflow(
                        BatchTranscriptionWorkflow.run, inp, id=inp.job_id, task_queue=queue
                    )

        assert [r.error_code for r in recorder.reports] == ["ACTIVITY_TIMEOUT"]

    async def test_a_cancelled_workflow_reports_and_still_ends_cancelled(self):
        started = asyncio.Event()

        @activity.defn(name=ACTIVITY_NAME)
        async def waits(inp: TranscribeAudioInput) -> TranscribeAudioResult:
            started.set()
            while True:
                activity.heartbeat()
                await asyncio.sleep(0.05)

        recorder = _Recorder()
        inp = _input()
        queue = task_queue_for_pool(inp.pool)
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client,
                task_queue=queue,
                workflows=[BatchTranscriptionWorkflow],
                activities=[waits, recorder.report_activity(), _fixed_timeouts],
                workflow_runner=batch_workflow_runner(),
            ):
                handle = await env.client.start_workflow(
                    BatchTranscriptionWorkflow.run, inp, id=inp.job_id, task_queue=queue
                )
                await started.wait()
                await handle.cancel()
                with pytest.raises(WorkflowFailureError) as excinfo:
                    await handle.result()

        assert isinstance(excinfo.value.cause, CancelledError)
        assert [r.error_code for r in recorder.reports] == ["WORKFLOW_CANCELLED"]

    async def test_a_failing_report_does_not_mask_the_original_failure(self):
        recorder = _Recorder(
            fail_with=ApplicationError("bad audio", type="AudioCorruptedError", non_retryable=True),
            report_fails_with=ApplicationError("gateway down", type="APIGatewayError"),
        )
        async with await WorkflowEnvironment.start_time_skipping() as env:
            with pytest.raises(WorkflowFailureError) as excinfo:
                await _run(env, recorder, _input())

        assert len(recorder.reports) == REPORT_FAILURE_RETRY_POLICY.maximum_attempts
        cause = excinfo.value.cause
        assert isinstance(cause, ActivityError)
        assert isinstance(cause.cause, ApplicationError)
        assert cause.cause.type == "AudioCorruptedError"


class TestPolicy:
    def test_retry_policy_is_bounded(self):
        assert 1 < BATCH_RETRY_POLICY.maximum_attempts <= 5
        assert BATCH_RETRY_POLICY.maximum_interval is not None
        assert BATCH_RETRY_POLICY.maximum_interval <= timedelta(minutes=5)

    def test_non_retryable_types_cover_the_dramatiq_skip_set(self):
        names = {cls.__name__ for cls in NON_RETRYABLE_EXCEPTIONS}
        assert names <= set(BATCH_RETRY_POLICY.non_retryable_error_types or [])
        assert "RESOLVED_SPEC_REQUIRED" in (BATCH_RETRY_POLICY.non_retryable_error_types or [])
        assert (
            tuple(BATCH_RETRY_POLICY.non_retryable_error_types or ()) == NON_RETRYABLE_ERROR_TYPES
        )

    def test_heartbeat_timeout_is_60s(self):
        assert HEARTBEAT_TIMEOUT == timedelta(seconds=60)

    def test_pool_name_is_validated(self):
        with pytest.raises(ValueError):
            task_queue_for_pool("GPU Pool!")


class TestClaimCheck:
    @pytest.mark.parametrize(
        "cls",
        [
            BatchTranscriptionInput,
            TranscribeAudioInput,
            TranscribeAudioResult,
            BatchActivityTimeouts,
            BatchCheckpoint,
            ReportBatchJobFailedInput,
        ],
    )
    def test_payload_fields_are_identifiers_only(self, cls):
        names = {f.name for f in dataclasses.fields(cls)}
        assert names <= CLAIM_CHECK_FIELDS, (
            f"{cls.__name__} grew {names - CLAIM_CHECK_FIELDS}: a Temporal payload must not "
            "carry audio, transcript text, credentials, voice profiles or the spec"
        )


class TestReplay:
    async def test_recorded_history_replays_on_the_current_definition(self):
        """Raises on non-determinism. Re-capture ONLY alongside a patch-gated change:
        ``python -m tests.unit.transcription.temporal._capture_batch_replay_fixture``."""
        history = WorkflowHistory.from_json(
            "batch_transcription_v1", REPLAY_FIXTURE.read_text(encoding="utf-8")
        )
        await Replayer(
            workflows=[BatchTranscriptionWorkflow], workflow_runner=batch_workflow_runner()
        ).replay_workflow(history)

    async def test_a_failed_run_with_the_failure_report_replays(self):
        history = WorkflowHistory.from_json(
            "batch_transcription_v2_failed",
            REPLAY_FIXTURE_V2_FAILED.read_text(encoding="utf-8"),
        )
        await Replayer(
            workflows=[BatchTranscriptionWorkflow], workflow_runner=batch_workflow_runner()
        ).replay_workflow(history)

    async def test_a_failed_run_recorded_before_the_failure_report_still_replays(self):
        """The report is ``workflow.patched``-gated: a pre-report FAILED history replays."""
        history = WorkflowHistory.from_json(
            "batch_transcription_v1_failed",
            REPLAY_FIXTURE_V1_FAILED.read_text(encoding="utf-8"),
        )
        await Replayer(
            workflows=[BatchTranscriptionWorkflow], workflow_runner=batch_workflow_runner()
        ).replay_workflow(history)


class TestIdempotentStart:
    """The id policies the gateway sends (`stt-batch-temporal.client.ts`), on a real server.

    workflow id = job id; conflict policy USE_EXISTING; reuse policy ALLOW_DUPLICATE_FAILED_ONLY.
    """

    @staticmethod
    async def _start(env: WorkflowEnvironment, inp: BatchTranscriptionInput):
        from temporalio.common import WorkflowIDConflictPolicy, WorkflowIDReusePolicy

        return await env.client.start_workflow(
            BatchTranscriptionWorkflow.run,
            inp,
            id=inp.job_id,
            task_queue=task_queue_for_pool(inp.pool),
            id_conflict_policy=WorkflowIDConflictPolicy.USE_EXISTING,
            id_reuse_policy=WorkflowIDReusePolicy.ALLOW_DUPLICATE_FAILED_ONLY,
        )

    async def test_a_second_start_while_running_returns_the_same_run(self):
        import asyncio

        release = asyncio.Event()
        calls = 0

        @activity.defn(name=ACTIVITY_NAME)
        async def slow(inp: TranscribeAudioInput) -> TranscribeAudioResult:
            nonlocal calls
            calls += 1
            await release.wait()
            return TranscribeAudioResult(job_id=inp.job_id, outcome="completed")

        inp = _input()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client,
                task_queue=task_queue_for_pool(inp.pool),
                workflows=[BatchTranscriptionWorkflow],
                activities=[slow, _fixed_timeouts],
                workflow_runner=batch_workflow_runner(),
            ):
                first = await self._start(env, inp)
                second = await self._start(env, inp)
                release.set()
                await first.result()

        assert second.result_run_id == first.result_run_id
        assert calls == 1, "a duplicate start must not transcribe twice"

    async def test_a_completed_job_is_never_started_again(self):
        from temporalio.exceptions import WorkflowAlreadyStartedError

        recorder = _Recorder()
        inp = _input()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client,
                task_queue=task_queue_for_pool(inp.pool),
                workflows=[BatchTranscriptionWorkflow],
                activities=[recorder.activity(), recorder.report_activity(), _fixed_timeouts],
                workflow_runner=batch_workflow_runner(),
            ):
                await (await self._start(env, inp)).result()
                with pytest.raises(WorkflowAlreadyStartedError):
                    await self._start(env, inp)

        assert len(recorder.infos) == 1

    async def test_a_failed_job_may_be_started_again_by_the_retry_route(self):
        recorder = _Recorder(
            fail_with=ApplicationError("bad audio", type="AudioCorruptedError", non_retryable=True)
        )
        inp = _input()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client,
                task_queue=task_queue_for_pool(inp.pool),
                workflows=[BatchTranscriptionWorkflow],
                activities=[recorder.activity(), recorder.report_activity(), _fixed_timeouts],
                workflow_runner=batch_workflow_runner(),
            ):
                with pytest.raises(WorkflowFailureError):
                    await (await self._start(env, inp)).result()
                recorder.fail_with = None
                result = await (await self._start(env, inp)).result()

        assert result.outcome == "completed"
        assert len(recorder.infos) == 2
