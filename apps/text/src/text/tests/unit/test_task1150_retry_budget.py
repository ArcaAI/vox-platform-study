"""TASK-1150 (OD-5, OD-6, OD-16, AC-22, AC-23, AC-27) — one retry layer, capped by a total time.

The gateway states `retry_config` per lane. A deterministic 4xx is not retried; a transient failure
is, until the attempts or the time limit run out; a stream is only retried before its first token.
"""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient
from openai import BadRequestError

from text.core.config import Settings
from text.models.requests import GenerateRequest, RetryConfig
from text.models.task import TaskState, TaskStatus
from text.providers.base import ProviderRegistry
from text.routing.streaming import _run_streaming_generation
from text.services.circuit_breaker import CircuitBreaker
from text.services.resizable_semaphore import ResizableSemaphore

PROVIDER = "lm-studio"
_SLEEP = "text.api.endpoints.generate.asyncio.sleep"
#: `_SLEEP` patches `asyncio.sleep` itself, so a provider that must really take time keeps this.
_REAL_SLEEP = asyncio.sleep


class _Provider:
    credential_posture = None

    def __init__(self, failures: list[BaseException] | None = None) -> None:
        self.failures = list(failures or [])
        self.calls = 0

    async def generate(self, request: GenerateRequest) -> Any:
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        return "ok", "", {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}

    async def generate_stream(self, request: GenerateRequest) -> Any:
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        yield SimpleNamespace(type="chunk", content="hello", data=None)
        yield SimpleNamespace(type="done", content=None, data={"finish_reason": "stop"})


def _app(provider: _Provider) -> Any:
    from text.main import create_app

    settings = Settings(port=5099, log_level="debug")
    app = create_app(settings_override=settings)
    registry = ProviderRegistry()
    registry.register(PROVIDER, provider)
    app.state.provider_registry = registry
    state = TaskState(task_id="t-1", status=TaskStatus.PENDING, provider=PROVIDER, model="m")
    manager = AsyncMock()
    manager.create_task = AsyncMock(return_value=state)
    manager.update_task = AsyncMock(return_value=state)
    app.state.task_manager = manager
    app.state.settings = settings
    app.state.circuit_breakers = {PROVIDER: CircuitBreaker(failure_threshold=50, recovery_timeout=30.0)}
    app.state.rate_limiters = {}
    app.state.provider_queues = {}
    app.state.provider_semaphores = {PROVIDER: ResizableSemaphore(1)}
    app.state.shutdown_manager = None
    app.state.provider_timeouts = {}
    return app


async def _post(app: Any, retry_config: dict[str, Any]) -> Any:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        with patch(_SLEEP, new_callable=AsyncMock):
            return await client.post(
                "/api/v1/generate",
                json={"provider": PROVIDER, "model": "m", "prompt": "hi", "retry_config": retry_config},
            )


def _bad_request() -> BadRequestError:
    import httpx

    response = httpx.Response(400, request=httpx.Request("POST", "http://x"), json={"error": {"message": "no"}})
    return BadRequestError("rejected", response=response, body=None)


class TestRetryConfigWire:
    def test_carries_the_total_budget(self) -> None:
        assert RetryConfig(max_retries=1, total_budget_ms=8000).total_budget_ms == 8000

    def test_an_absent_budget_is_no_limit(self) -> None:
        assert RetryConfig().total_budget_ms is None

    def test_the_attempt_seam_is_on_the_request(self) -> None:
        request = GenerateRequest(prompt="p", provider=PROVIDER, model="m", candidate_kind="platform-default", candidate_tier=3)
        assert (request.candidate_kind, request.candidate_tier) == ("platform-default", 3)


class TestBlockingRoute:
    @pytest.mark.asyncio
    async def test_three_retries_mean_four_attempts(self) -> None:
        provider = _Provider([ConnectionError("down") for _ in range(9)])
        response = await _post(_app(provider), {"max_retries": 3})
        assert response.status_code == 502
        assert provider.calls == 4

    @pytest.mark.asyncio
    async def test_a_deterministic_4xx_is_never_retried(self) -> None:
        provider = _Provider([_bad_request()])
        response = await _post(_app(provider), {"max_retries": 3})
        assert response.status_code == 422
        assert provider.calls == 1

    @pytest.mark.asyncio
    async def test_a_spent_budget_starts_no_new_attempt_and_names_the_failure(self) -> None:
        # The first attempt alone outlasts the budget, so the retry is never started.
        class _SlowFailure(_Provider):
            async def generate(self, request: GenerateRequest) -> Any:
                await _REAL_SLEEP(0.02)
                return await super().generate(request)

        provider = _SlowFailure([ConnectionError("down") for _ in range(9)])
        response = await _post(_app(provider), {"max_retries": 3, "total_budget_ms": 5})
        assert provider.calls == 1
        assert response.status_code == 502
        assert response.json()["detail"]["code"] == "RETRY_BUDGET_EXHAUSTED"

    @pytest.mark.asyncio
    async def test_an_attempt_in_flight_is_not_cancelled_by_the_budget(self) -> None:
        class _Slow(_Provider):
            async def generate(self, request: GenerateRequest) -> Any:
                await _REAL_SLEEP(0.02)
                return await super().generate(request)

        provider = _Slow()
        response = await _post(_app(provider), {"max_retries": 0, "total_budget_ms": 1})
        assert response.status_code == 200

    @pytest.mark.asyncio
    async def test_a_generous_budget_changes_nothing(self) -> None:
        provider = _Provider([ConnectionError("down"), ConnectionError("down")])
        response = await _post(_app(provider), {"max_retries": 3, "total_budget_ms": 600000})
        assert response.status_code == 200
        assert provider.calls == 3


async def _stream(provider: _Provider, **fields: Any) -> tuple[AsyncMock, list[Any]]:
    manager = AsyncMock()
    request = GenerateRequest(prompt="p", provider=PROVIDER, model="m", stream=True, **fields)
    with patch("text.routing.streaming.asyncio.sleep", new_callable=AsyncMock):
        await _run_streaming_generation(manager, provider, "task-1", request, provider_name=PROVIDER, model="m", tenant_id="t")
    return manager, manager.update_task.await_args_list


class TestStreamingRoute:
    @pytest.mark.asyncio
    async def test_a_stated_retry_config_retries_before_the_first_token(self) -> None:
        provider = _Provider([ConnectionError("down")])
        await _stream(provider, retry_config=RetryConfig(max_retries=1))
        assert provider.calls == 2

    @pytest.mark.asyncio
    async def test_it_stops_at_max_retries(self) -> None:
        provider = _Provider([ConnectionError("down") for _ in range(5)])
        await _stream(provider, retry_config=RetryConfig(max_retries=1))
        assert provider.calls == 2

    @pytest.mark.asyncio
    async def test_never_after_the_first_token(self) -> None:
        class _Midway(_Provider):
            async def generate_stream(self, request: GenerateRequest) -> Any:
                self.calls += 1
                yield SimpleNamespace(type="chunk", content="hello", data=None)
                raise ConnectionError("down")

        provider = _Midway()
        await _stream(provider, retry_config=RetryConfig(max_retries=3))
        assert provider.calls == 1

    @pytest.mark.asyncio
    async def test_a_deterministic_4xx_is_not_retried(self) -> None:
        provider = _Provider([_bad_request()])
        await _stream(provider, retry_config=RetryConfig(max_retries=3))
        assert provider.calls == 1

    @pytest.mark.asyncio
    async def test_a_spent_budget_starts_no_new_attempt(self) -> None:
        provider = _Provider([ConnectionError("down") for _ in range(5)])
        await _stream(provider, retry_config=RetryConfig(max_retries=3, total_budget_ms=100))
        assert provider.calls == 1

    @pytest.mark.asyncio
    async def test_a_caller_that_states_nothing_keeps_one_attempt(self) -> None:
        provider = _Provider([ConnectionError("down")])
        await _stream(provider)
        assert provider.calls == 1
