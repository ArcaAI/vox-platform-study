"""TASK-1184 W5 — `transcribe_audio`: kill mid-activity, cancel mid-decode, error mapping,
and the terminal failure report (`report_batch_job_failed`, lab E-17 T0, 2026-11-25).

The kill and cancel tests run a REAL worker on the time-skipping server, with the real
workflow, the real activity and the real job body. Only the boundaries are faked
(`conftest.py`).
"""

from __future__ import annotations

import asyncio
import uuid
from collections import Counter
from datetime import timedelta

import pytest
from temporalio.client import WorkflowFailureError
from temporalio.exceptions import ApplicationError, CancelledError
from temporalio.testing import ActivityEnvironment, WorkflowEnvironment
from temporalio.worker import Worker

from stt.core.exceptions import APIGatewayError, AudioCorruptedError, JobTerminalError
from stt.transcription.dto import RawTranscription
from stt.transcription.temporal import activities
from stt.transcription.temporal.activities import (
    BATCH_ACTIVITIES,
    bundle_kwargs,
    report_batch_job_failed,
    transcribe_audio,
)
from stt.transcription.temporal.models import (
    BatchCheckpoint,
    BatchTranscriptionInput,
    ReportBatchJobFailedInput,
    TranscribeAudioInput,
    task_queue_for_pool,
)
from stt.transcription.temporal.sandbox import batch_workflow_runner
from stt.transcription.temporal.workflows import BatchTranscriptionWorkflow

from .conftest import FakePublisher, chunk, emit, make_result

POOL = "test"
QUEUE = task_queue_for_pool(POOL)


def _worker(env: WorkflowEnvironment) -> Worker:
    return Worker(
        env.client,
        task_queue=QUEUE,
        workflows=[BatchTranscriptionWorkflow],
        activities=list(BATCH_ACTIVITIES),
        workflow_runner=batch_workflow_runner(),
        # The production worker bounds this at 10 s; the test needs every beat at once.
        max_heartbeat_throttle_interval=timedelta(milliseconds=50),
        default_heartbeat_throttle_interval=timedelta(milliseconds=50),
        graceful_shutdown_timeout=timedelta(seconds=0),
        # No sticky cache: a workflow task must not wait on a dead worker's sticky queue.
        max_cached_workflows=0,
    )


def _input() -> BatchTranscriptionInput:
    return BatchTranscriptionInput(job_id=f"job-{uuid.uuid4()}", tenant_id="t-1", pool=POOL)


async def _wait_until(predicate, timeout: float = 10.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while not predicate():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("condition not reached")
        await asyncio.sleep(0.02)


class TestKillMidActivity:
    async def test_a_killed_worker_is_resumed_from_its_checkpoint_without_decoding_twice(
        self, batch_harness, monkeypatch
    ):
        """Kill mid-activity, retry on another worker: every chunk decoded exactly once."""
        monkeypatch.setattr(activities, "HEARTBEAT_INTERVAL_S", 0.05)
        decoded: Counter[int] = Counter()
        attempt_one_chunks = 0
        total = 40

        async def one(memo, callback, i: int, delay: float) -> RawTranscription:
            async def engine() -> RawTranscription:
                decoded[i] += 1
                await asyncio.sleep(delay)
                return RawTranscription(text=f"c{i}")

            raw = await memo.run((i * 1_000, i * 1_000 + 1_000), engine)
            await callback(chunk(i))
            return raw

        async def decode(attempt, callback):
            nonlocal attempt_one_chunks
            memo = batch_harness.memo
            if attempt == 1:
                i = 0
                while True:  # decode until the worker dies under it
                    await one(memo, callback, i, 0.02)
                    attempt_one_chunks = i = i + 1
            texts = [(await one(memo, callback, i, 0.0)).text for i in range(total)]
            return make_result(" ".join(texts))

        batch_harness.decode = decode
        inp = _input()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with _worker(env):
                handle = await env.client.start_workflow(
                    BatchTranscriptionWorkflow.run, inp, id=inp.job_id, task_queue=QUEUE
                )
                await _wait_until(lambda: attempt_one_chunks >= 3)
                await asyncio.sleep(0.1)
            # Worker 1 is gone (shutdown cancelled its activity). A new worker picks it up.
            async with _worker(env):
                result = await handle.result()

        assert result.outcome == "completed"
        assert [a.attempt for a in batch_harness.attempts] == [1, 2]
        assert 3 <= attempt_one_chunks < total, "the kill must land mid-decode"
        # Attempt 2 resumed from attempt 1's heartbeat checkpoint...
        resumed = BatchCheckpoint.from_details(batch_harness.attempts[1].heartbeat_details[0])
        assert resumed is not None and resumed.stage == "decoding"
        assert 1 <= resumed.chunk_offset <= attempt_one_chunks + 1
        # ...and no chunk was decoded twice, and none was skipped.
        assert sorted(decoded) == list(range(total))
        assert set(decoded.values()) == {
            1
        }, f"decoded twice: {[i for i, n in decoded.items() if n > 1]}"
        # The output is complete: the transcript the job completed with has every chunk.
        completed_text = batch_harness.api.complete_job.await_args.kwargs["result_text"]
        assert completed_text == " ".join(f"c{i}" for i in range(total))
        # A read-back chunk's event is not published a second time.
        assert sorted(FakePublisher.chunks()) == sorted(set(FakePublisher.chunks()))
        # Each attempt claimed under its own worker id, so attempt 2 is a reclaim.
        worker_ids = [call.args[1] for call in batch_harness.api.start_job.await_args_list]
        assert [w.rsplit("-", 1)[1] for w in worker_ids] == ["a1", "a2"]
        batch_harness.api.complete_job.assert_awaited_once()
        batch_harness.api.fail_job.assert_not_awaited()
        # The checkpoints (transcript text) are gone once the job completed.
        assert not batch_harness.blob.checkpoints

    async def test_a_retry_after_complete_does_not_run_the_job_again(self, batch_harness):
        env = ActivityEnvironment()
        env.info = env.info.__class__(
            **{
                **env.info.__dict__,
                "attempt": 2,
                "heartbeat_details": [
                    BatchCheckpoint(stage="completed", chunk_offset=9, attempt=1).to_details()
                ],
            }
        )
        result = await env.run(
            transcribe_audio, TranscribeAudioInput(job_id="j-1", tenant_id="t-1")
        )

        assert result.outcome == "completed"
        batch_harness.api.get_job_dispatch.assert_not_awaited()
        batch_harness.api.start_job.assert_not_awaited()


class TestCancelMidDecode:
    async def test_cancel_stops_the_decode_loop_at_a_chunk_boundary(
        self, batch_harness, monkeypatch
    ):
        monkeypatch.setattr(activities, "HEARTBEAT_INTERVAL_S", 0.05)
        emitted = 0
        total = 500

        async def decode(attempt, callback):
            nonlocal emitted
            for i in range(total):
                await asyncio.sleep(0.01)
                await callback(make_chunk(i))
                emitted = i + 1
            return make_result()

        from .conftest import chunk as make_chunk

        batch_harness.decode = decode
        inp = _input()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with _worker(env):
                handle = await env.client.start_workflow(
                    BatchTranscriptionWorkflow.run, inp, id=inp.job_id, task_queue=QUEUE
                )
                await _wait_until(lambda: emitted >= 3)
                # The gateway cancels the workflow AFTER the row went CANCELLED, so it
                # refuses the workflow's terminal failure report.
                batch_harness.api.fail_job.side_effect = JobTerminalError("already CANCELLED")
                await handle.cancel()
                with pytest.raises(WorkflowFailureError) as excinfo:
                    await handle.result()

        assert isinstance(excinfo.value.cause, CancelledError)
        assert emitted < total, "the decode loop ran to the end after the cancel"
        assert len(batch_harness.attempts) == 1, "a cancelled job is never retried"
        assert "CANCELLED" in FakePublisher.statuses()
        assert "FAILED" not in FakePublisher.statuses(), "a cancelled job is never shown FAILED"
        batch_harness.api.complete_job.assert_not_awaited()
        batch_harness.api.fail_job.assert_awaited_once()
        assert batch_harness.api.fail_job.await_args.kwargs["error_code"] == "WORKFLOW_CANCELLED"

    async def test_worker_shutdown_stops_the_attempt_but_leaves_it_retryable(self, batch_harness):
        started = asyncio.Event()

        async def decode(attempt, callback):
            started.set()
            while True:
                await emit(callback, 0, 1, 0.01)

        batch_harness.decode = decode
        env = ActivityEnvironment()
        task = asyncio.create_task(
            env.run(transcribe_audio, TranscribeAudioInput(job_id="j-1", tenant_id="t-1"))
        )
        await started.wait()
        env.worker_shutdown()
        env.cancel()
        with pytest.raises((asyncio.CancelledError, ApplicationError)) as excinfo:
            await task

        if isinstance(excinfo.value, ApplicationError):
            assert not excinfo.value.non_retryable
        assert "CANCELLED" not in FakePublisher.statuses()
        batch_harness.api.fail_job.assert_not_awaited()


class TestTerminalFailureReport:
    """Lab E-17 T0: `transcribe_audio` failed `ResolvedAsrSpec` validation BEFORE the claim,
    the workflow ended FAILED in 240 ms, and the job row stayed QUEUED for 35+ minutes."""

    async def test_a_spec_validation_failure_marks_the_job_failed_exactly_once(self, batch_harness):
        """The E-17 reproducer, end to end: real workflow, real activities, real job body."""
        bundle = {**batch_harness.api.get_job_dispatch.return_value, "resolved_spec": {"bad": 1}}
        batch_harness.api.get_job_dispatch.return_value = bundle
        inp = _input()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with _worker(env):
                with pytest.raises(WorkflowFailureError):
                    await env.client.execute_workflow(
                        BatchTranscriptionWorkflow.run, inp, id=inp.job_id, task_queue=QUEUE
                    )

        batch_harness.api.fail_job.assert_awaited_once()
        kwargs = batch_harness.api.fail_job.await_args.kwargs
        assert kwargs["job_id"] == inp.job_id
        assert kwargs["tenant_id"] == "t-1"
        assert kwargs["error_code"] == "ValidationError"
        assert FakePublisher.statuses()[-1] == "FAILED"

    async def test_a_job_the_body_already_failed_is_not_failed_twice(self, batch_harness):
        """The body's own `/fail` wins; the workflow's report is refused and changes nothing."""

        async def decode(attempt, callback):
            raise AudioCorruptedError("could not decode")

        calls = 0

        async def fail_once(**_kwargs):
            nonlocal calls
            calls += 1
            if calls > 1:
                raise JobTerminalError("already FAILED")
            return {}

        batch_harness.decode = decode
        batch_harness.api.fail_job.side_effect = fail_once
        inp = _input()
        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with _worker(env):
                with pytest.raises(WorkflowFailureError):
                    await env.client.execute_workflow(
                        BatchTranscriptionWorkflow.run, inp, id=inp.job_id, task_queue=QUEUE
                    )

        codes = [c.kwargs["error_code"] for c in batch_harness.api.fail_job.await_args_list]
        assert codes == ["AUDIO_CORRUPTED", "AudioCorruptedError"]
        assert FakePublisher.statuses().count("FAILED") == 1

    async def test_the_report_fails_the_job_through_the_gateway_and_publishes(self, batch_harness):
        reported = await ActivityEnvironment().run(
            report_batch_job_failed,
            ReportBatchJobFailedInput(job_id="j-1", tenant_id="t-1", error_code="ValidationError"),
        )

        assert reported is True
        batch_harness.api.fail_job.assert_awaited_once()
        kwargs = batch_harness.api.fail_job.await_args.kwargs
        assert kwargs["job_id"] == "j-1"
        assert kwargs["tenant_id"] == "t-1"
        assert kwargs["error_code"] == "ValidationError"
        assert "ValidationError" in kwargs["error_message"]
        assert FakePublisher.statuses() == ["FAILED"]

    async def test_a_job_that_already_has_an_outcome_is_left_alone(self, batch_harness):
        batch_harness.api.fail_job.side_effect = JobTerminalError("already COMPLETED")
        reported = await ActivityEnvironment().run(
            report_batch_job_failed,
            ReportBatchJobFailedInput(job_id="j-1", tenant_id="t-1", error_code="ModelError"),
        )

        assert reported is False
        assert FakePublisher.statuses() == []

    async def test_a_gateway_outage_is_retryable_and_carries_no_response_text(self, batch_harness):
        batch_harness.api.fail_job.side_effect = APIGatewayError("502 body: patient_john_doe")
        with pytest.raises(ApplicationError) as excinfo:
            await ActivityEnvironment().run(
                report_batch_job_failed,
                ReportBatchJobFailedInput(job_id="j-1", tenant_id="t-1", error_code="ModelError"),
            )

        assert excinfo.value.non_retryable is False
        assert "john_doe" not in str(excinfo.value)
        assert FakePublisher.statuses() == []


class TestErrors:
    async def test_a_non_retryable_job_error_is_recorded_as_non_retryable(self, batch_harness):
        async def decode(attempt, callback):
            raise AudioCorruptedError("could not decode patient_john_doe.wav")

        batch_harness.decode = decode
        with pytest.raises(ApplicationError) as excinfo:
            await ActivityEnvironment().run(
                transcribe_audio, TranscribeAudioInput(job_id="j-1", tenant_id="t-1")
            )

        assert excinfo.value.non_retryable is True
        assert excinfo.value.type == "AudioCorruptedError"
        assert "john_doe" not in str(excinfo.value), "input text must not reach Temporal history"
        batch_harness.api.fail_job.assert_awaited_once()

    async def test_a_missing_spec_is_skipped_by_name(self, batch_harness):
        bundle = {**batch_harness.api.get_job_dispatch.return_value, "resolved_spec": None}
        batch_harness.api.get_job_dispatch.return_value = bundle
        with pytest.raises(ApplicationError) as excinfo:
            await ActivityEnvironment().run(
                transcribe_audio, TranscribeAudioInput(job_id="j-1", tenant_id="t-1")
            )

        assert excinfo.value.type == "RESOLVED_SPEC_REQUIRED"
        assert excinfo.value.non_retryable is True

    async def test_a_terminal_job_is_a_duplicate_not_a_failure(self, batch_harness):
        from stt.core.exceptions import JobTerminalError

        batch_harness.api.start_job.side_effect = JobTerminalError("already completed")
        result = await ActivityEnvironment().run(
            transcribe_audio, TranscribeAudioInput(job_id="j-1", tenant_id="t-1")
        )

        assert result.outcome == "duplicate"

    def test_bundle_keys_outside_the_job_signature_are_dropped(self, batch_harness):
        kwargs = bundle_kwargs(batch_harness.api.get_job_dispatch.return_value)
        assert "unexpected_future_key" not in kwargs
        assert kwargs["platform_defaults_off"] is False

    def test_a_bundle_without_audio_is_refused(self):
        with pytest.raises(ApplicationError) as excinfo:
            bundle_kwargs({"resolved_spec": {}})
        assert excinfo.value.non_retryable is True
