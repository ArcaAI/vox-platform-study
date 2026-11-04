"""TASK-1150 AC-19, OD-16 — `/generate` is the only retry layer.

The registry is iterated rather than a hand list, the same reasoning as the BYOK lock test: a new
adapter cannot be forgotten, because one this suite cannot classify fails it.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import MagicMock

import httpx
import httpx2
import pytest
from anthropic import AsyncAnthropic
from openai import AsyncOpenAI, InternalServerError

from text.main import _register_provider_factories
from text.models.requests import GenerateRequest
from text.providers import pool
from text.providers.base import ProviderRegistry
from text.providers.pool import TransportFamily

#: Adapters that speak httpx directly through the client they are handed: no SDK, no retry layer.
_NO_SDK = {"ollama", "llama-cpp"}


def _registry() -> ProviderRegistry:
    registry = ProviderRegistry()
    _register_provider_factories(registry, MagicMock())
    return registry


def _request(name: str) -> GenerateRequest:
    return GenerateRequest(
        prompt="hi",
        provider=name,
        model="m",
        provider_overrides={
            name: {
                "api_key": "k",
                "base_url": "https://api.example.com/v1",
                "funding": "platform",
                "api_version": "2024-06-01",
                "deployment_name": "d",
                "region": "us-east-1",
                "project": "p",
                "location": "us-central1",
            }
        },
    )


def _sdk_attempts(client: Any) -> int:
    """How many times this SDK client would send one call. Unknown clients fail the suite."""
    if isinstance(client, (AsyncOpenAI, AsyncAnthropic)):
        return client.max_retries + 1
    meta = getattr(client, "meta", None)
    if meta is not None and hasattr(meta, "config"):  # botocore
        return meta.config.retries["total_max_attempts"]
    api_client = getattr(client, "_api_client", None)
    if api_client is not None:  # google-genai
        options = api_client._http_options.retry_options
        return 1 if options is None else options.attempts
    raise AssertionError(f"unclassified SDK client: {type(client)!r}")


@pytest.fixture(autouse=True)
def _vertex_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    from google.auth.credentials import AnonymousCredentials

    from text.providers import vertex

    monkeypatch.setattr(
        vertex, "_credentials_from_service_account", lambda _raw: AnonymousCredentials()
    )
    pool.reset_pooled_clients()
    yield
    pool.reset_pooled_clients()


@pytest.mark.parametrize("name", sorted(_registry().list_providers()))
def test_no_registered_adapter_lets_its_sdk_retry(name: str) -> None:
    provider = _registry().get(name)
    client_for = getattr(provider, "_client_for", None)
    if client_for is None:
        assert name in _NO_SDK, f"{name} builds no client this suite can see"
        return
    assert _sdk_attempts(client_for(_request(name))) == 1


def test_the_suite_saw_the_adapters_the_ticket_names() -> None:
    names = set(_registry().list_providers())
    assert {
        "openai",
        "openai_compat",
        "openai-compatible",
        "lm-studio",
        "vllm",
        "azure-openai",
        "anthropic",
        "bedrock",
        "vertex",
    } <= names


@pytest.mark.parametrize("guarded", [False, True], ids=["platform", "tenant"])
@pytest.mark.parametrize("name", ["openai", "openai_compat", "openai-compatible"])
async def test_a_503_reaches_the_wire_once(
    name: str, guarded: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The behaviour, not the attribute: the mock endpoint counts what actually arrived."""
    seen: list[Any] = []

    def handle(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        return httpx2.Response(503, json={"error": {"message": "down"}})

    monkeypatch.setattr(pool, "_egress_resolver", lambda _name: ["203.0.113.30"])
    monkeypatch.setattr(
        pool,
        "_build_transport",
        lambda _provider, _policy, family: pool._draining_transport(
            httpx2.MockTransport if family is TransportFamily.HTTPX2 else httpx.MockTransport,
            httpx2 if family is TransportFamily.HTTPX2 else httpx,
        )(handle),
    )
    request = _request(name)
    request.provider_overrides[name].funding = "tenant" if guarded else "platform"

    with pytest.raises(InternalServerError):
        await _registry().get(name).generate(request)

    assert len(seen) == 1
