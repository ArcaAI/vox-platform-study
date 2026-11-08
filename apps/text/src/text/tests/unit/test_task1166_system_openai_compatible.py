"""TASK-1166 AC-A4 / AC-A7 — a SYSTEM-tier `openai-compatible` connection on the text path.

A platform admin may now register a self-hosted OpenAI-wire server as a SYSTEM
`AiProviderConnection(llm, openai-compatible)`. The gateway forwards it exactly like a tenant
row, except that `funding` is `platform`. What must hold:

* AC-A7 (characterisation, written before the change): the engine providers keep resolving as
  they did — locality, platform-default penalties, and an engine row keeping what the platform
  configured on its client.
* AC-A4: the call goes to the connection's `base_url` — a private cluster host included (A-2:
  the egress guard stays for tenant-chosen addresses only) — with locality `local` when the
  model row says `SELF_HOSTED`, and none of the platform's identity on the wire.
"""

from __future__ import annotations

from typing import Any

import httpx
import httpx2
import pytest

from text.core.defaults import PLATFORM_DEFAULT_PENALTY_PROVIDERS
from text.core.locality import CLOUD, LOCAL, LOCAL_BY_DEFAULT_PROVIDERS, resolve_locality
from text.models.requests import GenerateRequest
from text.providers import pool
from text.providers.openai_compat import OpenAICompatProvider
from text.providers.openai_compatible import OpenAICompatibleProvider
from text.providers.pool import TransportFamily

ENGINES = ("lm-studio", "lmstudio", "ollama", "vllm", "llama-cpp", "built-in")
SYSTEM_URL = "http://hope-llama-cpp:8080/v1"  # in-cluster Service name, private address
SYSTEM_KEY = "system-endpoint-key"
SECRET = "platform-secret-must-never-leave"
CUSTOM = "X-Platform-Custom"

_BODY = {
    "id": "c",
    "object": "chat.completion",
    "created": 0,
    "model": "m",
    "choices": [
        {"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}
    ],
    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
}


def _request(name: str, *, funding: str, base_url: str = SYSTEM_URL) -> GenerateRequest:
    return GenerateRequest(
        prompt="hi",
        provider=name,
        model="m",
        provider_overrides={
            name: {
                "api_key": SYSTEM_KEY,
                "base_url": base_url,
                "funding": funding,
                "connection_id": "conn-system-1",
                "connection_slug": "llama-gpu-2",
            }
        },
    )


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Platform identity in the env, a private resolver, and a recording mock transport."""
    for var in ("OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "OPENAI_API_KEY"):
        monkeypatch.setenv(var, SECRET)
    monkeypatch.setenv("OPENAI_CUSTOM_HEADERS", f"{CUSTOM}: {SECRET}")

    state: dict[str, Any] = {"requests": [], "resolved": []}

    def handle(request: Any) -> Any:
        state["requests"].append(request)
        lib = httpx2 if isinstance(request, httpx2.Request) else httpx
        return lib.Response(200, json=_BODY)

    def resolver(name: str) -> list[str]:
        state["resolved"].append(name)
        return ["10.43.0.12"]

    monkeypatch.setattr(pool, "_egress_resolver", resolver)
    monkeypatch.setattr(
        pool,
        "_build_transport",
        lambda _provider, _policy, family: pool._draining_transport(
            httpx2.MockTransport if family is TransportFamily.HTTPX2 else httpx.MockTransport,
            httpx2 if family is TransportFamily.HTTPX2 else httpx,
        )(handle),
    )
    pool.reset_pooled_clients()
    yield state
    pool.reset_pooled_clients()


# ── AC-A7: the engine rows are unchanged ─────────────────────────────────────


class TestEngineRowsUnchanged:
    @pytest.mark.parametrize("engine", ENGINES)
    def test_an_unstamped_engine_is_local(self, engine: str) -> None:
        assert resolve_locality(engine, None) == LOCAL

    @pytest.mark.parametrize("engine", ENGINES)
    def test_a_local_stamp_on_an_engine_is_local(self, engine: str) -> None:
        assert resolve_locality(engine, {engine: "local"}) == LOCAL

    @pytest.mark.parametrize("engine", ENGINES)
    def test_a_cloud_stamp_on_an_engine_is_cloud(self, engine: str) -> None:
        assert resolve_locality(engine, {engine: "cloud"}) == CLOUD

    def test_the_local_by_default_list_is_the_engines(self) -> None:
        assert LOCAL_BY_DEFAULT_PROVIDERS == frozenset(ENGINES)

    def test_the_platform_default_penalty_list_is_unchanged(self) -> None:
        assert PLATFORM_DEFAULT_PENALTY_PROVIDERS == frozenset(
            {"lm-studio", "openai_compat", "vllm", "llama-cpp"}
        )

    async def test_a_platform_engine_row_keeps_what_the_platform_configured(
        self, wire: dict[str, Any]
    ) -> None:
        """The portability adapter for platform-run engines: unguarded, identity kept."""
        await OpenAICompatProvider().generate(_request("openai_compat", funding="platform"))

        request = wire["requests"][0]
        assert str(request.url) == f"{SYSTEM_URL}/chat/completions"
        assert request.headers[CUSTOM] == SECRET
        assert wire["resolved"] == []  # no egress guard on a platform row


# ── AC-A4: a SYSTEM `openai-compatible` row ──────────────────────────────────


class TestSystemOpenAICompatible:
    def test_a_self_hosted_stamp_makes_it_local(self) -> None:
        """The gateway stamps `local` from the model row's `SELF_HOSTED`: raw PHI, no
        pseudonymization. Identical to a tenant row, by design (the tier is not on the wire)."""
        stamps = {"openai-compatible": "local"}
        assert resolve_locality("openai-compatible", stamps) == LOCAL

    def test_unstamped_it_stays_cloud(self) -> None:
        """TASK-1150's fail-safe holds for both tiers: no stamp, no `local`."""
        assert "openai-compatible" not in LOCAL_BY_DEFAULT_PROVIDERS
        assert resolve_locality("openai-compatible", None) == CLOUD

    def test_it_takes_no_platform_default_penalty(self) -> None:
        assert "openai-compatible" not in PLATFORM_DEFAULT_PENALTY_PROVIDERS

    async def test_the_call_goes_to_the_connection_s_base_url_on_a_private_host(
        self, wire: dict[str, Any]
    ) -> None:
        content, _, _ = await OpenAICompatibleProvider().generate(
            _request("openai-compatible", funding="platform")
        )

        assert content == "ok"
        request = wire["requests"][0]
        assert str(request.url) == f"{SYSTEM_URL}/chat/completions"
        # A platform-operated endpoint may be an in-cluster Service (A-2): no public-only guard.
        assert wire["resolved"] == []

    async def test_no_platform_identity_reaches_a_system_endpoint(
        self, wire: dict[str, Any]
    ) -> None:
        await OpenAICompatibleProvider().generate(_request("openai-compatible", funding="platform"))

        headers = wire["requests"][0].headers
        assert headers["authorization"] == f"Bearer {SYSTEM_KEY}"
        assert SECRET not in str(headers.raw)
        names = {name.lower() for name in headers}
        assert CUSTOM.lower() not in names
        for forbidden in (
            "openai-organization",
            "openai-project",
            "x-service-token",
            "x-tenant-id",
            "traceparent",
        ):
            assert forbidden not in names

    async def test_a_tenant_row_is_still_guarded(self, wire: dict[str, Any]) -> None:
        """Unchanged: a tenant-chosen private address is refused before anything is sent."""
        from text.core.exceptions import ProviderUnavailableError

        with pytest.raises(ProviderUnavailableError):
            await OpenAICompatibleProvider().generate(
                _request("openai-compatible", funding="tenant")
            )
        assert wire["requests"] == []
