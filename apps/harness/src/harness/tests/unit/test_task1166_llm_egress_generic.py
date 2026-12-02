"""TASK-1166 AC-A4 / AC-A7 — the harness egress stamp for a SYSTEM `openai-compatible` model.

The harness stamps `provider_locality` from the resolved model's `deploymentKind` alone, never
from the provider name, so a model registered from a SYSTEM `openai-compatible` connection
(`SELF_HOSTED`) is stamped `local` with no list to extend.

TASK-1188 J2 / C-6 rewrote the judge half of this file. It used to pin
`LOCAL_DIRECT_TRANSPORTS`, a hardcoded list of engine transport names that made the judge's
Presidio screen a pass-through. That list is removed: the judge's locality now comes from the
gateway candidate the same way the stamp does, so these tests pin the candidate rule instead.
"""

from __future__ import annotations

import pytest

from harness.core.llm_egress import candidate_locality, provider_locality

ENGINES = ("lm-studio", "lmstudio", "ollama", "vllm", "llama-cpp")


class TestEngineRowsUnchanged:
    @pytest.mark.parametrize("engine", ENGINES)
    def test_a_self_hosted_engine_model_is_stamped_local(self, engine: str) -> None:
        assert provider_locality(engine, "SELF_HOSTED") == {engine: "local"}

    @pytest.mark.parametrize("engine", ENGINES)
    def test_an_engine_name_alone_produces_no_stamp(self, engine: str) -> None:
        assert provider_locality(engine, None) is None

    def test_an_engine_candidate_is_local_by_its_deployment_kind(self) -> None:
        """The judge used to be local by transport name; now only the candidate says so."""
        assert candidate_locality(None, "SELF_HOSTED") == "local"
        assert candidate_locality(None, None) is None


class TestSystemOpenAICompatible:
    @pytest.mark.parametrize("provider", ["openai-compatible", "openai-compatible:llama-gpu-2"])
    def test_a_self_hosted_model_is_stamped_local(self, provider: str) -> None:
        assert provider_locality(provider, "SELF_HOSTED") == {provider: "local"}

    def test_without_a_deployment_kind_there_is_no_stamp(self) -> None:
        """Text then fails closed to cloud — the TASK-1150 rule, for both tiers."""
        assert provider_locality("openai-compatible", None) is None

    def test_a_tenant_self_hosted_endpoint_is_local_from_its_candidate(self) -> None:
        """A tenant's own endpoint is `local` (raw PHI) when the gateway says so (OD 2026-11-04)."""
        assert candidate_locality("local", "SELF_HOSTED") == "local"
