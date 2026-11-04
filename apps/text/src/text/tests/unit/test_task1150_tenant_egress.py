"""TASK-1150 AC-2, AC-3, AC-4 — a tenant's `base_url` is judged where the socket is opened.

Everything here runs the REAL vendor SDK through the REAL adapter, because the point is what
those SDKs do with a transport: they wrap what it raises and they own the redirect option. Only
the bottom of the stack is replaced. The inner transport is a `MockTransport` that records what
it was asked, and the resolver is a stub, so no test performs real DNS or opens a socket.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import httpx2
import pytest
from anthropic import AsyncAnthropic
from hope_runtime_models.egress_transport import ResponseTooLarge
from openai import AsyncOpenAI

from text.api.endpoints.generate import _classify_provider_failure
from text.core.exceptions import ProviderUnavailableError
from text.models.requests import GenerateRequest
from text.providers import pool
from text.providers.anthropic import AnthropicProvider
from text.providers.azure_openai import AzureOpenAIProvider
from text.providers.clients import CLIENT_CACHE, client_key
from text.providers.lmstudio import LMStudioProvider
from text.providers.openai import OpenAIProvider
from text.providers.openai_compat import OpenAICompatProvider
from text.providers.pool import (
    TransportFamily,
    count_provider_bytes,
    egress_refusals,
    guarded_http_client,
    is_guarded_connection,
    pooled_http_client,
)
from text.providers.vllm import VllmProvider
from text.services.retry_handler import should_retry

HOST = "api.tenant.example.com"
PUBLIC = "203.0.113.30"
SECRET_QUERY = "token=SUPERSECRET"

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
_OPENAI_SSE = (
    b'data: {"id":"c","object":"chat.completion.chunk","created":0,"model":"m","choices":'
    b'[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
)

#: name -> (adapter factory, family, base_url, reply body)
ADAPTERS = {
    "openai": (OpenAIProvider, TransportFamily.HTTPX2, f"https://{HOST}/v1", _OPENAI_BODY),
    "anthropic": (AnthropicProvider, TransportFamily.HTTPX, f"https://{HOST}", _ANTHROPIC_BODY),
    "azure_openai": (AzureOpenAIProvider, TransportFamily.HTTPX2, f"https://{HOST}", _OPENAI_BODY),
    "openai_compat": (
        OpenAICompatProvider,
        TransportFamily.HTTPX2,
        f"https://{HOST}/v1",
        _OPENAI_BODY,
    ),
    "lm-studio": (LMStudioProvider, TransportFamily.HTTPX2, f"https://{HOST}/v1", _OPENAI_BODY),
    "vllm": (VllmProvider, TransportFamily.HTTPX2, f"https://{HOST}/v1", _OPENAI_BODY),
}


def _request(
    name: str, *, base_url: str | None = None, funding: str | None = "tenant"
) -> GenerateRequest:
    override: dict[str, object] = {"api_key": "k"}
    if base_url is not None:
        override["base_url"] = base_url
    if funding is not None:
        override["funding"] = funding
    return GenerateRequest(
        prompt="hi", provider=name, model="m", provider_overrides={name: override}
    )


class _Wire:
    """Stands in for the network under the guard, and for DNS above it."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.dns: dict[str, list[str]] = {HOST: [PUBLIC]}
        self.seen: list[Any] = []
        self.reply: Any = None
        monkeypatch.setattr(pool, "_egress_resolver", lambda name: list(self.dns.get(name, [])))
        monkeypatch.setattr(
            pool,
            "_build_transport",
            lambda _provider, _policy, family: pool._draining_transport(
                httpx2.MockTransport if family is TransportFamily.HTTPX2 else httpx.MockTransport,
                httpx2 if family is TransportFamily.HTTPX2 else httpx,
            )(self._handler(family)),
        )

    def _handler(self, family: TransportFamily):
        lib = httpx2 if family is TransportFamily.HTTPX2 else httpx

        def handle(request: Any) -> Any:
            self.seen.append(request)
            return self.reply(lib, request)

        return handle

    def answers_json(self, body: dict[str, Any]) -> None:
        self.reply = lambda lib, _request: lib.Response(200, json=body)

    def redirects(self, status: int = 302) -> None:
        self.reply = lambda lib, _request: lib.Response(
            status, headers={"Location": "http://169.254.169.254/latest/meta-data/"}
        )


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> _Wire:
    # The SDKs' own retries are switched off by a later lane; their sleep must not slow this suite.
    async def no_sleep(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr("anyio.sleep", no_sleep)
    return _Wire(monkeypatch)


def _adapter(name: str):
    factory, _family, base_url, body = ADAPTERS[name]
    return factory(), base_url, body


# ── Which client a connection gets ───────────────────────────────────────────


class TestWhichConnectionIsGuarded:
    def test_a_tenant_row_with_a_base_url_is(self) -> None:
        assert is_guarded_connection(
            _request("openai", base_url=f"https://{HOST}/v1").provider_overrides["openai"]
        )

    def test_an_unstamped_row_counts_as_tenant(self) -> None:
        """Absent funding means tenant on the wire model, so the guard errs towards applying."""
        request = _request("openai", base_url=f"https://{HOST}/v1", funding=None)
        assert is_guarded_connection(request.provider_overrides["openai"])

    def test_a_platform_row_is_not(self) -> None:
        request = _request("openai", base_url="http://in-cluster:8000/v1", funding="platform")
        assert not is_guarded_connection(request.provider_overrides["openai"])

    @pytest.mark.parametrize("base_url", [None, "", "   "])
    def test_a_vendor_default_url_is_not(self, base_url: str | None) -> None:
        request = _request("openai", base_url=base_url)
        assert not is_guarded_connection(request.provider_overrides["openai"])


@pytest.mark.parametrize("name", sorted(ADAPTERS))
class TestEveryAdapterTakesTheRightClient:
    def _http_client(self, provider: Any, request: GenerateRequest) -> Any:
        return provider._client_for(request)._client

    def test_a_tenant_endpoint_gets_the_guarded_client(self, name: str) -> None:
        provider, base_url, _ = _adapter(name)
        family = ADAPTERS[name][1]
        client = self._http_client(provider, _request(name, base_url=base_url))
        assert client is guarded_http_client(
            pool_name(name), timeout_s=timeout_of(provider), family=family
        )

    def test_a_platform_row_keeps_the_shared_client(self, name: str) -> None:
        provider, base_url, _ = _adapter(name)
        family = ADAPTERS[name][1]
        client = self._http_client(provider, _request(name, base_url=base_url, funding="platform"))
        assert client is pooled_http_client(
            pool_name(name), timeout_s=timeout_of(provider), family=family
        )

    def test_one_endpoint_and_key_on_two_tiers_are_two_clients(self, name: str) -> None:
        """Otherwise a tenant row could be served the unguarded client of an identical SYSTEM row."""
        provider, base_url, _ = _adapter(name)
        tenant = provider._client_for(_request(name, base_url=base_url))
        platform = provider._client_for(_request(name, base_url=base_url, funding="platform"))
        assert tenant is not platform


def pool_name(name: str) -> str:
    """The pool an adapter draws from, which for Azure is not its registry key."""
    from text.providers.azure_openai import _POOL_NAME

    return _POOL_NAME if name == "azure_openai" else name


def timeout_of(provider: Any) -> int:
    from text.core.runtime_defaults import PROVIDER_TIMEOUT_FLOOR_S

    return getattr(provider, "_timeout_s", PROVIDER_TIMEOUT_FLOOR_S)


@pytest.mark.parametrize("name", ["openai", "anthropic"])
def test_a_tenant_row_with_no_base_url_stays_on_the_shared_client(name: str) -> None:
    provider, _, _ = _adapter(name)
    family = ADAPTERS[name][1]
    client = provider._client_for(_request(name))._client
    assert client is pooled_http_client(name, timeout_s=provider._timeout_s, family=family)


class TestTheGuardedClientCache:
    def test_it_is_separate_from_the_shared_client_and_reused(self) -> None:
        one = guarded_http_client("openai", timeout_s=30, family=TransportFamily.HTTPX2)
        assert one is guarded_http_client("openai", timeout_s=30, family=TransportFamily.HTTPX2)
        assert one is not pooled_http_client("openai", timeout_s=30, family=TransportFamily.HTTPX2)

    def test_each_family_gets_its_own_library(self) -> None:
        assert isinstance(
            guarded_http_client("p", timeout_s=30, family=TransportFamily.HTTPX), httpx.AsyncClient
        )
        assert isinstance(
            guarded_http_client("p", timeout_s=30, family=TransportFamily.HTTPX2),
            httpx2.AsyncClient,
        )

    def test_approved_private_hosts_never_share_a_client_with_none(self) -> None:
        a = guarded_http_client("p", timeout_s=30)
        b = guarded_http_client("p", timeout_s=30, allowed_private_hosts=["gpu.corp.example.org"])
        assert a is not b
        assert b is guarded_http_client(
            "p", timeout_s=30, allowed_private_hosts=["gpu.corp.example.org"]
        )

    def test_a_timeout_change_rebuilds_it(self) -> None:
        assert guarded_http_client("p", timeout_s=30) is not guarded_http_client("p", timeout_s=60)

    def test_a_reset_drops_it(self) -> None:
        before = guarded_http_client("p", timeout_s=30)
        pool.reset_pooled_clients()
        assert guarded_http_client("p", timeout_s=30) is not before

    def test_a_policy_change_rebuilds_it_and_evicts_the_sdk_client(self, monkeypatch) -> None:
        from types import SimpleNamespace

        from text.providers.pool import apply_pool_policy

        before = guarded_http_client("openai", timeout_s=30)
        CLIENT_CACHE.get_or_create(client_key("openai", "u", "k"), object)
        apply_pool_policy(
            SimpleNamespace(
                ok=True,
                runtime_profiles=[{"provider": "openai", "modelSlug": "", "poolMaxConnections": 7}],
            )
        )
        assert guarded_http_client("openai", timeout_s=30) is not before
        assert len(CLIENT_CACHE) == 0


# ── The call: connects only to what was validated ────────────────────────────


@pytest.mark.parametrize("name", sorted(ADAPTERS))
class TestAGenerationThroughTheRealSdk:
    async def test_it_dials_the_validated_address_keeping_the_hostname(
        self, name: str, wire: _Wire
    ) -> None:
        provider, base_url, body = _adapter(name)
        wire.answers_json(body)

        content, _reasoning, _stats = await provider.generate(_request(name, base_url=base_url))

        assert content == "ok"
        assert len(wire.seen) == 1
        sent = wire.seen[0]
        assert sent.url.host == PUBLIC
        assert sent.headers["host"] == HOST
        assert sent.extensions["sni_hostname"] == HOST

    async def test_dns_that_later_moves_is_refused_before_connecting(
        self, name: str, wire: _Wire
    ) -> None:
        """AC-2: saved while public, resolves to a blocked address at call time."""
        provider, base_url, body = _adapter(name)
        wire.answers_json(body)
        request = _request(name, base_url=base_url)
        await provider.generate(request)
        wire.seen.clear()

        wire.dns[HOST] = ["169.254.169.254"]
        with pytest.raises(ProviderUnavailableError) as caught:
            await provider.generate(request)

        assert wire.seen == []
        assert HOST in str(caught.value)

    async def test_a_private_host_gets_the_typed_error_and_is_never_dialled(
        self, name: str, wire: _Wire
    ) -> None:
        provider, base_url, _ = _adapter(name)
        wire.dns[HOST] = ["10.0.0.5"]

        with pytest.raises(ProviderUnavailableError) as caught:
            await provider.generate(_request(name, base_url=f"{base_url}?{SECRET_QUERY}"))

        assert wire.seen == []
        assert caught.value.provider
        assert HOST in caught.value.message
        assert "SUPERSECRET" not in caught.value.message
        assert base_url not in caught.value.message

    async def test_the_platform_tier_is_not_judged(
        self, name: str, wire: _Wire, monkeypatch
    ) -> None:
        """AC-4. The dns stub is empty, so a call that consulted the guard would be refused."""
        provider, base_url, body = _adapter(name)
        wire.dns.clear()
        wire.answers_json(body)
        family = ADAPTERS[name][1]
        lib = httpx2 if family is TransportFamily.HTTPX2 else httpx
        monkeypatch.setitem(
            pool._CLIENTS,
            (pool_name(name), family),
            (
                pool.pool_policy_for(pool_name(name)),
                int(timeout_of(provider)),
                lib.AsyncClient(
                    transport=lib.MockTransport(lambda _r: lib.Response(200, json=body))
                ),
            ),
        )

        content, _reasoning, _stats = await provider.generate(
            _request(name, base_url="http://in-cluster:8000/v1", funding="platform")
        )

        assert content == "ok"
        assert wire.seen == []


class TestStreaming:
    @pytest.mark.parametrize("name", ["openai", "openai_compat", "azure_openai"])
    async def test_a_private_host_is_refused_on_the_stream_path_too(
        self, name: str, wire: _Wire
    ) -> None:
        provider, base_url, _ = _adapter(name)
        wire.dns[HOST] = ["10.0.0.5"]
        with pytest.raises(ProviderUnavailableError):
            async for _ in provider.generate_stream(_request(name, base_url=base_url)):
                pass
        assert wire.seen == []

    async def test_anthropic_refuses_on_the_stream_path_too(self, wire: _Wire) -> None:
        provider, base_url, _ = _adapter("anthropic")
        wire.dns[HOST] = ["10.0.0.5"]
        with pytest.raises(ProviderUnavailableError):
            async for _ in provider.generate_stream(_request("anthropic", base_url=base_url)):
                pass
        assert wire.seen == []

    async def test_a_stream_still_reaches_the_validated_address(self, wire: _Wire) -> None:
        provider, base_url, _ = _adapter("openai")
        wire.reply = lambda lib, _request: lib.Response(
            200, headers={"content-type": "text/event-stream"}, content=_OPENAI_SSE
        )
        chunks = [c async for c in provider.generate_stream(_request("openai", base_url=base_url))]
        assert chunks
        assert wire.seen[0].url.host == PUBLIC


# ── Redirects, against the real SDKs (AC-3) ──────────────────────────────────


@pytest.mark.parametrize("name", sorted(ADAPTERS))
@pytest.mark.parametrize("status", [301, 302, 307, 308])
async def test_a_redirect_is_not_followed_by_any_adapter(
    name: str, status: int, wire: _Wire
) -> None:
    provider, base_url, _ = _adapter(name)
    wire.redirects(status)

    with pytest.raises(ProviderUnavailableError) as caught:
        await provider.generate(_request(name, base_url=base_url))

    # An SDK may re-send (its own retries go in a later lane), but only ever to the validated
    # address: the Location was never asked for.
    assert wire.seen
    assert {request.url.host for request in wire.seen} == {PUBLIC}
    assert "redirect" in caught.value.message
    assert "169.254.169.254" not in caught.value.message


async def test_the_openai_sdk_does_not_follow_even_when_told_to_per_request(wire: _Wire) -> None:
    """`options.follow_redirects` reaches `client.send`. The transport answers first."""
    wire.redirects()
    http_client = guarded_http_client("openai", timeout_s=30, family=TransportFamily.HTTPX2)
    client = AsyncOpenAI(
        api_key="k", base_url=f"https://{HOST}/v1", http_client=http_client, max_retries=0
    )

    with pytest.raises(Exception) as caught:  # noqa: PT011 — asserted through the mapper below
        await client.post(
            "/chat/completions",
            cast_to=object,
            body={},
            options={"follow_redirects": True},
        )

    with pytest.raises(ProviderUnavailableError), egress_refusals("openai"):
        raise caught.value
    assert [request.url.path for request in wire.seen] == ["/v1/chat/completions"]


async def test_the_anthropic_sdk_does_not_follow_even_when_told_to_per_request(wire: _Wire) -> None:
    wire.redirects()
    http_client = guarded_http_client("anthropic", timeout_s=30, family=TransportFamily.HTTPX)
    client = AsyncAnthropic(
        api_key="k", base_url=f"https://{HOST}", http_client=http_client, max_retries=0
    )

    with pytest.raises(Exception) as caught:  # noqa: PT011 — asserted through the mapper below
        await client.post(
            "/v1/messages", cast_to=object, body={}, options={"follow_redirects": True}
        )

    with pytest.raises(ProviderUnavailableError), egress_refusals("anthropic"):
        raise caught.value
    assert [request.url.path for request in wire.seen] == ["/v1/messages"]


def test_neither_sdk_turns_following_on_for_a_client_we_supply() -> None:
    """What was checked rather than assumed: the SDKs default `follow_redirects=True` only for
    a client they build themselves."""
    openai_http = guarded_http_client("openai", timeout_s=30, family=TransportFamily.HTTPX2)
    anthropic_http = guarded_http_client("anthropic", timeout_s=30, family=TransportFamily.HTTPX)
    assert AsyncOpenAI(api_key="k", http_client=openai_http)._client.follow_redirects is False
    assert AsyncAnthropic(api_key="k", http_client=anthropic_http)._client.follow_redirects is False


# ── The error mapping ────────────────────────────────────────────────────────


class TestTheErrorMapping:
    def test_the_typed_error_is_never_retried_by_generate(self) -> None:
        error = ProviderUnavailableError("refused", provider="openai")
        error_type = _classify_provider_failure(error)
        assert should_retry(error_type, ["provider_error", "timeout", error_type], 0, 3) is False

    def test_anything_else_passes_through_untouched(self) -> None:
        original = ValueError("not an egress refusal")
        with pytest.raises(ValueError) as caught, egress_refusals("openai"):
            raise original
        assert caught.value is original

    def test_the_url_stays_out_of_the_chain_the_mapper_shows(self) -> None:
        from hope_runtime_models.egress import EgressBlocked, EgressDecision

        blocked = EgressBlocked(
            EgressDecision(allowed=False, host=HOST, reason="r", detail=f"Host '{HOST}'.")
        )
        wrapped = RuntimeError(f"https://{HOST}/v1?{SECRET_QUERY}")
        wrapped.__cause__ = blocked

        with pytest.raises(ProviderUnavailableError) as caught, egress_refusals("openai"):
            raise wrapped

        assert caught.value.__suppress_context__ is True
        assert caught.value.__cause__ is None
        assert "SUPERSECRET" not in str(caught.value)

    async def test_a_refusal_is_logged_with_the_host_and_never_the_url(
        self, wire: _Wire, monkeypatch
    ) -> None:
        logged: list[tuple[str, dict[str, Any]]] = []

        class Logger:
            def warning(self, event: str, **fields: Any) -> None:
                logged.append((event, fields))

        monkeypatch.setattr(pool, "logger", Logger())
        wire.dns[HOST] = ["10.0.0.5"]
        provider, base_url, _ = _adapter("openai")

        with pytest.raises(ProviderUnavailableError):
            await provider.generate(_request("openai", base_url=f"{base_url}?{SECRET_QUERY}"))

        event, fields = logged[0]
        assert event == "text.egress.blocked"
        assert fields["host"] == HOST
        assert fields["reason"] == "blocked_address"
        assert fields["provider"] == "openai"
        assert "SUPERSECRET" not in json.dumps(logged)


# ── What the guard must not cost ─────────────────────────────────────────────


async def test_the_byte_counters_still_see_a_guarded_call(wire: _Wire) -> None:
    """TASK-959: metering lives in the pool's transport, and the guard wraps that transport."""
    provider, base_url, body = _adapter("openai")
    wire.answers_json(body)

    with count_provider_bytes("openai", funding="tenant") as counts:
        await provider.generate(_request("openai", base_url=base_url))

    assert counts.observed
    assert counts.request_bytes > 0
    assert counts.response_bytes == len(json.dumps(body, separators=(",", ":")).encode())


async def test_a_hostile_response_size_is_cut_off(wire: _Wire, monkeypatch) -> None:
    monkeypatch.setattr(pool, "GUARDED_MAX_RESPONSE_BYTES", 1024)
    wire.reply = lambda lib, _request: lib.Response(200, content=b"x" * 5000)
    client = guarded_http_client("openai", timeout_s=30, family=TransportFamily.HTTPX2)

    with pytest.raises(ResponseTooLarge):
        await client.get(f"https://{HOST}/v1/models")


class TestTheProbeMemo:
    """`_last_base_url` is what the admin probes dial with an unguarded client, so a tenant's
    URL written there would be reached by the next `/providers` or `/health`."""

    def test_a_tenant_endpoint_is_never_remembered(self) -> None:
        provider = OpenAICompatProvider()
        provider._client_for(_request("openai_compat", base_url=f"https://{HOST}/v1"))
        assert provider._last_base_url is None

    def test_a_platform_engine_still_is(self) -> None:
        provider = OpenAICompatProvider()
        provider._client_for(
            _request("openai_compat", base_url="http://engine:8000/v1", funding="platform")
        )
        assert provider._last_base_url == "http://engine:8000/v1"
