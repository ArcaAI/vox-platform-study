"""TASK-1150 Wave 0 follow-ups — a refused tenant endpoint is not provider ill-health.

The request was never sent, so it counts against no breaker and is never retried, and what is
reported names the host, never the URL and never a model that "could not be loaded".
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

import pytest
from hope_runtime_models.egress import EgressBlocked, EgressDecision
from httpx import ASGITransport, AsyncClient

from text.api.endpoints.generate import _classify_provider_failure
from text.core.config import Settings
from text.core.exceptions import EgressRefusedError, ProviderUnavailableError
from text.models.requests import GenerateRequest
from text.models.task import TaskState, TaskStatus
from text.providers.base import ProviderRegistry
from text.providers.pool import egress_refusals
from text.routing.streaming import _run_streaming_generation
from text.services.circuit_breaker import CircuitBreaker
from text.services.retry_handler import (
    PROVIDER_UNAVAILABLE_ERROR_TYPE,
    counts_against_provider_health,
    should_retry,
)

HOST = "metadata.tenant.example.com"
SECRET = "token=SUPERSECRET"
DETAIL = f"Host '{HOST}' is not an allowed destination."


def _blocked() -> EgressBlocked:
    return EgressBlocked(
        EgressDecision(allowed=False, host=HOST, reason="blocked_address", detail=DETAIL)
    )


def _refused() -> EgressRefusedError:
    return EgressRefusedError(DETAIL, provider="openai")


class TestTheType:
    def test_egress_refusals_raises_it(self) -> None:
        wrapped = RuntimeError(f"https://{HOST}/v1?{SECRET}")
        wrapped.__cause__ = _blocked()

        with pytest.raises(EgressRefusedError) as caught, egress_refusals("openai"):
            raise wrapped

        assert str(caught.value) == DETAIL
        assert SECRET not in str(caught.value)

    def test_it_is_still_a_503_provider_unavailable(self) -> None:
        from text.core.exception_handlers import _get_status_code

        assert isinstance(_refused(), ProviderUnavailableError)
        assert _get_status_code(_refused()) == 503


class TestTheVerdict:
    def test_a_refusal_is_not_evidence_about_the_provider(self) -> None:
        assert counts_against_provider_health(_refused()) is False

    def test_a_raw_block_is_not_either(self) -> None:
        assert counts_against_provider_health(_blocked()) is False

    def test_nor_one_an_sdk_wrapped(self) -> None:
        wrapped = RuntimeError("Connection error.")
        wrapped.__cause__ = _blocked()
        assert counts_against_provider_health(wrapped) is False

    def test_an_ordinary_connection_failure_still_counts(self) -> None:
        assert counts_against_provider_health(ConnectionError("reset")) is True

    @pytest.mark.parametrize("exc", [_refused(), _blocked()], ids=["typed", "raw"])
    def test_it_is_never_retried(self, exc: Exception) -> None:
        kind = _classify_provider_failure(exc)
        assert kind == PROVIDER_UNAVAILABLE_ERROR_TYPE
        assert should_retry(kind, ["provider_error", kind], attempt=0, max_retries=3) is False


def _manager() -> AsyncMock:
    state = TaskState(task_id="t-1", status=TaskStatus.PENDING, provider="openai", model="m")
    manager = AsyncMock()
    manager.create_task = AsyncMock(return_value=state)
    manager.update_task = AsyncMock(return_value=state)
    return manager


def _app(provider: Any, breaker: CircuitBreaker, manager: AsyncMock) -> Any:
    from text.main import create_app

    settings = Settings(port=5099, log_level="debug")
    app = create_app(settings_override=settings)
    registry = ProviderRegistry()
    registry.register("openai", provider)
    app.state.provider_registry = registry
    app.state.task_manager = manager
    app.state.settings = settings
    app.state.circuit_breakers = {"openai": breaker}
    app.state.rate_limiters = {}
    app.state.provider_queues = {}
    app.state.shutdown_manager = None
    app.state.provider_timeouts = {}
    return app


class TestTheBlockingPath:
    async def _post(self, app: Any) -> Any:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            return await client.post(
                "/api/v1/generate",
                json={
                    "provider": "openai",
                    "model": "m",
                    "prompt": "hi",
                    "provider_overrides": {"openai": {"api_key": "k", "funding": "platform"}},
                    "retry_config": {"max_retries": 3, "retry_on": ["provider_error"]},
                },
            )

    async def test_it_answers_503_once_with_the_host_and_trips_nothing(self) -> None:
        provider = AsyncMock()
        provider.generate = AsyncMock(side_effect=_refused())
        breaker = CircuitBreaker(failure_threshold=1, recovery_timeout=30.0)
        manager = _manager()

        resp = await self._post(_app(provider, breaker, manager))

        assert resp.status_code == 503
        assert HOST in resp.text
        assert SECRET not in resp.text
        assert provider.generate.await_count == 1
        assert breaker.failure_count == 0

    async def test_the_task_record_names_the_host_not_a_model_load(self) -> None:
        provider = AsyncMock()
        provider.generate = AsyncMock(side_effect=_refused())
        manager = _manager()

        await self._post(_app(provider, CircuitBreaker(), manager))

        failed = manager.update_task.await_args_list[-1].kwargs
        assert failed["status"] is TaskStatus.FAILED
        assert failed["error"] == DETAIL
        assert "could not be loaded" not in failed["error"]

    async def test_a_real_load_failure_keeps_its_own_wording(self) -> None:
        provider = AsyncMock()
        provider.generate = AsyncMock(
            side_effect=ProviderUnavailableError("LOAD_FAILED", provider="openai")
        )
        manager = _manager()

        await self._post(_app(provider, CircuitBreaker(), manager))

        assert manager.update_task.await_args_list[-1].kwargs["error"] == (
            "Model could not be loaded"
        )


class TestTheStreamingPath:
    async def _run(self, exc: Exception, breaker: CircuitBreaker) -> list[Any]:
        async def stream(_request: Any):
            raise exc
            yield  # pragma: no cover

        provider = AsyncMock()
        provider.generate_stream = stream
        manager = _manager()
        await _run_streaming_generation(
            manager,
            provider,
            "task-1",
            GenerateRequest(prompt="p", provider="openai", model="m", stream=True),
            provider_name="openai",
            model="m",
            tenant_id="t",
            circuit_breakers={"openai": breaker},
        )
        return [call.args[1] for call in manager.append_chunk.await_args_list]

    async def test_it_trips_nothing_and_the_terminal_frame_names_the_host(self) -> None:
        breaker = CircuitBreaker(failure_threshold=1, recovery_timeout=30.0)

        chunks = await self._run(_refused(), breaker)

        assert breaker.failure_count == 0
        assert chunks[-1].type == "error"
        assert chunks[-1].data["error"] == DETAIL

    async def test_an_ordinary_failure_still_counts(self) -> None:
        breaker = CircuitBreaker(failure_threshold=1, recovery_timeout=30.0)

        chunks = await self._run(ConnectionError(f"https://{HOST}/?{SECRET}"), breaker)

        assert breaker.failure_count == 1
        assert SECRET not in chunks[-1].data["error"]
