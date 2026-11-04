"""The fallback walk of ONE NotePlan call — the chain ``generate`` and ``core.agent`` walk,
narrowed to the candidates the PLAN fits.

The plan was budgeted against one model: its blocks, call split and output caps were counted
against that model's declared context window and tokenizer. A candidate that serves the SAME model
through another provider or connection (the platform default of a tenant's own key, a second
engine) fits the plan exactly, and is walked like any fallback. TASK-1150: a candidate on ANOTHER
model is walked only when it declares a context length of at least the window the plan was compiled
against (``plan.budget.context_window``); a smaller one could only overflow, and an undeclared one
is not assumed to fit.

Same rules as the other two walkers: switch only on a ``TextServiceError``, never START a
candidate the activity budget cannot fit, and report every leg that lost so its step is
recorded. The walk is per call: each section group switches on its own.

TASK-1068 (owner decision 2026-10-14, reverses the TASK-995 no-reissue rule for THIS case): a
call that TIMED OUT after dispatch — the Text client's read timeout or the governor's per-call
``LlmCallTimeout`` — is re-issued ONCE on the same candidate before the walk moves on. Same
candidate and index means the same idempotency key, so a generation Text finished after the
client gave up is answered from Text's cache rather than written twice. One retry per call,
never per candidate, and only when the activity budget can still fit it.

TASK-1069 P-5 (owner decision 2026-10-17, high error tolerance) widens that ONE retry to every
TRANSIENT failure (:func:`is_transient_call_failure`): a dropped connection, a 5xx / 429 / 408, a
stream that ended early. Both callers now key every call on the plan, so a re-issue is answered
from Text's cache when the first generation finished. A 4xx is never re-issued — it would come back
the same (text's 422 ``REASONING_BUDGET_EXHAUSTED`` included: it already retried inside text).
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from time import monotonic
from typing import Any

import httpx
import structlog

from harness.services.note_plan.executor import (
    GenerateFn,
    NoteCallAttemptsLost,
    NoteCallRequest,
    NoteCallResult,
)
from harness.services.note_plan.models import NotePlanV1
from harness.services.text_client import TextGuardrailBlocked, TextServiceError
from harness.temporal.interpreter.nodes._text_fallback import (
    TextFallbackCandidate,
    wire_provider,
)

_LOGGER = structlog.get_logger(__name__)


def is_call_timeout(exc: BaseException) -> bool:
    """A call lost to a TIMEOUT after its prompt was dispatched — the one failure re-issued once.

    ``TextClient`` raises ``TextServiceError(after_send=True)`` chained from the transport's
    ``httpx.TimeoutException`` (the client read timeout) or the governor's ``LlmCallTimeout``.
    A dropped connection, a 4xx/5xx or a stream that ended early is NOT a timeout.
    """
    if not isinstance(exc, TextServiceError) or not exc.after_send:
        return False
    return isinstance(exc.__cause__, httpx.TimeoutException | TimeoutError)


#: Status codes a re-issue can fix (the rest of 4xx comes back the same).
_RETRYABLE_STATUS = frozenset({408, 429})


def is_transient_call_failure(exc: BaseException) -> bool:
    """A call failure the one per-call retry may fix (TASK-1069 P-5).

    A timeout after dispatch (:func:`is_call_timeout`); a 5xx, 429 or 408 answer; a transport
    failure (a dropped connection, before or after dispatch); a stream that ended without its
    terminal frame. NOT a 4xx (``REASONING_BUDGET_EXHAUSTED`` is a 422), and not an error with no
    cause that never reached Text (a refusal flattened into a message).
    """
    if not isinstance(exc, TextServiceError):
        return False
    if is_call_timeout(exc):
        return True
    cause = exc.__cause__
    if isinstance(cause, httpx.HTTPStatusError):
        status = cause.response.status_code
        return status >= 500 or status in _RETRYABLE_STATUS
    if isinstance(cause, httpx.TransportError):
        return True
    return exc.after_send


#: apps/text's 422 ``error_code`` for a reasoning-off call whose budget went to reasoning (L-C R-1).
REASONING_BUDGET_EXHAUSTED = "REASONING_BUDGET_EXHAUSTED"


def is_reasoning_budget_exhausted(exc: BaseException) -> bool:
    """Text's 422 ``REASONING_BUDGET_EXHAUSTED``: the model reasoned its budget away although
    reasoning was off, after text's own raised-cap retry. A MODEL behaviour — the same model on
    another candidate would do the same — so the call is neither re-issued nor walked on."""
    cause = getattr(exc, "__cause__", None)
    if not isinstance(exc, TextServiceError) or not isinstance(cause, httpx.HTTPStatusError):
        return False
    if cause.response.status_code != 422:
        return False
    try:
        body = cause.response.json()
    except ValueError:
        return False
    return isinstance(body, dict) and REASONING_BUDGET_EXHAUSTED in (
        body.get("error_code"),
        body.get("code"),
        body.get("errorCode"),
    )


@dataclass(frozen=True)
class PlanAttempt:
    """One candidate a plan call may run on (credential carried, never logged)."""

    provider: str
    model: str
    funding_tier: str | None = None
    deployment_kind: str | None = None
    provider_override: dict[str, Any] | None = None


@dataclass(frozen=True)
class FailedLeg:
    attempt: PlanAttempt
    #: 0-based position in the walk (0 = the plan's own model on its own provider).
    index: int
    started_at: datetime
    ended_at: datetime
    error: BaseException


AttemptFn = Callable[[NoteCallRequest, PlanAttempt, int], Awaitable[NoteCallResult]]


def _unfit_reason(plan: NotePlanV1, candidate: TextFallbackCandidate) -> str | None:
    """Why this candidate cannot serve the plan, or ``None``. The plan's own model always fits."""
    if candidate.model_slug == plan.model.slug:
        return None
    if candidate.context_length is None:
        return "context_length_unknown"
    if candidate.context_length < plan.budget.context_window:
        return "context_too_small"
    return None


def plan_attempts(
    plan: NotePlanV1, primary: PlanAttempt, chain: Sequence[TextFallbackCandidate]
) -> list[PlanAttempt]:
    """``primary`` then every chain candidate the plan fits, in chain order.

    A candidate with no wire provider or model id is dropped (it could only fail), as is one
    identical to an attempt already listed, or one on another model the plan does not fit
    (:func:`_unfit_reason`, logged).
    """
    attempts = [primary]
    for candidate in chain:
        provider = wire_provider(candidate.provider)
        if not provider or not candidate.model:
            continue
        reason = _unfit_reason(plan, candidate)
        if reason is not None:
            _LOGGER.warning(
                "harness.note_plan.candidate_dropped",
                model_slug=candidate.model_slug,
                reason=reason,
                context_length=candidate.context_length,
                plan_context_window=plan.budget.context_window,
            )
            continue
        attempt = PlanAttempt(
            provider=provider,
            model=candidate.model,
            funding_tier=candidate.funding_tier,
            deployment_kind=candidate.deployment_kind,
            provider_override=candidate.provider_override,
        )
        if any(
            (a.provider, a.model, a.provider_override)
            == (attempt.provider, attempt.model, attempt.provider_override)
            for a in attempts
        ):
            continue
        attempts.append(attempt)
    return attempts


def walk_attempts(
    attempts: Sequence[PlanAttempt],
    call: AttemptFn,
    *,
    allows_another: Callable[[], bool],
    chain_allows: Callable[[float], bool] | None = None,
    on_attempt: Callable[[PlanAttempt, int], Awaitable[None]] | None = None,
) -> GenerateFn:
    """The executor's ``generate``: each call tries ``attempts`` in order.

    The first candidate always runs; a later one only while ``allows_another()`` (the activity
    budget). A call that failed transiently (:func:`is_transient_call_failure`) is re-issued once
    on the same candidate first — once per call, budget permitting, and logged either way
    (``harness.note_plan.call_retry`` / ``…call_retry_skipped``). When every allowed candidate lost, :class:`NoteCallAttemptsLost` carries the last
    error — the one retry-safety is judged on — and the legs lost before it.

    ``chain_allows`` (TASK-1150 AC-23) is the tenant's time limit, given when this call's walk
    started. Each call has its own clock: the calls of a plan run in parallel and may wait for a
    slot, and that wait is not the walk.
    """
    if not attempts:
        raise ValueError("a plan call needs at least one candidate")

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        lost: list[FailedLeg] = []
        retried = False
        walk_started = monotonic()

        def may_start() -> bool:
            return allows_another() and (chain_allows is None or chain_allows(walk_started))

        for index, attempt in enumerate(attempts):
            if index > 0 and not may_start():
                break
            while True:
                if on_attempt is not None:
                    await on_attempt(attempt, index)
                started = datetime.now(UTC)
                try:
                    result = await call(request, attempt, index)
                except TextGuardrailBlocked:
                    # TASK-1050 — a guardrail refusal is a policy verdict (or a privacy outage),
                    # not a provider outage: every candidate is screened against the same policy,
                    # so the call stops here and the caller holds it.
                    raise
                except TextServiceError as exc:
                    lost.append(FailedLeg(attempt, index, started, datetime.now(UTC), exc))
                    if is_reasoning_budget_exhausted(exc):
                        raise NoteCallAttemptsLost(exc, attempt, tuple(lost[:-1])) from exc
                    if retried or not is_transient_call_failure(exc):
                        break
                    retried = True
                    if not may_start():
                        _log_retry(
                            "harness.note_plan.call_retry_skipped",
                            request,
                            attempt,
                            exc,
                            reason="budget",
                        )
                        break
                    _log_retry("harness.note_plan.call_retry", request, attempt, exc)
                    continue
                return replace(result, attempt=attempt, failed_legs=tuple(lost))
        last = lost[-1]
        raise NoteCallAttemptsLost(last.error, last.attempt, tuple(lost[:-1]))

    return generate


def _log_retry(
    event: str,
    request: NoteCallRequest,
    attempt: PlanAttempt,
    error: TextServiceError,
    **extra: Any,
) -> None:
    """One line per retried call: the retry it gets, or why it gets none. PHI-free: ids,
    candidate and our own error type only (the message is ours, but the cause is not logged)."""
    _LOGGER.warning(
        event,
        call_id=request.call_id,
        call_kind=request.kind,
        attempt=2,
        cause="timeout" if is_call_timeout(error) else "transient",
        error_type=type(error).__name__,
        timeout_type=type(error.__cause__).__name__,
        provider=attempt.provider,
        model=attempt.model,
        **extra,
    )
