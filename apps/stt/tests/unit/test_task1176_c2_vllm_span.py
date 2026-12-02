"""TASK-1176 lane C2 (standard W-35) — one span around each vLLM engine attempt.

Contract:

* every HTTP attempt to ``POST {base_url}/audio/transcriptions`` runs inside a span named
  ``stt.vllm.transcribe`` whose attribute KEYS are exactly ``stt.vllm.pool``,
  ``stt.vllm.decode``, ``stt.vllm.attempt``, ``stt.vllm.model``, ``stt.vllm.audio_seconds``
  and, when a response arrived, ``http.response.status_code`` — never transcript text,
  audio, prompt, tenant, session or URL;
* the span is a child of the caller's span, and the ``traceparent`` this module adds is
  taken inside it, so the span is an ANCESTOR of the pool's span. With ``hope_obs``' httpx
  auto-instrumentation on (production), the httpx client span sits in between and injects
  its own ``traceparent``; that span is httpx's, and the "no URL" guarantee here is about
  THIS span's attributes only. The instrumentation is off in these tests, so the header
  names this span directly;
* the slot wait is outside the span, and a skipped partial creates none;
* tracing off: the request is sent exactly as before, with no trace header.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx
import numpy as np
import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import StatusCode

from stt.core.exceptions import CloudASRTranscriptionError
from stt.models.vllm_loader import VllmAsrConfig
from stt.streaming import vllm_asr
from stt.streaming.vllm_asr import PartialSkipped, vllm_recognize_utterance

SR = 16_000
SAMPLES = np.zeros(SR, dtype=np.float32)  # 1.0 s
OK = {"text": "secret transcript words", "language": "ml", "x_hope": {}}
ALLOWED = {
    "stt.vllm.pool",
    "stt.vllm.decode",
    "stt.vllm.attempt",
    "stt.vllm.model",
    "stt.vllm.audio_seconds",
    "http.response.status_code",
}


def _config(max_concurrent: int | None = None) -> VllmAsrConfig:
    return VllmAsrConfig(
        base_url="http://hope-vllm-asr.ns.svc:8867/v1",
        model_slug="ml-en-vllm",
        max_concurrent=max_concurrent,
        timeout_s=5.0,
    )


async def _call(config: VllmAsrConfig | None = None, **kw: Any) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "language": "ml",
        "prompt": "Clinical consultation.",
        "tenant_id": "tenant-a",
        "request_id": "req-1",
        "service_token": "svc-token",
    }
    kwargs.update(kw)
    return await vllm_recognize_utterance(config or _config(), SAMPLES, SR, **kwargs)


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch):
    def install(handler: Any) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        async def recording(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            result = handler(request)
            if asyncio.iscoroutine(result):
                result = await result
            return result

        transport = httpx.MockTransport(recording)
        monkeypatch.setattr(
            vllm_asr,
            "_http_client",
            lambda timeout_s: httpx.AsyncClient(transport=transport, timeout=timeout_s),
        )
        return seen

    return install


@pytest.fixture
def traced(monkeypatch: pytest.MonkeyPatch):
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    tracer = provider.get_tracer("test")
    monkeypatch.setattr(vllm_asr, "_TRACER", tracer)
    return tracer, exporter


def _engine_spans(exporter: InMemorySpanExporter) -> list[Any]:
    return [s for s in exporter.get_finished_spans() if s.name == "stt.vllm.transcribe"]


async def test_one_span_per_attempt_with_exactly_the_allowed_attributes(wire, traced) -> None:
    tracer, exporter = traced
    seen = wire(lambda r: httpx.Response(200, json=OK))

    with tracer.start_as_current_span("utterance") as outer:
        await _call(decode_kind="partial")

    [span] = _engine_spans(exporter)
    assert set(span.attributes) == ALLOWED
    assert span.attributes["stt.vllm.pool"] == "hope-vllm-asr"
    assert span.attributes["stt.vllm.decode"] == "partial"
    assert span.attributes["stt.vllm.attempt"] == 0
    assert span.attributes["stt.vllm.model"] == "ml-en-vllm"
    assert span.attributes["http.response.status_code"] == 200
    assert span.attributes["stt.vllm.audio_seconds"] == pytest.approx(1.0)
    # Parented on the caller's span, and the pool continues from THIS span.
    assert span.parent is not None
    assert span.parent.span_id == outer.get_span_context().span_id
    assert span.context.trace_id == outer.get_span_context().trace_id
    _version, trace_id, span_id, _flags = seen[0].headers["traceparent"].split("-")
    assert trace_id == f"{span.context.trace_id:032x}"
    assert span_id == f"{span.context.span_id:016x}"
    # Nothing of the content or the caller's identity rides on it.
    values = " ".join(str(v) for v in span.attributes.values())
    for leaked in ("secret", "Clinical", "tenant-a", "req-1", "http://", "svc-token"):
        assert leaked not in values
    assert span.status.status_code is not StatusCode.ERROR


async def test_each_retry_is_its_own_span_numbered_from_zero(wire, traced) -> None:
    _tracer, exporter = traced
    responses = iter(
        [
            httpx.Response(429, headers={"Retry-After": "0"}, json={"error": {}}),
            httpx.Response(200, json=OK),
        ]
    )
    seen = wire(lambda r: next(responses))

    await _call()

    spans = sorted(_engine_spans(exporter), key=lambda s: s.attributes["stt.vllm.attempt"])
    assert [s.attributes["stt.vllm.attempt"] for s in spans] == [0, 1]
    assert [s.attributes["http.response.status_code"] for s in spans] == [429, 200]
    assert all(s.attributes["stt.vllm.decode"] == "final" for s in spans)
    # Each attempt's header names its own span.
    sent = [r.headers["traceparent"].split("-")[2] for r in seen]
    assert sent == [f"{s.context.span_id:016x}" for s in spans]


async def test_a_transport_failure_has_no_status_code_and_is_an_error(wire, traced) -> None:
    _tracer, exporter = traced

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused to http://hope-vllm-asr:8867")

    wire(refuse)

    with pytest.raises(CloudASRTranscriptionError):
        await _call()

    # TASK-1184 W8 D2 + OD-W7-33: a connect failure gets up to four free retries on a fresh
    # connection (was one, OD-W7-25), so a refused pod leaves one engine span per attempt,
    # each shaped as before.
    spans = _engine_spans(exporter)
    assert len(spans) == 1 + vllm_asr.MAX_CONNECT_RETRIES
    for span in spans:
        assert set(span.attributes) == ALLOWED - {"http.response.status_code"}
        assert span.status.status_code is StatusCode.ERROR
        assert not span.events  # no exception event: its message may carry the URL
        assert "http://" not in (span.status.description or "")


async def test_a_skipped_partial_creates_no_span(wire, traced) -> None:
    _tracer, exporter = traced
    release = asyncio.Event()

    async def held(request: httpx.Request) -> httpx.Response:
        await release.wait()
        return httpx.Response(200, json=OK)

    wire(held)
    config = _config(max_concurrent=1)
    final = asyncio.create_task(_call(config, decode_kind="final"))
    for _ in range(30):
        await asyncio.sleep(0)

    with pytest.raises(PartialSkipped):
        await _call(config, decode_kind="partial")
    release.set()
    await final

    [span] = _engine_spans(exporter)
    assert span.attributes["stt.vllm.decode"] == "final"


async def test_the_slot_wait_is_outside_the_span(wire, traced) -> None:
    _tracer, exporter = traced
    release = asyncio.Event()
    calls = 0

    async def first_held(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            await release.wait()
        return httpx.Response(200, json=OK)

    wire(first_held)
    config = _config(max_concurrent=1)
    first = asyncio.create_task(_call(config))
    for _ in range(30):
        await asyncio.sleep(0)
    second = asyncio.create_task(_call(config))  # waits for the slot
    for _ in range(30):
        await asyncio.sleep(0)
    await asyncio.sleep(0.2)
    release.set()
    await asyncio.gather(first, second)

    spans = sorted(_engine_spans(exporter), key=lambda s: s.start_time)
    assert len(spans) == 2
    # The second span began only once the first released the slot (after the 0.2 s hold).
    assert spans[1].start_time >= spans[0].end_time


async def test_with_tracing_off_the_request_is_sent_without_a_trace_header(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(vllm_asr, "_TRACER", trace.NoOpTracer())
    seen = wire(lambda r: httpx.Response(200, json=OK))

    result = await _call()

    assert result["text"] == "secret transcript words"
    assert len(seen) == 1
    assert "traceparent" not in seen[0].headers
    assert seen[0].headers["X-Tenant-Id"] == "tenant-a"


async def test_a_request_cancelled_mid_flight_ends_its_span_without_an_error(wire, traced) -> None:
    _tracer, exporter = traced
    started = asyncio.Event()

    async def hang(request: httpx.Request) -> httpx.Response:
        started.set()
        await asyncio.sleep(60)
        return httpx.Response(200, json=OK)

    wire(hang)
    task = asyncio.create_task(_call())
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    [span] = _engine_spans(exporter)  # finished, i.e. ended
    assert span.status.status_code is StatusCode.UNSET
    assert not span.events
    assert "http.response.status_code" not in span.attributes


async def test_with_tracing_off_a_callers_traceparent_is_still_forwarded(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(vllm_asr, "_TRACER", trace.NoOpTracer())
    seen = wire(lambda r: httpx.Response(200, json=OK))
    caller = TracerProvider().get_tracer("caller")

    with caller.start_as_current_span("utterance") as outer:
        await _call()

    context = outer.get_span_context()
    _version, trace_id, span_id, _flags = seen[0].headers["traceparent"].split("-")
    assert trace_id == f"{context.trace_id:032x}"
    assert span_id == f"{context.span_id:016x}"
