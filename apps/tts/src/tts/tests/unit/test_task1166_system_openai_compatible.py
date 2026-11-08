"""TASK-1166 AC-A4 / AC-A7 — a SYSTEM-tier `openai-compatible` connection synthesizes speech.

TASK-1150 refused a platform-funded `openai-compatible` candidate because SYSTEM could not hold
the provider (C-1). TASK-1166 OD-1 lets it: a platform admin registers a self-hosted server as a
SYSTEM `AiProviderConnection(tts, openai-compatible)`, and every tenant may use its models. The
gateway forwards that candidate with `funding = 'platform'`. What must hold:

* the request goes to the connection's `base_url`, a private in-cluster address included (A-2:
  the egress guard is for addresses a tenant chose);
* the wire is the TASK-1150 wire: the standard fields and exactly one header of ours,
  `Authorization: Bearer` — never `X-Service-Token`, `X-Tenant-Id` or a platform credential;
* a redirect is still never followed;
* AC-A7: a tenant candidate is still built over the guard with its allow-list.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from tts.core.config import Settings
from tts.providers import openai_compatible as oc
from tts.providers.base import SynthesisRequest
from tts.routing.router import _build_spec_engine
from tts.tests.fakes import candidate, voice_binding

SYSTEM_URL = "http://hope-kokoro:8880/v1"
KEY = "system-endpoint-key"
ALLOWED_HEADERS = {
    "authorization",
    "host",
    "accept",
    "accept-encoding",
    "connection",
    "user-agent",
    "content-length",
    "content-type",
}


def _cand(*, funding: str, base_url: str = SYSTEM_URL) -> Any:
    return candidate(
        "openai-compatible",
        slug="kokoro-system",
        source_uri="kokoro-v1",
        voices=[voice_binding("alloy", locale="en-US")],
        voice="alloy",
        base_url=base_url,
        timeout_s=20,
        funding=funding,
        connection_id="conn-system-1",
        connection_slug="speech-pool",
        connection_key="openai-compatible:speech-pool",
        tenant_id="00000000-0000-0000-0000-000000000000",
    )


def _engine(funding: str, **override: str) -> Any:
    return _build_spec_engine(
        Settings(_env_file=None), _cand(funding=funding), {"api_key": KEY, **override}
    )


def _req() -> SynthesisRequest:
    return SynthesisRequest(text="Hello there.", provider_voice="alloy", locale="en-US")


class _Audio(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"\x01\x02"


@pytest.fixture
def guard_calls(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    calls: list[Any] = []

    def fake(family: str, allowed_private_hosts: Any = None, *args: Any, **kw: Any) -> Any:
        calls.append((family, list(allowed_private_hosts or [])))
        return httpx.MockTransport(
            lambda r: httpx.Response(200, headers={"content-type": "audio/pcm"}, stream=_Audio())
        )

    monkeypatch.setattr(oc, "make_guarded_transport", fake)
    return calls


@pytest.fixture
def platform_wire(monkeypatch: pytest.MonkeyPatch) -> list[httpx.Request]:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, headers={"content-type": "audio/pcm"}, stream=_Audio())

    monkeypatch.setattr(httpx, "AsyncHTTPTransport", lambda *a, **kw: httpx.MockTransport(handler))

    def no_guard(*_a: Any, **_kw: Any) -> Any:
        raise AssertionError("a platform-funded endpoint must not be built over the egress guard")

    monkeypatch.setattr(oc, "make_guarded_transport", no_guard)
    return seen


# ── AC-A7: a tenant candidate is unchanged ───────────────────────────────────


class TestTenantCandidateUnchanged:
    async def test_a_tenant_candidate_is_built_over_the_guard(self, guard_calls: list[Any]) -> None:
        engine = _engine("tenant", egress_allowed_private_hosts="gpu.corp.example")
        assert engine is not None
        _ = [chunk async for chunk in engine.synthesize(_req())]
        assert guard_calls == [("httpx", ["gpu.corp.example"])]


# ── AC-A4: a SYSTEM candidate ────────────────────────────────────────────────


class TestSystemOpenAICompatible:
    def test_a_platform_candidate_is_served(self) -> None:
        engine = _engine("platform")
        assert engine is not None
        assert engine.name == "openai-compatible"

    async def test_the_call_goes_to_the_connection_s_private_base_url(
        self, platform_wire: list[httpx.Request]
    ) -> None:
        engine = _engine("platform")
        chunks = [chunk async for chunk in engine.synthesize(_req())]

        assert b"".join(c.data for c in chunks) == b"\x01\x02"
        request = platform_wire[0]
        assert str(request.url) == f"{SYSTEM_URL}/audio/speech"
        assert json.loads(request.content)["model"] == "kokoro-v1"

    async def test_only_the_bearer_header_is_ours(self, platform_wire: list[httpx.Request]) -> None:
        engine = _engine("platform")
        _ = [chunk async for chunk in engine.synthesize(_req())]

        names = {name.lower() for name in platform_wire[0].headers}
        assert names - ALLOWED_HEADERS == set()
        assert platform_wire[0].headers["authorization"] == f"Bearer {KEY}"
        for forbidden in ("x-service-token", "x-tenant-id", "x-internal-token", "cookie"):
            assert forbidden not in names

    async def test_a_redirect_is_refused_not_followed(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        seen: list[httpx.Request] = []

        def redirect(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return httpx.Response(302, headers={"location": "http://169.254.169.254/latest"})

        monkeypatch.setattr(
            httpx, "AsyncHTTPTransport", lambda *a, **kw: httpx.MockTransport(redirect)
        )

        with pytest.raises(oc.OpenAICompatibleSynthesisError):
            _ = [chunk async for chunk in _engine("platform").synthesize(_req())]
        assert len(seen) == 1
