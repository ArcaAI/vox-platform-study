"""The streaming generation path — the producer half of the split.

( This module owns the provider socket and nothing else
owns it. It runs as a detached task registered with :class:`GenerationHub`, so:

* the HTTP response that started it is just the first subscriber, and killing it
  changes nothing here;
* deltas reach attached subscribers **before** anything durable happens, so the
  client's latency never waits on Redis;
* the durable write is coalesced into one ``XADD`` per batch (AC-5);
* the only thing that ends this loop early is an **explicit** cancel or a
  configured abandonment deadline — never a socket event.

The metering, audit and metric behaviour of the pre-split implementation is
preserved verbatim; only the delivery mechanism changed.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

from text.core.exceptions import (
    EgressRefusedError,
    ProviderUnavailableError,
    ReasoningBudgetExhaustedError,
)
from text.core.locality import resolve_locality
from text.core.logging import get_logger
from text.core.metrics import (
    ACTIVE_GENERATIONS,
    CIRCUIT_BREAKER_STATE,
    GENERATION_ERRORS,
    GENERATION_LATENCY,
    GENERATION_TOTAL,
    MODEL_INFERENCE_LATENCY,
    MODEL_RUNNING_INSTANCES,
    SERVICE_NAME,
    STOP_REASON_TOTAL,
    TOKENS_PER_SECOND,
    TOKENS_TOTAL,
    TTFT_SECONDS,
)
from text.core.output_language_guard import (
    GuardLabels,
    guard_config,
    report_stream_output_language,
)
from text.models.requests import GenerateRequest, item_refs_wire
from text.models.stats import build_generation_stats
from text.models.stream import StreamChunk
from text.models.task import TaskStatus
from text.models.usage import build_usage_detail, engine_ms_from_stats, raw_usage_from_stats
from text.providers.base import LLMProvider
from text.providers.pool import ProviderByteCounts, count_provider_bytes
from text.routing.hub import BatchFlusher, GenerationEvent, GenerationPolicy, Producer
from text.routing.usage import _extract_stream_usage, funding_label
from text.services.attempt_meter import STATUS_CANCELLED, AttemptMeter
from text.services.circuit_breaker import CircuitBreaker, CircuitState
from text.services.egress import EgressContext
from text.services.egress_stream import StreamGate
from text.services.external_guardrail import ExternalGuardrailClient
from text.services.generation_audit import GenerationAuditEvent, GenerationAuditLogger
from text.services.output_gate import (
    OutputRejectedError,
    gate_completion,
    source_regions_of,
)
from text.services.pseudonymizer import Pseudonymizer
from text.services.retry_handler import (
    INVALID_REQUEST_ERROR_TYPE,
    PROVIDER_UNAVAILABLE_ERROR_TYPE,
    RATE_LIMITED_CODE,
    RATE_LIMITED_ERROR_TYPE,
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
from text.services.shutdown_manager import ShutdownManager
from text.services.task_manager import PRODUCER_LEASE_TTL_MS as DEFAULT_PRODUCER_LEASE_TTL_MS
from text.services.task_manager import TaskManager

logger = get_logger(__name__)

__all__ = [
    "_CB_STATE_MAP",
    "_run_streaming_generation",
    "_update_cb_metric",
    "run_generation_producer",
]


_CB_STATE_MAP = {
    CircuitState.CLOSED: 0,
    CircuitState.OPEN: 1,
    CircuitState.HALF_OPEN: 2,
}

#: How often the persisted cancel flag and the abandonment deadline are
# re-checked. "Between batches" ( in wall-clock terms — bounded so a
#: cancel lands promptly, gated so a long generation does not cost one Redis read
#: per token.
_CONTROL_POLL_INTERVAL_S = 0.5

#: TASK-1184 W8 F4 — how often a live producer restates its liveness lease, and the
#: lease's lifetime (re-exported from the task manager so a test can shorten both).
#: The refresh rides its OWN timer, never token cadence: a slow LLM silent for a
#: minute is alive, and must not be failed by a tail. Four refreshes per lease
#: lifetime, so three consecutive misses (a Redis blip, a stalled loop) are survived.
PRODUCER_LEASE_REFRESH_S = 2.0
PRODUCER_LEASE_TTL_MS = DEFAULT_PRODUCER_LEASE_TTL_MS


async def _refresh_producer_lease(
    task_manager: TaskManager, generation_id: str, attempts: AttemptMeter
) -> None:
    """One lease refresh. Never raises: a missed refresh is what the TTL's slack is for."""
    try:
        await task_manager.refresh_producer_lease(
            generation_id, attempts.snapshot(), ttl_ms=PRODUCER_LEASE_TTL_MS
        )
    except Exception as exc:  # noqa: BLE001 — liveness must never fail the generation
        logger.warning(
            "streaming_generation.lease_refresh_failed",
            generation_id=generation_id,
            error_type=type(exc).__name__,
        )


async def _keep_producer_lease(
    task_manager: TaskManager,
    generation_id: str,
    attempts: AttemptMeter,
    stop: asyncio.Event,
) -> None:
    """Refresh the lease every :data:`PRODUCER_LEASE_REFRESH_S` until ``stop`` is set.

    Waits on the event rather than ``asyncio.sleep`` so the loop always yields and
    ends the moment the producer does.
    """
    while not stop.is_set():
        try:
            await asyncio.wait_for(stop.wait(), timeout=PRODUCER_LEASE_REFRESH_S)
        except TimeoutError:
            await _refresh_producer_lease(task_manager, generation_id, attempts)


def _update_cb_metric(provider_name: str, cb: CircuitBreaker) -> None:
    CIRCUIT_BREAKER_STATE.labels(provider=provider_name).set(_CB_STATE_MAP.get(cb.state, 0))


def _stream_failure_type(exc: BaseException) -> str:
    """The ``should_retry`` verdict input for a failed stream attempt."""
    # A reasoning-exhausted call has had its own raised-cap retry: it is a model behaviour, like these.
    if isinstance(exc, ProviderUnavailableError | ReasoningBudgetExhaustedError) or is_egress_refusal(exc):
        return PROVIDER_UNAVAILABLE_ERROR_TYPE
    if is_provider_rate_limited(exc):
        return RATE_LIMITED_ERROR_TYPE
    if is_provider_invalid_request(exc):
        return INVALID_REQUEST_ERROR_TYPE
    if isinstance(exc, TimeoutError):
        return "timeout"
    return "provider_error"


async def _stream_with_retry(
    provider: LLMProvider,
    request_body: GenerateRequest,
    generation_id: str,
    attempts: AttemptMeter | None = None,
) -> AsyncIterator[StreamChunk]:
    """The provider's stream, retried only BEFORE its first chunk (TASK-1150 AC-27).

    Past the first chunk the client already holds output, so a failure there is terminal. A caller
    that states no ``retry_config`` keeps its single attempt: the gateway states one per lane.
    """
    config = request_body.retry_config
    stated = "retry_config" in request_body.model_fields_set
    started = time.monotonic()
    attempt = 0
    while True:
        emitted = False
        if attempts is not None:
            attempts.begin(attempt)
        try:
            async for chunk in provider.generate_stream(request_body):
                if attempts is not None:
                    attempts.observe_chunk(chunk)
                emitted = True
                yield chunk
            if attempts is not None:
                attempts.finish()
            return
        except Exception as exc:
            if attempts is not None:
                attempts.fail(exc)
            if emitted or not stated:
                raise
            error_type = _stream_failure_type(exc)
            if not should_retry(error_type, config.retry_on, attempt, config.max_retries):
                raise
            backoff = calculate_backoff(attempt, retry_after=retry_after_from(exc))
            if not retry_budget_allows(started, config.total_budget_ms, backoff):
                logger.warning(
                    "streaming_generation.retry_budget_exhausted",
                    generation_id=generation_id,
                    attempt=attempt + 1,
                    budget_ms=config.total_budget_ms,
                )
                raise
            logger.warning(
                "streaming_generation.retry",
                generation_id=generation_id,
                attempt=attempt + 1,
                max_retries=config.max_retries,
                backoff_s=round(backoff, 2),
                error_type=error_type,
            )
            await asyncio.sleep(backoff)
            attempt += 1


async def run_generation_producer(
    producer: Producer,
    task_manager: TaskManager,
    provider: LLMProvider,
    request_body: GenerateRequest,
    *,
    provider_name: str = "unknown",
    model: str = "default",
    shutdown_manager: ShutdownManager | None = None,
    circuit_breakers: dict[str, CircuitBreaker] | None = None,
    generation_audit: GenerationAuditLogger | None = None,
    tenant_id: str | None = None,
    request_id: str | None = None,
    byok: bool = False,
    connection_id: str | None = None,
    policy: GenerationPolicy | None = None,
    guardrail_client: ExternalGuardrailClient | None = None,
    guardrail_usage: dict[str, Any] | None = None,
    app_state: Any = None,
    egress: EgressContext | None = None,
    connection_breaker: CircuitBreaker | None = None,
) -> None:
    """Drive one generation to its terminal frame. Never raises to the hub.

    ``egress`` (TASK-1035) is the request's egress state: ``request_body`` is
    already what the PROVIDER receives (tokens on cloud). Whenever a window must be
    screened (a guardrail client is wired) or re-identified (cloud), deltas are
    released a SENTENCE WINDOW at a time, after the window passed the outbound
    screen (OD-7, `services/egress_stream.py`); a blocked window is never emitted.
    With neither — the unwired unit harness on a local provider — deltas pass
    through live exactly as before.

    ``guardrail_usage`` (TASK-959) is the INPUT gate's own spend, already
    measured by the route before this producer started, carried through onto the
    terminal frame. A streamed generation runs the same moderation call a
    blocking one does and burns the same guardrail tokens; the blocking response
    has always had a slot for them and the stream had none, so that spend simply
    never reached the billing plane. Passing it through is the whole fix — this
    producer never calls guardrail for usage, it only forwards what it was given.

    ``guardrail_client`` / ``app_state`` feed the post-receive gate
    (`services/output_gate.py`): the ASSEMBLED completion is screened after the
    provider stream ends and before the terminal frame. Both default to ``None``
    — the dev/CI bypass, and what every pre-existing caller gets — so an
    unwired producer behaves exactly as it did; the ``/generate`` route passes
    the live client and state.

    ``connection_breaker`` (TASK-1150) is a tenant connection's own breaker, used instead of the
    provider's entry in ``circuit_breakers``. It writes no state gauge: that gauge is labelled by
    provider, and one tenant's endpoint is not the provider's state.
    """
    generation_id = producer.generation_id
    resolved_model = model or request_body.model
    resolved_provider = provider_name or request_body.provider
    effective_policy = policy or GenerationPolicy()
    if egress is None:
        # A caller that built no egress state (direct producer callers): nothing
        # was pseudonymized, so there is nothing to restore — only to screen.
        egress = EgressContext(
            locality=resolve_locality(resolved_provider, request_body.provider_locality),
            pseudonymizer=Pseudonymizer([]),
            provider_request=request_body,
            source_regions=source_regions_of(request_body),
        )
    active_egress = egress
    # TASK-1150 C-6 — each attempt's row, closed here when the consumer stops reading early.
    attempts = AttemptMeter(
        request_body,
        operation="generate_stream",
        provider=resolved_provider,
        model=resolved_model,
        locality=active_egress.locality,
        tenant_id=tenant_id,
        request_id=request_id or generation_id,
    )

    async def _screen_window(window: str) -> None:
        await gate_completion(
            guardrail_client,
            completion=window,
            source_regions=active_egress.source_regions,
            tenant_id=tenant_id,
            tenant_policy=request_body.guardrail_policy,
            app_state=app_state,
            where="streaming.run_generation_producer",
            locality=active_egress.locality,
            outcome=active_egress.guardrail,
            # TASK-1050 (W2a2 wire). `request_body` is what the provider received.
            caller="text.generate",
            agent_slug=request_body.agent_slug,
            response_items=item_refs_wire(request_body.response_items),
            prompt_context=request_body.prompt,
            provider_overrides=request_body.provider_overrides,
            response_use=getattr(request_body, "response_use", None),
        )

    gate: StreamGate | None = (
        StreamGate(screen=_screen_window, restore=active_egress.restore)
        if guardrail_client is not None or active_egress.is_cloud
        else None
    )
    rejection: OutputRejectedError | None = None

    flusher = BatchFlusher(
        generation_id=generation_id,
        provider=resolved_provider,
        write=lambda batch: task_manager.append_batch(
            generation_id, batch, tenant_id=tenant_id, correlation_id=request_id
        ),
    )
    flush_task = asyncio.create_task(flusher.run(), name=f"text-flush-{generation_id}")

    def emit(chunk: StreamChunk) -> None:
        """Publish one delta: subscribers first, durability second.

        The wire JSON is built exactly once here and reused by every subscriber
        and by the durable write — the single encode that replaces the two JSON
        passes and two pydantic validations the per-chunk path spent per token.
        """
        event = GenerationEvent(
            seq=producer.next_seq(), event=chunk.type, payload=chunk.model_dump_json()
        )
        producer.publish(event)
        flusher.offer(event)

    #: TASK-1050: notices already published as `guardrail.notice` events.
    emitted_notices: set[str] = set()

    def emit_notices() -> None:
        """Publish every notice not yet sent, one `guardrail.notice` event each, as known.

        The inbound ones before the first delta; each outbound one right after the
        window that raised it was screened — and a block's notice before its terminal
        ``error`` frame. PHI-free by construction (`services/guardrail_notices`).
        """
        for notice in active_egress.guardrail.notices:
            if notice["noticeId"] not in emitted_notices:
                emitted_notices.add(notice["noticeId"])
                emit(StreamChunk(type="guardrail.notice", data=notice))

    async def emit_terminal(chunk: StreamChunk) -> None:
        """Publish the terminal frame and make it durable **immediately**.

        Deliberately NOT coalesced. Coalescing exists to amortise a per-token
        cost and there is exactly one of these per generation; meanwhile it
        carries the usage block the gateway meters from, so it wants its own
        envelope and its own idempotency key, and a client reconnecting the
        instant it sees ``done`` must find it already in the buffer.

        Written after the coalescer has drained, so the replay order is deltas
        then terminal — which is also what makes its sequence number line up:
        the batch entries carry seqs 1..N explicitly, and this entry lands at
        N+1 from both sides.
        """
        flusher.close()
        try:
            await flush_task
        except Exception as exc:  # noqa: BLE001 — durability is best-effort
            logger.warning(
                "streaming_generation.flush_drain_failed",
                generation_id=generation_id,
                error=str(exc),
            )
        event = GenerationEvent(
            seq=producer.next_seq(), event=chunk.type, payload=chunk.model_dump_json()
        )
        producer.publish(event)
        await task_manager.append_chunk(
            generation_id, chunk, tenant_id=tenant_id, correlation_id=request_id
        )

    # TASK-1184 W8 F4 — declare the lease BEFORE the task reads RUNNING, so no tail
    # ever sees a RUNNING task of ours without one; then keep it on a timer.
    # The keeper starts inside the `try` below, so its `finally` always stops it.
    await _refresh_producer_lease(task_manager, generation_id, attempts)
    lease_stop = asyncio.Event()
    lease_task: asyncio.Task[None] | None = None
    await task_manager.update_task(generation_id, status=TaskStatus.RUNNING)
    ACTIVE_GENERATIONS.labels(provider=resolved_provider).inc()
    # Cross-service per-model running gauge (streaming path).
    MODEL_RUNNING_INSTANCES.labels(service=SERVICE_NAME, model=resolved_model).inc()
    start = time.monotonic()
    first_chunk_recorded = False
    ttft_ms: int | None = None
    total_input_tokens = 0
    total_output_tokens = 0
    reported_total_tokens: int | None = None
    raw_usage: dict[str, Any] | None = None
    stream_finish_reason: str | None = None
    stopped_reason: str | None = None
    next_control_poll = start + _CONTROL_POLL_INTERVAL_S
    emit_notices()  # the inbound gate's, known before the provider was called
    # The provider's own ``done`` frame, held back so the usage block can be
    # folded into it. The SSE reader STOPS at the first ``done``/``error``, so a
    # usage frame appended after one would never be delivered.
    pending_done: StreamChunk | None = None
    # What the consumer has SEEN, for the post-receive gate. Deltas are
    # published live and cannot be recalled, so the verdict is on the assembled
    # text at end-of-stream — and on an early-stopped partial, which was
    # delivered too.
    content_parts: list[str] = []
    reasoning_parts: list[str] = []
    # TASK-959 — what the provider socket consumed, and what the engine said it
    # spent. Both are assigned inside the streaming block below and read from
    # here by `_usage_detail`, which the abort arm also calls after that block
    # has exited.
    byte_counts: ProviderByteCounts | None = None
    engine_ms: int | None = None

    def _usage_detail(*, interrupted: bool, total_ms: int | None = None) -> dict[str, Any]:
        """The block the gateway meters from, as of NOW.

        ``total_ms`` defaults to the elapsed time at the moment of the call,
        which is what the abort and rejection arms want; the clean terminal frame
        passes the same ``latency_ms`` its stats and its audit event carry, so all
        three agree.
        """
        return build_usage_detail(
            task_id=generation_id,
            request_id=request_id,
            provider=resolved_provider,
            model=resolved_model or "",
            prompt_tokens=total_input_tokens,
            completion_tokens=total_output_tokens,
            total_tokens=reported_total_tokens,
            raw=raw_usage,
            interrupted=interrupted,
            byok=byok,
            connection_id=connection_id,
            total_ms=(total_ms if total_ms is not None else int((time.monotonic() - start) * 1000)),
            ttft_ms=ttft_ms,
            engine_ms=engine_ms,
            request_bytes=(
                byte_counts.request_bytes
                if byte_counts is not None and byte_counts.observed
                else None
            ),
            response_bytes=(
                byte_counts.response_bytes
                if byte_counts is not None and byte_counts.observed
                else None
            ),
        ).model_dump(mode="json")

    def _terminal_data(data: dict[str, Any]) -> dict[str, Any]:
        """`data` plus the safety plane's own spend and the egress summary.

        Guardrail usage is omitted when absent rather than sent as an empty object:
        a zero row is indistinguishable from a free call. The egress summary
        (TASK-1035) is counts only.
        """
        if guardrail_usage is not None:
            data["guardrail_usage"] = guardrail_usage
        data["egress"] = active_egress.summary.model_dump(mode="json")
        # TASK-1050: both lists, whatever the outcome (the reconciler keys on the ids).
        data["guardrail_notices"] = list(active_egress.guardrail.notices)
        data["guardrail_evaluation_ids"] = list(active_egress.guardrail.evaluation_ids)
        return data

    def _record(chunk: StreamChunk) -> None:
        """What the consumer has SEEN — re-identified — for the task record."""
        if chunk.content:
            if chunk.type == "chunk":
                content_parts.append(chunk.content)
            elif chunk.type == "reasoning":
                reasoning_parts.append(chunk.content)

    def _log_audit(*, status: str, latency_ms: int, finish_reason: str, error: str | None) -> None:
        """Log the generation's REAL totals, once, when the stream has ended."""
        if generation_audit is None:
            return
        generation_audit.log_generation(
            GenerationAuditEvent(
                request_id=request_id or "unknown",
                timestamp=datetime.now(UTC).isoformat(),
                provider=resolved_provider,
                model=resolved_model or "",
                status=status,
                prompt_tokens=total_input_tokens,
                completion_tokens=total_output_tokens,
                total_tokens=(
                    reported_total_tokens
                    if reported_total_tokens is not None
                    else total_input_tokens + total_output_tokens
                ),
                latency_ms=latency_ms,
                finish_reason=finish_reason,
                error=error,
                tenant_id=tenant_id,
            )
        )

    async def _should_stop() -> str | None:
        """Explicit cancel, or a configured deadline. Never a socket state.

        Polled on a wall-clock gate rather than per delta: the in-memory flag is
        free and is what a same-pod cancel sets, the persisted flag costs one
        Redis read per :data:`_CONTROL_POLL_INTERVAL_S` and is what makes a
        cancel work across pods.
        """
        nonlocal next_control_poll
        if producer.cancelled:
            return "cancelled"
        now = time.monotonic()
        if now < next_control_poll:
            return None
        next_control_poll = now + _CONTROL_POLL_INTERVAL_S
        try:
            if await task_manager.is_cancel_requested(generation_id):
                producer.request_cancel()
                return "cancelled"
        except Exception as exc:  # noqa: BLE001 — a flag-store blip must not kill a generation
            logger.warning(
                "streaming_generation.cancel_probe_failed",
                generation_id=generation_id,
                error=str(exc),
            )
        return producer.should_abandon(effective_policy, now)

    try:
        lease_task = asyncio.create_task(
            _keep_producer_lease(task_manager, generation_id, attempts, lease_stop),
            name=f"text-lease-{generation_id}",
        )
        # TASK-959 M-4 — count bytes for exactly as long as the provider socket
        # is open. The record is assigned to the enclosing scope so the terminal
        # frame (and the abort arm below, which runs after this block has exited)
        # still reads what the stream actually consumed: the binding ends here,
        # the record does not.
        with count_provider_bytes(resolved_provider, funding=funding_label(byok)) as counted_bytes:
            byte_counts = counted_bytes
            attempts.bind_bytes(counted_bytes)
            async for chunk in _stream_with_retry(provider, request_body, generation_id, attempts):
                if not first_chunk_recorded:
                    ttft = time.monotonic() - start
                    TTFT_SECONDS.labels(provider=resolved_provider, model=resolved_model).observe(
                        ttft
                    )
                    ttft_ms = int(ttft * 1000)
                    first_chunk_recorded = True
                if chunk.type == "usage" and isinstance(chunk.data, dict):
                    # TAKE-LAST, never sum. Anthropic restates its usage cumulatively
                    # on every ``message_delta``, so summing multiplies the bill by
                    # the number of deltas; every other provider reports usage
                    # exactly once, for which take-last is identical to summing.
                    prompt, completion, total = _extract_stream_usage(chunk.data)
                    total_input_tokens = prompt
                    total_output_tokens = completion
                    reported_total_tokens = total
                    raw_usage = raw_usage_from_stats(chunk.data) or raw_usage
                    # The engine's OWN time, where the engine reports one. It
                    # rides on the same chunk's `engine_native`, which is the
                    # only place a native timing survives into the stream.
                    # An explicit None check, not `or`: a genuine 0 ms (a
                    # one-token completion, rounded) is an observation.
                    reported_engine_ms = engine_ms_from_stats(chunk.data)
                    if reported_engine_ms is not None:
                        engine_ms = reported_engine_ms
                if chunk.type == "done":
                    if isinstance(chunk.data, dict):
                        stream_finish_reason = (
                            chunk.data.get("finish_reason") or stream_finish_reason
                        )
                    # Hold it back; it is re-emitted below carrying the usage block.
                    pending_done = chunk
                    continue
                if gate is not None and chunk.content and chunk.type in ("chunk", "reasoning"):
                    try:
                        released = await gate.feed(chunk.type, chunk.content)
                    except OutputRejectedError as exc:
                        rejection = exc
                        break
                    finally:
                        emit_notices()
                    for piece in released:
                        _record(piece)
                        emit(piece)
                else:
                    _record(chunk)
                    emit(chunk)

                stopped_reason = await _should_stop()
                if stopped_reason:
                    logger.info(
                        "streaming_generation.stopped_early",
                        generation_id=generation_id,
                        reason=stopped_reason,
                    )
                    break
        # Still open only if the loop above stopped reading: the provider did not fail, we left.
        attempts.finish(
            STATUS_CANCELLED, cause=type(rejection).__name__ if rejection is not None else None
        )

        latency_ms = int((time.monotonic() - start) * 1000)
        # stamp normalized stop-reason + decode-throughput fleet
        # metrics from the streamed native finish reason / token counts. Never
        # allowed to fail the stream (best-effort telemetry).
        try:
            stream_stats = build_generation_stats(
                provider=resolved_provider,
                model=resolved_model or "",
                raw_stop_reason=stream_finish_reason or "stop",
                prompt_tokens=total_input_tokens,
                predicted_tokens=total_output_tokens,
                total_ms=latency_ms,
                ttft_ms=ttft_ms,
            )
            if stream_stats.tokens_per_second is not None:
                TOKENS_PER_SECOND.labels(provider=resolved_provider, model=resolved_model).observe(
                    stream_stats.tokens_per_second
                )
            STOP_REASON_TOTAL.labels(
                provider=resolved_provider,
                model=resolved_model,
                stop_reason=stream_stats.stop_reason,
            ).inc()
        except Exception as exc:  # noqa: BLE001 — telemetry must never fail the stream
            logger.warning(
                "streaming_generation.stats_degraded",
                generation_id=generation_id,
                error=str(exc),
            )

        # Post-receive guardrail gate (TASK-871), now per sentence window
        # (TASK-1035 OD-7): every window was screened BEFORE release, and what is
        # still buffered is screened and released here. On rejection the terminal
        # frame is ``error`` (every consumer discards on it), the task record is
        # FAILED with a ``guardrail_rejected:`` error, and the breaker is NOT
        # tripped: a refused completion is not provider unhealth.
        try:
            if rejection is not None:
                raise rejection
            if gate is not None:
                try:
                    flushed = await gate.flush()
                finally:
                    emit_notices()
                for piece in flushed:
                    _record(piece)
                    emit(piece)
        except OutputRejectedError as rejected:
            active_egress.pii_leak_blocked = rejected.pii_leak
            active_egress.log("stream")
            logger.warning(
                "streaming_generation.rejected_by_guardrail",
                generation_id=generation_id,
                code=rejected.code,
                reason=rejected.reason,
                retryable=rejected.retryable,
            )
            await emit_terminal(
                StreamChunk(
                    type="error",
                    data=_terminal_data(
                        rejected.terminal_data(
                            usage=_usage_detail(
                                interrupted=bool(stopped_reason), total_ms=latency_ms
                            )
                        )
                    ),
                )
            )
            await task_manager.update_task(
                generation_id, status=TaskStatus.FAILED, error=rejected.task_error
            )
            GENERATION_ERRORS.labels(
                provider=resolved_provider, model=resolved_model, error_type="guardrail_rejected"
            ).inc()
            GENERATION_TOTAL.labels(
                provider=resolved_provider, model=resolved_model, status="rejected"
            ).inc()
            _log_audit(
                status="rejected",
                latency_ms=latency_ms,
                finish_reason="guardrail_rejected",
                error=rejected.task_error,
            )
            return

        # The terminal frame, carrying the usage block the gateway meters from.
        # A provider that emitted no ``done`` of its own still gets one, so the
        # frame the gateway keys on is always present. An early stop is terminal
        # too — the tokens it already burned are reported, never dropped.
        done_data: dict[str, Any] = dict(
            pending_done.data if pending_done and isinstance(pending_done.data, dict) else {}
        )
        done_data.setdefault("finish_reason", stopped_reason or stream_finish_reason or "stop")
        if stopped_reason:
            done_data["stopped_reason"] = stopped_reason
        terminal_usage_detail = _usage_detail(interrupted=bool(stopped_reason), total_ms=latency_ms)
        done_data["usage"] = terminal_usage_detail
        # TASK-1181 — a delivered stream is never rewritten: the output-language guard only counts
        # what the consumer saw (re-identified) and reports `clean` / `unresolved` here.
        output_language = getattr(request_body, "output_language", None)
        if output_language is not None:
            done_data["stats"] = {
                "output_language": report_stream_output_language(
                    output_language,
                    config=guard_config(app_state),
                    content="".join(content_parts),
                    labels=GuardLabels(
                        provider=resolved_provider,
                        model=resolved_model or "",
                        agent_slug=request_body.agent_slug,
                        tenant_id=tenant_id,
                    ),
                ).model_dump(mode="json")
            }
        active_egress.log("stream")
        await emit_terminal(StreamChunk(type="done", data=_terminal_data(done_data)))

        terminal_status = TaskStatus.CANCELLED if stopped_reason else TaskStatus.COMPLETED
        # TASK-890 — persist WHAT was generated and WHAT it cost, not only that it finished.
        # `GET /tasks/{id}` is how a gateway bench finalizes (it never trusts the browser to hand
        # the text back), and until this line it answered `content: null` / `usage: null` for
        # every completed generation, so a prompt-bench run scored an empty string and metered
        # nothing. The bytes are the ones already in the task's chunk stream, under the same TTL.
        await task_manager.update_task(
            generation_id,
            status=terminal_status,
            content="".join(content_parts),
            usage={
                "prompt_tokens": total_input_tokens,
                "completion_tokens": total_output_tokens,
                "total_tokens": total_input_tokens + total_output_tokens,
            },
            # J3-4 — the SAME block the terminal frame just carried. A bench that
            # finalizes by reading the task back needs the meterable form, not three
            # counts: without an `endpoint_kind` the gateway ledger records nothing
            # rather than guess an arithmetic convention.
            usage_detail=terminal_usage_detail,
        )
        GENERATION_TOTAL.labels(
            provider=resolved_provider,
            model=resolved_model,
            status="cancelled" if stopped_reason else "completed",
        ).inc()
        GENERATION_LATENCY.labels(provider=resolved_provider, model=resolved_model).observe(
            latency_ms / 1000
        )
        # Cross-service per-model inference latency (streaming path).
        MODEL_INFERENCE_LATENCY.labels(service=SERVICE_NAME, model=resolved_model).observe(
            latency_ms / 1000
        )
        if total_input_tokens or total_output_tokens:
            TOKENS_TOTAL.labels(
                provider=resolved_provider, model=resolved_model, direction="input"
            ).inc(total_input_tokens)
            TOKENS_TOTAL.labels(
                provider=resolved_provider, model=resolved_model, direction="output"
            ).inc(total_output_tokens)
        cb = connection_breaker or (circuit_breakers or {}).get(resolved_provider)
        if cb:
            cb.record_success()
            if connection_breaker is None:
                _update_cb_metric(resolved_provider, cb)
        _log_audit(
            status="cancelled" if stopped_reason else "completed",
            latency_ms=latency_ms,
            finish_reason=stopped_reason or stream_finish_reason or "stop",
            error=None,
        )
    except Exception as exc:
        attempts.fail(exc)
        latency_ms = int((time.monotonic() - start) * 1000)
        # D5: the retry before the first token (`_stream_with_retry`) refuses a
        # deterministic 4xx, so "no retry on a deterministic
        # 4xx" holds — the fix here is the terminal frame's `code`,
        # so a rejected-for-context-size stream reads the same as the
        # blocking `/generate` 422 instead of the opaque "internal error"
        # every other provider failure gets.
        # D-5 (TASK-993): this producer shares the `circuit_breakers` dict with
        # the blocking `/generate` route, so a vendor 429 counted here would
        # open the very breaker that route just declined to open — and the
        # clinical planes stream. Same three-way verdict, same `RATE_LIMITED`
        # token on the frame as the blocking 429's `error_code`, so a client
        # reads one vocabulary whichever way it asked for the generation.
        is_rate_limited = is_provider_rate_limited(exc)
        is_invalid_request = is_provider_invalid_request(exc)
        if is_rate_limited:
            error_type, code = RATE_LIMITED_ERROR_TYPE, RATE_LIMITED_CODE
        elif is_invalid_request:
            error_type, code = INVALID_REQUEST_ERROR_TYPE, provider_error_code_from(exc)
        else:
            error_type, code = "provider_error", None
        logger.error(
            "streaming_generation.failed",
            generation_id=generation_id,
            error=str(exc),
            error_type=error_type,
            code=code,
            exc_info=True,
        )
        await task_manager.update_task(generation_id, status=TaskStatus.FAILED, error=str(exc))
        # The interrupted stream still burned whatever tokens it had already
        # reported — emit them. Dropping the tail here is the bug
        # class: the provider bills for work whose only record we threw away.
        # The block carries the SAME id a clean completion would, so the
        # gateway's idempotency key converges instead of double-billing.
        if is_rate_limited:
            # A FIXED sentence, matching the blocking route's 429 body: the
            # vendor's own text can quote the prompt.
            error_message = "The upstream model provider is rate limiting this request."
        elif is_invalid_request or isinstance(exc, EgressRefusedError):
            # An egress refusal names only the host (`providers/pool.egress_refusals`).
            error_message = str(exc)
        else:
            error_message = "Generation failed due to an internal error."
        error_data: dict[str, Any] = {
            "error": error_message,
            "usage": _usage_detail(interrupted=True, total_ms=latency_ms),
        }
        if code is not None:
            error_data["code"] = code
        await emit_terminal(StreamChunk(type="error", data=_terminal_data(error_data)))
        _log_audit(
            status="failed",
            latency_ms=latency_ms,
            finish_reason="error",
            error=str(exc),
        )
        GENERATION_ERRORS.labels(
            provider=resolved_provider, model=resolved_model, error_type=error_type
        ).inc()
        GENERATION_TOTAL.labels(
            provider=resolved_provider, model=resolved_model, status="failed"
        ).inc()
        cb = connection_breaker or (circuit_breakers or {}).get(resolved_provider)
        if cb and counts_against_provider_health(exc):
            cb.record_failure(is_rate_limit=is_rate_limited)
            if connection_breaker is None:
                _update_cb_metric(resolved_provider, cb)
    finally:
        attempts.finish(STATUS_CANCELLED)  # a task cancelled mid-call; otherwise already closed
        # ``emit_terminal`` normally drains the coalescer; this covers the paths
        # that never reached one (a cancellation propagating in, say). Both are
        # idempotent, so draining twice is free.
        flusher.close()
        if not flush_task.done():
            try:
                await flush_task
            except Exception as exc:  # noqa: BLE001 — durability is best-effort
                logger.warning(
                    "streaming_generation.flush_drain_failed",
                    generation_id=generation_id,
                    error=str(exc),
                )
        # The lease lapses on its own TTL; the task is terminal by now, so no tail acts.
        lease_stop.set()
        if lease_task is not None:
            await asyncio.gather(lease_task, return_exceptions=True)
        # TASK-1184 W8 F5 — after the keeper stopped, so no refresh re-indexes us. A
        # miss is harmless: the sweep drops the entry once the lease lapses.
        try:
            await task_manager.leave_producer_index(generation_id)
        except Exception as exc:  # noqa: BLE001 — bookkeeping must never fail the generation
            logger.warning(
                "streaming_generation.producer_index_leave_failed",
                generation_id=generation_id,
                error_type=type(exc).__name__,
            )
        producer.finish()
        ACTIVE_GENERATIONS.labels(provider=resolved_provider).dec()
        MODEL_RUNNING_INSTANCES.labels(service=SERVICE_NAME, model=resolved_model).dec()
        if shutdown_manager:
            shutdown_manager.complete_task(generation_id)


async def _run_streaming_generation(
    task_manager: TaskManager,
    provider: LLMProvider,
    task_id: str,
    request_body: GenerateRequest,
    **kwargs: Any,
) -> None:
    """Run one generation to completion with **no hub and no subscribers**.

    The producer body does not require a hub — a hub only decides who can watch.
    This entry point runs it standalone and awaits it, which is what a caller
    that just wants the generation performed (and its terminal frame persisted)
    actually needs. Retained under its pre-split name and signature because that
    is exactly its contract.
    """
    producer = Producer(task_id, provider=kwargs.get("provider_name") or "unknown")
    await run_generation_producer(producer, task_manager, provider, request_body, **kwargs)
