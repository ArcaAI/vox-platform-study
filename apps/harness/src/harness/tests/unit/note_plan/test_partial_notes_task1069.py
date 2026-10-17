"""TASK-1069 P-5 — high error tolerance for a multi-group note.

Owner decision 2026-10-17: a failed group must not fail the whole note. A group call that fails
transiently is retried once (the TASK-1068 timeout retry, widened to every transient failure: a
dropped connection, a 5xx, a stream that ended early — never a 4xx such as text's 422
``REASONING_BUDGET_EXHAUSTED``). A group that still fails leaves its sections as one deterministic
placeholder line, each with an ``ungrounded`` coverage gap the review gate shows; the one repair
call may still write them. The note fails only when EVERY group failed (or a guardrail refused one —
that holds the node, as before).

Also: the no-plan finalizer's redaction marker counts the ``[LABEL]`` placeholders of a
sections-only answer that lists no redactions (S1).

Hermetic: Text is stubbed.
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from structlog.testing import capture_logs

from harness.services.note_plan.executor import (
    SECTION_NOT_GENERATED_MARKER,
    NoteCallRequest,
    NoteCallResult,
    NotePlanCallFailed,
    execute_plan,
    note_run_stats,
)
from harness.services.note_plan.fallback import (
    PlanAttempt,
    is_transient_call_failure,
    walk_attempts,
)
from harness.services.note_plan.models import NotePlanV1
from harness.services.text_client import TextGuardrailBlocked, TextServiceError
from harness.tests.unit.note_plan.test_executor_task1045 import GROUPS, _answer, _raw

PRIMARY = PlanAttempt(provider="lmstudio", model="gemma-4-e2b-it-qat")


def _chained(message: str, cause: BaseException, *, after_send: bool = False) -> TextServiceError:
    try:
        raise TextServiceError(message, after_send=after_send) from cause
    except TextServiceError as exc:
        return exc


def _status(code: int) -> TextServiceError:
    request = httpx.Request("POST", "http://text/api/v1/generate")
    response = httpx.Response(code, request=request)
    return _chained(
        f"text generate failed: {code}",
        httpx.HTTPStatusError(str(code), request=request, response=response),
    )


def _dropped() -> TextServiceError:
    return _chained(
        "text generate failed (response lost after dispatch)",
        httpx.RemoteProtocolError("peer closed connection"),
        after_send=True,
    )


# ---------------------------------------------------------------------------------------------
# What is transient
# ---------------------------------------------------------------------------------------------


def test_transient_failures_are_the_ones_a_retry_can_fix() -> None:
    assert is_transient_call_failure(_dropped())
    assert is_transient_call_failure(_status(503))
    assert is_transient_call_failure(_status(429))
    assert is_transient_call_failure(TextServiceError("stream ended early", after_send=True))
    # A 4xx comes back the same: text's REASONING_BUDGET_EXHAUSTED is a 422.
    assert not is_transient_call_failure(_status(422))
    assert not is_transient_call_failure(_status(400))
    assert not is_transient_call_failure(TextServiceError("text generate failed: 422"))
    assert not is_transient_call_failure(RuntimeError("bug"))


@pytest.mark.parametrize("error", [_dropped, lambda: _status(503)])
async def test_a_transient_failure_is_retried_once_on_the_same_candidate(error) -> None:
    calls = 0

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise error()
        return NoteCallResult(content=_answer(list(request.section_keys)))

    generate = walk_attempts([PRIMARY], call, allows_another=lambda: True)
    with capture_logs() as events:
        await generate(
            NoteCallRequest(
                call_id="g1",
                call_index=1,
                section_keys=("subjective",),
                system=None,
                user="u",
                max_tokens=900,
            )
        )
    assert calls == 2
    retry = [e for e in events if e["event"] == "harness.note_plan.call_retry"]
    assert len(retry) == 1 and retry[0]["cause"] == "transient"


async def test_reasoning_budget_exhausted_is_never_re_posted() -> None:
    calls = 0

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        nonlocal calls
        calls += 1
        raise _status(422)

    generate = walk_attempts([PRIMARY], call, allows_another=lambda: True)
    with pytest.raises(Exception):  # noqa: B017,PT011 — the walk's carrier
        await generate(
            NoteCallRequest(
                call_id="g1",
                call_index=1,
                section_keys=("plan",),
                system=None,
                user="u",
                max_tokens=900,
            )
        )
    assert calls == 1


# ---------------------------------------------------------------------------------------------
# Partial notes
# ---------------------------------------------------------------------------------------------


def _plan(*, repair_passes: int = 0) -> NotePlanV1:
    raw = _raw(GROUPS)
    raw["coverage"]["repairPasses"] = repair_passes
    return NotePlanV1.model_validate(raw)


def _failing(*failed_call_ids: str, error: BaseException | None = None):
    async def generate(request: NoteCallRequest) -> NoteCallResult:
        if request.call_id in failed_call_ids:
            raise error or RuntimeError("engine down")
        return NoteCallResult(content=_answer(list(request.section_keys)), stats={})

    return generate


async def test_one_failed_group_leaves_a_placeholder_and_a_gap_not_a_failed_note() -> None:
    plan = _plan()
    execution = await execute_plan(plan, system=None, user_prefix="P", generate=_failing("g2"))

    note = execution.document["case_note"]
    # The good group's sections are there; the failed group's are a placeholder line each.
    assert "Allergic to penicillin" in note
    assert note.count(SECTION_NOT_GENERATED_MARKER) == 2
    assert execution.failed_section_keys == ("assessment", "plan")
    gaps = [g for g in execution.coverage.gaps if "could not be generated" in g.detail]
    assert [(g.kind, g.section_key) for g in gaps] == [
        ("ungrounded", "assessment"),
        ("ungrounded", "plan"),
    ]
    assert all("Regenerate this section" in g.detail for g in gaps)
    assert execution.coverage.status == "gaps"
    # The failed call is still on the run record.
    assert [r.call_id for r in execution.records if r.error is not None] == ["g2"]
    stats = note_run_stats(plan, execution)
    assert stats["failed_group_count"] == 1
    assert stats["failed_section_count"] == 2


async def test_the_one_repair_call_may_write_the_failed_sections() -> None:
    plan = _plan(repair_passes=1)
    seen: list[NoteCallRequest] = []

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        seen.append(request)
        if request.call_id == "g2":
            raise RuntimeError("engine down")
        return NoteCallResult(content=_answer(list(request.section_keys)), stats={})

    execution = await execute_plan(plan, system=None, user_prefix="P", generate=generate)

    repair = next(r for r in seen if r.kind == "repair")
    assert {"assessment", "plan"} <= set(repair.section_keys)
    assert SECTION_NOT_GENERATED_MARKER not in execution.document["case_note"]
    assert "amlodipine" in execution.document["case_note"]
    assert not [g for g in execution.coverage.gaps if "could not be generated" in g.detail]


async def test_a_note_whose_every_group_failed_still_fails() -> None:
    with pytest.raises(NotePlanCallFailed):
        await execute_plan(_plan(), system=None, user_prefix="P", generate=_failing("g1", "g2"))


async def test_a_guardrail_refusal_still_fails_the_plan_for_the_hold() -> None:
    blocked = TextGuardrailBlocked(
        kind="blocked", status_code=422, notice=None, evaluation_ids=[], error_code=None
    )
    with pytest.raises(NotePlanCallFailed):
        await execute_plan(
            _plan(), system=None, user_prefix="P", generate=_failing("g2", error=blocked)
        )


async def test_a_single_call_plan_fails_as_before() -> None:
    plan = NotePlanV1.model_validate(_raw("single_pass_two_encounters"))
    with pytest.raises(NotePlanCallFailed):
        await execute_plan(plan, system=None, user_prefix="P", generate=_failing("c1"))


# ---------------------------------------------------------------------------------------------
# The no-plan finalizer's redaction marker (S1 sections-only answers)
# ---------------------------------------------------------------------------------------------


def test_a_sections_only_answer_counts_its_placeholders() -> None:
    from harness.temporal.interpreter.nodes.core import _redaction_audit

    applied, manifest = _redaction_audit(
        {"data": {"case_note": "Seen with [NAME] at [LOCATION]; [NAME] agreed. BP 120/80 [S7]."}}
    )
    assert applied is True
    assert manifest == {
        "source": "core.agent",
        "labelCounts": {"NAME": 2, "LOCATION": 1},
        "total": 3,
    }


def test_a_sections_only_answer_without_placeholders_redacted_nothing() -> None:
    from harness.temporal.interpreter.nodes.core import _redaction_audit

    applied, manifest = _redaction_audit({"data": {"case_note": "BP 120/80 [S7]."}})
    assert applied is False
    assert manifest == {"source": "core.agent", "labelCounts": {}, "total": 0}


def test_a_listed_redaction_contract_is_still_read() -> None:
    from harness.temporal.interpreter.nodes.core import _redaction_audit

    data: dict[str, Any] = {"case_note": "x", "redactions": [{"text": "", "label": "NAME"}]}
    assert _redaction_audit({"data": data})[0] is True


# ---------------------------------------------------------------------------------------------
# The governed finalizer stores the partial note
# ---------------------------------------------------------------------------------------------


async def test_the_governed_finalizer_stores_a_partial_note_and_logs_it(monkeypatch) -> None:
    from harness.tests.unit.note_plan import test_governed_fallback_task1045 as governed

    class _SecondGroupDown(governed._Text):
        async def generate(self, **kwargs: Any):  # type: ignore[override]
            if kwargs["prompt"].endswith("Write only these sections: Assessment, Plan."):
                self.calls.append(kwargs)
                raise TextServiceError("text generate failed: 400 Bad Request")
            return await super().generate(**kwargs)

    monkeypatch.setattr(governed, "_Text", _SecondGroupDown)
    with capture_logs() as events:
        result, _text, _producer, _cap, persisted = await governed._run(
            monkeypatch, chain=[], down=set(), protocol=None
        )

    assert result.status == "SUCCEEDED", result.reason
    assert len(persisted) == 1
    assert SECTION_NOT_GENERATED_MARKER in persisted[0].content
    partial = [e for e in events if e["event"] == "harness.note_plan.partial_note"]
    assert [e["call_id"] for e in partial if e["call_kind"] == "call"] == ["g2"]


def _reasoning_exhausted() -> TextServiceError:
    request = httpx.Request("POST", "http://text/api/v1/generate")
    response = httpx.Response(
        422,
        request=request,
        json={"error_code": "REASONING_BUDGET_EXHAUSTED", "message": "reasoning ate the budget"},
    )
    return _chained(
        "text generate failed: 422",
        httpx.HTTPStatusError("422", request=request, response=response),
    )


async def test_reasoning_budget_exhausted_does_not_walk_to_another_candidate() -> None:
    """Coordinator note (lane L-C): text already retried once with a raised cap; the same model on
    another candidate would think the same way. The group fails (and degrades the note)."""
    tried: list[str] = []

    async def call(request: NoteCallRequest, attempt: PlanAttempt, index: int) -> NoteCallResult:
        tried.append(attempt.provider)
        raise _reasoning_exhausted()

    generate = walk_attempts(
        [PRIMARY, PlanAttempt(provider="vllm", model="gemma")], call, allows_another=lambda: True
    )
    with pytest.raises(Exception):  # noqa: B017,PT011 — the walk's carrier
        await generate(
            NoteCallRequest(
                call_id="g2",
                call_index=2,
                section_keys=("plan",),
                system=None,
                user="u",
                max_tokens=900,
            )
        )
    assert tried == ["lmstudio"]


async def test_a_group_whose_reasoning_ate_its_budget_degrades_the_note() -> None:
    plan = _plan()
    execution = await execute_plan(
        plan, system=None, user_prefix="P", generate=_failing("g2", error=_reasoning_exhausted())
    )
    assert execution.failed_section_keys == ("assessment", "plan")
