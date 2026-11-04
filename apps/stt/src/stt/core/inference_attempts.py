"""One door out for this service's attempt rows (TASK-1150 C-6, AC-29, AC-33).

Every row leaves through :func:`emit_attempt`, which also writes the attempt's span, so a row can be
followed into Tempo by its ``traceId`` and ``spanId``. It never raises and never blocks: reporting a
call must not be able to hurt it.

Span attributes live under ``hope.inference.*`` (`docs/operations/telemetry-phi-guardrails.md` §3),
and every name is allow-listed in ``apps/text/.../test_phi_safe_telemetry.py``. Ids and numbers only.
No connection or tenant id goes on a span, and nothing here touches a Prometheus label.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any
from urllib.parse import urlsplit

import structlog
from hope_obs.inference_attempt import (
    InferenceAttempt,
    configure_attempt_emitter,
    record_attempt,
    shutdown_attempt_emitter,
)
from opentelemetry import trace
from opentelemetry.trace import StatusCode

logger = structlog.get_logger(__name__)

SERVICE = "stt"
SPAN_NAME = "hope.inference.attempt"
WINDOW_FAILURE_SPAN_NAME = "hope.inference.window_failure"
_ERROR_CLASS_ATTRIBUTE = "hope.inference.error_class"
_PROVIDER_ATTRIBUTE = "hope.inference.provider"
_SPAN_ATTRIBUTES = (
    ("hope.inference.tier", "tier"),
    ("hope.inference.candidate_kind", "candidate_kind"),
    ("hope.inference.attempt", "attempt"),
    ("hope.inference.operation", "operation"),
    (_PROVIDER_ATTRIBUTE, "provider"),
    ("hope.inference.locality", "locality"),
    ("hope.inference.funding_tier", "funding_tier"),
    ("hope.inference.status", "status"),
    (_ERROR_CLASS_ATTRIBUTE, "error_class"),
    ("hope.inference.http_status", "http_status"),
    ("hope.inference.ttft_ms", "ttft_ms"),
    ("hope.inference.total_ms", "total_ms"),
)
_tracer = trace.get_tracer("hope.inference")

__all__ = [
    "emit_attempt",
    "emit_window_failure",
    "endpoint_host",
    "shutdown_attempt_emitter",
    "start_attempt_emitter",
]


def start_attempt_emitter(*, gateway_url: str, service_token: str) -> None:
    """Start delivery, or say once why there is none. Rows are then counted as dropped."""
    if not gateway_url or not service_token:
        logger.warning("stt.inference_attempts.disabled", has_gateway=bool(gateway_url))
        return
    configure_attempt_emitter(gateway_url=gateway_url, service=SERVICE, service_token=service_token)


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


def emit_window_failure(*, provider: str, error_class: str) -> None:
    """One failed streaming window: a span, never a row (A-3). A row per window swamps the table."""
    try:
        span = _tracer.start_span(WINDOW_FAILURE_SPAN_NAME)
        span.set_attribute(_PROVIDER_ATTRIBUTE, provider)
        span.set_attribute(_ERROR_CLASS_ATTRIBUTE, error_class)
        span.set_status(StatusCode.ERROR)
        span.end()
    except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
        logger.warning("stt.inference_attempts.span_failed", error_type=type(exc).__name__)


def emit_attempt(*, started_at: datetime, **fields: Any) -> None:
    """Write one attempt's span and hand its row to the emitter."""
    try:
        span = _tracer.start_span(SPAN_NAME, start_time=int(started_at.timestamp() * 1e9))
        for name, field in _SPAN_ATTRIBUTES:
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
        record_attempt(InferenceAttempt(service=SERVICE, started_at=started_at, **fields))
    except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
        logger.warning("stt.inference_attempts.emit_failed", error_type=type(exc).__name__)
