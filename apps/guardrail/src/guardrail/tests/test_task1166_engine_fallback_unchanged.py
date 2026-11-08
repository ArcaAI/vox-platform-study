"""TASK-1166 AC-A7 — guardrail's keyless-engine fallback is unchanged by SYSTEM `openai-compatible`.

`ENGINE_SERVED_PROVIDERS` decides when guardrail may build a judge connection from an endpoint
alone, read from `AiProviderConnection` by provider NAME across both tiers. `openai-compatible`
stays off it on purpose: a provider may now hold several SYSTEM rows (OD-1) and every tenant may
hold its own, so a name lookup could serve a tenant's own server for a SYSTEM model, and a keyed
row would lose its key (guardrail cannot decrypt one). Such a model reaches the judge only on the
entry the gateway injects, which wins unchanged.
"""

from __future__ import annotations

import pytest

from guardrail.core.tenant_config import (
    ENGINE_SERVED_PROVIDERS,
    SYSTEM_TENANT_ID,
    GuardrailTenantConfig,
    _judge_connection,
)

ENGINES = ("lm-studio", "ollama", "vllm", "llama-cpp", "built-in")
URL = "http://hope-llama-cpp:8080/v1"


def _cfg(tier: str = SYSTEM_TENANT_ID) -> GuardrailTenantConfig:
    return GuardrailTenantConfig(provider_base_url=URL, provider_connection_tenant_id=tier)


class TestEngineRowsUnchanged:
    def test_the_engine_served_list_is_unchanged(self) -> None:
        assert ENGINE_SERVED_PROVIDERS == frozenset(ENGINES)

    @pytest.mark.parametrize("engine", ENGINES)
    def test_a_system_engine_endpoint_is_the_fallback(self, engine: str) -> None:
        assert _judge_connection(engine, None, _cfg()) == {
            engine: {"base_url": URL, "funding": "platform"}
        }

    @pytest.mark.parametrize("engine", ENGINES)
    def test_a_tenant_engine_endpoint_is_tenant_funded(self, engine: str) -> None:
        assert _judge_connection(engine, None, _cfg("tenant-a"))[engine]["funding"] == "tenant"


class TestOpenAICompatible:
    def test_it_is_not_engine_served(self) -> None:
        assert "openai-compatible" not in ENGINE_SERVED_PROVIDERS

    def test_no_endpoint_only_fallback_is_built_for_it(self) -> None:
        assert _judge_connection("openai-compatible", None, _cfg()) is None

    def test_the_injected_entry_wins_unchanged(self) -> None:
        injected = {"openai-compatible": {"base_url": URL, "api_key": "k", "funding": "platform"}}
        assert _judge_connection("openai-compatible", injected, _cfg()) is injected
