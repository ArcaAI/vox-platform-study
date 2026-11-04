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

import structlog
from hope_obs.inference_attempt import (
    InferenceAttempt,
    configure_attempt_emitter,
    endpoint_host,
    record_attempt,
    shutdown_attempt_emitter,
    stamp_attempt_span,
)
from opentelemetry import trace
from opentelemetry.trace import StatusCode

logger = structlog.get_logger(__name__)

SERVICE = "stt"
WINDOW_FAILURE_SPAN_NAME = "hope.inference.window_failure"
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


def emit_window_failure(*, provider: str, error_class: str) -> None:
    """One failed streaming window: a span, never a row (A-3). A row per window swamps the table."""
    try:
        span = _tracer.start_span(WINDOW_FAILURE_SPAN_NAME)
        span.set_attribute("hope.inference.provider", provider)
        span.set_attribute("hope.inference.error_class", error_class)
        span.set_status(StatusCode.ERROR)
        span.end()
    except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
        logger.warning("stt.inference_attempts.span_failed", error_type=type(exc).__name__)


def emit_attempt(*, started_at: datetime, **fields: Any) -> None:
    """Write one attempt's span and hand its row to the emitter."""
    try:
        stamp_attempt_span(_tracer, started_at, fields)
        record_attempt(InferenceAttempt(service=SERVICE, started_at=started_at, **fields))
    except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
        logger.warning("stt.inference_attempts.emit_failed", error_type=type(exc).__name__)
