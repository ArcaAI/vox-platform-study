"""TASK-1150 — a judge on a tenant's row reaches only that tenant's endpoint, guarded, as itself.

The harness judge calls the SDK directly (the sanctioned exception to "do not grow a second
inference stack"), so `apps/text`'s guard does not stand in front of it.
"""

from __future__ import annotations

from typing import Any

import httpx2
import pytest
from hope_runtime_models import egress_transport
from pydantic import SecretStr

from harness.core.provider_credentials import CredentialOutcome, ProviderCredential
from harness.eval.config import JudgeConfig, JudgeProvider
from harness.eval.judge import providers
from harness.eval.judge.providers import (
    AzureOpenAIJudgeClient,
    OpenAICompatJudgeClient,
    TenantJudgeRow,
)
from harness.temporal import activities

PUBLIC = {"judge.tenant.example.com": ["203.0.113.40"]}
PRIVATE = {"judge.tenant.example.com": ["10.0.0.9"]}
_ANSWER = {
    "choices": [{"message": {"role": "assistant", "content": "{}"}, "finish_reason": "stop"}],
    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
}


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch):
    def install(dns: dict[str, list[str]], handler: Any = None) -> list[httpx2.Request]:
        seen: list[httpx2.Request] = []

        def respond(request: httpx2.Request) -> httpx2.Response:
            seen.append(request)
            return handler(request) if handler else httpx2.Response(200, json=_ANSWER)

        real = egress_transport.make_guarded_transport

        def make(family: str, hosts: Any = None, resolver: Any = None, **kw: Any) -> Any:
            kw["inner_factory"] = lambda: httpx2.MockTransport(respond)
            return real(family, hosts, lambda host: dns.get(host, []), **kw)

        monkeypatch.setattr(providers, "make_guarded_transport", make)
        return seen

    return install


def _config(**over: Any) -> JudgeConfig:
    return JudgeConfig(model="judge-model").model_copy(
        update={
            "provider": JudgeProvider.OPENAI_COMPAT,
            "transient_retries": 0,
            "max_retries": 2,
            "openai_compat": JudgeConfig().openai_compat.model_copy(
                update={
                    "base_url": "https://judge.tenant.example.com/v1",
                    "api_key": SecretStr("tenant-key"),
                }
            ),
            **over,
        }
    )


_GUARDED = TenantJudgeRow(guarded=True)


async def _ask(judge: Any) -> Any:
    return await judge.complete([{"role": "user", "content": "x"}])


async def test_a_private_tenant_endpoint_is_refused_before_anything_is_sent(wire) -> None:
    seen = wire(PRIVATE)
    with pytest.raises(Exception) as refused:
        await _ask(OpenAICompatJudgeClient(_config(), tenant_row=_GUARDED))
    assert seen == []
    assert providers._egress_refusal_in(refused.value) is not None


async def test_a_refusal_is_not_retried(wire, monkeypatch: pytest.MonkeyPatch) -> None:
    seen = wire(PRIVATE)
    slept: list[float] = []

    async def no_wait(delay: float) -> None:
        slept.append(delay)

    monkeypatch.setattr(providers.asyncio, "sleep", no_wait)
    with pytest.raises(Exception):  # noqa: B017, PT011 — the type is asserted by the test above
        await _ask(
            OpenAICompatJudgeClient(_config(transient_retries=3), tenant_row=_GUARDED)
        )
    assert slept == [] and seen == []


async def test_a_public_tenant_endpoint_is_called_with_no_platform_identity(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("OPENAI_ORG_ID", "platform-org")
    monkeypatch.setenv("OPENAI_PROJECT_ID", "platform-project")
    monkeypatch.setenv("OPENAI_CUSTOM_HEADERS", "X-Platform: secret")
    seen = wire(PUBLIC)
    await _ask(OpenAICompatJudgeClient(_config(), tenant_row=_GUARDED))
    headers = {name.lower() for name in seen[0].headers}
    assert seen[0].headers["authorization"] == "Bearer tenant-key"
    assert not headers & {"openai-organization", "openai-project", "x-platform"}


async def test_a_redirect_is_refused(wire) -> None:
    seen = wire(
        PUBLIC, lambda r: httpx2.Response(302, headers={"Location": "http://169.254.169.254/"})
    )
    with pytest.raises(Exception) as refused:  # noqa: PT011
        await _ask(OpenAICompatJudgeClient(_config(), tenant_row=_GUARDED))
    assert len(seen) == 1
    assert providers._egress_refusal_in(refused.value) is not None


def test_one_retry_layer_on_a_tenant_row_and_the_platform_row_is_unchanged() -> None:
    tenant = OpenAICompatJudgeClient(_config(), tenant_row=_GUARDED)
    platform = OpenAICompatJudgeClient(_config())
    assert tenant._client.max_retries == 0
    assert platform._client.max_retries == 2


def test_azure_gets_the_same_treatment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AZURE_OPENAI_AD_TOKEN", "platform-token")
    config = _config(
        provider=JudgeProvider.AZURE,
        azure=JudgeConfig().azure.model_copy(
            update={
                "endpoint": "https://r.openai.azure.com",
                "api_key": SecretStr("tenant-key"),
                "deployment": "d",
                "api_version": "2024-10-21",
            }
        ),
    )
    judge = AzureOpenAIJudgeClient(config, tenant_row=_GUARDED)
    assert judge._client.max_retries == 0
    assert judge._client._azure_ad_token is None
    assert isinstance(judge._client._client, httpx2.AsyncClient)


class TestTheActivityFactory:
    @pytest.fixture
    def built(self, monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
        calls: list[dict[str, Any]] = []

        def fake(config: Any, **kwargs: Any) -> str:
            calls.append({"config": config, **kwargs})
            return "judge"

        monkeypatch.setattr(activities, "build_judge_client", fake)
        return calls

    @staticmethod
    def _credential(**over: Any) -> ProviderCredential:
        fields: dict[str, Any] = {
            "outcome": CredentialOutcome.RESOLVED,
            "api_key": SecretStr("k"),
            "base_url": "https://judge.tenant.example.com/v1",
            "funding": "tenant",
            "extras": {"egress_allowed_private_hosts": "judge.tenant.example.com, other.example"},
            **over,
        }
        return ProviderCredential(**fields)

    def test_a_tenant_row_naming_an_endpoint_is_guarded(self, built: list[dict[str, Any]]) -> None:
        activities._build_runtime_judge(provider="openai_compat", credential=self._credential())
        row = built[0]["tenant_row"]
        assert row.guarded is True
        assert row.allowed_private_hosts == ("judge.tenant.example.com", "other.example")

    def test_a_tenant_key_on_the_platform_endpoint_is_not(
        self, built: list[dict[str, Any]]
    ) -> None:
        activities._build_runtime_judge(
            provider="openai_compat", credential=self._credential(base_url=None)
        )
        assert built[0]["tenant_row"].guarded is False

    def test_a_platform_row_is_built_as_it_always_was(self, built: list[dict[str, Any]]) -> None:
        activities._build_runtime_judge(
            provider="openai_compat", credential=self._credential(funding="platform")
        )
        assert "tenant_row" not in built[0]
