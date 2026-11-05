"""TASK-1155 — the Anthropic adapter sends no sampling parameters.

Current Claude models answer 400 to `temperature` / `top_p`, and API version `2026-10-21` does so
on every model. A request that named one still runs: the value is recorded as dropped.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from text.models.requests import GenerateRequest
from text.providers import anthropic as anthropic_module
from text.providers.anthropic import AnthropicProvider

SAMPLING_DROPPED_EVENT = "text.generation.sampling_dropped"
MODEL = "claude-haiku-5-5"


def _request(**overrides: Any) -> GenerateRequest:
    return GenerateRequest(prompt="hi", provider="anthropic", model=MODEL, **overrides)


async def _empty_stream() -> Any:
    return
    yield


def _provider(monkeypatch: pytest.MonkeyPatch, create: AsyncMock) -> AnthropicProvider:
    provider = AnthropicProvider()
    client = MagicMock()
    client.messages.create = create
    monkeypatch.setattr(provider, "_client_for", lambda request: client)
    return provider


def _message() -> MagicMock:
    message = MagicMock()
    message.content = []
    message.usage = None
    message.stop_reason = "end_turn"
    return message


@pytest.fixture
def warnings(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, dict[str, Any]]]:
    from text.core import defaults

    seen: list[tuple[str, dict[str, Any]]] = []
    logger = MagicMock()
    logger.warning.side_effect = lambda event, **fields: seen.append((event, fields))
    monkeypatch.setattr(defaults, "logger", logger)
    monkeypatch.setattr(defaults, "_WARNED_DROPS", set())
    return seen


@pytest.fixture
def tracer(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    fake = MagicMock()
    monkeypatch.setattr(anthropic_module, "_get_tracer", lambda: fake)
    return fake


class TestNothingReachesTheWire:
    async def test_generate_sends_neither_parameter(self, monkeypatch, tracer):
        create = AsyncMock(return_value=_message())
        provider = _provider(monkeypatch, create)

        await provider.generate(_request(temperature=0.2, top_p=0.8))

        sent = create.call_args.kwargs
        assert sent["model"] == MODEL
        assert "temperature" not in sent
        assert "top_p" not in sent

    async def test_generate_stream_sends_neither_parameter(self, monkeypatch, tracer):
        create = AsyncMock(return_value=_empty_stream())
        provider = _provider(monkeypatch, create)

        async for _chunk in provider.generate_stream(_request(temperature=0.2, top_p=0.8)):
            pass

        sent = create.call_args.kwargs
        assert sent["stream"] is True
        assert "temperature" not in sent
        assert "top_p" not in sent

    def test_the_floors_do_not_reach_the_wire_either(self):
        sent = AnthropicProvider()._build_create_kwargs(_request())

        assert "temperature" not in sent
        assert "top_p" not in sent
        assert sent["max_tokens"] > 0


class TestADropIsRecorded:
    def test_a_named_value_is_warned_with_its_provider_model_and_value(self, warnings):
        AnthropicProvider()._build_create_kwargs(_request(temperature=0.2))

        assert warnings == [
            (
                SAMPLING_DROPPED_EVENT,
                {
                    "provider": "anthropic",
                    "model": MODEL,
                    "parameter": "temperature",
                    "value": 0.2,
                    "reason": "engine_refuses_sampling",
                },
            )
        ]

    def test_each_parameter_is_warned_once_per_process(self, warnings):
        provider = AnthropicProvider()

        provider._build_create_kwargs(_request(temperature=0.2, top_p=0.8))
        provider._build_create_kwargs(_request(temperature=0.7, top_p=0.5))

        assert [fields["parameter"] for _event, fields in warnings] == ["temperature", "top_p"]

    def test_a_value_nobody_named_is_not_a_drop(self, warnings):
        AnthropicProvider()._build_create_kwargs(_request())

        assert warnings == []


class TestTheSpanDoesNotClaimAValue:
    async def test_generate_span_reports_no_temperature(self, monkeypatch, tracer):
        provider = _provider(monkeypatch, AsyncMock(return_value=_message()))

        await provider.generate(_request(temperature=0.2))

        attributes = tracer.start_as_current_span.call_args.kwargs["attributes"]
        assert "gen_ai.request.temperature" not in attributes

    async def test_generate_stream_span_reports_no_temperature(self, monkeypatch, tracer):
        provider = _provider(monkeypatch, AsyncMock(return_value=_empty_stream()))

        async for _chunk in provider.generate_stream(_request(temperature=0.2)):
            pass

        attributes = tracer.start_as_current_span.call_args.kwargs["attributes"]
        assert "gen_ai.request.temperature" not in attributes
