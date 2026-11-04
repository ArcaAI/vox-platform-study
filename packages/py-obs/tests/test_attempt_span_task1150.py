"""TASK-1150 — the part of an attempt's emission every service shares."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import StatusCode

from hope_obs.inference_attempt import (
    ATTEMPT_SPAN_NAME,
    endpoint_host,
    stamp_attempt_span,
)


@pytest.fixture
def traced():
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    return provider.get_tracer("test"), exporter


STARTED = datetime(2026, 11, 4, 12, 0, tzinfo=UTC)


def test_the_span_carries_the_allow_listed_fields_and_starts_when_the_attempt_did(traced) -> None:
    tracer, exporter = traced
    fields = {
        "tier": 2,
        "candidate_kind": "tenant-default",
        "attempt": 1,
        "operation": "generate",
        "provider": "openai-compatible",
        "locality": "local",
        "funding_tier": "tenant",
        "status": "ok",
        "total_ms": 12,
        # Never on a span, whatever the row holds.
        "connection_id": "conn-1",
        "tenant_id": "t-1",
        "request_chars": 40,
    }
    stamp_attempt_span(tracer, STARTED, fields)

    [span] = exporter.get_finished_spans()
    assert span.name == ATTEMPT_SPAN_NAME
    assert span.start_time == int(STARTED.timestamp() * 1e9)
    assert span.attributes["hope.inference.tier"] == 2
    assert span.attributes["hope.inference.provider"] == "openai-compatible"
    assert not {"hope.inference.connection_id", "hope.inference.tenant_id"} & set(span.attributes)
    assert span.status.status_code is not StatusCode.ERROR


def test_a_row_gets_the_spans_ids(traced) -> None:
    tracer, exporter = traced
    fields = {"status": "ok"}
    stamp_attempt_span(tracer, STARTED, fields)
    [span] = exporter.get_finished_spans()
    assert fields["trace_id"] == f"{span.context.trace_id:032x}"
    assert fields["span_id"] == f"{span.context.span_id:016x}"


def test_anything_but_ok_is_an_error_span(traced) -> None:
    tracer, exporter = traced
    stamp_attempt_span(tracer, STARTED, {"status": "timeout", "error_class": "ReadTimeout"})
    [span] = exporter.get_finished_spans()
    assert span.status.status_code is StatusCode.ERROR
    assert span.attributes["hope.inference.error_class"] == "ReadTimeout"


def test_an_absent_field_is_not_an_attribute(traced) -> None:
    tracer, exporter = traced
    stamp_attempt_span(tracer, STARTED, {"status": "ok", "http_status": None})
    [span] = exporter.get_finished_spans()
    assert "hope.inference.http_status" not in span.attributes


@pytest.mark.parametrize(
    ("url", "host"),
    [
        ("https://user:pw@api.example.com:8443/v1?k=s", "api.example.com"),
        ("https://[2001:db8::1]:443/v1", "[2001:db8::1]"),
        ("", None),
        (None, None),
        ("not a url", None),
        (42, None),
        ("http://[bad", None),
    ],
)
def test_the_endpoint_host_is_the_bare_host(url: object, host: str | None) -> None:
    assert endpoint_host(url) == host
