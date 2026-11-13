"""Custom Prometheus metrics for LLM operations."""

from __future__ import annotations

import time
from collections.abc import Iterator
from contextlib import contextmanager

from prometheus_client import Counter, Gauge, Histogram

GENERATION_TOTAL = Counter(
    "text_generation_total",
    "Total generation requests",
    ["provider", "model", "status"],
)

GENERATION_LATENCY = Histogram(
    "text_generation_latency_seconds",
    "Generation request latency in seconds",
    ["provider", "model"],
    buckets=[0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0, 60.0, 120.0, 300.0],
)

TOKENS_TOTAL = Counter(
    "text_tokens_total",
    "Total tokens processed",
    ["provider", "model", "direction"],
)

GENERATION_ERRORS = Counter(
    "text_generation_errors_total",
    "Total generation errors",
    ["provider", "model", "error_type"],
)

ACTIVE_GENERATIONS = Gauge(
    "text_active_generations",
    "Currently active generation requests",
    ["provider"],
)

PROVIDER_HEALTH = Gauge(
    "text_provider_health",
    "Provider health status (1=healthy, 0=unhealthy)",
    ["provider"],
)

HEALTH_CHECK_LATENCY = Histogram(
    "text_health_check_latency_seconds",
    "Health check latency per provider",
    ["provider"],
    buckets=[0.01, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0],
)

TTFT_SECONDS = Histogram(
    "text_time_to_first_token_seconds",
    "Time to first token for streaming responses",
    ["provider", "model"],
    buckets=[0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0],
)

# decode throughput and normalized stop-reason fleet aggregates.
TOKENS_PER_SECOND = Histogram(
    "text_tokens_per_second",
    "Predicted tokens per second (decode throughput) per generation",
    ["provider", "model"],
    buckets=[1, 2.5, 5, 10, 25, 50, 75, 100, 150, 200, 300, 500],
)

STOP_REASON_TOTAL = Counter(
    "text_stop_reason_total",
    "Generations by normalized AD-1 stop reason",
    ["provider", "model", "stop_reason"],
)

# AD-4 — production-engine prefix/prompt cache visibility. Scraped
# from the engine's own ``/metrics`` (vLLM prefix-cache counters) and re-exported
# here as a single Text-owned gauge so the 4D cache-friendliness dashboard reads
# one metric name regardless of engine.
TEXT_ENGINE_CACHE_HIT_RATE = Gauge(
    "text_engine_cache_hit_rate",
    "Prefix/prompt cache hit rate of the backing inference engine (0.0-1.0).",
    ["engine"],
)

QUEUE_SIZE = Gauge(
    "text_queue_size",
    "Current queue size per provider",
    ["provider"],
)

QUEUE_WAIT_TIME = Histogram(
    "text_queue_wait_seconds",
    "Time spent waiting in queue",
    ["provider"],
    buckets=[0.1, 0.5, 1.0, 2.5, 5.0, 10.0, 30.0, 60.0],
)

RATE_LIMIT_REJECTIONS = Counter(
    "text_rate_limit_rejections_total",
    "Requests rejected due to rate limiting",
    ["provider"],
)

CIRCUIT_BREAKER_STATE = Gauge(
    "text_circuit_breaker_state",
    "Circuit breaker state (0=closed, 1=open, 2=half_open)",
    ["provider"],
)

CONCURRENT_REQUESTS = Gauge(
    "text_concurrent_requests",
    "Current concurrent requests per provider",
    ["provider"],
)

# ---------------------------------------------------------------------------
# Network consumption per upstream (TASK-959 M-4)
# ---------------------------------------------------------------------------
# Counted at the ONE seam every pooled adapter already passes through — the
# draining transport in `providers/pool.py` — so a new adapter on the pool is
# metered by construction rather than by remembering to instrument it.
#
# `direction` uses the ledger's own vocabulary (`EGRESS_BYTE` / `INGRESS_BYTE`)
# rather than request/response, because these counters and the ledger rows they
# corroborate must be comparable without a translation table. `funding` is the
# tier that paid for the call (`tenant` = BYOK, `platform` = the platform's own
# credential), so a byte total can be split the same way spend already is.
#
# Bodies only: request and response BODY bytes, never headers or TLS framing.
# Stated on the metric because a capacity plan built on it would otherwise
# silently under-count by the header budget of every call.

PROVIDER_BYTES = Counter(
    "text_provider_bytes_total",
    "Body bytes exchanged with an upstream provider, by direction and funding tier",
    ["provider", "direction", "funding"],
)

# ---------------------------------------------------------------------------
# Worker pool — async out-of-process task dispatch, separate from
# the sync-path metrics above. `task_type` ("embedding" | "batch_generation")
# is the label KEDA's Prometheus scaler (arca/hope-v2-deployment, not this
# repo) would key a per-pool `ScaledObject` trigger on. `text_`-prefixed like
# every OTHER metric in this file (post-/740) — a lone differently
# prefixed metric next to them would be its own drift.
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# Cross-service per-model contract metrics
# ---------------------------------------------------------------------------
# Standardized {service, model} pair emitted IDENTICALLY by every HOPE model
# service (STT, Text, NLP, Guardrail) so the platform-metrics backend can read
# per-model "running" + "avg latency" with ONE PromQL pattern. The name and
# label keys must stay byte-identical across services.

SERVICE_NAME = "text"

MODEL_RUNNING_INSTANCES = Gauge(
    "model_running_instances",
    "In-flight inference operations currently running, by service and model.",
    ["service", "model"],
)

MODEL_INFERENCE_LATENCY = Histogram(
    "model_inference_latency_seconds",
    "Per-inference wall-clock latency in seconds, by service and model.",
    ["service", "model"],
    buckets=[
        0.005,
        0.01,
        0.025,
        0.05,
        0.1,
        0.25,
        0.5,
        1.0,
        2.5,
        5.0,
        10.0,
        30.0,
        60.0,
        120.0,
        300.0,
    ],
)


@contextmanager
def track_model_inference(model: str, service: str = SERVICE_NAME) -> Iterator[None]:
    """Track one model inference: bump the running gauge for its duration and
    observe its latency. The gauge is always decremented, even on error.
    """
    MODEL_RUNNING_INSTANCES.labels(service=service, model=model).inc()
    start = time.perf_counter()
    try:
        yield
    finally:
        MODEL_INFERENCE_LATENCY.labels(service=service, model=model).observe(
            time.perf_counter() - start
        )
        MODEL_RUNNING_INSTANCES.labels(service=service, model=model).dec()


# TASK-970 — how often an admin's reasoning posture could NOT be honoured by
# the engine it was routed to. The owner decision is "log and proceed": an
# engine that cannot express the posture sends nothing and the call RUNS, so
# without a counter the only evidence is a line in Loki and the surprise on the
# bill. `reason` separates "this engine expresses nothing" from "the on/off
# switch landed but the named effort could not be pinned".
REASONING_UNENFORCEABLE_TOTAL = Counter(
    "text_reasoning_unenforceable_total",
    "Generations whose resolved reasoning posture the engine could not express",
    ["provider", "model", "reason"],
)

# TASK-1069 R-1 — reasoning was OFF but the engine spent the output budget reasoning
# (empty/near-empty content, `finish_reason: length`). `outcome` is `recovered` (the one
# raised-cap retry produced content) or `failed` (it did not; REASONING_BUDGET_EXHAUSTED).
REASONING_BUDGET_EXHAUSTED_TOTAL = Counter(
    "text_reasoning_budget_exhausted_total",
    "Reasoning-off generations whose output budget was consumed by reasoning",
    ["provider", "model", "outcome"],
)

# TASK-1181 — the output-language guard on note-writing generations. `agent_slug` is the request's
# slug or `unknown`; tenant is deliberately NOT a label (cardinality): the per-tenant drill-down is
# the `text.output_language.guard` log line.
OUTPUT_LANGUAGE_GUARD_TOTAL = Counter(
    "text_output_language_guard_total",
    "Output-language checks on generations that asked for one, by outcome",
    ["provider", "model", "agent_slug", "outcome"],
)

OUTPUT_LANGUAGE_INDIC_CHARS = Histogram(
    "text_output_language_indic_chars",
    "Indic-script characters in a checked completion, before any repair",
    ["provider", "model", "agent_slug"],
    buckets=[0, 1, 5, 10, 25, 50, 100, 250, 500, 1000],
)
