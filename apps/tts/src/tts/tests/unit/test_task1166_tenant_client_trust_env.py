"""TASK-1166 follow-up (owner "Yes, send it", 2026-11-08) — a tenant endpoint's HTTP client never
trusts the host environment.

httpx's `trust_env=True` (the default) reads `.netrc` credentials and proxy variables from the
process environment. For a TENANT endpoint that is a leak: a platform credential in the pod's
`.netrc` would be sent to a host the tenant chose, replacing the one header we mean to send.
Platform rows keep the default.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx
import pytest

from tts.core.config import Settings
from tts.providers import openai_compatible as oc
from tts.providers import sarvam
from tts.providers.base import SynthesisRequest
from tts.routing.router import _build_spec_engine
from tts.tests.fakes import candidate, voice_binding

TENANT_HOST = "speech.tenant.example"
KEY = "tenant-endpoint-key"


class _Audio(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"\x01\x02"


@pytest.fixture
def netrc_for_tenant_host(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    netrc = tmp_path / "netrc"
    netrc.write_text(f"machine {TENANT_HOST} login platform-user password platform-secret\n")
    netrc.chmod(0o600)
    monkeypatch.setenv("NETRC", str(netrc))
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.platform.internal:3128")


async def test_openai_compatible_tenant_call_sends_only_our_bearer(
    netrc_for_tenant_host: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, headers={"content-type": "audio/pcm"}, stream=_Audio())

    monkeypatch.setattr(oc, "make_guarded_transport", lambda *a, **kw: httpx.MockTransport(handler))
    cand: Any = candidate(
        "openai-compatible",
        slug="tenant-speech",
        source_uri="kokoro-v1",
        voices=[voice_binding("alloy", locale="en-US")],
        voice="alloy",
        base_url=f"https://{TENANT_HOST}/v1",
        timeout_s=20,
        funding="tenant",
        connection_id="conn-tenant-1",
        connection_slug="tenant-speech",
        connection_key="openai-compatible:tenant-speech",
        tenant_id="11111111-1111-1111-1111-111111111111",
    )
    engine = _build_spec_engine(Settings(_env_file=None), cand, {"api_key": KEY})
    assert engine is not None

    req = SynthesisRequest(text="Hello there.", provider_voice="alloy", locale="en-US")
    _ = [chunk async for chunk in engine.synthesize(req)]

    assert seen[0].headers["authorization"] == f"Bearer {KEY}"


def test_sarvam_tenant_client_does_not_trust_the_environment() -> None:
    engine = sarvam.SarvamProvider(Settings(_env_file=None).sarvam, allowed_private_hosts=[])
    client = engine._new_client()
    assert client.trust_env is False


def test_sarvam_platform_client_keeps_the_default() -> None:
    engine = sarvam.SarvamProvider(Settings(_env_file=None).sarvam, allowed_private_hosts=None)
    client = engine._new_client()
    assert client.trust_env is True
