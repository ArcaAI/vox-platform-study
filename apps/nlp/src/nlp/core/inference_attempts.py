"""One door out for this service's attempt rows (TASK-1150 C-6, AC-29, AC-33).

Every row leaves through :func:`emit_attempt`, which also writes the attempt's span, so a row can be
followed into Tempo by its ``traceId`` and ``spanId``. It never raises and never blocks: reporting a
call must not be able to hurt it.

Span attributes live under ``hope.inference.*`` (`docs/operations/telemetry-phi-guardrails.md` §3),
and every name is allow-listed in ``apps/text/.../test_phi_safe_telemetry.py``. Ids and numbers only.
No connection or tenant id goes on a span, and nothing here touches a Prometheus label.
"""

from __future__ import annotations

import asyncio
import functools
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import structlog
import structlog.contextvars
from hope_obs.inference_attempt import (
    InferenceAttempt,
    configure_attempt_emitter,
    record_attempt,
    shutdown_attempt_emitter,
)
from opentelemetry import trace
from opentelemetry.trace import StatusCode

logger = structlog.get_logger(__name__)

SERVICE = "nlp"
#: The models this process holds. `built-in` is the same sentinel `apps/text` reads as local.
IN_PROCESS_PROVIDER = "built-in"
_APPORTIONED = "apportioned"
SPAN_NAME = "hope.inference.attempt"
_SPAN_ATTRIBUTES = (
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
_tracer = trace.get_tracer("hope.inference")

__all__ = [
    "ModelCall",
    "emit_attempt",
    "metered_route",
    "shutdown_attempt_emitter",
    "start_attempt_emitter",
]


def start_attempt_emitter(*, gateway_url: str, service_token: str) -> None:
    """Start delivery, or say once why there is none. Rows are then counted as dropped."""
    if not gateway_url or not service_token:
        logger.warning("nlp.inference_attempts.disabled", has_gateway=bool(gateway_url))
        return
    configure_attempt_emitter(gateway_url=gateway_url, service=SERVICE, service_token=service_token)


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
        logger.warning("nlp.inference_attempts.emit_failed", error_type=type(exc).__name__)


class ModelCall:
    """One call to a model this process holds, and its row. Open until ``succeed`` or ``fail``.

    Compute: `enums.prisma:605-609`. A guard batch shares one forward pass across requests and the
    cluster time-slices its cards, so a call's ``inference_ms`` is OCCUPANCY, not device time. It is
    labelled ``apportioned``, on the device the response names. Memory is never known per request.
    Calls this service delegates to `apps/text` (topic, intent) are not here: text counts those.
    """

    def __init__(
        self, *, operation: str, tenant_id: str | None, model: str | None, chars: int
    ) -> None:
        context = structlog.contextvars.get_contextvars()
        self._fields: dict[str, Any] = {
            "tenant_id": tenant_id or context.get("tenantId") or "",
            "request_id": context.get("requestId") or uuid4().hex,
            "operation": operation,
            "model": model,
            "request_chars": chars,
            "provider": IN_PROCESS_PROVIDER,
            "deployment": "SELF_HOSTED",
            "locality": "local",
            "funding_tier": "platform",
            "tier": 1,
            "candidate_kind": "primary",
            "attempt": 0,
        }
        self._started_at = datetime.now(UTC)
        self._started = time.monotonic()

    def succeed(self, response: Any) -> None:
        self._write("ok", _compute_fields(response))

    def fail(self, exc: BaseException) -> None:
        status_code = getattr(exc, "status_code", None)
        if isinstance(status_code, int) and (status_code < 500 or exc.__cause__ is None):
            return  # The request was refused: no model was asked anything.
        # The route wraps the real failure in an HTTPException. The class only, never a message.
        cause = exc.__cause__ or exc
        status = "timeout" if isinstance(cause, TimeoutError) else "error"
        self._write(
            status,
            {
                "error_class": type(cause).__name__,
                "http_status": status_code if isinstance(status_code, int) else None,
            },
        )

    def cancel(self) -> None:
        self._write("cancelled", {})

    def _write(self, status: str, extra: dict[str, Any]) -> None:
        try:
            emit_attempt(
                started_at=self._started_at,
                status=status,
                total_ms=int((time.monotonic() - self._started) * 1000),
                **extra,
                **self._fields,
            )
        except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("nlp.inference_attempts.emit_failed", error_type=type(exc).__name__)


def _compute_fields(response: Any) -> dict[str, Any]:
    """The response's occupancy and device, each labelled. Empty means all ``unavailable``."""
    inference_ms = getattr(response, "inference_ms", None)
    device = getattr(response, "device", None)
    if not isinstance(inference_ms, int | float) or inference_ms < 0:
        return {}
    if device in ("cuda", "mps"):
        return {"gpu_seconds": inference_ms / 1000, "gpu_source": _APPORTIONED}
    if device == "cpu":
        return {"cpu_seconds": inference_ms / 1000, "cpu_source": _APPORTIONED}
    return {}


def text_chars(request: Any) -> int:
    return len(request.text)


def _open_call(operation: str, chars: Callable[[Any], int], request: Any) -> ModelCall | None:
    """The call's row, or ``None`` with no selected model: nothing would be asked of one."""
    try:
        model = (getattr(request, "model_name", None) or "").strip()
        if not model:
            return None
        return ModelCall(
            operation=operation,
            tenant_id=getattr(request, "tenant_id", None),
            model=model,
            chars=chars(request),
        )
    except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
        logger.warning("nlp.inference_attempts.open_failed", error_type=type(exc).__name__)
        return None


def metered_route(
    operation: str, chars: Callable[[Any], int] = text_chars
) -> Callable[[Callable[..., Awaitable[Any]]], Callable[..., Awaitable[Any]]]:
    """One row per call of a route that runs a model. A route with no selected model writes none."""

    def decorate(route: Callable[..., Awaitable[Any]]) -> Callable[..., Awaitable[Any]]:
        @functools.wraps(route)
        async def metered(*args: Any, **kwargs: Any) -> Any:
            call = _open_call(operation, chars, kwargs.get("request", args[0] if args else None))
            if call is None:
                return await route(*args, **kwargs)
            try:
                response = await route(*args, **kwargs)
            except asyncio.CancelledError:
                call.cancel()
                raise
            except Exception as exc:
                call.fail(exc)
                raise
            call.succeed(response)
            return response

        return metered

    return decorate
