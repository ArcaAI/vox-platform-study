"""TASK-1068 H3 — a NotePlan call that TIMED OUT is retried exactly once.

On the dev cluster (2026-10-14) the first note of a consultation degraded because call ``c1``
hit the harness Text client's read timeout on a generation the shared model was still writing
(``TextServiceError(after_send=True)`` caused by ``httpx.ReadTimeout``). Owner decision
2026-10-14 (reverses the TASK-995 no-reissue rule for THIS case): a plan call lost to a
timeout — the client's read timeout or the governor's per-call ``LlmCallTimeout`` — is
re-issued ONCE, on the same candidate, with the same idempotency key (so a generation Text
finished meanwhile is answered from its cache instead of being written twice). Nothing else is
re-issued: not a dropped connection, not a 4xx, not a cut-off answer, not a guardrail refusal.
The retry only starts when the activity budget can still fit it, and the harness-doc activity's
``start_to_close`` leaves room for it.

Hermetic: gateway, Text and the run-event producer are stubbed.
"""

from __future__ import annotations

import uuid
from typing import Any

import httpx
import pytest
from structlog.testing import capture_logs
from temporalio import activity
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker

from harness.core.llm_concurrency import LlmCallTimeout, get_llm_governor_config
from harness.services.note_plan.executor import (
    NoteCallRequest,
    NoteCallResult,
    NotePlanCallFailed,
    execute_plan,
)
from harness.services.note_plan.fallback import PlanAttempt, is_call_timeout, walk_attempts
from harness.services.note_plan.models import NotePlanRef
from harness.services.text_client import (
    TextGenerationResult,
    TextGuardrailBlocked,
    TextServiceError,
)
from harness.temporal.models import (
    ApprovalSignal,
    ExecuteNotePlanInput,
    ExecuteNotePlanResult,
    HarnessDocWorkflowInput,
    HarnessGateConfig,
)
from harness.temporal.workflows import HarnessDocWorkflow
from harness.tests.unit.note_plan import test_executor_followups_task1045 as followups
from harness.tests.unit.note_plan import test_governed_fallback_task1045 as governed
from harness.tests.unit.temporal._harness_stubs import (
    _OK_NOTE,
    StubConfig,
    StubRecorder,
    make_stub_activities,
)

PRIMARY = PlanAttempt(provider="lmstudio", model="gemma-4-e2b-it-qat")
FALLBACK = PlanAttempt(provider="vllm", model="google/gemma-4-e2b", funding_tier="platform")


def _read_timeout() -> TextServiceError:
    cause = httpx.ReadTimeout("timed out")
    try:
        raise TextServiceError(
            f"text generate failed (response lost after dispatch): {cause}", after_send=True
        ) from cause
    except TextServiceError as exc:
        return exc


def _governor_timeout() -> TextServiceError:
    cause = LlmCallTimeout("llm call exceeded 300s")
    try:
        raise TextServiceError(
            f"text generate failed (per-call timeout; the client does not re-issue, note-plan callers retry once): {cause}",
            after_send=True,
        ) from cause
    except TextServiceError as exc:
        return exc


def _dropped_connection() -> TextServiceError:
    cause = httpx.RemoteProtocolError("peer closed connection")
    try:
        raise TextServiceError(
            f"text generate failed (response lost after dispatch): {cause}", after_send=True
        ) from cause
    except TextServiceError as exc:
        return exc


def _request() -> NoteCallRequest:
    return NoteCallRequest(
        call_id="c1", call_index=1, section_keys=("plan",), system=None, user="u", max_tokens=900
    )


# ---------------------------------------------------------------------------------------------
# What counts as a timeout
# ---------------------------------------------------------------------------------------------


def test_only_a_timeout_after_dispatch_is_a_call_timeout() -> None:
    assert is_call_timeout(_read_timeout())
    assert is_call_timeout(_governor_timeout())
    assert not is_call_timeout(_dropped_connection())
    assert not is_call_timeout(TextServiceError("text generate failed: 400 Bad Request"))
    assert not is_call_timeout(TextServiceError("text stream ended", after_send=True))
    assert not is_call_timeout(RuntimeError("bug"))


# ---------------------------------------------------------------------------------------------
# The walk
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("timeout", [_read_timeout, _governor_timeout])
async def test_a_timed_out_call_is_retried_once_on_the_same_candidate(timeout) -> None:
    tried: list[tuple[str, int]] = []
    announced: list[int] = []

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        tried.append((attempt.provider, index))
        if len(tried) == 1:
            raise timeout()
        return NoteCallResult(content="ok", provider=attempt.provider)

    async def on_attempt(attempt: PlanAttempt, index: int) -> None:
        announced.append(index)

    generate = walk_attempts(
        [PRIMARY, FALLBACK], call, allows_another=lambda: True, on_attempt=on_attempt
    )
    with capture_logs() as events:
        result = await generate(_request())

    # Same candidate, same index (so the same idempotency key) — never the fallback.
    assert tried == [("lmstudio", 0), ("lmstudio", 0)]
    assert announced == [0, 0]
    assert result.content == "ok"
    assert result.attempt == PRIMARY
    # The lost first attempt is still reported, so its step is recorded.
    [leg] = result.failed_legs
    assert (leg.attempt, leg.index) == (PRIMARY, 0)
    assert is_call_timeout(leg.error)
    [retry] = [e for e in events if e["event"] == "harness.note_plan.call_retry"]
    assert retry["log_level"] == "warning"
    assert retry["call_id"] == "c1"
    assert retry["attempt"] == 2
    assert retry["cause"] == "timeout"
    assert retry["error_type"] == "TextServiceError"
    assert (retry["provider"], retry["model"]) == ("lmstudio", "gemma-4-e2b-it-qat")


async def test_a_second_timeout_is_not_retried_again() -> None:
    calls = 0

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        nonlocal calls
        calls += 1
        raise _read_timeout()

    generate = walk_attempts([PRIMARY], call, allows_another=lambda: True)
    with pytest.raises(NotePlanCallFailed) as excinfo:
        await execute_plan(followups._plan(), system=None, user_prefix="P", generate=generate)

    assert calls == 2
    [record] = excinfo.value.records
    assert is_call_timeout(record.error)
    assert [(leg.attempt, leg.index) for leg in record.failed_legs] == [(PRIMARY, 0)]


async def test_the_one_retry_is_per_call_not_per_candidate() -> None:
    tried: list[tuple[str, int]] = []

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        tried.append((attempt.provider, index))
        raise _read_timeout()

    generate = walk_attempts([PRIMARY, FALLBACK], call, allows_another=lambda: True)
    with pytest.raises(NotePlanCallFailed):
        await execute_plan(followups._plan(), system=None, user_prefix="P", generate=generate)

    # Primary, its one retry, then the fallback (whose timeout is not retried).
    assert tried == [("lmstudio", 0), ("lmstudio", 0), ("vllm", 1)]


@pytest.mark.parametrize(
    "error",
    [
        # TASK-1069 P-5 widened the one retry to every TRANSIENT failure — a dropped connection and
        # a stream that ended early are now retried (`test_partial_notes_task1069`). A 4xx never is.
        lambda: TextServiceError("text generate failed: 422 Unprocessable Entity"),
        lambda: TextServiceError("text generate failed: 400 Bad Request"),
    ],
)
async def test_a_failure_that_is_not_transient_is_never_retried(error) -> None:
    calls = 0

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        nonlocal calls
        calls += 1
        raise error()

    generate = walk_attempts([PRIMARY], call, allows_another=lambda: True)
    with capture_logs() as events, pytest.raises(NotePlanCallFailed):
        await execute_plan(followups._plan(), system=None, user_prefix="P", generate=generate)

    assert calls == 1
    assert not [e for e in events if e["event"] == "harness.note_plan.call_retry"]


async def test_a_guardrail_refusal_is_never_retried() -> None:
    calls = 0

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        nonlocal calls
        calls += 1
        raise TextGuardrailBlocked(
            kind="blocked", status_code=422, notice=None, evaluation_ids=[], error_code=None
        )

    generate = walk_attempts([PRIMARY], call, allows_another=lambda: True)
    with pytest.raises(TextGuardrailBlocked):
        await generate(_request())
    assert calls == 1


async def test_no_retry_is_started_when_the_budget_cannot_fit_it() -> None:
    calls = 0

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        nonlocal calls
        calls += 1
        raise _read_timeout()

    generate = walk_attempts([PRIMARY], call, allows_another=lambda: False)
    with capture_logs() as events, pytest.raises(NotePlanCallFailed):
        await execute_plan(followups._plan(), system=None, user_prefix="P", generate=generate)

    assert calls == 1
    assert not [e for e in events if e["event"] == "harness.note_plan.call_retry"]
    [skipped] = [e for e in events if e["event"] == "harness.note_plan.call_retry_skipped"]
    assert skipped["call_id"] == "c1"
    assert skipped["reason"] == "budget"


# ---------------------------------------------------------------------------------------------
# Both production paths
# ---------------------------------------------------------------------------------------------


class _FirstCallTimesOutText(governed._Text):
    """The very first generate times out after dispatch; every later call answers."""

    async def generate(self, **kwargs: Any) -> TextGenerationResult:  # type: ignore[override]
        if not self.calls:
            self.calls.append(kwargs)
            raise _read_timeout()
        return await super().generate(**kwargs)


async def test_the_governed_finalizer_retries_a_timed_out_call(monkeypatch) -> None:
    monkeypatch.setattr(governed, "_Text", _FirstCallTimesOutText)

    with capture_logs() as events:
        result, text, _producer, _cap, persisted = await governed._run(
            monkeypatch, chain=[], down=set(), protocol=None
        )

    assert result.status == "SUCCEEDED", result.reason
    assert len(persisted) == 1
    retries = [e for e in events if e["event"] == "harness.note_plan.call_retry"]
    assert len(retries) == 1
    # The retried call is the timed-out one, re-sent with the identical prompt.
    timed_out = text.calls[0]
    resent = [c for c in text.calls[1:] if c["prompt"] == timed_out["prompt"]]
    assert len(resent) == 1


class _FirstCallTimesOutDocText(followups._Text):
    async def generate(self, **kwargs: Any):  # type: ignore[override]
        if not self.calls:
            self.calls.append(kwargs)
            raise _read_timeout()
        return await super().generate(**kwargs)


async def test_the_harness_doc_activity_retries_a_timed_out_call_with_the_same_key(
    monkeypatch,
) -> None:
    raw = followups._raw()
    text = _FirstCallTimesOutDocText(down=set())
    followups._wire(monkeypatch, raw=raw, text=text, cap=followups._CapTraj())

    with capture_logs() as events:
        result = await followups._env().run(
            followups.activities.execute_note_plan, followups._input(raw, None)
        )

    assert result.generation.content
    assert len([e for e in events if e["event"] == "harness.note_plan.call_retry"]) == 1
    timed_out = text.calls[0]
    [resent] = [c for c in text.calls[1:] if c["prompt"] == timed_out["prompt"]]
    # Same key: a generation Text finished after the client gave up is served from its cache.
    assert resent["idempotency_key"] == timed_out["idempotency_key"]


# ---------------------------------------------------------------------------------------------
# The harness-doc activity's start_to_close leaves room for the retry
# ---------------------------------------------------------------------------------------------


async def test_the_note_plan_activity_budget_fits_a_timed_out_call_and_its_retry() -> None:
    seen: list[float] = []

    @activity.defn(name="execute_note_plan")
    async def execute_note_plan(payload: ExecuteNotePlanInput) -> ExecuteNotePlanResult:
        timeout = activity.info().start_to_close_timeout
        assert timeout is not None
        seen.append(timeout.total_seconds())
        return ExecuteNotePlanResult(
            generation=TextGenerationResult(
                content=_OK_NOTE, model="gemma", provider="lmstudio", usage={"total_tokens": 10}
            ),
            coverage={"schema": "hope.note_coverage.v1", "status": "complete"},
            note_run_stats={"activity_kind": "NOTE_GENERATE", "plan_id": "plan-1"},
        )

    inp = HarnessDocWorkflowInput(
        consultation_id="c-1",
        tenant_id="t-1",
        user_id="u-1",
        job_id="job-1",
        context_item_id="ctx-t1",
        transcript_text="Patient has hypertension.",
        gate=HarnessGateConfig(optimistic_delivery_enabled=True, max_regen=0),
        note_plan_ref=NotePlanRef(consultation_id="c-1", plan_id="plan-1", mode="final"),
    )
    async with await WorkflowEnvironment.start_time_skipping(
        data_converter=pydantic_data_converter
    ) as env:
        tq = f"harness-test-{uuid.uuid4()}"
        async with Worker(
            env.client,
            task_queue=tq,
            workflows=[HarnessDocWorkflow],
            activities=[
                *make_stub_activities(StubConfig(verdicts=["PASS"]), StubRecorder()),
                execute_note_plan,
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

    assert seen, "the plan activity was not scheduled"
    per_call = get_llm_governor_config().request_timeout_s
    # A call that runs to the per-call bound, then its one retry, plus slot-wait headroom.
    assert all(total >= 2 * per_call + 30 for total in seen), (seen, per_call)
