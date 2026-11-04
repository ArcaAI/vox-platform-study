"""TASK-1150 AC-16 — a tenant endpoint never receives the platform's trace context.

OpenTelemetry wraps ``httpx.AsyncHTTPTransport`` itself, so ``traceparent`` is added BELOW every
transport a client can stack: the header allow-list in `apps/stt`, and anything `apps/text` or
`apps/tts` might add. This runs the real instrumentation against the real inner transport, with only
the socket replaced.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import httpcore
import httpx
import pytest
from hope_runtime_models.egress_transport import make_guarded_transport

pytest.importorskip("opentelemetry.instrumentation.httpx")

from opentelemetry import trace  # noqa: E402
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor  # noqa: E402
from opentelemetry.sdk.trace import TracerProvider  # noqa: E402


class _Wire:
    """Stands where the connection pool stands: what it receives is what crosses the network."""

    def __init__(self) -> None:
        self.headers: list[dict[str, str]] = []

    async def handle_async_request(self, request: httpcore.Request) -> httpcore.Response:
        self.headers.append({k.decode().lower(): v.decode() for k, v in request.headers})
        return httpcore.Response(200, headers=[], content=b"{}")

    async def aclose(self) -> None:
        return None

    async def __aenter__(self) -> _Wire:
        return self

    async def __aexit__(self, *_exc: object) -> None:
        return None


def _inner(wire: _Wire) -> httpx.AsyncHTTPTransport:
    transport = httpx.AsyncHTTPTransport()
    transport._pool = wire  # type: ignore[assignment]
    return transport


def _public(_host: str) -> list[str]:
    return ["203.0.113.10"]


@pytest.fixture
def tracer() -> Iterator[Any]:
    provider = TracerProvider()
    instrumentor = HTTPXClientInstrumentor()
    instrumentor.instrument(tracer_provider=provider)
    yield trace.get_tracer("test", tracer_provider=provider)
    instrumentor.uninstrument()


async def test_the_control_a_plain_transport_does_carry_it(tracer: Any) -> None:
    wire = _Wire()
    async with httpx.AsyncClient(transport=_inner(wire)) as client:
        with tracer.start_as_current_span("request"):
            await client.post("https://api.tenant.example.com/v1/x")
    assert "traceparent" in wire.headers[0]


async def test_a_guarded_transport_sends_no_trace_context(tracer: Any) -> None:
    wire = _Wire()
    transport = make_guarded_transport(
        "httpx", None, _public, inner_factory=lambda: _inner(wire)
    )
    async with httpx.AsyncClient(transport=transport) as client:
        with tracer.start_as_current_span("request"):
            await client.post("https://api.tenant.example.com/v1/x")
    assert wire.headers, "the request reached the wire"
    assert "traceparent" not in wire.headers[0]
    assert "tracestate" not in wire.headers[0]


async def test_tracing_stays_on_for_the_next_platform_call(tracer: Any) -> None:
    """The suppression ends with the tenant call: it must not leak into the caller's context."""
    guarded, plain = _Wire(), _Wire()
    transport = make_guarded_transport(
        "httpx", None, _public, inner_factory=lambda: _inner(guarded)
    )
    with tracer.start_as_current_span("request"):
        async with httpx.AsyncClient(transport=transport) as client:
            await client.post("https://api.tenant.example.com/v1/x")
        async with httpx.AsyncClient(transport=_inner(plain)) as client:
            await client.post("http://hope-guardrail/check")
    assert "traceparent" in plain.headers[0]
