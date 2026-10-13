"""A context-window overflow is a per-request client error, not provider ill-health.

Under three concurrent consultations LM Studio answered "Context size has been exceeded"
for the long live-summary prompts (CONTEXT_WINDOW_EXCEEDED x21). Each one was counted as a
provider failure, the lm-studio breaker opened, and every following call — short ones that
would have fit — failed 503 CIRCUIT_OPEN (x60). The provider was healthy throughout: it
refused THOSE requests because of their size. The breaker must not count them, on the
blocking route and on the streaming producer alike (they share the breaker dict).
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest
from httpx import ASGITransport, AsyncClient
from openai import BadRequestError

from text.core.config import Settings
from text.models.task import TaskState, TaskStatus
from text.providers.base import ProviderRegistry
from text.services.circuit_breaker import CircuitBreaker

CONTEXT_OVERFLOW = (
    "Engine protocol predict stream returned an error: "
    '{"code":500,"message":"Context size has been exceeded.","type":"server_error"}'
)


def _bad_request(message: str) -> BadRequestError:
    body = {"error": {"message": message, "type": "server_error"}}
    return BadRequestError(
        message=message,
        response=MagicMock(status_code=400, headers={}, json=lambda: body),
        body=body,
    )


def _task_manager() -> AsyncMock:
    tm = AsyncMock()
    state = TaskState(task_id="t-1", status=TaskStatus.PENDING, provider="lm-studio", model="m")
    tm.create_task = AsyncMock(return_value=state)
    tm.update_task = AsyncMock(return_value=state)
    tm.append_chunk = AsyncMock()
    tm.append_batch = AsyncMock()
    return tm


def _app(provider: AsyncMock, breaker: CircuitBreaker):
    from text.main import create_app

    settings = Settings(port=5099, log_level="debug")
    app = create_app(settings_override=settings)
    registry = ProviderRegistry()
    registry.register("lm-studio", provider)
    app.state.provider_registry = registry
    app.state.task_manager = _task_manager()
    app.state.settings = settings
    app.state.circuit_breakers = {"lm-studio": breaker}
    app.state.rate_limiters = {}
    app.state.provider_queues = {}
    app.state.shutdown_manager = None
    app.state.provider_timeouts = {}
    return app


async def _post(app) -> int:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/generate",
            json={
                "prompt": "Hello",
                "provider": "lm-studio",
                "model": "m",
                "retry_config": {"max_retries": 0, "retry_on": []},
            },
        )
    return resp.status_code


class TestBlockingRoute:
    @pytest.mark.asyncio
    async def test_context_overflow_never_opens_the_breaker(self):
        provider = AsyncMock()
        provider.generate = AsyncMock(side_effect=_bad_request(CONTEXT_OVERFLOW))
        breaker = CircuitBreaker(failure_threshold=2, recovery_timeout=30.0)
        app = _app(provider, breaker)

        statuses = [await _post(app) for _ in range(5)]

        assert statuses == [422] * 5
        assert breaker.failure_count == 0
        assert breaker.allow_request() is True

    @pytest.mark.asyncio
    async def test_a_short_call_after_overflows_still_reaches_the_provider(self):
        provider = AsyncMock()
        provider.generate = AsyncMock(
            side_effect=[_bad_request(CONTEXT_OVERFLOW)] * 3
            + [("ok", "", {"prompt_tokens": 5, "completion_tokens": 1, "total_tokens": 6})]
        )
        breaker = CircuitBreaker(failure_threshold=2, recovery_timeout=30.0)
        app = _app(provider, breaker)

        statuses = [await _post(app) for _ in range(4)]

        assert statuses == [422, 422, 422, 200]
        assert provider.generate.await_count == 4

    @pytest.mark.asyncio
    async def test_any_other_deterministic_4xx_is_still_counted(self):
        """The carve-out is the context window, not every 4xx: a request the provider rejects
        for another reason (a model it does not have, a malformed body) keeps the old count."""
        provider = AsyncMock()
        provider.generate = AsyncMock(side_effect=_bad_request("The model does not exist."))
        breaker = CircuitBreaker(failure_threshold=2, recovery_timeout=30.0)
        app = _app(provider, breaker)

        for _ in range(2):
            await _post(app)

        assert breaker.failure_count == 2
        assert breaker.allow_request() is False


class TestStreamingProducer:
    @pytest.mark.asyncio
    async def test_context_overflow_never_opens_the_breaker(self):
        from text.models.requests import GenerateRequest
        from text.routing.streaming import _run_streaming_generation

        async def stream(_request):
            raise _bad_request(CONTEXT_OVERFLOW)
            yield  # pragma: no cover — makes this an async generator

        provider = AsyncMock()
        provider.generate_stream = stream
        breaker = CircuitBreaker(failure_threshold=2, recovery_timeout=30.0)

        for index in range(4):
            tm = _task_manager()
            await _run_streaming_generation(
                tm,
                provider,
                f"task-ctx-{index}",
                GenerateRequest(prompt="p", provider="lm-studio", model="m", stream=True),
                provider_name="lm-studio",
                model="m",
                tenant_id="t",
                circuit_breakers={"lm-studio": breaker},
            )
            chunks = [call.args[1] for call in tm.append_chunk.await_args_list]
            assert (chunks[-1].data or {})["code"] == "CONTEXT_WINDOW_EXCEEDED"

        assert breaker.failure_count == 0
        assert breaker.allow_request() is True


def test_the_verdict_is_one_function():
    from text.services.retry_handler import counts_against_provider_health

    assert counts_against_provider_health(_bad_request(CONTEXT_OVERFLOW)) is False
    assert counts_against_provider_health(_bad_request("The model does not exist.")) is True
    assert counts_against_provider_health(RuntimeError("connection reset")) is True
