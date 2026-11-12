"""Internal judge endpoint — LLM judgement for the safety plane.

``apps/guardrail`` owns policy (thresholds, criteria, taxonomy, verdict shape,
fail-closed posture) and delegates the actual LLM call here. That delegation must
not close the cycle the public path already has:

    PUBLIC   caller -> POST /generate -> guardrail gate (fail-closed) -> provider
    INTERNAL guardrail -> POST /generate/internal/judge -> provider

The judge lane is separated from the public lane along three axes, all
structural rather than conventional:

* **Route.** A distinct path, NOT a flag on the ``/generate`` body. The bypass
  cannot be reached by shaping a public request; it is reachable only by hitting
  a different URL, which the gateway does not proxy.
* **Gate.** This module names neither the guardrail client nor its dependency
  provider, and the handler runs inside ``judge_scope()`` so the shared gate
  helper (``services/egress.run_inbound_gate``) raises
  ``GuardrailRecursionError`` if a future edit ever routes it here.
* **Resources.** Its own semaphore and circuit breaker per provider
  (``app.state.judge_semaphores`` / ``judge_circuit_breakers``, sized by
  `AiRuntimeProfile`, floored by `JUDGE_LANE_FLOOR`). A saturated user-facing
  pool cannot starve a judgement, and a wedged judgement cannot consume the
  user-facing budget. The judge lane also
  deliberately consults NO rate limiter and NO shared request queue: a tenant that
  has exhausted its own generation rate limit must not be able to throttle the
  safety plane. It does wait for its own permit, in a BOUNDED queue (TASK-1059
  OD-6, :func:`acquire_judge_permit`): shedding the moment every slot was busy
  failed whole validations under ordinary bursts (TASK-1058 RC-3), while a full
  queue is still a fast 503.

What the judge lane deliberately does NOT do: no task manager (a judgement has
no streaming/polling lifecycle), no idempotency cache (guardrail's verdict cache
sits in front of it), no retry loop (guardrail's client owns the retry budget and
its fail-closed verdict), and no shutdown rejection (a judge call only ever
serves an ALREADY-ADMITTED public generation — refusing it during drain would
fail that in-flight request closed for no benefit).

Metering: a judgement's tokens are safety-plane spend, not the tenant's
generation spend, and ride back to the billing plane on guardrail's verdict
rather than on the tenant's ``/generate`` response. ``cost_basis`` is DERIVED
from the funding tier of the credential that served the call (the same
``_credential_attribution`` derivation the public path uses) and is never stamped
here.
"""

from __future__ import annotations

import asyncio
import time
import uuid
import weakref
from typing import Any, Literal

import structlog.contextvars
from fastapi import APIRouter, Depends, Header, HTTPException
from hope_obs import bind_agent_slug
from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, model_validator

# The funding derivation and the stats coercion are imported, not re-implemented:
# a second copy of `_credential_attribution` is exactly how a call site starts
# stamping its own attribution.
from text.api.endpoints.generate import _coerce_stats, _credential_attribution, _extract_usage
from text.core.defaults import PENALTY_NEUTRAL
from text.core.dependencies import (
    get_app_state,
    get_judge_circuit_breakers,
    get_judge_semaphores,
    get_provider_registry,
    get_runtime_limits,
)
from text.core.exceptions import (
    CircuitOpenError,
    ConcurrencyLimitError,
    JudgeProviderNotLocalError,
    ProviderCredentialsError,
)
from text.core.exceptions import (
    ProviderNotFoundError as DomainProviderNotFoundError,
)
from text.core.exceptions import (
    ProviderTimeoutError as DomainProviderTimeoutError,
)
from text.core.locality import CLOUD, resolve_locality
from text.core.logging import get_logger
from text.core.runtime_defaults import LaneBudget
from text.models.requests import (
    MAX_PROMPT_CHARS,
    GenerateRequest,
    ProviderLocalityStamp,
    ProviderOverride,
    ResponseFormat,
    RetryConfig,
)
from text.models.responses import ErrorResponse
from text.models.stats import GenerationStats, degraded_stats
from text.models.usage import (
    UsageDetail,
    build_usage_detail,
    engine_ms_from_stats,
    raw_usage_from_stats,
)
from text.providers.base import ProviderNotFoundError, ProviderRegistry
from text.providers.pool import count_provider_bytes
from text.routing.usage import funding_label
from text.services.circuit_breaker import CircuitBreaker
from text.services.judge_guard import judge_scope
from text.services.resizable_semaphore import ResizableSemaphore
from text.services.runtime_limits import _resize, lane_budget

logger = get_logger(__name__)

router = APIRouter(tags=["judge"])


class JudgeChatTurn(BaseModel):
    """One chat turn of a `native_chat` judgement (user, or assistant for response moderation)."""

    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(..., max_length=MAX_PROMPT_CHARS)


class JudgeRequest(BaseModel):
    """One judgement call, as the safety plane issues it.

    Deliberately its own model rather than a subclass of ``GenerateRequest``: the
    public request contract must be free to grow (streaming, fallback routing,
    multimodal parts, idempotency) without any of it silently appearing on an
    internal safety-plane wire.

    ``provider`` and ``model`` are both REQUIRED — selection is fail-closed
    across this service, and the caller (guardrail) has already resolved them
    from ``AiRoutingPolicy``, tenant row first.
    """

    # Required for `json_schema` (the default); refused for `native_chat`, whose content is
    # `messages` (enforced by `_protocol_shape`).
    prompt: str | None = Field(default=None, min_length=1, max_length=MAX_PROMPT_CHARS)
    system_prompt: str | None = Field(default=None, max_length=MAX_PROMPT_CHARS)
    provider: str = Field(..., min_length=1)
    model: str = Field(..., min_length=1)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    max_tokens: int | None = Field(default=None, ge=1)
    top_p: float | None = Field(default=None, ge=0.0, le=1.0)
    # Structured verdicts: guardrail pins a JSON schema so it parses a shape
    # rather than prose.
    response_format: ResponseFormat | None = None
    # Tenant BYO credential, gateway-resolved and forwarded VERBATIM by guardrail
    # (which never decrypts, stores or logs it). Honoured exactly as on the
    # public path — the adapters read it off the request.
    provider_overrides: dict[str, ProviderOverride] | None = None
    # TASK-1035 — the judge sees UNREDACTED text, so it runs on a local provider
    # only. Same stamp and same rules as `/generate` (`core/locality.py`); absent ⇒
    # only an engine-served provider is local.
    provider_locality: dict[str, ProviderLocalityStamp] | None = None
    # TASK-1050 W5 (README §12.2, owner 2026-10-07) — `JudgeRequestProtocol` in
    # `@arcaai/types` (`guardrail-judge-model.ts`). `json_schema` (absent) is the criteria
    # path exactly as before. `native_chat` is a generative guard fine-tuned to its OWN chat
    # template (Qwen3Guard-Gen): the caller's turns go to the engine verbatim, with NO system
    # prompt and NO `response_format`, and the engine applies the model's template — for LM
    # Studio the GGUF-embedded `tokenizer.chat_template`, so no template is built here.
    protocol: Literal["json_schema", "native_chat"] = "json_schema"
    messages: list[JudgeChatTurn] | None = None
    # TASK-1179: the agent whose generation is being screened. Attribution only: it names the
    # request's log lines (`agentSlug`) and selects nothing.
    agent_slug: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def _protocol_shape(self) -> JudgeRequest:
        if self.protocol == "json_schema":
            if self.messages is not None:
                raise ValueError("messages is only accepted with protocol 'native_chat'")
            if self.prompt is None:
                raise ValueError("prompt is required")
            return self
        if self.prompt is not None or self.system_prompt is not None:
            raise ValueError(
                "protocol 'native_chat' takes messages only (no prompt, no system_prompt)"
            )
        if self.response_format is not None:
            raise ValueError("protocol 'native_chat' takes no response_format")
        roles = [turn.role for turn in self.messages or []]
        if roles not in (["user"], ["user", "assistant"]):
            raise ValueError(
                "protocol 'native_chat' takes [user] (prompt moderation) or "
                "[user, assistant] (response moderation)"
            )
        if not (self.messages or [])[-1].content.strip():
            raise ValueError("the moderated (last) turn must not be blank")
        return self


class _NativeChatGenerateRequest(GenerateRequest):
    """The provider-adapter request for a `native_chat` judgement.

    The turns ride as a PRIVATE attribute, so they can never be set from a wire body: the
    public `/generate` contract (`GenerateRequest`) gains no field, and a public request
    always answers `native_chat_messages` with `None`. The OpenAI-wire adapter reads it in
    `_build_messages` (`providers/openai_compat.py`).
    """

    _native_chat_messages: list[dict[str, str]] = PrivateAttr(default_factory=list)

    @property
    def native_chat_messages(self) -> list[dict[str, str]]:
        return [dict(turn) for turn in self._native_chat_messages]


def native_chat_generate_request(
    turns: list[dict[str, str]],
    *,
    provider: str,
    model: str,
    temperature: float | None,
    max_tokens: int | None,
    top_p: float | None = None,
    provider_overrides: dict[str, ProviderOverride] | None = None,
) -> GenerateRequest:
    """The adapter request for one `native_chat` judgement (same lane pins as `json_schema`)."""
    request = _NativeChatGenerateRequest(
        # `prompt` is the moderated (last) turn: it is what size checks and spans see. The
        # adapter sends `native_chat_messages`, never `prompt` on its own.
        prompt=turns[-1]["content"],
        system_prompt=None,
        provider=provider,
        model=model,
        temperature=temperature,
        max_tokens=max_tokens,
        top_p=top_p,
        frequency_penalty=PENALTY_NEUTRAL,
        presence_penalty=PENALTY_NEUTRAL,
        stream=False,
        response_format=None,
        retry_config=RetryConfig(max_retries=0, retry_on=[]),
        provider_overrides=provider_overrides,
    )
    request._native_chat_messages = [
        {"role": turn["role"], "content": turn["content"]} for turn in turns
    ]
    return request


def _supports_native_chat(provider: Any) -> bool:
    """Declared on the adapter CLASS (`SUPPORTS_NATIVE_CHAT`); absent ⇒ not supported."""
    return getattr(type(provider), "SUPPORTS_NATIVE_CHAT", False) is True


class JudgeResponse(BaseModel):
    """The judgement, unparsed.

    ``text`` returns the model's raw output; INTERPRETING it (verdict, labels,
    thresholds, fail-closed defaults) is guardrail's job and stays there.
    """

    content: str
    reasoning: str | None = None
    provider: str
    model: str
    latency_ms: int
    finish_reason: str
    stats: GenerationStats
    # Ride-back for the billing plane. Guardrail forwards this verbatim on its
    # verdict; `models/usage.guardrail_usage_from_verdict` lifts it back onto the
    # `/generate` response that triggered the judgement.
    usage_detail: UsageDetail


def _ensure_semaphore(
    semaphores: dict[str, ResizableSemaphore], provider: str, budget: LaneBudget
) -> ResizableSemaphore:
    """The judge lane's permit for ``provider``, created on first use.

    Created lazily rather than read with ``.get()``: a missing entry must never
    degrade to "unbounded", and it must NEVER fall back to the user-facing
    semaphore — that would silently re-couple the two budgets.

    Created once, but NOT sized once (TASK-1031 D-3): an existing semaphore is
    moved to the current budget on every call, so a served change — e.g.
    `lmStudio.serving.parallel` — applies without a restart. Same object, so
    in-flight permits stay accounted and a shrink never revokes one.
    """
    semaphore = semaphores.get(provider)
    if semaphore is None:
        semaphore = ResizableSemaphore(budget.max_concurrent)
        semaphores[provider] = semaphore
    else:
        _resize(provider, semaphore, budget.max_concurrent)
    return semaphore


#: Callers waiting for a judge permit, per semaphore (TASK-1059 OD-6). Keyed by the semaphore
#: itself, which lives for the process (or the test app) that owns it.
_JUDGE_WAITING: weakref.WeakKeyDictionary[ResizableSemaphore, int] = weakref.WeakKeyDictionary()


async def acquire_judge_permit(
    semaphore: ResizableSemaphore, budget: LaneBudget, provider: str
) -> None:
    """Take one judge permit, waiting in a BOUNDED queue (TASK-1059 OD-6, RC-3).

    A free permit is taken at once. Otherwise the call waits up to ``acquire_timeout_s``,
    but only while fewer than ``queue_max_size`` callers are already waiting: a call that
    finds the queue full is refused immediately with ``CONCURRENCY_LIMIT`` (503), and so is
    one whose wait runs out. Guardrail then retries that one window on its own; the lane
    never grows an unbounded backlog of judgements.
    """
    waiting = _JUDGE_WAITING.get(semaphore, 0)
    if semaphore.in_flight >= semaphore.limit and waiting >= budget.queue_max_size:
        raise ConcurrencyLimitError("Judge lane queue is full — try again later", provider=provider)
    _JUDGE_WAITING[semaphore] = waiting + 1
    try:
        await asyncio.wait_for(semaphore.acquire(), timeout=budget.acquire_timeout_s)
    except TimeoutError:
        raise ConcurrencyLimitError(
            "Judge lane is at capacity — try again later", provider=provider
        ) from None
    finally:
        _JUDGE_WAITING[semaphore] -= 1


def _ensure_breaker(
    breakers: dict[str, CircuitBreaker], provider: str, budget: LaneBudget
) -> CircuitBreaker:
    """The judge lane's breaker for ``provider``, created on first use."""
    breaker = breakers.get(provider)
    if breaker is None:
        breaker = CircuitBreaker(
            failure_threshold=budget.failure_threshold,
            recovery_timeout=budget.recovery_timeout_s,
        )
        breakers[provider] = breaker
    return breaker


@router.post(
    "/generate/internal/judge",
    response_model=JudgeResponse,
    responses={
        404: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
        502: {"model": ErrorResponse},
        503: {"model": ErrorResponse},
    },
)
async def judge(
    request_body: JudgeRequest,
    registry: ProviderRegistry = Depends(get_provider_registry),
    judge_semaphores: dict[str, ResizableSemaphore] = Depends(get_judge_semaphores),
    judge_breakers: dict[str, CircuitBreaker] = Depends(get_judge_circuit_breakers),
    # Live control-plane state — the judge lane's budget is one `(provider,
    # lane="judge")` AiRuntimeProfile row now, not the `TEXT_JUDGE_*` block.
    app_state: Any = Depends(get_app_state),
    # Refreshes the control-plane snapshot (cached; never raises) so the judge
    # lane's budget tracks a served change even when no `/generate` call has
    # refreshed it (TASK-1031 D-3). The returned timeouts are user-lane values.
    _runtime_limits: dict[str, int] = Depends(get_runtime_limits),
    x_tenant_id: str | None = Header(default=None, alias="X-Tenant-Id"),
) -> JudgeResponse:
    """Run one safety-plane judgement on the isolated judge pool.

    Auth is the standard ``X-Service-Token`` middleware posture (this path is not
    in ``EXEMPT_PATHS``; an empty configured token keeps the documented dev
    bypass). There is no public exposure: the gateway proxies ``/generate``, not
    this path.
    """
    bind_agent_slug(request_body.agent_slug)
    with judge_scope():
        return await _run_judge(
            request_body,
            registry=registry,
            judge_semaphores=judge_semaphores,
            judge_breakers=judge_breakers,
            app_state=app_state,
            tenant_id=x_tenant_id,
        )


async def _run_judge(
    request_body: JudgeRequest,
    *,
    registry: ProviderRegistry,
    judge_semaphores: dict[str, ResizableSemaphore],
    judge_breakers: dict[str, CircuitBreaker],
    app_state: Any,
    tenant_id: str | None,
) -> JudgeResponse:
    provider_name = request_body.provider
    model = request_body.model
    if resolve_locality(provider_name, request_body.provider_locality) == CLOUD:
        # Refused BEFORE any budget, breaker or provider is touched.
        logger.warning("judge.refused_cloud_provider", provider=provider_name)
        raise JudgeProviderNotLocalError(provider_name)
    ctx = structlog.contextvars.get_contextvars()
    request_id = ctx.get("requestId")

    # Rebuilt as a GenerateRequest because that is the provider-adapter contract
    # (`LLMProvider.generate`). `retry_config` is pinned to zero retries: the
    # caller's client owns the retry budget and the fail-closed verdict, and a
    # second retry layer here would multiply the worst-case latency a public
    # generation waits behind.
    if request_body.protocol == "native_chat":
        generate_request = native_chat_generate_request(
            [turn.model_dump() for turn in request_body.messages or []],
            provider=provider_name,
            model=model,
            temperature=request_body.temperature,
            max_tokens=request_body.max_tokens,
            top_p=request_body.top_p,
            provider_overrides=request_body.provider_overrides,
        )
    else:
        generate_request = GenerateRequest(
            prompt=request_body.prompt or "",  # never None here: `_protocol_shape`
            system_prompt=request_body.system_prompt,
            provider=provider_name,
            model=model,
            temperature=request_body.temperature,
            max_tokens=request_body.max_tokens,
            top_p=request_body.top_p,
            # TASK-1001 OD-10 — a judgement NEVER takes a repetition penalty. The
            # platform default is for long-form notes; on a short classification it
            # biases the verdict tokens themselves (on llama.cpp-backed engines the
            # penalty window can include recent prompt tokens, so an answer word the
            # question contains can be pushed down). An explicit neutral value is a
            # caller's own value, so it wins over the served default and nothing is
            # sent (`core/defaults.resolve_request_defaults`).
            frequency_penalty=PENALTY_NEUTRAL,
            presence_penalty=PENALTY_NEUTRAL,
            stream=False,
            response_format=request_body.response_format,
            retry_config=RetryConfig(max_retries=0, retry_on=[]),
            provider_overrides=request_body.provider_overrides,
        )

    # ONE budget for this `(provider, judge)` pair — concurrency, acquire
    # timeout, call timeout and breaker thresholds together. `TEXT_JUDGE_*`
    # expressed the same four concepts as `TEXT_CB_*` and `TEXT_QUEUE_*` with
    # different numbers; the judge lane's SMALLER budget is the real distinction
    # and it survives as the lane's floor (`core/runtime_defaults.py`).
    budget = lane_budget(app_state, provider_name, "judge")

    breaker = _ensure_breaker(judge_breakers, provider_name, budget)
    if not breaker.allow_request():
        raise CircuitOpenError(
            "Judge lane temporarily unavailable (circuit open)",
            provider=provider_name,
        )

    try:
        provider = registry.get(provider_name)
    except ProviderNotFoundError:
        raise DomainProviderNotFoundError(
            f"Provider '{provider_name}' not found",
            provider=provider_name,
        ) from None

    if request_body.protocol == "native_chat" and not _supports_native_chat(provider):
        # Refused BEFORE a permit or a breaker failure: an adapter that cannot send raw turns
        # would silently flatten them onto one user prompt and judge the wrong conversation.
        raise HTTPException(
            status_code=422,
            detail={
                "code": "NATIVE_CHAT_UNSUPPORTED",
                "message": f"provider '{provider_name}' cannot serve protocol 'native_chat'",
            },
        )

    semaphore = _ensure_semaphore(judge_semaphores, provider_name, budget)
    # A bounded wait (OD-6): a full queue or an expired wait is a fast 503, and guardrail
    # retries that one window rather than failing the whole validation.
    await acquire_judge_permit(semaphore, budget, provider_name)

    start = time.monotonic()
    # DERIVED, never stamped: the funding tier AND the connection both come from the
    # one override entry that served (see `_credential_attribution`). Read BEFORE the
    # call because the byte counters below are labelled by the same answer.
    byok, connection_id = _credential_attribution(generate_request)
    try:
        # TASK-959 M-3/M-4 — a judgement is an inference call like any other, and
        # guardrail forwards this `usage_detail` verbatim, so what is not measured
        # here is lost for the whole safety plane.
        with count_provider_bytes(provider_name, funding=funding_label(byok)) as byte_counts:
            content, reasoning, gen_result = await asyncio.wait_for(
                provider.generate(generate_request),
                timeout=float(budget.timeout_s),
            )
        breaker.record_success()
        latency_ms = int((time.monotonic() - start) * 1000)

        # Best-effort, exactly as on the public path: a stats-mapping failure must
        # never fail a judgement whose tokens were already burned.
        stats: GenerationStats
        try:
            stats = _coerce_stats(
                gen_result, provider=provider_name, model=model, latency_ms=latency_ms
            )
        except Exception as exc:
            logger.warning("judge.stats_degraded", provider=provider_name, error=str(exc))
            stats = degraded_stats(provider=provider_name, model=model, total_ms=latency_ms)

        prompt_tokens, completion_tokens, total_tokens = _extract_usage(gen_result)
        usage_detail = build_usage_detail(
            # A judgement has no task lifecycle, but the billing plane keys its
            # ledger idempotency on `task_id`, so it must still be unique per call.
            task_id=f"judge-{uuid.uuid4().hex}",
            request_id=request_id,
            provider=provider_name,
            model=model,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            raw=raw_usage_from_stats(stats),
            # `cost_basis` follows from the funding tier of the credential that
            # actually served the call.
            byok=byok,
            connection_id=connection_id,
            total_ms=stats.total_ms,
            engine_ms=engine_ms_from_stats(stats),
            request_bytes=byte_counts.request_bytes if byte_counts.observed else None,
            response_bytes=byte_counts.response_bytes if byte_counts.observed else None,
        )

        logger.info(
            "judge.completed",
            provider=provider_name,
            model=model,
            tenant_id=tenant_id,
            latency_ms=latency_ms,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            cost_basis=usage_detail.cost_basis,
        )

        return JudgeResponse(
            content=content,
            reasoning=reasoning or None,
            provider=provider_name,
            model=model,
            latency_ms=latency_ms,
            finish_reason=stats.stop_reason_raw or stats.stop_reason or "stop",
            stats=stats,
            usage_detail=usage_detail,
        )
    except TimeoutError:
        breaker.record_failure()
        logger.error(
            "judge.timeout",
            provider=provider_name,
            model=model,
            timeout_s=budget.timeout_s,
        )
        raise DomainProviderTimeoutError(
            f"Judge call timed out after {budget.timeout_s}s " f"for provider '{provider_name}'.",
            provider=provider_name,
        ) from None
    except ProviderCredentialsError:
        # A config gap, not a provider-health failure — no breaker failure (it
        # would open a circuit for an engine that never handled a request). The
        # shared handler maps it to 503.
        raise
    except Exception as exc:
        breaker.record_failure()
        logger.error(
            "judge.failed",
            provider=provider_name,
            model=model,
            error=str(exc),
            exc_info=True,
        )
        raise HTTPException(
            status_code=502,
            detail="Judge call failed due to an internal error. Check server logs for details.",
        ) from exc
    finally:
        semaphore.release()
