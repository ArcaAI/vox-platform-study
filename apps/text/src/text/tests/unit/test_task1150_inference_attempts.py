"""TASK-1150 (AC-29, AC-30, AC-31, AC-33) — one attempt row per provider attempt, sync and stream.

The rows are captured at `record_attempt`, where they leave the service, so these tests see what
the gateway would see. Nothing here reaches a real provider or the gateway.
"""

from __future__ import annotations

import asyncio
import dataclasses
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from hope_obs.inference_attempt import InferenceAttempt
from httpx import ASGITransport, AsyncClient
from openai import APIConnectionError

from text.core import inference_attempts
from text.core.config import Settings
from text.core.exceptions import EgressRefusedError
from text.models.requests import GenerateRequest, RetryConfig
from text.models.stream import StreamChunk
from text.models.task import TaskState, TaskStatus
from text.providers.base import ProviderRegistry
from text.providers.pool import current_byte_counts
from text.routing.hub import Producer
from text.routing.streaming import _run_streaming_generation, run_generation_producer
from text.services.circuit_breaker import CircuitBreaker
from text.services.rate_limiter import estimate_tokens
from text.services.resizable_semaphore import ResizableSemaphore

PROVIDER = "lm-studio"
TENANT = "11111111-1111-1111-1111-111111111111"
SECRET = "SECRET-PATIENT-MRN-0042"
_SLEEP = "text.api.endpoints.generate.asyncio.sleep"
_STREAM_SLEEP = "text.routing.streaming.asyncio.sleep"
_RETRY = {"max_retries": 2, "retry_on": ["provider_error", "timeout"], "total_budget_ms": 60000}


class _Provider:
    credential_posture = None

    def __init__(self, failures: list[BaseException] | None = None) -> None:
        self.failures = list(failures or [])

    async def generate(self, request: GenerateRequest) -> Any:
        counts = current_byte_counts()
        if counts is not None:
            counts.add_request(100)
        if self.failures:
            raise self.failures.pop(0)
        if counts is not None:
            counts.add_response(7)
        return (
            f"answer {SECRET}",
            "",
            {"prompt_tokens": 5, "completion_tokens": 9, "total_tokens": 14},
        )

    async def generate_stream(self, request: GenerateRequest) -> Any:
        counts = current_byte_counts()
        if counts is not None:
            counts.add_request(100)
        if self.failures:
            raise self.failures.pop(0)
        yield StreamChunk(type="chunk", content="hello", data=None)
        yield StreamChunk(
            type="usage",
            data={"prompt_tokens": 5, "completion_tokens": 9, "total_tokens": 14},
        )
        yield StreamChunk(type="done", content=None, data={"finish_reason": "stop"})


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


def _app(provider: _Provider) -> Any:
    from text.main import create_app

    settings = Settings(port=5099, log_level="debug")
    app = create_app(settings_override=settings)
    registry = ProviderRegistry()
    registry.register(PROVIDER, provider)
    registry.register("openai-compatible", provider)
    app.state.provider_registry = registry
    state = TaskState(task_id="t-1", status=TaskStatus.PENDING, provider=PROVIDER, model="m")
    manager = AsyncMock()
    manager.create_task = AsyncMock(return_value=state)
    manager.update_task = AsyncMock(return_value=state)
    app.state.task_manager = manager
    app.state.settings = settings
    app.state.circuit_breakers = {
        PROVIDER: CircuitBreaker(failure_threshold=50, recovery_timeout=30.0)
    }
    app.state.rate_limiters = {}
    app.state.provider_queues = {}
    app.state.provider_semaphores = {PROVIDER: ResizableSemaphore(1)}
    app.state.shutdown_manager = None
    app.state.provider_timeouts = {}
    return app


async def _post(app: Any, **body: Any) -> Any:
    payload = {
        "prompt": f"prompt {SECRET}",
        "system_prompt": "sys",
        "provider": PROVIDER,
        "model": "m",
        "retry_config": _RETRY,
        **body,
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with patch(_SLEEP, new_callable=AsyncMock):
            return await client.post(
                "/api/v1/generate", json=payload, headers={"X-Tenant-Id": TENANT}
            )


def _no_content(row: InferenceAttempt) -> None:
    for item in dataclasses.fields(row):
        assert SECRET not in str(getattr(row, item.name)), item.name


class TestBlockingGenerate:
    async def test_a_clean_call_is_one_row_with_this_attempts_figures(
        self, rows: list[InferenceAttempt]
    ) -> None:
        response = await _post(_app(_Provider()))
        assert response.status_code == 200
        assert len(rows) == 1
        row = rows[0]
        assert row.tenant_id == TENANT
        assert (row.service, row.operation, row.provider, row.model) == (
            "text",
            "generate",
            PROVIDER,
            "m",
        )
        assert (row.status, row.attempt, row.tier, row.candidate_kind) == ("ok", 0, 1, "primary")
        assert (row.input_tokens, row.output_tokens) == (5, 9)
        assert row.request_chars == len(f"prompt {SECRET}") + len("sys")
        assert row.response_chars == len(f"answer {SECRET}")
        assert (row.request_bytes, row.response_bytes) == (100, 7)
        assert row.locality == "local"
        assert row.started_at.utcoffset() is not None
        assert row.total_ms is not None and row.total_ms >= 0

    async def test_each_retry_is_its_own_row_with_its_own_bytes(
        self, rows: list[InferenceAttempt]
    ) -> None:
        provider = _Provider([RuntimeError(SECRET), RuntimeError(SECRET)])
        response = await _post(_app(provider))
        assert response.status_code == 200
        assert [row.attempt for row in rows] == [0, 1, 2]
        assert [row.status for row in rows] == ["error", "error", "ok"]
        assert [row.error_class for row in rows] == ["RuntimeError", "RuntimeError", None]
        # Not the loop's running total: the third attempt's own 100, not 300.
        assert [row.request_bytes for row in rows] == [100, 100, 100]
        for row in rows:
            _no_content(row)

    async def test_a_timed_out_attempt_says_timeout(self, rows: list[InferenceAttempt]) -> None:
        response = await _post(_app(_Provider([TimeoutError()])))
        assert response.status_code == 200
        assert [row.status for row in rows] == ["timeout", "ok"]
        assert rows[0].error_class == "TimeoutError"

    async def test_an_egress_refusal_is_a_row(self, rows: list[InferenceAttempt]) -> None:
        provider = _Provider([EgressRefusedError(f"refused {SECRET}")])
        response = await _post(_app(provider), retry_config={"max_retries": 0})
        assert response.status_code >= 500
        assert [row.error_class for row in rows] == ["EgressRefusedError"]
        assert rows[0].status == "error"
        _no_content(rows[0])

    async def test_an_sdk_transport_failure_is_a_row(self, rows: list[InferenceAttempt]) -> None:
        failure = APIConnectionError(request=SimpleNamespace(), message=SECRET)  # type: ignore[arg-type]
        response = await _post(_app(_Provider([failure])), retry_config={"max_retries": 0})
        assert response.status_code >= 500
        assert [row.error_class for row in rows] == ["APIConnectionError"]
        _no_content(rows[0])

    async def test_a_vendor_status_is_recorded(self, rows: list[InferenceAttempt]) -> None:
        class _Vendor(Exception):
            status_code = 503

        response = await _post(_app(_Provider([_Vendor()])), retry_config={"max_retries": 0})
        assert response.status_code >= 500
        assert rows[0].http_status == 503

    async def test_an_open_breaker_is_a_row_with_no_call(
        self, rows: list[InferenceAttempt]
    ) -> None:
        app = _app(_Provider())
        breaker = CircuitBreaker(failure_threshold=1, recovery_timeout=300.0)
        breaker.record_failure()
        app.state.circuit_breakers = {PROVIDER: breaker}
        response = await _post(app)
        assert response.status_code == 503
        assert [(row.status, row.error_class) for row in rows] == [("error", "CircuitOpenError")]
        assert rows[0].request_bytes is None

    async def test_the_chain_seam_and_tenant_connection_reach_the_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        response = await _post(
            _app(_Provider()),
            provider="openai-compatible",
            candidate_kind="tenant-default",
            candidate_tier=2,
            provider_overrides={
                "openai-compatible": {
                    "api_key": "k",
                    "base_url": "https://llm.example.org:8443/v1",
                    "connection_id": "conn-1",
                    "funding": "tenant",
                }
            },
            provider_locality={"openai-compatible": "local"},
        )
        assert response.status_code == 200
        row = rows[0]
        assert (row.tier, row.candidate_kind) == (2, "tenant-default")
        assert (row.connection_id, row.endpoint_host) == ("conn-1", "llm.example.org")
        assert (row.locality, row.funding_tier, row.deployment) == ("local", "tenant", "BYOK")

    async def test_a_candidate_kind_outside_the_vocabulary_does_not_lose_the_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _post(_app(_Provider()), candidate_kind="something-new")
        assert rows[0].candidate_kind == "primary"


class TestCompute:
    """OD-13: `enums.prisma:605-609`. Text never learns a device, so it never claims a figure."""

    async def test_no_figure_is_invented_for_a_platform_engine(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _post(_app(_Provider()))
        row = rows[0]
        assert (row.cpu_seconds, row.gpu_seconds, row.memory_mb) == (None, None, None)
        assert (row.cpu_source, row.gpu_source, row.memory_source) == (
            "unavailable",
            "unavailable",
            "unavailable",
        )


def _stream_request(**extra: Any) -> GenerateRequest:
    return GenerateRequest(
        prompt=f"prompt {SECRET}",
        provider=PROVIDER,
        model="m",
        stream=True,
        retry_config=RetryConfig(**_RETRY),
        **extra,
    )


async def _run_stream(provider: Any, request: GenerateRequest | None = None) -> None:
    manager = AsyncMock()
    manager.is_cancel_requested = AsyncMock(return_value=False)
    with patch(_STREAM_SLEEP, new_callable=AsyncMock):
        await _run_streaming_generation(
            manager,
            provider,
            "t-1",
            request or _stream_request(),
            provider_name=PROVIDER,
            model="m",
            tenant_id=TENANT,
            request_id="req-1",
        )


class TestStream:
    async def test_a_clean_stream_is_one_row_with_ttft_and_tokens(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _run_stream(_Provider())
        assert len(rows) == 1
        row = rows[0]
        assert (row.operation, row.status, row.attempt) == ("generate_stream", "ok", 0)
        assert row.ttft_ms is not None
        assert (row.input_tokens, row.output_tokens) == (5, 9)
        assert row.response_chars == len("hello")
        assert (row.request_id, row.tenant_id) == ("req-1", TENANT)
        assert row.request_bytes == 100

    async def test_a_retry_before_the_first_token_is_two_rows(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _run_stream(_Provider([RuntimeError(SECRET)]))
        assert [(row.attempt, row.status) for row in rows] == [(0, "error"), (1, "ok")]
        assert rows[0].ttft_ms is None
        assert rows[0].error_class == "RuntimeError"
        assert [row.request_bytes for row in rows] == [100, 100]
        for row in rows:
            _no_content(row)

    async def test_a_failure_after_the_first_token_is_an_error_row_that_kept_its_ttft(
        self, rows: list[InferenceAttempt]
    ) -> None:
        class _Midway(_Provider):
            async def generate_stream(self, request: GenerateRequest) -> Any:
                yield StreamChunk(type="chunk", content="hel", data=None)
                raise RuntimeError(SECRET)

        await _run_stream(_Midway())
        assert len(rows) == 1
        assert (rows[0].status, rows[0].error_class) == ("error", "RuntimeError")
        assert rows[0].ttft_ms is not None
        assert rows[0].response_chars == 3

    async def test_a_cancelled_stream_is_a_cancelled_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        class _Endless(_Provider):
            async def generate_stream(self, request: GenerateRequest) -> Any:
                while True:
                    yield StreamChunk(type="chunk", content="x", data=None)
                    await asyncio.sleep(0)

        producer = Producer("t-1", provider=PROVIDER)
        producer.request_cancel()
        manager = AsyncMock()
        manager.is_cancel_requested = AsyncMock(return_value=True)
        await run_generation_producer(
            producer,
            manager,
            _Endless(),
            _stream_request(),
            provider_name=PROVIDER,
            model="m",
            tenant_id=TENANT,
            request_id="req-1",
        )
        assert [row.status for row in rows] == ["cancelled"]

    async def test_a_task_cancelled_mid_call_still_writes_its_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        started = asyncio.Event()

        class _Hangs(_Provider):
            async def generate_stream(self, request: GenerateRequest) -> Any:
                started.set()
                await asyncio.Event().wait()
                yield StreamChunk(type="chunk", content="x", data=None)

        task = asyncio.create_task(_run_stream(_Hangs()))
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert [row.status for row in rows] == ["cancelled"]


class TestItCannotHurtTheCall:
    async def test_a_recorder_that_raises_changes_nothing(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def _boom(_: InferenceAttempt) -> None:
            raise RuntimeError("recorder down")

        monkeypatch.setattr(inference_attempts, "record_attempt", _boom)
        response = await _post(_app(_Provider()))
        assert response.status_code == 200
        await _run_stream(_Provider())


class TestEmitter:
    def test_a_missing_token_disables_emission_with_one_warning(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        configured: list[dict[str, Any]] = []
        warnings: list[str] = []
        monkeypatch.setattr(
            inference_attempts, "configure_attempt_emitter", lambda **kw: configured.append(kw)
        )
        monkeypatch.setattr(
            inference_attempts.logger, "warning", lambda event, **_: warnings.append(event)
        )
        inference_attempts.start_attempt_emitter(gateway_url="http://gw", service_token="")
        inference_attempts.start_attempt_emitter(gateway_url="", service_token="t")
        assert configured == []
        assert warnings == ["text.inference_attempts.disabled"] * 2

    def test_a_configured_gateway_starts_the_emitter_as_this_service(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        configured: list[dict[str, Any]] = []
        monkeypatch.setattr(
            inference_attempts, "configure_attempt_emitter", lambda **kw: configured.append(kw)
        )
        inference_attempts.start_attempt_emitter(gateway_url="http://gw", service_token="t")
        assert configured == [{"gateway_url": "http://gw", "service": "text", "service_token": "t"}]

    def test_the_lifespan_starts_and_stops_it(self) -> None:
        from fastapi.testclient import TestClient

        from text.main import create_app

        with (
            patch.object(inference_attempts, "start_attempt_emitter") as start,
            patch.object(inference_attempts, "shutdown_attempt_emitter") as stop,
        ):
            with TestClient(create_app(settings_override=Settings(port=5099, log_level="debug"))):
                start.assert_called_once()
                stop.assert_not_called()
            stop.assert_called_once()


class TestEndpointHost:
    @pytest.mark.parametrize(
        ("url", "host"),
        [
            ("https://llm.example.org:8443/v1", "llm.example.org"),
            ("http://10.0.0.5:1234", "10.0.0.5"),
            ("http://[fd00::1]:8000/v1", "[fd00::1]"),
            ("https://user:pw@llm.example.org/v1", "llm.example.org"),
            ("not a url", None),
            (None, None),
        ],
    )
    def test_a_url_becomes_a_bare_host(self, url: str | None, host: str | None) -> None:
        assert inference_attempts.endpoint_host(url) == host


class TestSpan:
    async def test_the_row_points_at_a_span_with_only_allow_listed_attributes(
        self, rows: list[InferenceAttempt]
    ) -> None:
        from opentelemetry.sdk.trace import TracerProvider
        from opentelemetry.sdk.trace.export import SimpleSpanProcessor
        from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

        exporter = InMemorySpanExporter()
        provider = TracerProvider()
        provider.add_span_processor(SimpleSpanProcessor(exporter))
        with patch.object(inference_attempts, "_tracer", provider.get_tracer("test")):
            await _post(_app(_Provider()))
        attempt_spans = [
            span for span in exporter.get_finished_spans() if span.name == "hope.inference.attempt"
        ]
        assert len(attempt_spans) == 1
        span = attempt_spans[0]
        assert f"{span.context.trace_id:032x}" == rows[0].trace_id
        assert f"{span.context.span_id:016x}" == rows[0].span_id
        assert span.attributes["hope.inference.status"] == "ok"
        assert all(key.startswith("hope.inference.") for key in span.attributes)
        assert SECRET not in str(dict(span.attributes))


class TestAMeterItCannotBuild:
    def test_a_request_it_cannot_read_writes_no_row_and_raises_nothing(
        self, rows: list[InferenceAttempt]
    ) -> None:
        from text.services.attempt_meter import AttemptMeter

        meter = AttemptMeter(
            SimpleNamespace(),  # type: ignore[arg-type]
            operation="generate",
            provider=PROVIDER,
            model="m",
            locality="local",
            tenant_id=TENANT,
            request_id="r",
        )
        meter.begin(0)
        meter.finish()
        meter.refuse("CircuitOpenError")
        assert rows == []


class _NoUsage(_Provider):
    """An OpenAI-wire engine that reports no `usage` at all."""

    def __init__(self, usage: dict[str, int] | None = None, **kw: Any) -> None:
        super().__init__(**kw)
        self.usage = usage

    async def generate(self, request: GenerateRequest) -> Any:
        return ("one two three four five six seven eight nine ten", "", self.usage or {})

    async def generate_stream(self, request: GenerateRequest) -> Any:
        yield StreamChunk(type="chunk", content="one two three four ", data=None)
        yield StreamChunk(type="chunk", content="five six seven eight nine ten", data=None)
        if self.usage:
            yield StreamChunk(type="usage", data=self.usage)
        yield StreamChunk(type="done", content=None, data={"finish_reason": "stop"})


class TestEstimatedUsage:
    """TASK-1150: an engine that reports no usage must not bill zero, and must say so."""

    async def test_blocking_no_usage_is_estimated_and_labelled(
        self, rows: list[InferenceAttempt]
    ) -> None:
        response = await _post(_app(_NoUsage()))
        assert response.status_code == 200
        row = rows[0]
        assert row.status == "ok"
        assert (row.input_tokens, row.output_tokens) == (estimate_tokens(f"prompt {SECRET} sys"), 13)
        assert row.usage_estimated is True
        _no_content(row)

    async def test_stream_no_usage_is_estimated_and_labelled(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _run_stream(_NoUsage())
        row = rows[0]
        assert (row.input_tokens, row.output_tokens) == (estimate_tokens(f"prompt {SECRET}"), 13)
        assert row.usage_estimated is True
        _no_content(row)

    async def test_reported_usage_wins_and_is_not_labelled(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _post(_app(_Provider()))
        assert (rows[0].input_tokens, rows[0].output_tokens) == (5, 9)
        assert rows[0].usage_estimated is None

    async def test_blocking_partial_usage_estimates_only_the_missing_count(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _post(_app(_NoUsage({"prompt_tokens": 42})))
        assert (rows[0].input_tokens, rows[0].output_tokens) == (42, 13)
        assert rows[0].usage_estimated is True

    async def test_stream_partial_usage_estimates_only_the_missing_count(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _run_stream(_NoUsage({"completion_tokens": 7}))
        assert (rows[0].input_tokens, rows[0].output_tokens) == (
            estimate_tokens(f"prompt {SECRET}"),
            7,
        )
        assert rows[0].usage_estimated is True

    async def test_a_failed_attempt_keeps_its_nulls(self, rows: list[InferenceAttempt]) -> None:
        await _post(_app(_Provider([RuntimeError("x")] * 3)), retry_config={"max_retries": 0})
        assert rows[0].status == "error"
        assert (rows[0].input_tokens, rows[0].output_tokens) == (None, None)
        assert rows[0].usage_estimated is None
