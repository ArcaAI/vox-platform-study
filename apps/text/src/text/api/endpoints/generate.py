"""Text generation endpoint."""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from datetime import UTC, datetime
from typing import Any

import redis.asyncio as aioredis
import structlog.contextvars
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from hope_obs import bind_agent_slug
from opentelemetry import trace
from sse_starlette.sse import EventSourceResponse

from text.core.config import Settings
from text.core.connection import resolve_connection
from text.core.dependencies import (
    get_app_state,
    get_circuit_breakers,
    get_generation_audit_logger,
    get_guardrail_client,
    get_pool_health_tracker,
    get_provider_queues,
    get_provider_registry,
    get_provider_semaphores,
    get_rate_limiters,
    get_redis,
    get_runtime_limits,
    get_shutdown_manager,
    get_task_manager,
)
from text.core.dependencies import (
    get_settings as get_dep_settings,
)
from text.core.exceptions import (
    CircuitOpenError,
    ConcurrencyLimitError,
    EgressRefusedError,
    ProviderCredentialsError,
    ProviderUnavailableError,
    QueueTimeoutError,
    RateLimitError,
    ReasoningBudgetExhaustedError,
    ShutdownError,
)
from text.core.exceptions import (
    ProviderNotFoundError as DomainProviderNotFoundError,
)
from text.core.exceptions import (
    ProviderTimeoutError as DomainProviderTimeoutError,
)
from text.core.exceptions import (
    QueueFullError as DomainQueueFullError,
)
from text.core.locality import resolve_locality
from text.core.logging import get_logger
from text.core.metrics import (
    ACTIVE_GENERATIONS,
    CONCURRENT_REQUESTS,
    GENERATION_ERRORS,
    GENERATION_LATENCY,
    GENERATION_TOTAL,
    MODEL_INFERENCE_LATENCY,
    MODEL_RUNNING_INSTANCES,
    QUEUE_SIZE,
    QUEUE_WAIT_TIME,
    RATE_LIMIT_REJECTIONS,
    SERVICE_NAME,
    STOP_REASON_TOTAL,
    TOKENS_PER_SECOND,
    TOKENS_TOTAL,
)
from text.core.output_language_guard import (
    REPAIR_INSTRUCTION,
    REPAIR_OPERATION,
    GuardLabels,
    enforce_output_language,
    guard_config,
)
from text.core.runtime_defaults import (
    LANE_HEADER,
    LIVE_LANE,
    LM_STUDIO_PROVIDER,
    PROVIDER_TIMEOUT_FLOOR_S,
)
from text.core.telemetry import set_generation_span_attributes
from text.models.requests import (
    GenerateRequest,
    ReasoningPosture,
    item_refs_wire,
    region_items_wire,
)
from text.models.responses import (
    ErrorResponse,
    GenerateResponse,
    TokenUsage,
)
from text.models.stats import (
    GenerationStats,
    OutputLanguageStats,
    degraded_stats,
)
from text.models.task import TaskStatus
from text.models.usage import (
    UsageDetail,
    build_usage_detail,
    engine_ms_from_stats,
    raw_usage_from_stats,
)
from text.providers.base import ProviderNotFoundError, ProviderRegistry
from text.services.attempt_meter import STATUS_CANCELLED, AttemptMeter
from text.services.circuit_breaker import CircuitBreaker
from text.services.connection_limiters import limiters_for
from text.services.egress import (
    PLATFORM_TOKEN_SENTENCE,
    governed_directive_digest,
    prepare_egress,
    request_segments,
    run_inbound_gate,
    system_trust_for,
    verify_system_governance,
)
from text.services.external_guardrail import ExternalGuardrailClient
from text.services.generation_audit import GenerationAuditEvent, GenerationAuditLogger
from text.services.guardrail_notices import GuardrailOutcome, bind_guardrail_correlation
from text.services.lane_admission import acquire_live_permit, estimated_prompt_tokens
from text.services.output_gate import (
    OutputRejectedError,
    assemble_completion,
    gate_completion,
)
from text.services.pool_health import PoolHealthTracker
from text.services.pool_router import resolve_pool_route
from text.services.provider_queue import ProviderQueue, QueueFullError
from text.services.rate_limiter import RateLimitTracker, estimate_tokens
from text.services.resizable_semaphore import ResizableSemaphore
from text.services.retry_handler import (
    DEFAULT_RATE_LIMIT_RETRY_AFTER_S,
    INVALID_REQUEST_ERROR_TYPE,
    PROVIDER_UNAVAILABLE_ERROR_TYPE,
    RATE_LIMITED_ERROR_TYPE,
    RETRY_BUDGET_EXHAUSTED_CODE,
    calculate_backoff,
    counts_against_provider_health,
    is_egress_refusal,
    is_provider_invalid_request,
    is_provider_rate_limited,
    provider_error_code_from,
    retry_after_from,
    retry_budget_allows,
    should_retry,
)
from text.services.runtime_limits import (
    finalize_kv_ledger,
    lane_budget,
    live_lane_context,
    live_lane_queue_timeout_s,
    live_lane_semaphore,
)
from text.services.shutdown_manager import ShutdownManager
from text.services.task_manager import TaskManager

logger = get_logger(__name__)

_DEFAULT_TIMEOUT_S = 120.0

# How long a completed generation stays replay-cached under
# ``text:idem:{key}``. Bounded so Redis never grows unboundedly, and comfortably longer
# than any worker-crash → Temporal activity re-delivery window (the replay this dedups).
_IDEMPOTENCY_TTL_S = 86_400  # 24h

# Re-exported for import compatibility: these moved to `text.routing.usage`
# ( Wave 0.4) and are imported here by name so existing call sites and
# `from text.api.endpoints.generate import _x` keep resolving.
# Re-exported for import compatibility: the streaming path moved to
# `text.routing.streaming` ( Wave 0.4).
from text.api.endpoints.stream import (  # noqa: E402
    _PING_SECONDS as SSE_PING_SECONDS,
)
from text.api.endpoints.stream import (  # noqa: E402
    _SSE_HEADERS as SSE_HEADERS,
)
from text.api.endpoints.stream import (  # noqa: E402
    stream_generation,
)
from text.providers.pool import count_provider_bytes  # noqa: E402
from text.routing.hub import (  # noqa: E402
    get_generation_hub,
    resolve_generation_policy,
)
from text.routing.streaming import (  # noqa: E402, F401
    _CB_STATE_MAP,
    _run_streaming_generation,
    _update_cb_metric,
    run_generation_producer,
)
from text.routing.usage import (  # noqa: E402, F401
    _coerce_stats,
    _credential_attribution,
    _extract_stream_usage,
    _extract_usage,
    funding_label,
)

#: Streaming idempotency records live under their own prefix. The non-streaming
#: path caches a whole ``GenerateResponse`` under ``text:idem:``; a streaming
#: retry needs a generation id and a payload fingerprint instead, and two
#: different shapes must never share a key.
_STREAM_IDEM_PREFIX = "text:idem:stream:"


def _resolved_endpoint(request_body: GenerateRequest) -> str | None:
    """The base URL the request's resolved connection names, if any."""
    from text.core.connection import resolve_connection

    connection = resolve_connection(request_body)
    url = (getattr(connection, "base_url", None) or "").strip() if connection else ""
    return url or None


def _payload_fingerprint(request_body: GenerateRequest) -> str:
    """A stable hash of the request an idempotency key claims to identify.

    Excludes ``provider``, which the degrade-away-from-unhealthy router rewrites
    in place before this point: the same logical request rerouted to a healthy
    provider is still the same request, and fingerprinting the rewritten value
    would turn a successful failover into a spurious 409.
    """
    # TASK-1181: an absent `output_language` is left out, so a key minted before the field
    # existed fingerprints the same.
    excluded = {"provider"} | (
        {"output_language"} if request_body.output_language is None else set()
    )
    payload = request_body.model_dump(mode="json", exclude=excluded)
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


async def _resolve_stream_idempotency(
    redis_client: aioredis.Redis | None,
    idempotency_key: str | None,
    request_body: GenerateRequest,
    generation_id: str,
    tenant_id: str | None = None,
) -> str | None:
    """Map an Idempotency-Key to a generation id.

    Returns the id of an EXISTING generation when this key has been seen before,
    or ``None`` when this request should proceed as new. Raises **409
    ``idempotency_conflict``** when the key was reused with a different payload —
    the one case where silently returning the first generation would be a lie.

    Best-effort in exactly the same sense as the non-streaming cache above: no
    key or no Redis means "generate", because a dedup-store outage must degrade
    to a duplicate generation, never to a refused one.
    """
    if not idempotency_key or redis_client is None:
        return None

    # TASK-1035: tenant-scoped, so one tenant's key can never replay another's
    # (re-identified) generation.
    key = f"{_STREAM_IDEM_PREFIX}{tenant_id or '-'}:{idempotency_key}"
    fingerprint = _payload_fingerprint(request_body)
    record = json.dumps({"generation_id": generation_id, "fingerprint": fingerprint})

    try:
        # SET NX is what makes this a race-free claim rather than a
        # check-then-act: two concurrent retries of the same key cannot both
        # decide they are the first.
        claimed = await redis_client.set(key, record, nx=True, ex=3600)
        if claimed:
            return None
        existing = await redis_client.get(key)
    except Exception as exc:  # noqa: BLE001 — a dedup-store blip degrades to "generate"
        logger.warning(
            "generation.stream_idempotency_unavailable",
            cache_key=key,
            error=str(exc),
        )
        return None

    if existing is None:
        return None
    if isinstance(existing, bytes):
        existing = existing.decode()
    try:
        prior = json.loads(existing)
    except ValueError:
        return None

    if prior.get("fingerprint") != fingerprint:
        raise HTTPException(
            status_code=409,
            detail={
                "error": "idempotency_conflict",
                "message": (
                    "This Idempotency-Key was already used with a different request payload."
                ),
            },
        )
    return str(prior.get("generation_id") or generation_id)


def _get_provider_timeout(runtime_timeouts: dict[str, int], provider_name: str) -> float:
    """The per-provider request timeout, control-plane first.

    This used to read one of ten ``TEXT_<PROVIDER>_TIMEOUT_S`` env vars through a
    hand-maintained alias map — a map that silently dropped `ollama`, `openai`,
    `anthropic` and `vertex` onto a module default nobody noticed. Now there is
    one source (`AiRuntimeProfile` via `/internal/effective-config`) and one
    fallback (the resource-safety floor), so no provider can be missed by
    forgetting a dictionary entry.
    """
    served = runtime_timeouts.get(provider_name)
    return float(served) if served else float(PROVIDER_TIMEOUT_FLOOR_S)


def _repair_request(
    provider_request: GenerateRequest, note: str, max_tokens: int, *, cloud: bool
) -> GenerateRequest:
    """The TASK-1181 repair call: the original's provider, model, credential and output format.

    Built from ``provider_request`` (what the provider already received), so a cloud call keeps
    its pseudonymized posture: ``note`` is provider-side text, ``known_phi`` stays dropped, and
    the platform sentence that tells the model to copy placeholder tokens rides along. Temperature
    0 and reasoning OFF through the request posture (`core/reasoning.py`); a pinned
    ``extra.reasoning_effort`` would win over that posture, so it is not carried.
    """
    extra = {k: v for k, v in (provider_request.extra or {}).items() if k != "reasoning_effort"}
    return provider_request.model_copy(
        update={
            "system_prompt": (
                f"{REPAIR_INSTRUCTION}\n\n{PLATFORM_TOKEN_SENTENCE}"
                if cloud
                else REPAIR_INSTRUCTION
            ),
            "prompt": note,
            "content_parts": None,
            "known_phi": None,
            "temperature": 0.0,
            "top_p": None,
            "frequency_penalty": None,
            "presence_penalty": None,
            "max_tokens": max_tokens,
            "reasoning": ReasoningPosture(enabled=False),
            "extra": extra or None,
            "stream": False,
            "system_governance": None,
            "output_language": None,
        }
    )


def _is_live_lane(marker: str | None) -> bool:
    """Whether ``X-Hope-Lane`` names the live lane (TASK-1062); anything else is the user lane."""
    return isinstance(marker, str) and marker.strip().lower() == LIVE_LANE


#: `error_type` of a reasoning-off call whose budget went to reasoning (TASK-1069 R-1).
#: Not in any `retry_on`, so `should_retry` refuses it.
REASONING_BUDGET_EXHAUSTED_ERROR_TYPE = "reasoning_budget_exhausted"


def _classify_provider_failure(exc: BaseException) -> str:
    """The ``error_type`` for a provider exception: one verdict, two readers.

    The retry loop and the terminal ``except Exception`` arm both have to name
    the same failure, and before TASK-993 they each inlined the classification.
    Two copies of a three-way rule is how one of them ends up a branch behind
    the other.
    """
    if isinstance(exc, ProviderUnavailableError) or is_egress_refusal(exc):
        return PROVIDER_UNAVAILABLE_ERROR_TYPE
    if isinstance(exc, ReasoningBudgetExhaustedError):
        # TASK-1069 R-1 — the adapter already made its one raised-cap retry; a re-POST
        # here would be a third full generation of a model behaviour, not a transient.
        return REASONING_BUDGET_EXHAUSTED_ERROR_TYPE
    if is_provider_rate_limited(exc):
        return RATE_LIMITED_ERROR_TYPE
    if is_provider_invalid_request(exc):
        return INVALID_REQUEST_ERROR_TYPE
    return "provider_error"


# NOTE — ("`ORJSONResponse` as `default_response_class`") was tried
# here and DELIBERATELY NOT KEPT. Two measurements killed it:
#
#   * the win is 3 microseconds. Rendering a real `GenerateResponse` (770 bytes):
#     `jsonable_encoder` 0.0230 ms + stdlib `json.dumps` 0.0033 ms = 0.0263 ms,
#     versus 0.0230 + orjson 0.0003 = 0.0234 ms. `ORJSONResponse` does not avoid
#     `jsonable_encoder`, which is 87% of the cost — and the whole of it is 0.03%
#     of this request's ~8.3 ms CPU budget.
#   * FastAPI 0.141 DEPRECATES it: "ORJSONResponse is deprecated, FastAPI now
#     serializes data directly to JSON bytes via Pydantic when a return type or
#     response model is set, which is faster and doesn't need a custom response
#     class." Setting it emits that warning on every response.
#
# The non-deprecated fast path needs a declared response model, which this route
# cannot have: it returns EITHER a `GenerateResponse` OR an `EventSourceResponse`
# (hence `response_model=None`). Splitting the streaming branch onto its own route
# would unlock it — a real option, but a CONTRACT change, not an encoder swap.
# The error path reached the same verdict for the same reasons; see
# `core/exception_handlers.ERROR_RESPONSE_CLASS`.
#
# The request-path win was elsewhere entirely: `api/middleware/*` became pure
# ASGI, worth ~28% of per-request CPU.
router = APIRouter(tags=["generate"])


# Inbound `X-Tenant-Id` enforcement used to live here as `_require_inbound_tenant`,
# called by hand from this route and `/generate/batch`. It is now a middleware
# precondition (`api/middleware/auth.py`) that every route inherits — the two
# handlers below still declare the header because they READ it, not to guard it.


# How long a request waits for a provider concurrency permit before answering 503.
# Module-level (read at call time) so tests can shorten it.
_SEMAPHORE_ACQUIRE_TIMEOUT = 30.0


@router.post(
    "/generate",
    response_model=None,
    responses={
        200: {"model": GenerateResponse},
        409: {"model": ErrorResponse},
        404: {"model": ErrorResponse},
        422: {"model": ErrorResponse},
        429: {"model": ErrorResponse},
        502: {"model": ErrorResponse},
        503: {"model": ErrorResponse},
    },
)
async def generate(
    request_body: GenerateRequest,
    fastapi_request: Request,
    registry: ProviderRegistry = Depends(get_provider_registry),
    task_manager: TaskManager = Depends(get_task_manager),
    generation_audit: GenerationAuditLogger = Depends(get_generation_audit_logger),
    rate_limiters: dict[str, RateLimitTracker] = Depends(get_rate_limiters),
    circuit_breakers: dict[str, CircuitBreaker] = Depends(get_circuit_breakers),
    shutdown_manager: ShutdownManager | None = Depends(get_shutdown_manager),
    provider_queues: dict[str, ProviderQueue] = Depends(get_provider_queues),
    provider_semaphores: dict[str, ResizableSemaphore] = Depends(get_provider_semaphores),
    # Refreshes control-plane limits (cached, so ~free inside the TTL
    # window) and yields per-provider timeout overrides; empty ⇒ env value wins.
    runtime_timeouts: dict[str, int] = Depends(get_runtime_limits),
    settings: Settings = Depends(get_dep_settings),
    # Live control-plane state: the resolved moderation posture and lane budgets
    # that replaced `TEXT_EXTERNAL_GUARDRAIL_*` / `TEXT_QUEUE_*`.
    app_state: Any = Depends(get_app_state),
    guardrail_client: ExternalGuardrailClient | None = Depends(get_guardrail_client),
    redis_client: aioredis.Redis | None = Depends(get_redis),
    pool_health_tracker: PoolHealthTracker = Depends(get_pool_health_tracker),
    x_tenant_id: str | None = Header(default=None, alias="X-Tenant-Id"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    # TASK-1062 D-2 A — the admission lane the gateway marks (`live` = a live-documentation flush).
    x_hope_lane: str | None = Header(default=None, alias=LANE_HEADER),
) -> Any:
    if shutdown_manager and shutdown_manager.is_shutting_down:
        raise ShutdownError("Service is shutting down — not accepting new requests.")
    # TASK-1179: this request's log lines name the agent it runs for. Attribution only.
    bind_agent_slug(request_body.agent_slug)

    # Degrade-away-from-unhealthy routing (design.md Services
    # program): a provider the LAST `/health` check marked unhealthy is never
    # blindly dispatched into. Reroutes to `fallback_provider` when the
    # caller declared one AND it's actually registered; otherwise fails fast
    # with a typed 503 (`PoolUnhealthyError`) rather than queueing into a dead
    # engine. The routed name is written back onto `request_body.provider` so
    # every downstream lookup keyed by provider name (rate limiter, circuit
    # breaker, queue, semaphore, metrics, audit, task state) reflects the
    # ACTUAL provider serving the request — one rewrite point, not a parallel
    # "effective provider" variable threaded through the rest of the function.
    fallback_name = request_body.fallback_provider
    request_body.provider = resolve_pool_route(
        request_body.provider,
        tracker=pool_health_tracker,
        fallback=fallback_name,
        fallback_registered=bool(fallback_name) and fallback_name in registry.list_providers(),
        endpoint=_resolved_endpoint(request_body),
    )

    # Idempotent replay. A deterministic Idempotency-Key (set by the harness
    # from workflow_run:activity_id — globally unique per logical generate; the apps/api Text
    # proxy strips any client-supplied header, so no tenant scoping is required here, though a
    # tenant prefix would be a cheap defense-in-depth if that ever changes) makes a worker-crash
    # re-delivery return the FIRST generation instead of re-invoking — and re-billing — the
    # model. On a HIT we return the cached GenerateResponse without touching the provider (or any
    # rate-limit / circuit-breaker / task machinery below); a successful MISS caches it before
    # returning. The lookup is strictly BEST-EFFORT: no key, no Redis wired, OR a Redis read
    # error all fall through to normal generation — a dedup-store outage must degrade to
    # "generate" (the documented residual), never fail an otherwise-serviceable request.
    # TASK-1035: the cache holds RE-IDENTIFIED output, so it is keyed by tenant —
    # a key reused by another tenant is a miss, never another tenant's note.
    cache_key = f"text:idem:{x_tenant_id or '-'}:{idempotency_key}" if idempotency_key else None
    if cache_key is not None and redis_client is not None:
        try:
            cached = await redis_client.get(cache_key)
        except Exception as exc:
            logger.warning(
                "generation.idempotency_cache_read_failed", cache_key=cache_key, error=str(exc)
            )
            cached = None
        if cached is not None:
            logger.debug("generation.idempotency_cache_hit", cache_key=cache_key)
            return GenerateResponse.model_validate_json(cached)

    # TASK-1035 egress pipeline (`services/egress.py`). The inbound screen (with
    # PII spans) and the medical judge run CONCURRENTLY and both block. Guardrail's
    # own LLM spend rides back on THIS response — the verdict is the only path its
    # tokens have to the billing plane. TASK-1047 FC-4: a system prompt whose
    # governance digest verifies is static registry-screened text — not screened,
    # not judged, not a pii_leak source; anything else is screened as `system`.
    system_governed = verify_system_governance(request_body)
    # TASK-1050: the caller's `X-Hope-*` correlation rides on every guardrail call of
    # this request (and its streamed producer, which copies this context), and the
    # locality of the provider ACTUALLY called (after degrade-routing rewrote
    # `request_body.provider`) decides whether PII spans are needed (F8) and whether
    # a screen outage is a redaction hold.
    bind_guardrail_correlation(fastapi_request.headers)
    locality = resolve_locality(request_body.provider, request_body.provider_locality)
    region_items = region_items_wire(request_body.region_items)
    inbound = await run_inbound_gate(
        guardrail_client,
        segments=request_segments(request_body),
        prompt=request_body.prompt,
        system=system_trust_for(request_body, system_governed),
        tenant_id=x_tenant_id,
        tenant_policy=request_body.guardrail_policy,
        provider_overrides=request_body.provider_overrides,
        medical_exempt=request_body.medical_exempt,
        locality=locality,
        region_items=region_items,
        caller="text.generate",
        agent_slug=request_body.agent_slug,
        # TASK-1078: the composer's trailing directive is governed text, not caller instruction.
        governed_directive=governed_directive_digest(request_body) if system_governed else None,
    )
    guardrail_usage: UsageDetail | None = inbound.guardrail_usage
    # On cloud the provider receives tokens.
    egress = prepare_egress(
        request_body,
        spans_by_segment=inbound.spans_by_segment,
        system_governed=system_governed,
        # FC-5b: data-region flags guardrail reported instead of blocking ride on
        # the egress summary (region keys + check names only).
        data_findings=inbound.data_findings,
        # TASK-1050: the inbound notices + evaluation ids; the outbound gate adds to them.
        outcome=inbound.outcome,
        region_items=region_items,
    )
    provider_request = egress.provider_request

    ctx = structlog.contextvars.get_contextvars()

    # Text is a stateless gateway with no default model. The
    # caller (API/harness) resolves and supplies the model on every request;
    # a missing/blank model fails closed with a 422 (no silent default).
    model = request_body.model
    if model is None or not model.strip():
        raise HTTPException(
            status_code=422,
            detail="Field 'model' is required: Text has no default model.",
        )

    # TASK-1150 AC-18 — a tenant connection has its own set, so one dead endpoint blocks nobody
    # else. Everything else keeps the provider-named objects. A tenant set writes neither gauge
    # below: they are labelled by provider, and one tenant's endpoint is not the provider's state.
    limiters = limiters_for(
        app_state,
        request_body.provider,
        resolve_connection(request_body),
        rate_limiters=rate_limiters,
        queues=provider_queues,
        breakers=circuit_breakers,
        semaphores=provider_semaphores,
    )

    # TASK-1150 C-6 — each attempt's row. Egress state is settled, so this is the locality the
    # provider is actually called under.
    attempts = AttemptMeter(
        request_body,
        operation="generate_stream" if request_body.stream else "generate",
        provider=request_body.provider,
        model=model,
        locality=egress.locality,
        tenant_id=x_tenant_id,
        request_id=ctx.get("requestId", "unknown"),
    )

    def _publish_queue_size() -> None:
        if queue is not None and not limiters.tenant_scoped:
            QUEUE_SIZE.labels(provider=request_body.provider).set(queue.size)

    def _publish_breaker_state() -> None:
        if cb is not None and not limiters.tenant_scoped:
            _update_cb_metric(request_body.provider, cb)

    rate_limiter = limiters.rate_limiter
    queue = limiters.queue
    if rate_limiter:
        estimated = estimate_tokens(request_body.prompt)
        if not rate_limiter.can_proceed(estimated):
            if queue and not queue.is_full:
                queue_start = time.monotonic()
                future: asyncio.Future[bool] = asyncio.get_event_loop().create_future()
                try:
                    await queue.enqueue(
                        priority=0, future=future, request_id=ctx.get("requestId", "unknown")
                    )
                    _publish_queue_size()
                    await asyncio.wait_for(
                        future,
                        timeout=lane_budget(
                            app_state, request_body.provider, "user"
                        ).queue_max_wait_s,
                    )
                    QUEUE_WAIT_TIME.labels(provider=request_body.provider).observe(
                        time.monotonic() - queue_start
                    )
                    _publish_queue_size()
                except TimeoutError:
                    _publish_queue_size()
                    RATE_LIMIT_REJECTIONS.labels(provider=request_body.provider).inc()
                    raise QueueTimeoutError(
                        "Request queued but timed out waiting for capacity",
                        provider=request_body.provider,
                    ) from None
                except QueueFullError:
                    RATE_LIMIT_REJECTIONS.labels(provider=request_body.provider).inc()
                    raise DomainQueueFullError(
                        "Rate limit exceeded and queue is full",
                        provider=request_body.provider,
                    ) from None
            else:
                RATE_LIMIT_REJECTIONS.labels(provider=request_body.provider).inc()
                wait = rate_limiter.get_wait_seconds(estimated)
                raise RateLimitError(
                    "Rate limit exceeded and queue is full" if queue else "Rate limit exceeded",
                    retry_after=wait,
                )
        rate_limiter.record_request(estimated)

    cb = limiters.breaker
    if cb and not cb.allow_request():
        _publish_breaker_state()
        attempts.refuse("CircuitOpenError")
        raise CircuitOpenError(
            "Service temporarily unavailable (circuit open)",
            provider=request_body.provider,
        )

    try:
        provider = registry.get(request_body.provider)
    except ProviderNotFoundError:
        raise DomainProviderNotFoundError(
            f"Provider '{request_body.provider}' not found",
            provider=request_body.provider,
        ) from None

    task = await task_manager.create_task(provider=request_body.provider, model=model)

    if shutdown_manager:
        shutdown_manager.register_task(task.task_id)

    if request_body.stream:
        # 200 + SSE, immediately. The 202-and-poll indirection is gone :
        # it cost every stream a second HTTP round trip before its first token,
        # and it made the generation a `BackgroundTasks` callback — which runs
        # AFTER the response completes and is owned by it. A producer owned by a
        # response cannot outlive one, and outliving it is the entire point.
        #
        # The audit event is still logged by the producer when the stream ENDS,
        # with the real token totals: an audit record must describe what
        # happened, not what is about to.
        hub = get_generation_hub(fastapi_request.app)
        generation_id = task.task_id

        replayed = await _resolve_stream_idempotency(
            redis_client, idempotency_key, request_body, generation_id, x_tenant_id
        )
        if replayed is not None:
            # A retry of a delivered request. Same id, no second provider call —
            # the terminal write is keyed by generation id, so replaying it is a
            # no-op ( We simply subscribe to what already exists.
            generation_id = replayed
            if shutdown_manager:
                shutdown_manager.complete_task(task.task_id)
        else:
            # Which credential served, derived ONCE: `byok` (whose money) and
            # `connection_id` (which of the tenant's keys) describe one entry, so they
            # are read together — see `_credential_attribution`.
            byok, connection_id = _credential_attribution(request_body)
            hub.start(
                generation_id,
                lambda producer: run_generation_producer(
                    producer,
                    task_manager,
                    provider,
                    provider_request,
                    provider_name=request_body.provider,
                    model=model,
                    shutdown_manager=shutdown_manager,
                    circuit_breakers=circuit_breakers,
                    connection_breaker=cb if limiters.tenant_scoped else None,
                    generation_audit=generation_audit,
                    tenant_id=x_tenant_id,
                    request_id=ctx.get("requestId", "unknown"),
                    byok=byok,
                    connection_id=connection_id,
                    policy=resolve_generation_policy(app_state, x_tenant_id),
                    # The post-receive gate (TASK-871) runs inside the producer,
                    # on the assembled completion, before the terminal frame.
                    guardrail_client=guardrail_client,
                    # TASK-959 — the INPUT gate already ran, above, and its tokens
                    # are already spent. The blocking response carries them in its
                    # own `guardrail_usage` slot; a streamed one had nowhere to put
                    # them, so the safety plane's spend on every streamed
                    # generation never reached the billing plane. The producer
                    # forwards this onto the terminal frame verbatim.
                    guardrail_usage=(
                        guardrail_usage.model_dump(mode="json")
                        if guardrail_usage is not None
                        else None
                    ),
                    app_state=app_state,
                    # TASK-1035 — sentence-window release, pii_leak per locality
                    # and re-identification happen inside the producer (OD-7).
                    egress=egress,
                ),
                provider=request_body.provider,
            )

        return EventSourceResponse(
            # The policy matters on the idempotent-replay path above: that
            # branch starts NO producer, so if the first delivery ran in another
            # process this response is a cross-process tail and needs the same
            # `maxGenerationSeconds` bound a `/generations/{id}/stream` resume gets.
            stream_generation(
                hub,
                task_manager,
                generation_id,
                0,
                resolve_generation_policy(app_state, x_tenant_id),
            ),
            headers=SSE_HEADERS,
            ping=SSE_PING_SECONDS,
        )

    # TASK-1062 D-2 A — a live-marked `lm-studio` generation is admitted into the LIVE
    # lane's own semaphore (`lmStudio.serving.liveLaneSlots`), so a live flush never
    # queues behind finalize / pre-summary work on the user lane. When every live permit
    # is held it borrows an idle user-lane permit (ahead of queued user work) and waits
    # `lmStudio.serving.liveLaneQueueTimeoutSeconds` for either. Any other marker, no
    # marker, or any other provider stays on the provider's user-lane semaphore.
    # TASK-1150: those lanes and the KV ledger below size the PLATFORM's LM Studio. A tenant-funded
    # connection is someone else's engine, and has only its own semaphore.
    is_live = (
        _is_live_lane(x_hope_lane)
        and request_body.provider == LM_STUDIO_PROVIDER
        and not limiters.tenant_scoped
    )
    user_semaphore = limiters.semaphore
    live_semaphore = live_lane_semaphore(app_state) if is_live else None
    #: The semaphore the CURRENT permit came from — a live generation may hold a borrowed
    #: user-lane permit, and a retry re-admits it from the live lane first.
    semaphore: ResizableSemaphore | None = live_semaphore or user_semaphore
    # A permit is a decode slot, not context: LM Studio's slots share one KV cache, so a live
    # generation borrows a user-lane permit only while the live prompts in flight, this one
    # included, fit `lmStudio.serving.liveLaneContextTokens`. Held for as long as the permit.
    live_context = live_lane_context(app_state) if live_semaphore is not None else None
    live_prompt_tokens = (
        estimated_prompt_tokens(request_body.prompt, request_body.system_prompt)
        if live_context is not None
        else 0
    )

    # TASK-1069 S2 — the user lane's KV cost (prompt estimate + max_tokens) against the unified
    # pool's finalize budget: a call that would overflow QUEUES instead of failing every call.
    kv_ledger = (
        finalize_kv_ledger(app_state)
        if request_body.provider == LM_STUDIO_PROVIDER
        and live_semaphore is None
        and not limiters.tenant_scoped
        else None
    )
    kv_cost = (
        estimated_prompt_tokens(request_body.prompt, request_body.system_prompt)
        + (request_body.max_tokens or 0)
        if kv_ledger is not None
        else 0
    )
    holds_kv = False

    async def _take_permit() -> None:
        """Acquire the provider's concurrency permit, or refuse with a typed 503."""
        nonlocal semaphore, holds_kv
        if semaphore is None:
            return
        try:
            if live_semaphore is not None and live_context is not None:
                semaphore = await acquire_live_permit(
                    live_semaphore,
                    user_semaphore,
                    timeout=live_lane_queue_timeout_s(app_state),
                    may_borrow=live_context.fits(live_prompt_tokens),
                )
                live_context.hold(live_prompt_tokens)
            else:
                await asyncio.wait_for(semaphore.acquire(), timeout=_SEMAPHORE_ACQUIRE_TIMEOUT)
                if kv_ledger is not None:
                    try:
                        await kv_ledger.acquire(kv_cost, timeout=_SEMAPHORE_ACQUIRE_TIMEOUT)
                        holds_kv = True
                    except BaseException:
                        semaphore.release()
                        raise
        except TimeoutError:
            raise ConcurrencyLimitError(
                "Too many concurrent requests — try again later",
                provider=request_body.provider,
            ) from None
        CONCURRENT_REQUESTS.labels(provider=request_body.provider).inc()

    def _drop_permit() -> None:
        if semaphore is None:
            return
        CONCURRENT_REQUESTS.labels(provider=request_body.provider).dec()
        nonlocal holds_kv
        if live_context is not None:
            live_context.release(live_prompt_tokens)
        if holds_kv and kv_ledger is not None:
            kv_ledger.release(kv_cost)
            holds_kv = False
        semaphore.release()

    await _take_permit()
    #: Whether THIS request currently holds the permit. It is handed back across
    #: retry backoff (see the loop below), so the outer `finally` cannot assume it.
    holds_permit = semaphore is not None

    await task_manager.update_task(task.task_id, status=TaskStatus.RUNNING)
    ACTIVE_GENERATIONS.labels(provider=request_body.provider).inc()
    # Cross-service per-model running gauge (e.g. gemma-4-e4b).
    MODEL_RUNNING_INSTANCES.labels(service=SERVICE_NAME, model=model).inc()
    start = time.monotonic()

    timeout_s = _get_provider_timeout(runtime_timeouts, request_body.provider)
    max_retries = request_body.retry_config.max_retries
    retry_on = request_body.retry_config.retry_on
    # TASK-1150 AC-23 — set when the time limit, not the attempt count, ended the loop.
    retry_budget_spent = False

    try:
        last_exc: Exception | None = None
        error_type = "provider_error"

        # Which credential serves, derived ONCE and BEFORE the call: `byok`
        # decides `cost_basis` on the usage block below AND the funding label on
        # the byte counters, and the two must describe the same credential.
        byok, connection_id = _credential_attribution(request_body)

        # TASK-959 M-4 — count what this generation puts on the wire. Bound
        # around the WHOLE retry loop, because a retried attempt really did send
        # its body and really did read a response: what the platform paid for the
        # call is the total it put on the wire, not the last attempt's share.
        # The record is mutable and found through a contextvar, so the pooled
        # transport credits it from inside `asyncio.wait_for`'s task (see
        # `providers/pool.py`); an adapter that is off the pool touches nothing
        # and the fields stay absent rather than claiming zero bytes.
        with count_provider_bytes(
            request_body.provider, funding=funding_label(byok)
        ) as byte_counts:
            attempts.bind_bytes(byte_counts)
            for attempt in range(max_retries + 1):
                attempts.begin(attempt)
                try:
                    content, reasoning, gen_result = await asyncio.wait_for(
                        provider.generate(provider_request),
                        timeout=timeout_s,
                    )
                    attempts.succeed(content, reasoning, gen_result)
                    if cb:
                        cb.record_success()
                        _publish_breaker_state()
                    last_exc = None
                    break
                except asyncio.CancelledError:
                    attempts.finish(STATUS_CANCELLED)
                    raise
                except TimeoutError as exc:
                    attempts.fail(exc)
                    error_type = "timeout"
                    last_exc = exc
                    logger.warning(
                        "generation.timeout",
                        attempt=attempt + 1,
                        timeout_s=timeout_s,
                        task_id=task.task_id,
                    )
                except Exception as exc:
                    attempts.fail(exc)
                    # D5: a deterministic provider 4xx (malformed body, prompt too
                    # large for the loaded context) can never succeed on a retry —
                    # classify it so `should_retry` refuses it unconditionally,
                    # instead of burning the retry budget on a fixed outcome.
                    #
                    # D-5 (TASK-993): a vendor 429 is the opposite — the one 4xx
                    # the upstream is ASKING us to come back from, usually with a
                    # deadline attached. It gets its own type, which `should_retry`
                    # admits structurally and whose `Retry-After` the backoff below
                    # then actually reads (before this, the break above made
                    # `retry_after_from` unreachable for the case it was written
                    # for). A 408 is transient too, but it is not a rate limit, so
                    # it stays an ordinary `provider_error`.
                    error_type = _classify_provider_failure(exc)
                    last_exc = exc

                if not should_retry(error_type, retry_on, attempt, max_retries):
                    break

                # C-6: the wait the upstream itself asked for wins over the computed
                # exponential delay — and is jittered either way, because an exact
                # `Retry-After` hands every limited caller the SAME deadline.
                asked_for = retry_after_from(last_exc) if last_exc is not None else None
                backoff = calculate_backoff(attempt, retry_after=asked_for)
                if not retry_budget_allows(
                    start, request_body.retry_config.total_budget_ms, backoff
                ):
                    retry_budget_spent = True
                    logger.warning(
                        "generation.retry_budget_exhausted",
                        attempt=attempt + 1,
                        budget_ms=request_body.retry_config.total_budget_ms,
                        error_type=error_type,
                        task_id=task.task_id,
                    )
                    break
                logger.warning(
                    "generation.retry",
                    attempt=attempt + 1,
                    max_retries=max_retries,
                    backoff_s=round(backoff, 2),
                    retry_after_s=asked_for,
                    error_type=error_type,
                    task_id=task.task_id,
                )

                # C-5 (B-5): hand the provider's concurrency permit BACK for the
                # duration of the backoff. Holding it across `sum(backoffs) +
                # attempts x timeout` is how one degrading provider converts its own
                # slowness into capacity starvation for every other request — and
                # every other tenant — queued behind the same semaphore.
                if holds_permit:
                    _drop_permit()
                    holds_permit = False
                await asyncio.sleep(backoff)
                # Re-entering the lane is admission control again, not a formality:
                # if capacity is gone, this request waits its turn or is refused with
                # the same typed 503 the first acquire would have raised.
                await _take_permit()
                holds_permit = semaphore is not None

        if last_exc is not None:
            raise last_exc

        latency_ms = int((time.monotonic() - start) * 1000)
        prompt_tokens, completion_tokens, total_tokens = _extract_usage(gen_result)

        # The provider's work is done: hand its concurrency permit back BEFORE
        # the post-receive gate below. That gate is a network call with the
        # guardrail's own retry ceiling, and holding a provider slot across it
        # would let a guardrail outage shrink provider capacity for every other
        # request — the same starvation C-5 closes across retry backoff.
        if holds_permit:
            _drop_permit()
            holds_permit = False

        # Post-receive guardrail gate (TASK-871): the completion is screened
        # BEFORE the task is marked completed, audited, returned or cached, so
        # a rejected completion never reaches a persisted or returned state.
        # Raises `OutputRejectedError`, handled by its own arm below (422/503,
        # no breaker failure). Its return value is guardrail's own usage for the
        # output check; the response carries one `guardrail_usage` slot, which
        # stays the input verdict's — guardrail's outbound screen reports no
        # usage yet, so there is nothing to fold in until it does.
        #
        # TASK-1035: on CLOUD the screen sees the PSEUDONYMIZED completion and
        # source, BEFORE re-identification — a real identifier in it was leaked or
        # hallucinated and blocks the response; on LOCAL `pii_leak` is detect-only.
        await gate_completion(
            guardrail_client,
            completion=assemble_completion(content, reasoning),
            source_regions=egress.source_regions,
            tenant_id=x_tenant_id,
            tenant_policy=request_body.guardrail_policy,
            app_state=app_state,
            where="generate.post_receive_gate",
            locality=egress.locality,
            outcome=egress.guardrail,
            caller="text.generate",
            agent_slug=request_body.agent_slug,
            response_items=item_refs_wire(request_body.response_items),
            # What the provider was asked (tokens on cloud, like the response screened).
            prompt_context=provider_request.prompt,
            provider_overrides=request_body.provider_overrides,
            response_use=request_body.response_use,
        )
        # Re-identify BEFORE the task is completed, returned or cached: nothing
        # downstream of this line ever sees a token.
        provider_content = content
        content = egress.restore(content)
        reasoning = egress.restore(reasoning) if reasoning else reasoning
        egress.log("generate")

        # TASK-1181 — the output-language guard, on the re-identified text and before stats,
        # the task record, the cache and the response, so all of them carry the guarded note.
        # Outside the retry loop; its one repair call is its own attempt row. Never raises.
        output_language: OutputLanguageStats | None = None
        #: What the repair spent, folded into this response's usage and time below.
        repair_ms = 0
        repair_prompt_tokens = repair_completion_tokens = repair_total_tokens = 0
        if request_body.output_language is not None:

            async def _repair(note: str, repair_max_tokens: int) -> str:
                """One translate-only call on the provider and model that just answered.

                ``note`` is the PROVIDER-side completion (pseudonymized on cloud), sent under the
                same egress posture as the original call, so no re-identified PHI goes out.
                """
                nonlocal holds_permit, repair_ms
                nonlocal repair_prompt_tokens, repair_completion_tokens, repair_total_tokens
                repair_started = time.monotonic()
                repair_request = _repair_request(
                    provider_request, note, repair_max_tokens, cloud=egress.is_cloud
                )
                meter = AttemptMeter(
                    repair_request,
                    operation=REPAIR_OPERATION,
                    provider=request_body.provider,
                    model=model,
                    locality=egress.locality,
                    tenant_id=x_tenant_id,
                    request_id=ctx.get("requestId", "unknown"),
                )
                try:
                    await _take_permit()
                    holds_permit = semaphore is not None
                    with count_provider_bytes(
                        request_body.provider, funding=funding_label(byok)
                    ) as repair_bytes:
                        meter.bind_bytes(repair_bytes)
                        meter.begin(0)
                        try:
                            repaired, repair_reasoning, repair_result = await asyncio.wait_for(
                                provider.generate(repair_request), timeout=timeout_s
                            )
                        except asyncio.CancelledError:
                            meter.finish(STATUS_CANCELLED)
                            raise
                        except Exception as exc:
                            meter.fail(exc)
                            raise
                        finally:
                            # The wire bytes join the generation's own record (usage_detail).
                            byte_counts.request_bytes += repair_bytes.request_bytes
                            byte_counts.response_bytes += repair_bytes.response_bytes
                            byte_counts.requests += repair_bytes.requests
                    meter.succeed(repaired, repair_reasoning, repair_result)
                    # Spent whether or not the guard accepts the repair: billed either way.
                    repair_prompt_tokens, repair_completion_tokens, repair_total_tokens = (
                        _extract_usage(repair_result)
                    )
                    return str(repaired or "")
                finally:
                    if holds_permit:
                        _drop_permit()
                        holds_permit = False
                    repair_ms = int((time.monotonic() - repair_started) * 1000)

            async def _screen_repair(note: str) -> None:
                """The post-receive gate the original passed, on the repair's provider-side text.

                Its own outcome: a blocked repair is not returned, so its notice must not ride on
                the response; its evaluation id does (the screen call happened). Raises on block.
                """
                repair_outcome = GuardrailOutcome()
                try:
                    await gate_completion(
                        guardrail_client,
                        completion=note,
                        source_regions=egress.source_regions,
                        tenant_id=x_tenant_id,
                        tenant_policy=request_body.guardrail_policy,
                        app_state=app_state,
                        where="generate.output_language_repair_gate",
                        locality=egress.locality,
                        outcome=repair_outcome,
                        caller="text.generate",
                        agent_slug=request_body.agent_slug,
                        response_items=item_refs_wire(request_body.response_items),
                        prompt_context=provider_request.prompt,
                        provider_overrides=request_body.provider_overrides,
                        response_use=request_body.response_use,
                    )
                finally:
                    for evaluation_id in repair_outcome.evaluation_ids:
                        egress.guardrail.add_evaluation_id(evaluation_id)
                for notice in repair_outcome.notices:
                    egress.guardrail.add_notice(notice)

            content, output_language = await enforce_output_language(
                request_body.output_language,
                config=guard_config(app_state),
                content=content,
                provider_content=provider_content,
                repair=_repair,
                screen=_screen_repair,
                # Uncounted: the egress summary describes the original call's re-identification.
                restore=lambda text: (
                    egress.pseudonymizer.restore(text)[0] if egress.is_cloud and text else text
                ),
                completion_tokens=completion_tokens or estimate_tokens(provider_content),
                json_output=bool(
                    request_body.response_format
                    and request_body.response_format.type in ("json", "json_schema")
                ),
                labels=GuardLabels(
                    provider=request_body.provider,
                    model=model,
                    agent_slug=request_body.agent_slug,
                    tenant_id=x_tenant_id,
                ),
            )
            # TASK-1181 — the repair is billed with the generation it served: its tokens join
            # the response usage, the task record and `usage_detail`. `stats` stays the
            # generation call's own normalized record, except for its time below.
            prompt_tokens += repair_prompt_tokens
            completion_tokens += repair_completion_tokens
            total_tokens += repair_total_tokens

        # assemble normalized GenerationStats and thread it onto
        # the response. STRICTLY best-effort — a stats-mapping failure must never
        # fail an otherwise-successful, already-billed generation (degrade to a
        # null-safe, clearly-marked stats object + a warning). The provider now
        # returns REAL stats (native finish reason surfaced), so the non-stream
        # stop reason is no longer the frozen wire-compat "stop".
        stats: GenerationStats
        try:
            stats = _coerce_stats(
                gen_result,
                provider=request_body.provider,
                model=model,
                latency_ms=latency_ms,
            )
        except Exception as exc:
            logger.warning("generation.stats_degraded", task_id=task.task_id, error=str(exc))
            stats = degraded_stats(provider=request_body.provider, model=model, total_ms=latency_ms)
        if output_language is not None:
            stats.output_language = output_language
            # The repair's wall time is part of what this request took (after the stats
            # coercion, so the call's own tokens-per-second is not diluted by it).
            stats.total_ms += repair_ms
            latency_ms += repair_ms
        # Wire-compat ``finish_reason`` reflects the provider's REAL native stop
        # reason (falling back to the normalized reason, then "stop") — NOT the
        # frozen "stop" the pre-AD-1 endpoint always reported.
        finish_reason = stats.stop_reason_raw or stats.stop_reason or "stop"

        # TASK-890 — the blocking path records the same fields the streaming terminal does,
        # so `GET /tasks/{id}` answers identically whichever way the generation ran. Built ONCE
        # here and reused on the response below, so the persisted block and the returned block
        # can never disagree about what this generation cost.
        usage_detail = build_usage_detail(
            task_id=task.task_id,
            request_id=ctx.get("requestId"),
            provider=request_body.provider,
            model=model,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            raw=raw_usage_from_stats(stats),
            byok=byok,
            connection_id=connection_id,
            # TASK-959 — occupancy (wall clock), the engine's OWN time when it
            # reports one, and the bytes the call consumed. `total_ms` comes off
            # `stats` rather than the local `latency_ms` so the block and the
            # `stats` beside it can never disagree about how long this took.
            total_ms=stats.total_ms,
            engine_ms=engine_ms_from_stats(stats),
            request_bytes=byte_counts.request_bytes if byte_counts.observed else None,
            response_bytes=byte_counts.response_bytes if byte_counts.observed else None,
        )
        await task_manager.update_task(
            task.task_id,
            status=TaskStatus.COMPLETED,
            total_tokens=total_tokens,
            content=content,
            usage={
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "total_tokens": total_tokens,
            },
            usage_detail=usage_detail.model_dump(mode="json"),
        )

        GENERATION_TOTAL.labels(
            provider=request_body.provider, model=model, status="completed"
        ).inc()
        GENERATION_LATENCY.labels(provider=request_body.provider, model=model).observe(
            latency_ms / 1000
        )
        # Cross-service per-model inference latency (for avg latency).
        MODEL_INFERENCE_LATENCY.labels(service=SERVICE_NAME, model=model).observe(latency_ms / 1000)
        TOKENS_TOTAL.labels(provider=request_body.provider, model=model, direction="input").inc(
            prompt_tokens
        )
        TOKENS_TOTAL.labels(provider=request_body.provider, model=model, direction="output").inc(
            completion_tokens
        )

        generation_audit.log_generation(
            GenerationAuditEvent(
                request_id=ctx.get("requestId", "unknown"),
                timestamp=datetime.now(UTC).isoformat(),
                provider=request_body.provider,
                model=model,
                status="completed",
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=total_tokens,
                latency_ms=latency_ms,
                finish_reason=finish_reason,
                tenant_id=x_tenant_id,
            )
        )

        # Metric/span stamping is STRICTLY best-effort and must be guarded on its
        # own: the model already ran and the task is COMPLETED, so a Prometheus
        # label edge case or an OTel span raise here must NEVER bubble into the
        # outer ``except`` — that would record a FALSE circuit-breaker failure,
        # flip the task to FAILED, skip the idempotency cache, and return a 5xx
        # the harness retries (re-invoking = re-billing). Swallow and continue;
        # worst case degrades to "not recorded" (same posture as AD-1 stats +
        # the idempotency-cache write below).
        try:
            if stats.tokens_per_second is not None:
                TOKENS_PER_SECOND.labels(provider=request_body.provider, model=model).observe(
                    stats.tokens_per_second
                )
            STOP_REASON_TOTAL.labels(
                provider=request_body.provider, model=model, stop_reason=stats.stop_reason
            ).inc()
            set_generation_span_attributes(
                trace.get_current_span(),
                provider=request_body.provider,
                model=model,
                input_tokens=stats.prompt_tokens,
                output_tokens=stats.predicted_tokens,
                finish_reasons=[stats.stop_reason],
            )
        except Exception as exc:
            logger.warning(
                "generation.stats_telemetry_failed", task_id=task.task_id, error=str(exc)
            )

        response = GenerateResponse(
            task_id=task.task_id,
            status="completed",
            content=content,
            reasoning=reasoning,
            provider=request_body.provider,
            model=model,
            usage=TokenUsage(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=total_tokens,
            ),
            latency_ms=latency_ms,
            finish_reason=finish_reason,
            stats=stats,
            usage_detail=usage_detail,
            guardrail_usage=guardrail_usage,
            egress=egress.summary,
            guardrail_notices=list(egress.guardrail.notices),
            guardrail_evaluation_ids=list(egress.guardrail.evaluation_ids),
        )
        # Cache the completed generation so a replayed request carrying the
        # same key returns THIS response instead of re-billing the model (bounded TTL). STRICTLY
        # best-effort and locally guarded: the model already ran and the task is COMPLETED, so a
        # cache-write failure (Redis OOM on a large SOAP note, a dropped connection) must NEVER
        # bubble into the outer ``except`` — that would discard a billed generation, record a
        # FALSE circuit-breaker failure, flip the task to FAILED, and return a 5xx the harness
        # retries (re-invoking the model would double-bill it). Swallow
        # it and return the response; the worst case degrades to "not cached" (documented residual).
        if cache_key is not None and redis_client is not None:
            try:
                await redis_client.set(cache_key, response.model_dump_json(), ex=_IDEMPOTENCY_TTL_S)
            except Exception as exc:
                logger.warning(
                    "generation.idempotency_cache_write_failed",
                    task_id=task.task_id,
                    error=str(exc),
                )
        return response
    except TimeoutError:
        latency_ms = int((time.monotonic() - start) * 1000)
        logger.error(
            "generation.timeout_final",
            task_id=task.task_id,
            provider=request_body.provider,
            timeout_s=timeout_s,
        )
        await task_manager.update_task(
            task.task_id, status=TaskStatus.FAILED, error="Request timed out"
        )
        GENERATION_ERRORS.labels(
            provider=request_body.provider, model=model, error_type="timeout"
        ).inc()
        GENERATION_TOTAL.labels(provider=request_body.provider, model=model, status="failed").inc()

        generation_audit.log_generation(
            GenerationAuditEvent(
                request_id=ctx.get("requestId", "unknown"),
                timestamp=datetime.now(UTC).isoformat(),
                provider=request_body.provider,
                model=model,
                status="failed",
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                latency_ms=latency_ms,
                finish_reason="error",
                error="Request timed out",
                tenant_id=x_tenant_id,
            )
        )

        raise DomainProviderTimeoutError(
            f"Generation timed out after {timeout_s}s for provider '{request_body.provider}'.",
            provider=request_body.provider,
        ) from None
    except OutputRejectedError as rejected:
        # The completion was received and REFUSED by the post-receive gate.
        # Not provider unhealth: no circuit-breaker failure, no 502. The task is
        # FAILED with a `guardrail_rejected:` error so the record distinguishes
        # a rejection from a provider failure, the audit event carries the real
        # (billed) token totals under `status="rejected"`, and nothing is cached.
        # Same status split as the input gate: 422 content, 503 outage.
        latency_ms = int((time.monotonic() - start) * 1000)
        egress.pii_leak_blocked = rejected.pii_leak
        egress.log("generate")
        logger.warning(
            "generation.rejected_by_guardrail",
            task_id=task.task_id,
            provider=request_body.provider,
            code=rejected.code,
            reason=rejected.reason,
            retryable=rejected.retryable,
        )
        await task_manager.update_task(
            task.task_id, status=TaskStatus.FAILED, error=rejected.task_error
        )
        GENERATION_ERRORS.labels(
            provider=request_body.provider, model=model, error_type="guardrail_rejected"
        ).inc()
        GENERATION_TOTAL.labels(
            provider=request_body.provider, model=model, status="rejected"
        ).inc()
        generation_audit.log_generation(
            GenerationAuditEvent(
                request_id=ctx.get("requestId", "unknown"),
                timestamp=datetime.now(UTC).isoformat(),
                provider=request_body.provider,
                model=model,
                status="rejected",
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=total_tokens,
                latency_ms=latency_ms,
                finish_reason="guardrail_rejected",
                error=rejected.task_error,
                tenant_id=x_tenant_id,
            )
        )
        # TASK-969 WS-3: a FIXED, non-PHI `TextError` (never `rejected.detail`,
        # which carries the free-text reason) — see `OutputRejectedError.as_text_error`.
        raise rejected.as_text_error() from None
    except ProviderCredentialsError:
        # A missing BYOK credential is a platform-CONFIG gap, not a
        # provider health failure — do NOT record a circuit-breaker failure (it
        # would open the breaker for a provider that never handled a request) and
        # do NOT collapse it into a generic 502. Mark the task failed for a
        # consistent record, then re-raise so the shared exception handler maps it
        # to 503 (PROVIDER_CREDENTIALS_MISSING) via ``_STATUS_MAP``.
        await task_manager.update_task(
            task.task_id, status=TaskStatus.FAILED, error="Provider credentials not configured"
        )
        GENERATION_ERRORS.labels(
            provider=request_body.provider, model=model, error_type="credentials_missing"
        ).inc()
        GENERATION_TOTAL.labels(provider=request_body.provider, model=model, status="failed").inc()
        raise
    except ProviderUnavailableError as unavailable:
        # TASK-1055 — the engine could not LOAD the model (LM Studio agent `ensure`
        # LOAD_FAILED). A model/capacity fact, not provider ill-health: no breaker
        # failure, no generic 502. Re-raise so the shared handler answers 503 with
        # the cause (`_STATUS_MAP`). TASK-1150 — likewise a refused tenant endpoint,
        # whose message names only the host.
        await task_manager.update_task(
            task.task_id,
            status=TaskStatus.FAILED,
            error=(
                str(unavailable)
                if isinstance(unavailable, EgressRefusedError)
                else "Model could not be loaded"
            ),
        )
        GENERATION_ERRORS.labels(
            provider=request_body.provider, model=model, error_type="provider_unavailable"
        ).inc()
        GENERATION_TOTAL.labels(provider=request_body.provider, model=model, status="failed").inc()
        raise
    except ReasoningBudgetExhaustedError:
        # TASK-1069 R-1 — reasoning was off and the model still spent its budget reasoning,
        # twice (the adapter's raised-cap retry included). A MODEL behaviour, not provider
        # ill-health: no breaker failure, and no generic 502 — re-raise so the shared handler
        # answers 422 `REASONING_BUDGET_EXHAUSTED` (`_STATUS_MAP`).
        await task_manager.update_task(
            task.task_id, status=TaskStatus.FAILED, error="Reasoning consumed the output budget"
        )
        GENERATION_ERRORS.labels(
            provider=request_body.provider,
            model=model,
            error_type=REASONING_BUDGET_EXHAUSTED_ERROR_TYPE,
        ).inc()
        GENERATION_TOTAL.labels(provider=request_body.provider, model=model, status="failed").inc()
        raise
    except ConcurrencyLimitError:
        # Raised by the re-acquire between retry attempts (C-5): capacity was
        # handed back for the backoff and could not be reclaimed inside the
        # admission timeout. Same reasoning as the credentials arm above — this is
        # a CAPACITY refusal, not evidence that the provider is unhealthy, so do
        # NOT record a circuit-breaker failure and do NOT collapse it into a 502.
        # Re-raise so the shared handler maps it to 503 + `Retry-After`.
        await task_manager.update_task(
            task.task_id, status=TaskStatus.FAILED, error="Concurrency limit reached"
        )
        GENERATION_ERRORS.labels(
            provider=request_body.provider, model=model, error_type="concurrency_limit"
        ).inc()
        GENERATION_TOTAL.labels(provider=request_body.provider, model=model, status="failed").inc()
        raise
    except Exception as exc:
        latency_ms = int((time.monotonic() - start) * 1000)
        # D5: the LAST attempt's exception may still be the deterministic
        # provider 4xx the retry loop above already refused to retry (or, with
        # max_retries=0 / retry_on excluding it, the ONLY attempt) — classify
        # it the same way here so the response is 422 with a `code`, not the
        # generic 502 an operator reads as "the provider is down".
        error_type = _classify_provider_failure(exc)
        is_rate_limited = error_type == RATE_LIMITED_ERROR_TYPE
        is_invalid_request = error_type == INVALID_REQUEST_ERROR_TYPE
        # A context-window overflow is a per-request refusal, not provider ill-health
        # (`counts_against_provider_health`): counted, it opened the breaker under
        # concurrent long prompts and refused the short calls that would have fit.
        if cb and counts_against_provider_health(exc):
            # D-5 (TASK-993): the breaker measures provider HEALTH, and a 429 is
            # the provider answering correctly — it is evidence about OUR rate,
            # not its health. `count_rate_limits` (control plane, via
            # `LaneBudget`) has always been able to say so; no call site ever
            # told the breaker a failure WAS a rate limit, so the knob was
            # unreachable and five throttles in a row turned a seconds-long
            # vendor pause into a 30s outage for every tenant on that provider.
            # Same reasoning as the `ProviderCredentialsError` and
            # `ConcurrencyLimitError` arms above, which already decline to count.
            cb.record_failure(is_rate_limit=is_rate_limited)
            _publish_breaker_state()
        code = provider_error_code_from(exc) if is_invalid_request else None
        logger.error(
            "generation.failed",
            task_id=task.task_id,
            provider=request_body.provider,
            error=str(exc),
            error_type=error_type,
            code=code,
            exc_info=True,
        )
        await task_manager.update_task(task.task_id, status=TaskStatus.FAILED, error=str(exc))
        GENERATION_ERRORS.labels(
            provider=request_body.provider, model=model, error_type=error_type
        ).inc()
        GENERATION_TOTAL.labels(provider=request_body.provider, model=model, status="failed").inc()

        generation_audit.log_generation(
            GenerationAuditEvent(
                request_id=ctx.get("requestId", "unknown"),
                timestamp=datetime.now(UTC).isoformat(),
                provider=request_body.provider,
                model=model,
                status="failed",
                prompt_tokens=0,
                completion_tokens=0,
                total_tokens=0,
                latency_ms=latency_ms,
                finish_reason="error",
                error=str(exc),
                tenant_id=x_tenant_id,
            )
        )

        if is_rate_limited:
            # 429 + `Retry-After`, through the SAME `RateLimitError` path the
            # pre-emptive limiter above already uses — one 429 contract, not
            # two. 422 was actively harmful here: `@arcaai/vox-node` retries
            # 408/429/5xx, so a 422 made the whole chain give up on a condition
            # that clears on its own. The message is a FIXED sentence: the
            # vendor's own text can quote the prompt.
            asked_for = retry_after_from(exc)
            raise RateLimitError(
                "The upstream model provider is rate limiting this request.",
                retry_after=(
                    asked_for if asked_for is not None else DEFAULT_RATE_LIMIT_RETRY_AFTER_S
                ),
            ) from exc

        if is_invalid_request:
            raise HTTPException(
                status_code=422,
                detail={"error": str(exc), "code": code},
            ) from exc

        if retry_budget_spent:
            raise HTTPException(
                status_code=502,
                detail={
                    "error": "Generation failed and its time limit for retries is spent.",
                    "code": RETRY_BUDGET_EXHAUSTED_CODE,
                },
            ) from exc

        raise HTTPException(
            status_code=502,
            detail="Generation failed due to an internal error. Check server logs for details.",
        ) from exc
    finally:
        ACTIVE_GENERATIONS.labels(provider=request_body.provider).dec()
        MODEL_RUNNING_INSTANCES.labels(service=SERVICE_NAME, model=model).dec()
        # `holds_permit`, not `if semaphore`: the retry loop hands the permit back
        # across backoff, so an unconditional release here would release a permit
        # this request no longer owns — `ResizableSemaphore.release()` raises on
        # an over-release, which would replace the real error with a RuntimeError.
        if holds_permit:
            _drop_permit()
        if shutdown_manager:
            shutdown_manager.complete_task(task.task_id)
