"""TASK-1150 AC-16 — the SDKs must not hand a tenant's endpoint the platform's env identity.

Each vendor SDK fills unset constructor arguments from the process environment, and the adapters
leave some of them unset. On a tenant-chosen endpoint that sends the platform's account, token or
custom headers to whoever runs that address. Asserted on the headers that reach a mock transport.
"""

from __future__ import annotations

from typing import Any

import httpx
import httpx2
import pytest

from text.models.requests import GenerateRequest
from text.providers import pool
from text.providers.anthropic import AnthropicProvider
from text.providers.azure_openai import AzureOpenAIProvider
from text.providers.openai import OpenAIProvider
from text.providers.openai_compat import OpenAICompatProvider
from text.providers.openai_compatible import OpenAICompatibleProvider
from text.providers.pool import TransportFamily

HOST = "llm.tenant.example.com"
TENANT_KEY = "tenant-key-1"
SECRET = "platform-secret-must-never-leave"
CUSTOM = "X-Platform-Custom"

_OPENAI_BODY = {
    "id": "c",
    "object": "chat.completion",
    "created": 0,
    "model": "m",
    "choices": [
        {"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}
    ],
    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
}
_ANTHROPIC_BODY = {
    "id": "m",
    "type": "message",
    "role": "assistant",
    "model": "m",
    "content": [{"type": "text", "text": "ok"}],
    "stop_reason": "end_turn",
    "stop_sequence": None,
    "usage": {"input_tokens": 1, "output_tokens": 1},
}

#: registry key -> (adapter, reply, the header that carries the tenant's key, its value)
ADAPTERS = {
    "openai": (OpenAIProvider, _OPENAI_BODY, "authorization", f"Bearer {TENANT_KEY}"),
    "azure-openai": (AzureOpenAIProvider, _OPENAI_BODY, "api-key", TENANT_KEY),
    "anthropic": (AnthropicProvider, _ANTHROPIC_BODY, "x-api-key", TENANT_KEY),
    "openai_compat": (OpenAICompatProvider, _OPENAI_BODY, "authorization", f"Bearer {TENANT_KEY}"),
    "openai-compatible": (
        OpenAICompatibleProvider,
        _OPENAI_BODY,
        "authorization",
        f"Bearer {TENANT_KEY}",
    ),
}


def _request(name: str, *, funding: str = "tenant") -> GenerateRequest:
    return GenerateRequest(
        prompt="hi",
        provider=name,
        model="m",
        provider_overrides={
            name: {
                "api_key": TENANT_KEY,
                "base_url": f"https://{HOST}/v1",
                "funding": funding,
                "api_version": "2024-06-01",
                "deployment_name": "d",
            }
        },
    )


#: Every variable the two SDKs' constructors read that could describe the platform's identity.
ENV_VARS = (
    "OPENAI_API_KEY",
    "OPENAI_ADMIN_KEY",
    "OPENAI_ORG_ID",
    "OPENAI_PROJECT_ID",
    "OPENAI_WEBHOOK_SECRET",
    "AZURE_OPENAI_API_KEY",
    "AZURE_OPENAI_AD_TOKEN",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_WEBHOOK_SIGNING_KEY",
)
#: A second line named after the auth header: without the fix it replaces the tenant's key.
CUSTOM_VALUE = f"{CUSTOM}: {SECRET}\nAuthorization: Bearer {SECRET}"
CUSTOM_VARS = ("OPENAI_CUSTOM_HEADERS", "ANTHROPIC_CUSTOM_HEADERS")


@pytest.fixture
def seen(monkeypatch: pytest.MonkeyPatch) -> Any:
    for var in ENV_VARS:
        monkeypatch.setenv(var, SECRET)
    for var in CUSTOM_VARS:
        monkeypatch.setenv(var, CUSTOM_VALUE)

    requests: list[Any] = []
    replies: dict[str, Any] = {"body": _OPENAI_BODY}

    def build(lib: Any) -> Any:
        def handle(request: Any) -> Any:
            requests.append(request)
            return lib.Response(200, json=replies["body"])

        return handle

    monkeypatch.setattr(pool, "_egress_resolver", lambda _name: ["203.0.113.30"])
    monkeypatch.setattr(
        pool,
        "_build_transport",
        lambda _provider, _policy, family: pool._draining_transport(
            httpx2.MockTransport if family is TransportFamily.HTTPX2 else httpx.MockTransport,
            httpx2 if family is TransportFamily.HTTPX2 else httpx,
        )(build(httpx2 if family is TransportFamily.HTTPX2 else httpx)),
    )
    pool.reset_pooled_clients()
    yield requests, replies
    pool.reset_pooled_clients()


@pytest.mark.parametrize("name", sorted(ADAPTERS))
async def test_a_tenant_endpoint_gets_the_tenant_key_and_no_platform_identity(
    name: str, seen: Any
) -> None:
    requests, replies = seen
    factory, body, key_header, key_value = ADAPTERS[name]
    replies["body"] = body

    content, _, _ = await factory().generate(_request(name))

    assert content == "ok"
    headers = requests[0].headers
    assert headers[key_header] == key_value
    assert SECRET not in str(headers.raw)
    assert CUSTOM.lower() not in {header.lower() for header in headers}
    assert "openai-organization" not in headers
    assert "openai-project" not in headers
    if key_header != "authorization":
        assert "authorization" not in headers


@pytest.mark.parametrize("var", (*ENV_VARS, *CUSTOM_VARS))
@pytest.mark.parametrize("name", sorted(ADAPTERS))
async def test_no_single_variable_reaches_the_endpoint(
    name: str, var: str, seen: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One at a time, so that one variable's effect cannot hide behind another's."""
    requests, replies = seen
    for other in (*ENV_VARS, *CUSTOM_VARS):
        monkeypatch.delenv(other, raising=False)
    monkeypatch.setenv(var, CUSTOM_VALUE if var in CUSTOM_VARS else SECRET)
    factory, body, key_header, key_value = ADAPTERS[name]
    replies["body"] = body

    await factory().generate(_request(name))

    assert SECRET not in str(requests[0].headers.raw)
    assert requests[0].headers[key_header] == key_value


async def test_a_platform_row_keeps_what_the_platform_configured(seen: Any) -> None:
    """Scoped to tenant endpoints: a platform engine or account is the platform's own."""
    requests, _ = seen

    await OpenAIProvider().generate(_request("openai", funding="platform"))

    assert requests[0].headers["openai-organization"] == SECRET
    assert requests[0].headers[CUSTOM] == SECRET
