"""The durable record of every attempt against an inference service (TASK-1150 C-6).

A service stamps one :class:`InferenceAttempt` per attempt, failed ones included, and calls
:func:`record_attempt`. The row reaches the gateway's ``POST internal/inference-attempts`` from a
background thread, so this works the same in a FastAPI service, a Dramatiq worker and a Temporal
activity worker. Never call it from inside a ``@workflow.defn``::

    configure_attempt_emitter(gateway_url=url, service="text", service_token=token)  # in lifespan
    record_attempt(InferenceAttempt(tenant_id=tenant, request_id=rid, tier=1, ...))
    shutdown_attempt_emitter()                                                       # on teardown

It can never hurt the call it reports on. :func:`record_attempt` does not block and does not raise.
The buffer is bounded and loses its oldest rows first, and every lost row is counted in
``hope_inference_attempts_dropped_total{reason}``.

Ids, tokens and numbers only. No field here can hold a prompt, a completion, a transcript or audio,
and every string is checked against a pattern that admits no whitespace, so a sentence cannot pass
(AC-30). The usage ledger stays the only source of cost: nothing here is rated.

The field list, vocabularies and patterns are pinned to the gateway DTO by
``tests/contracts/inference-attempt-fields.fixture.json``.

``httpx`` and ``prometheus_client`` are imported lazily: every service that emits already has them,
and ``hope_obs`` must keep importing cleanly in a process that does not.
"""

from __future__ import annotations

import dataclasses
import logging
import math
import re
import threading
from collections import Counter, deque
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit
from uuid import uuid4

from opentelemetry.trace import StatusCode

_LOGGER = logging.getLogger(__name__)

ATTEMPT_SPAN_NAME = "hope.inference.attempt"
#: Span attribute → the row's field. A new name here also goes on the telemetry allow-list.
_ATTEMPT_SPAN_ATTRIBUTES = (
    ("hope.inference.tier", "tier"),
    ("hope.inference.candidate_kind", "candidate_kind"),
    ("hope.inference.attempt", "attempt"),
    ("hope.inference.operation", "operation"),
    ("hope.inference.provider", "provider"),
    ("hope.inference.locality", "locality"),
    ("hope.inference.funding_tier", "funding_tier"),
    ("hope.inference.status", "status"),
    ("hope.inference.error_class", "error_class"),
    ("hope.inference.http_status", "http_status"),
    ("hope.inference.ttft_ms", "ttft_ms"),
    ("hope.inference.total_ms", "total_ms"),
)

MAX_BATCH = 100
COMPUTE_SOURCES = ("measured", "apportioned", "unavailable")
COMPUTE_UNAVAILABLE = "unavailable"
CANDIDATE_KINDS = (
    "primary",
    "fallback-agent",
    "fallback-model",
    "tenant-default",
    "platform-default",
)
STATUSES = ("ok", "error", "timeout", "cancelled")
LOCALITIES = ("local", "cloud")
FUNDING_TIERS = ("tenant", "platform")
DEPLOYMENTS = ("SELF_HOSTED", "CLOUD", "BYOK")
PATTERNS = {
    "identifier": r"^[A-Za-z0-9._:-]{1,128}$",
    "token": r"^[A-Za-z0-9._-]{1,64}$",
    "model": r"^[A-Za-z0-9._:/@+-]{1,256}$",
    "errorClass": r"^[A-Za-z_][A-Za-z0-9_.]{0,127}$",
    "host": r"^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9A-Fa-f:.]{2,45}\])$",
    "traceId": r"^[0-9a-f]{32}$",
    "spanId": r"^[0-9a-f]{16}$",
    "agentSlug": r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$",
}

_TENANTLESS_PREFIX = "tenantless:"
_INT_MAX = 2_147_483_647
_SAFE_INT_MAX = 2**53 - 1
_RETRYABLE_STATUSES = frozenset({408, 425, 429})
_REQUIRED_PATTERNS = {
    "idempotency_key": "identifier",
    "request_id": "identifier",
    "service": "token",
    "operation": "token",
    "provider": "token",
}
_OPTIONAL_PATTERNS = {
    "connection_id": "identifier",
    "endpoint_host": "host",
    "model": "model",
    "error_class": "errorClass",
    "trace_id": "traceId",
    "span_id": "spanId",
    "agent_slug": "agentSlug",
}
_COMPILED = {name: re.compile(pattern) for name, pattern in PATTERNS.items()}
_OPTIONAL_VOCABULARIES = {
    "deployment": DEPLOYMENTS,
    "locality": LOCALITIES,
    "funding_tier": FUNDING_TIERS,
}
_INT_BOUNDS = {
    "queue_ms": _INT_MAX,
    "ttft_ms": _INT_MAX,
    "total_ms": _INT_MAX,
    "request_chars": _INT_MAX,
    "response_chars": _INT_MAX,
    "input_tokens": _INT_MAX,
    "output_tokens": _INT_MAX,
    "request_bytes": _SAFE_INT_MAX,
    "response_bytes": _SAFE_INT_MAX,
}
_COMPUTE_FIGURES = (
    ("cpu_seconds", "cpu_source"),
    ("gpu_seconds", "gpu_source"),
    ("memory_mb", "memory_source"),
)


@dataclass(frozen=True, slots=True)
class InferenceAttempt:
    """One attempt. ``tenant_id`` routes the row into ``X-Tenant-Id`` and is never in the body."""

    tenant_id: str
    request_id: str
    tier: int
    candidate_kind: str
    attempt: int
    service: str
    operation: str
    provider: str
    started_at: datetime  # timezone-aware
    status: str
    # Minted once per attempt, so a re-delivered batch converges on the same row.
    idempotency_key: str = field(default_factory=lambda: uuid4().hex)
    connection_id: str | None = None
    endpoint_host: str | None = None  # a host, never a URL
    model: str | None = None
    # TASK-1166: the agent the attempt ran for, by slug (a token). None when no agent made the call.
    agent_slug: str | None = None
    deployment: str | None = None
    locality: str | None = None
    funding_tier: str | None = None
    queue_ms: int | None = None
    ttft_ms: int | None = None
    total_ms: int | None = None
    request_bytes: int | None = None
    response_bytes: int | None = None
    request_chars: int | None = None  # the length, never the text
    response_chars: int | None = None
    input_tokens: int | None = None
    output_tokens: int | None = None
    error_class: str | None = None  # the class name, never the message
    http_status: int | None = None
    # A figure needs a source other than `unavailable` (AC-31).
    cpu_seconds: float | None = None
    cpu_source: str = COMPUTE_UNAVAILABLE
    gpu_seconds: float | None = None
    gpu_source: str = COMPUTE_UNAVAILABLE
    memory_mb: float | None = None
    memory_source: str = COMPUTE_UNAVAILABLE
    trace_id: str | None = None
    span_id: str | None = None
    # True when a token count is the service's estimate because the engine reported none. The
    # gateway keeps it in the row's `_metadata`. `None`, never False, when nothing was estimated.
    usage_estimated: bool | None = None


_dropped: Counter[str] = Counter()
_dropped_lock = threading.Lock()
_metric: Any = None
_metric_loaded = False


def _load_metric() -> Any:
    global _metric, _metric_loaded
    if not _metric_loaded:
        _metric_loaded = True
        try:
            from prometheus_client import Counter as PrometheusCounter

            _metric = PrometheusCounter(
                "hope_inference_attempts_dropped_total",
                "Inference attempt rows lost before reaching the gateway.",
                ["reason"],
            )
        except ImportError:
            _LOGGER.info("hope_obs.inference_attempt.metric_unavailable")
    return _metric


def _count_dropped(reason: str, rows: int = 1) -> None:
    with _dropped_lock:
        _dropped[reason] += rows
        metric = _load_metric()
    if metric is not None:
        metric.labels(reason=reason).inc(rows)


def dropped_attempts() -> dict[str, int]:
    """Rows lost in this process, by reason: overflow, invalid, rejected, unconfigured."""
    with _dropped_lock:
        return dict(_dropped)


def _is_int(value: object, low: int, high: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def _is_figure(value: object) -> bool:
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value >= 0
    )


def _is_valid(row: object) -> bool:
    """Every rule the gateway applies, so one bad row cannot lose a whole batch to a 400."""
    if not isinstance(row, InferenceAttempt):
        return False
    if (
        not row.tenant_id
        or not row.tenant_id.strip()
        or row.tenant_id.startswith(_TENANTLESS_PREFIX)
    ):
        return False
    if not (isinstance(row.started_at, datetime) and row.started_at.utcoffset() is not None):
        return False
    if not (_is_int(row.tier, 0, _INT_MAX) and _is_int(row.attempt, 0, _INT_MAX)):
        return False
    if row.candidate_kind not in CANDIDATE_KINDS or row.status not in STATUSES:
        return False
    for name, pattern in _REQUIRED_PATTERNS.items():
        value = getattr(row, name)
        if not (isinstance(value, str) and _COMPILED[pattern].fullmatch(value)):
            return False
    for name, pattern in _OPTIONAL_PATTERNS.items():
        value = getattr(row, name)
        if value is not None and not (
            isinstance(value, str) and _COMPILED[pattern].fullmatch(value)
        ):
            return False
    for name, vocabulary in _OPTIONAL_VOCABULARIES.items():
        value = getattr(row, name)
        if value is not None and value not in vocabulary:
            return False
    for name, high in _INT_BOUNDS.items():
        value = getattr(row, name)
        if value is not None and not _is_int(value, 0, high):
            return False
    if row.http_status is not None and not _is_int(row.http_status, 100, 599):
        return False
    if row.usage_estimated is not None and not isinstance(row.usage_estimated, bool):
        return False
    for figure, source in _COMPUTE_FIGURES:
        label = getattr(row, source)
        value = getattr(row, figure)
        if label not in COMPUTE_SOURCES:
            return False
        if value is not None and (label == COMPUTE_UNAVAILABLE or not _is_figure(value)):
            return False
    return True


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(part.capitalize() for part in rest)


def _to_wire(row: InferenceAttempt) -> dict[str, Any]:
    wire: dict[str, Any] = {}
    for item in dataclasses.fields(row):
        value = getattr(row, item.name)
        if item.name == "tenant_id" or value is None:
            continue
        if isinstance(value, datetime):
            value = value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        wire[_camel(item.name)] = value
    return wire


class AttemptEmitter:
    """A bounded buffer and the daemon thread that delivers it. Most callers use the functions."""

    def __init__(
        self,
        *,
        gateway_url: str,
        service: str,
        service_token: str,
        batch_size: int = 50,
        max_buffer: int = 5000,
        flush_interval_s: float = 2.0,
        max_backoff_s: float = 60.0,
        timeout_s: float = 5.0,
        transport: Any = None,
        autostart: bool = True,
    ) -> None:
        if not 1 <= batch_size <= MAX_BATCH:
            raise ValueError(f"batch_size must be between 1 and {MAX_BATCH}")
        base = gateway_url.rstrip("/")
        self._url = (
            f"{base if base.endswith('/api/v1') else base + '/api/v1'}/internal/inference-attempts"
        )
        self._service = service
        self._token = service_token
        self._batch_size = batch_size
        self._max_buffer = max_buffer
        self._flush_interval_s = flush_interval_s
        self._max_backoff_s = max_backoff_s
        self._timeout_s = timeout_s
        self._transport = transport
        self._autostart = autostart
        self._buffer: deque[InferenceAttempt] = deque()
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._stopping = False
        self._thread: threading.Thread | None = None
        self._client: Any = None
        self._failures = 0

    def record(self, row: InferenceAttempt) -> None:
        """Never blocks on the gateway and never raises."""
        try:
            if not _is_valid(row):
                _count_dropped("invalid")
                return
            if self._stopping:
                _count_dropped("unconfigured")
                return
            with self._lock:
                self._buffer.append(row)
                overflow = self._trim()
                full = len(self._buffer) >= self._batch_size
            if overflow:
                _count_dropped("overflow", overflow)
            if self._autostart:
                self._ensure_thread()
                # While the gateway is failing the thread keeps to its backoff.
                if full and self._failures == 0:
                    self._wake.set()
        except Exception:  # A report on a call must never fail that call.
            _LOGGER.exception("hope_obs.inference_attempt.record_failed")
            _count_dropped("invalid")

    def flush(self) -> None:
        """Deliver until the buffer is empty or the gateway fails; what failed is kept."""
        while True:
            with self._lock:
                batch = [
                    self._buffer.popleft() for _ in range(min(self._batch_size, len(self._buffer)))
                ]
            if not batch:
                return
            by_tenant: dict[str, list[InferenceAttempt]] = {}
            for row in batch:
                by_tenant.setdefault(row.tenant_id, []).append(row)
            groups = list(by_tenant.items())
            for index, (tenant_id, rows) in enumerate(groups):
                if not self._post(tenant_id, rows):
                    self._requeue([row for _, pending in groups[index:] for row in pending])
                    return

    def next_wait_s(self) -> float:
        """The pause before the next pass: the flush interval, doubling while the gateway fails."""
        return float(min(self._flush_interval_s * (2**self._failures), self._max_backoff_s))

    def shutdown(self, timeout_s: float = 5.0) -> None:
        """Deliver what is buffered, within ``timeout_s``, and stop."""
        self._stopping = True
        thread = self._thread
        if thread is not None and thread.is_alive():
            self._wake.set()
            thread.join(timeout_s)
        else:
            self.flush()
        if self._client is not None and (thread is None or not thread.is_alive()):
            self._client.close()

    def _trim(self) -> int:
        """Drop the oldest rows past the bound. Call with the lock held."""
        overflow = 0
        while len(self._buffer) > self._max_buffer:
            self._buffer.popleft()
            overflow += 1
        return overflow

    def _requeue(self, rows: list[InferenceAttempt]) -> None:
        with self._lock:
            self._buffer.extendleft(reversed(rows))
            overflow = self._trim()
        if overflow:
            _count_dropped("overflow", overflow)

    def _post(self, tenant_id: str, rows: list[InferenceAttempt]) -> bool:
        """True when the rows are finished with, delivered or refused for good; False to retry."""
        try:
            status = self._send(tenant_id, rows)
        except Exception as exc:  # The gateway being away is the normal failure here.
            self._note_failure(type(exc).__name__)
            return False
        if status < 300:
            self._failures = 0
            return True
        if status in _RETRYABLE_STATUSES or status >= 500:
            self._note_failure(str(status))
            return False
        self._failures = 0
        _LOGGER.warning("hope_obs.inference_attempt.rejected: %s", status)
        _count_dropped("rejected", len(rows))
        return True

    def _send(self, tenant_id: str, rows: list[InferenceAttempt]) -> int:
        if self._client is None:
            import httpx

            self._client = httpx.Client(timeout=self._timeout_s, transport=self._transport)
        response = self._client.post(
            self._url,
            params={"service": self._service},
            headers={"X-Service-Token": self._token, "X-Tenant-Id": tenant_id},
            json={"items": [_to_wire(row) for row in rows]},
        )
        return int(response.status_code)

    def _note_failure(self, reason: str) -> None:
        if self._failures == 0:
            _LOGGER.warning("hope_obs.inference_attempt.delivery_failed: %s", reason)
        self._failures += 1

    def _ensure_thread(self) -> None:
        # `is_alive` is False in a forked child, so a Dramatiq worker gets its own thread.
        if self._thread is not None and self._thread.is_alive():
            return
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(
                    target=self._run, name="hope-inference-attempts", daemon=True
                )
                self._thread.start()

    def _run(self) -> None:
        while not self._stopping:
            self._wake.wait(self.next_wait_s())
            self._wake.clear()
            self._flush_quietly()
        self._flush_quietly()

    def _flush_quietly(self) -> None:
        try:
            self.flush()
        except Exception:  # The thread has to outlive anything a pass can throw.
            _LOGGER.exception("hope_obs.inference_attempt.flush_failed")


_emitter: AttemptEmitter | None = None


def agent_slug_token(value: object) -> str | None:
    """``value`` when it is an agent slug token, else ``None`` (TASK-1166 L3).

    An emitter passes a request's agent slug through this, so a slug the row's pattern would refuse
    costs that one column rather than the whole row.
    """
    if isinstance(value, str) and _COMPILED["agentSlug"].fullmatch(value):
        return value
    return None


def is_byo_self_hosted(*, funding_tier: str | None, locality: str | None) -> bool:
    """True for a call served by a tenant's OWN self-hosted endpoint (TASK-1188 H5).

    A tenant-funded call on a ``local`` endpoint: the tenant runs the model, so its GPU is not ours,
    but the platform still spent CPU (and network) making the call. A cloud vendor is ``cloud``; a
    platform engine is ``platform``-funded.
    """
    return funding_tier == "tenant" and locality == "local"


def platform_cpu_fields(seconds: float | None) -> dict[str, Any]:
    """The platform-side CPU occupancy of one call, as row fields. Never a GPU figure (H5).

    Occupancy, like every other compute figure here (`enums.prisma` ``CPU_SECOND``): the wall clock
    this service held the call, so ``apportioned``. An unmeasured reading records nothing.
    """
    if seconds is None or not _is_figure(seconds):
        return {}
    return {"cpu_seconds": float(seconds), "cpu_source": "apportioned"}


def endpoint_host(url: object) -> str | None:
    """The bare host of ``url``: no scheme, credentials, port or path. ``None`` if it has none."""
    if not isinstance(url, str) or not url or " " in url:
        return None
    try:
        host = urlsplit(url).hostname
    except ValueError:
        return None
    if not host:
        return None
    return f"[{host}]" if ":" in host else host


def stamp_attempt_span(tracer: Any, started_at: datetime, fields: dict[str, Any]) -> None:
    """Write one attempt's span from its row's ``fields``, and put the span's ids on the row.

    Under ``hope.inference.*``, every name allow-listed in `apps/text`'s `test_phi_safe_telemetry`.
    Ids and numbers only, no connection or tenant id. It can raise: each service's ``emit_attempt``
    is the place that keeps a report on a call from failing that call, with its own event name.
    """
    span = tracer.start_span(ATTEMPT_SPAN_NAME, start_time=int(started_at.timestamp() * 1e9))
    for name, field in _ATTEMPT_SPAN_ATTRIBUTES:
        value = fields.get(field)
        if value is not None:
            span.set_attribute(name, value)
    if fields.get("status") != "ok":
        span.set_status(StatusCode.ERROR)
    context = span.get_span_context()
    span.end()
    if context.is_valid:
        fields["trace_id"] = f"{context.trace_id:032x}"
        fields["span_id"] = f"{context.span_id:016x}"


def configure_attempt_emitter(
    *,
    gateway_url: str,
    service: str,
    service_token: str,
    batch_size: int = 50,
    max_buffer: int = 5000,
    flush_interval_s: float = 2.0,
    max_backoff_s: float = 60.0,
    timeout_s: float = 5.0,
    transport: Any = None,
    autostart: bool = True,
) -> AttemptEmitter:
    """Set up this process's emitter. ``service`` is the gateway guard's ``?service=`` selector."""
    global _emitter
    if _emitter is not None:
        _emitter.shutdown(timeout_s=0)
    _emitter = AttemptEmitter(
        gateway_url=gateway_url,
        service=service,
        service_token=service_token,
        batch_size=batch_size,
        max_buffer=max_buffer,
        flush_interval_s=flush_interval_s,
        max_backoff_s=max_backoff_s,
        timeout_s=timeout_s,
        transport=transport,
        autostart=autostart,
    )
    return _emitter


def record_attempt(attempt: InferenceAttempt) -> None:
    """Buffer one attempt for delivery. Never blocks on the gateway and never raises."""
    emitter = _emitter
    if emitter is None:
        _count_dropped("unconfigured")
        return
    emitter.record(attempt)


def shutdown_attempt_emitter(timeout_s: float = 5.0) -> None:
    """Deliver what is buffered, within ``timeout_s``, and stop. For a service's teardown."""
    global _emitter
    emitter, _emitter = _emitter, None
    if emitter is not None:
        emitter.shutdown(timeout_s=timeout_s)


def reset_for_tests() -> None:
    """Forget the emitter and the per-process counts."""
    global _emitter
    _emitter = None
    with _dropped_lock:
        _dropped.clear()
