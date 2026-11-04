"""TASK-1150 AC-13, AC-16, AC-17 — the `openai-compatible` adapter, on the wire.

The real SDK runs through the real adapter over a `MockTransport`, so what is asserted is what a
tenant's endpoint actually receives. Nothing here resolves a name or opens a socket.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import httpx2
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from text.core.locality import (
    CLOUD,
    KNOWN_CLOUD_PROVIDERS,
    LOCAL,
    LOCAL_BY_DEFAULT_PROVIDERS,
    resolve_locality,
)
from text.main import _register_provider_factories
from text.models.requests import GenerateRequest, ProviderOverride, serialize_provider_overrides
from text.models.usage import build_usage_detail, endpoint_kind_for
from text.providers import pool
from text.providers.base import CredentialPosture, ProviderRegistry
from text.providers.openai_compat import OpenAICompatProvider
from text.providers.openai_compatible import OpenAICompatibleProvider
from text.providers.pool import TransportFamily

NAME = "openai-compatible"
HOST = "llm.tenant.example.com"
BASE_URL = f"https://{HOST}/v1"
TENANT_KEY = "tenant-key-1"
PLATFORM_SECRET = "platform-secret-must-never-leave"

_BODY = {
    "id": "c",
    "object": "chat.completion",
    "created": 0,
    "model": "m",
    "choices": [
        {"index": 0, "message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}
    ],
    "usage": {"prompt_tokens": 7, "completion_tokens": 3, "total_tokens": 10},
}


def _sse(*events: dict[str, Any]) -> bytes:
    return b"".join(f"data: {json.dumps(e)}\n\n".encode() for e in events) + b"data: [DONE]\n\n"


_CHUNK = {
    "id": "c",
    "object": "chat.completion.chunk",
    "created": 0,
    "model": "m",
    "choices": [{"index": 0, "delta": {"content": "ok"}, "finish_reason": "stop"}],
}
_USAGE_CHUNK = {
    "id": "c",
    "object": "chat.completion.chunk",
    "created": 0,
    "model": "m",
    "choices": [],
    "usage": {"prompt_tokens": 7, "completion_tokens": 3, "total_tokens": 10},
}


def _request(*, key: str | None = TENANT_KEY, **fields: Any) -> GenerateRequest:
    override: dict[str, object] = {"base_url": BASE_URL, "funding": "tenant"}
    if key is not None:
        override["api_key"] = key
    override.update(fields)
    return GenerateRequest(
        prompt="hi", provider=NAME, model="m", provider_overrides={NAME: override}
    )


class _Wire:
    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.seen: list[httpx2.Request] = []
        self.reply: Any = lambda _r: httpx2.Response(200, json=_BODY)
        self.dns: dict[str, list[str]] = {HOST: ["203.0.113.30"]}
        monkeypatch.setattr(pool, "_egress_resolver", lambda name: list(self.dns.get(name, [])))
        monkeypatch.setattr(
            pool,
            "_build_transport",
            lambda _provider, _policy, family: pool._draining_transport(
                httpx2.MockTransport if family is TransportFamily.HTTPX2 else httpx.MockTransport,
                httpx2 if family is TransportFamily.HTTPX2 else httpx,
            )(self._handle),
        )

    def _handle(self, request: httpx2.Request) -> httpx2.Response:
        self.seen.append(request)
        return self.reply(request)

    def streams(self, body: bytes) -> None:
        self.reply = lambda _r: httpx2.Response(
            200, content=body, headers={"content-type": "text/event-stream"}
        )


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> _Wire:
    pool.reset_pooled_clients()
    yield _Wire(monkeypatch)
    pool.reset_pooled_clients()


class TestRegistration:
    def _registry(self) -> ProviderRegistry:
        registry = ProviderRegistry()
        _register_provider_factories(registry, MagicMock())
        return registry

    def test_the_key_is_registered_with_its_own_identity(self) -> None:
        provider = self._registry().get(NAME)
        assert isinstance(provider, OpenAICompatibleProvider)
        assert isinstance(provider, OpenAICompatProvider)
        assert provider._provider_name == NAME
        assert provider.credential_posture is CredentialPosture.SELF_HOST

    async def test_it_reports_its_own_display_name(self) -> None:
        info = await OpenAICompatibleProvider().get_info()
        assert info.name == NAME
        assert info.display_name != "OpenAI Compatible"

    def test_the_older_portability_key_is_untouched(self) -> None:
        registry = self._registry()
        generic = registry.get("openai_compat")
        assert type(generic) is OpenAICompatProvider
        assert generic._provider_name == "openai_compat"
        assert registry.get(NAME) is not generic

    def test_it_meters_on_the_openai_wire(self) -> None:
        assert endpoint_kind_for(NAME) == "openai.chat"


class TestGenerate:
    async def test_non_streaming_returns_content_and_usage(self, wire: _Wire) -> None:
        content, _reasoning, stats = await OpenAICompatibleProvider().generate(_request())

        assert content == "ok"
        assert stats.provider == NAME
        assert (stats.prompt_tokens, stats.predicted_tokens) == (7, 3)
        # The guard dials the validated address and keeps the hostname for TLS and routing.
        assert wire.seen[0].url.path == "/v1/chat/completions"
        assert wire.seen[0].headers["host"] == HOST

    async def test_streaming_asks_for_usage_and_reports_it(self, wire: _Wire) -> None:
        wire.streams(_sse(_CHUNK, _USAGE_CHUNK))

        chunks = [c async for c in OpenAICompatibleProvider().generate_stream(_request())]

        sent = json.loads(wire.seen[0].content)
        assert sent["stream"] is True
        assert sent["stream_options"] == {"include_usage": True}
        assert [c.content for c in chunks if c.type == "chunk"] == ["ok"]
        usage = next(c for c in chunks if c.type == "usage")
        assert usage.data["prompt_tokens"] == 7
        assert usage.data["predicted_tokens"] == 3
        assert chunks[-1].type == "done"

    async def test_an_engine_with_no_usage_still_answers_non_streaming(self, wire: _Wire) -> None:
        body = {k: v for k, v in _BODY.items() if k != "usage"}
        wire.reply = lambda _r: httpx2.Response(200, json=body)

        content, _reasoning, stats = await OpenAICompatibleProvider().generate(_request())

        assert content == "ok"
        assert stats.predicted_tokens == 0

    async def test_an_engine_with_no_usage_still_answers_streaming(self, wire: _Wire) -> None:
        wire.streams(_sse(_CHUNK))

        chunks = [c async for c in OpenAICompatibleProvider().generate_stream(_request())]

        assert [c.content for c in chunks if c.type == "chunk"] == ["ok"]
        assert chunks[-1].type == "done"

    def test_the_usage_block_is_meterable(self) -> None:
        detail = build_usage_detail(
            task_id="t",
            request_id="r",
            provider=NAME,
            model="m",
            prompt_tokens=7,
            completion_tokens=3,
            total_tokens=10,
            byok=True,
            connection_id="conn-1",
        )
        assert detail.endpoint_kind == "openai.chat"
        assert detail.connection_id == "conn-1"


class TestWhatTheEndpointReceives:
    """AC-16, asserted on the actual request headers."""

    @pytest.fixture(autouse=True)
    def _platform_env(self, monkeypatch: pytest.MonkeyPatch) -> None:
        for var in (
            "INTERNAL_ACCESS_TOKEN",
            "TEXT_SERVICE_TOKEN",
            "OPENAI_API_KEY",
            "OPENAI_ORG_ID",
            "OPENAI_PROJECT_ID",
        ):
            monkeypatch.setenv(var, PLATFORM_SECRET)

    def _assert_clean(self, request: httpx2.Request) -> None:
        names = {name.lower() for name in request.headers}
        assert "x-service-token" not in names
        assert "x-tenant-id" not in names
        assert not {n for n in names if n.startswith("x-hope")}
        assert "openai-organization" not in names
        assert "openai-project" not in names
        assert PLATFORM_SECRET not in str(request.headers.raw)
        assert PLATFORM_SECRET not in request.content.decode()

    async def test_non_streaming_sends_only_the_tenant_authorization(self, wire: _Wire) -> None:
        await OpenAICompatibleProvider().generate(_request())

        assert wire.seen[0].headers["authorization"] == f"Bearer {TENANT_KEY}"
        self._assert_clean(wire.seen[0])

    async def test_streaming_sends_only_the_tenant_authorization(self, wire: _Wire) -> None:
        wire.streams(_sse(_CHUNK, _USAGE_CHUNK))

        _ = [c async for c in OpenAICompatibleProvider().generate_stream(_request())]

        assert wire.seen[0].headers["authorization"] == f"Bearer {TENANT_KEY}"
        self._assert_clean(wire.seen[0])

    async def test_a_keyless_endpoint_gets_the_stand_in_never_a_platform_key(
        self, wire: _Wire
    ) -> None:
        await OpenAICompatibleProvider().generate(_request(key=None))

        assert wire.seen[0].headers["authorization"] == "Bearer not-needed"
        self._assert_clean(wire.seen[0])


class TestLocality:
    def test_the_id_is_on_neither_default_list(self) -> None:
        assert NAME not in LOCAL_BY_DEFAULT_PROVIDERS
        assert NAME not in KNOWN_CLOUD_PROVIDERS

    def test_stamped_local_is_local(self) -> None:
        assert resolve_locality(NAME, {NAME: LOCAL}) == LOCAL

    def test_unstamped_is_cloud(self) -> None:
        assert resolve_locality(NAME, None) == CLOUD
        assert resolve_locality(NAME, {"lm-studio": LOCAL}) == CLOUD


class _Guardrail:
    """Reports two identifiers, so detection has something to count."""

    async def screen_inbound(self, *, regions: list[dict[str, Any]], **_: Any) -> dict[str, Any]:
        spans = [
            {
                "label": "person",
                "start": region["text"].find("Dr Smith"),
                "end": region["text"].find("Dr Smith") + len("Dr Smith"),
                "text": "Dr Smith",
                "score": 0.9,
                "region": region["key"],
            }
            for region in regions
            if "Dr Smith" in region["text"]
        ]
        return {"allowed": True, "pii_spans": spans}

    async def validate(self, **_: Any) -> dict[str, Any]:
        return {"allowed": True, "is_medical": True, "confidence": 1.0, "reason": "ok"}

    async def screen_output(self, response: str, **_: Any) -> dict[str, Any]:
        return {"allowed": True, "reason": "output_screened", "raw": {"decision": "allow"}}


_PROMPT = "Summarise the visit of John Doe, seen by Dr Smith."


class _Spy:
    generate_stream = None

    def __init__(self) -> None:
        self.requests: list[GenerateRequest] = []

    async def generate(self, request: GenerateRequest):
        self.requests.append(request)
        return "ok", "", {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}


@pytest_asyncio.fixture
async def route() -> Any:
    from text.main import create_app

    spy = _Spy()
    app = create_app()
    registry = MagicMock()
    registry.get.return_value = spy
    registry.list_providers.return_value = [NAME, "azure"]
    app.state.provider_registry = registry
    task = MagicMock()
    task.task_id = "task-1"
    app.state.task_manager = AsyncMock()
    app.state.task_manager.create_task = AsyncMock(return_value=task)
    app.state.guardrail_client = _Guardrail()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client, spy


def _body(provider: str = NAME, **extra: Any) -> dict[str, Any]:
    return {
        "provider": provider,
        "model": "m",
        "prompt": _PROMPT,
        "known_phi": [{"label": "patient_name", "value": "John Doe"}],
        **extra,
    }


class TestOnTheGeneratePath:
    """AC-17: the gateway's stamp decides, and detection runs either way."""

    async def test_stamped_local_is_not_pseudonymized_and_detection_is_counted(self, route) -> None:
        client, spy = route

        resp = await client.post("/api/v1/generate", json=_body(provider_locality={NAME: "local"}))

        assert resp.status_code == 200, resp.text
        assert spy.requests[0].prompt == _PROMPT
        egress = resp.json()["egress"]
        assert egress["locality"] == "local"
        assert egress["detected"]["patient_name"] >= 1
        assert egress["detected"]["person"] >= 1

    async def test_unstamped_is_pseudonymized(self, route) -> None:
        client, spy = route

        resp = await client.post("/api/v1/generate", json=_body())

        assert resp.status_code == 200, resp.text
        sent = spy.requests[0].prompt
        assert "John Doe" not in sent and "Dr Smith" not in sent
        assert resp.json()["egress"]["locality"] == "cloud"

    async def test_a_cloud_candidate_is_pseudonymized_beside_a_local_stamp(self, route) -> None:
        """One chain, several stamps: each provider answers for itself."""
        client, spy = route

        resp = await client.post(
            "/api/v1/generate",
            json=_body("azure", provider_locality={NAME: "local", "azure": "cloud"}),
        )

        assert resp.status_code == 200, resp.text
        assert "John Doe" not in spy.requests[0].prompt


class TestApprovedPrivateHosts:
    """Item 2: `egress_allowed_private_hosts` reaches the guard, and is part of the client's id."""

    PRIVATE = "gpu.corp.example.org"

    def _at(self, hosts: str | None) -> GenerateRequest:
        return _request(base_url=f"https://{self.PRIVATE}/v1", egress_allowed_private_hosts=hosts)

    def test_the_field_is_declared_and_optional(self) -> None:
        assert ProviderOverride().egress_allowed_private_hosts is None
        parsed = ProviderOverride(egress_allowed_private_hosts=self.PRIVATE)
        assert parsed.egress_allowed_private_hosts == self.PRIVATE

    @pytest.mark.parametrize(
        ("raw", "hosts"),
        [
            (None, []),
            ("", []),
            (" , ", []),
            ("a.example.org", ["a.example.org"]),
            ("a.example.org,b.example.org", ["a.example.org", "b.example.org"]),
            ("a.example.org, b.example.org", ["a.example.org", "b.example.org"]),
            (
                "a.example.org b.example.org\tc.example.org",
                ["a.example.org", "b.example.org", "c.example.org"],
            ),
            (",a.example.org,,", ["a.example.org"]),
        ],
    )
    def test_it_is_one_string_split_on_commas_and_whitespace(
        self, raw: str | None, hosts: list[str]
    ) -> None:
        assert ProviderOverride(egress_allowed_private_hosts=raw).allowed_private_hosts == hosts

    def test_a_list_is_refused_because_the_wire_form_is_a_string(self) -> None:
        with pytest.raises(ValueError):
            ProviderOverride(egress_allowed_private_hosts=[self.PRIVATE])

    def test_it_survives_the_peer_wire(self) -> None:
        override = ProviderOverride(egress_allowed_private_hosts=self.PRIVATE)
        wire = serialize_provider_overrides({NAME: override})
        assert wire[NAME]["egress_allowed_private_hosts"] == self.PRIVATE

    def test_unset_stays_off_the_peer_wire(self) -> None:
        wire = serialize_provider_overrides({NAME: ProviderOverride(base_url=BASE_URL)})
        assert "egress_allowed_private_hosts" not in wire[NAME]

    async def test_an_approved_host_is_dialled(self, wire: _Wire) -> None:
        wire.dns[self.PRIVATE] = ["10.0.0.5"]

        content, _, _ = await OpenAICompatibleProvider().generate(self._at(self.PRIVATE))

        assert content == "ok"
        assert wire.seen

    async def test_an_unapproved_private_host_is_refused(self, wire: _Wire) -> None:
        from text.core.exceptions import ProviderUnavailableError

        wire.dns[self.PRIVATE] = ["10.0.0.5"]

        with pytest.raises(ProviderUnavailableError):
            await OpenAICompatibleProvider().generate(self._at(None))

        assert not wire.seen

    def test_the_sdk_client_cache_key_includes_the_list(self) -> None:
        provider = OpenAICompatibleProvider()
        bare = provider._client_for(self._at(None))
        approved = provider._client_for(self._at(self.PRIVATE))
        assert bare is not approved
        assert approved is provider._client_for(self._at(self.PRIVATE))
        assert approved._client is not bare._client

    def test_the_order_of_the_list_does_not_split_the_cache(self) -> None:
        provider = OpenAICompatibleProvider()
        one = provider._client_for(self._at(f"{self.PRIVATE},b.example.org"))
        assert one is provider._client_for(self._at(f"b.example.org, {self.PRIVATE}"))

    async def test_a_host_later_in_the_string_is_approved_too(self, wire: _Wire) -> None:
        wire.dns[self.PRIVATE] = ["10.0.0.5"]

        content, _, _ = await OpenAICompatibleProvider().generate(
            self._at(f"other.example.org, {self.PRIVATE}")
        )

        assert content == "ok"

    @pytest.mark.parametrize("name", ["openai", "anthropic", "azure"])
    def test_every_guarded_adapter_passes_it_on(self, name: str, monkeypatch) -> None:
        from text.providers.anthropic import AnthropicProvider
        from text.providers.azure_openai import AzureOpenAIProvider
        from text.providers.openai import OpenAIProvider

        factory = {
            "openai": OpenAIProvider,
            "anthropic": AnthropicProvider,
            "azure": AzureOpenAIProvider,
        }[name]
        fields: dict[str, object] = {
            "api_key": "k",
            "base_url": f"https://{self.PRIVATE}",
            "funding": "tenant",
            "api_version": "2024-06-01",
            "deployment_name": "d",
        }

        def request(hosts: str | None) -> GenerateRequest:
            return GenerateRequest(
                prompt="hi",
                provider=name,
                model="m",
                provider_overrides={
                    name: {**fields, "egress_allowed_private_hosts": hosts},
                },
            )

        provider = factory()
        bare = provider._client_for(request(None))
        approved = provider._client_for(request(self.PRIVATE))
        assert bare is not approved
        assert approved._client is not bare._client
