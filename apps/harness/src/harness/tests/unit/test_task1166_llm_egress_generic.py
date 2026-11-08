"""TASK-1166 AC-A4 / AC-A7 — the harness egress stamp for a SYSTEM `openai-compatible` model.

The harness stamps `provider_locality` from the resolved model's `deploymentKind` alone, never
from the provider name, so a model registered from a SYSTEM `openai-compatible` connection
(`SELF_HOSTED`) is stamped `local` with no list to extend. The judge's direct-transport set is
unchanged: the judge has no `openai-compatible` transport (`eval/judge/selection.py`), so the id
is not on it and an unknown transport keeps its Presidio screen.
"""

from __future__ import annotations

import pytest

from harness.core.llm_egress import (
    LOCAL_DIRECT_TRANSPORTS,
    is_local_direct_transport,
    provider_locality,
)

ENGINES = ("lm-studio", "lmstudio", "ollama", "vllm", "llama-cpp")


class TestEngineRowsUnchanged:
    @pytest.mark.parametrize("engine", ENGINES)
    def test_a_self_hosted_engine_model_is_stamped_local(self, engine: str) -> None:
        assert provider_locality(engine, "SELF_HOSTED") == {engine: "local"}

    @pytest.mark.parametrize("engine", ENGINES)
    def test_an_engine_name_alone_produces_no_stamp(self, engine: str) -> None:
        assert provider_locality(engine, None) is None

    def test_the_direct_transport_set_is_unchanged(self) -> None:
        assert LOCAL_DIRECT_TRANSPORTS == frozenset(
            {"lm-studio", "lmstudio", "openai_compat", "ollama", "vllm", "llama-cpp", "built-in"}
        )

    @pytest.mark.parametrize("engine", ENGINES)
    def test_engine_transports_are_local(self, engine: str) -> None:
        assert is_local_direct_transport(engine) is True


class TestSystemOpenAICompatible:
    @pytest.mark.parametrize("provider", ["openai-compatible", "openai-compatible:llama-gpu-2"])
    def test_a_self_hosted_model_is_stamped_local(self, provider: str) -> None:
        assert provider_locality(provider, "SELF_HOSTED") == {provider: "local"}

    def test_without_a_deployment_kind_there_is_no_stamp(self) -> None:
        """Text then fails closed to cloud — the TASK-1150 rule, for both tiers."""
        assert provider_locality("openai-compatible", None) is None

    def test_it_is_not_a_judge_direct_transport(self) -> None:
        assert is_local_direct_transport("openai-compatible") is False
