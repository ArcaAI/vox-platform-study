"""TASK-1166 AC-A4 / AC-A7 — a SYSTEM-tier `openai-compatible` connection transcribes.

A platform admin may now register a self-hosted OpenAI-wire server as a SYSTEM
`AiProviderConnection(stt, openai-compatible)`. The gateway forwards its entry exactly like a
tenant row's, with `funding = 'platform'`. Such an endpoint is platform-operated and may be an
in-cluster Service on a private address (A-2), so the public-only egress guard, which exists for
addresses a TENANT chose, does not apply to it. What still applies, unchanged, is AC-16: the
endpoint sees the Bearer key and transport headers only — never `X-Service-Token`,
`X-Tenant-Id`, a request id or a trace context.

AC-A7: a tenant row (or an entry with no funding stamp) keeps the guarded client.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import httpx
import numpy as np
import pytest
from hope_obs import bind_request_context, clear_request_context
from pydantic import SecretStr

from stt.core import tenant_egress
from stt.models.openai_compatible_loader import (
    OPENAI_COMPATIBLE_LIBRARY,
    OpenAICompatibleAsrConfig,
    OpenAICompatibleLoader,
)
from stt.pipeline.dto import (
    AiModelConfig,
    AiModelDownloadStatus,
    AiModelFormat,
    AiModelSource,
    ModelTaskType,
)
from stt.streaming import openai_compatible_asr as client_mod
from stt.streaming.openai_compatible_asr import openai_compatible_recognize_utterance

SR = 16_000
SAMPLES = np.zeros(SR, dtype=np.float32)
KEY = "system-endpoint-key"
SYSTEM_URL = "http://hope-vllm-asr:8867/v1"
CONNECTION_KEY = "openai-compatible:speech-pool"
EXPECTED_HEADERS = {
    "host",
    "authorization",
    "content-type",
    "content-length",
    "accept",
    "accept-encoding",
    "connection",
    "user-agent",
}


def _model() -> AiModelConfig:
    return AiModelConfig(
        id="agent-model:system-whisper",
        tenant_id="00000000-0000-0000-0000-000000000000",
        slug="system-whisper",
        name="system-whisper",
        description=None,
        task_type=ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
        source=AiModelSource.LOCAL,
        source_uri="openai/whisper-large-v3",
        source_revision=None,
        format=AiModelFormat.SAFETENSOR,
        library_name=OPENAI_COMPATIBLE_LIBRARY,
        memory_size_mb=None,
        compute_type=None,
        download_status=AiModelDownloadStatus.NOT_DOWNLOADED,
        local_path=None,
        downloaded_at=datetime.now(UTC),
        file_size_mb=None,
        checksum=None,
        tags=[],
        connection_key=CONNECTION_KEY,
    )


def _entry(**over: Any) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "base_url": SYSTEM_URL,
        "api_key": KEY,
        "connection_id": "conn-system-1",
        "funding": "platform",
    }
    entry.update(over)
    return {k: v for k, v in entry.items() if v is not None}


async def _load(entry: dict[str, Any]) -> OpenAICompatibleAsrConfig:
    loaded = await OpenAICompatibleLoader().load(_model(), {CONNECTION_KEY: entry})
    assert isinstance(loaded.model, OpenAICompatibleAsrConfig)
    return loaded.model


def _config(**over: Any) -> OpenAICompatibleAsrConfig:
    fields: dict[str, Any] = {
        "base_url": SYSTEM_URL,
        "model_name": "openai/whisper-large-v3",
        "api_key": SecretStr(KEY),
        "timeout_s": 5.0,
        "max_concurrent": None,
        "allowed_private_hosts": (),
        "connection_id": "conn-system-1",
    }
    fields.update(over)
    return OpenAICompatibleAsrConfig(**fields)


@pytest.fixture(autouse=True)
def _platform_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    """A real service token exists in the process: it must still not reach the endpoint."""
    from stt.core.config.settings import get_settings

    monkeypatch.setattr(get_settings(), "internal_access_token", SecretStr("platform-svc-token"))


@pytest.fixture(autouse=True)
def _fresh_client_cache() -> None:
    client_mod._CLIENTS.clear()


@pytest.fixture
def guard_calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple[Any, ...]]:
    """Record every guarded transport built; the inner transport is a MockTransport."""
    calls: list[tuple[Any, ...]] = []

    def make(family: str, allowed_private_hosts: Any = None, *args: Any, **kw: Any) -> Any:
        calls.append((family, allowed_private_hosts))
        return httpx.MockTransport(lambda request: httpx.Response(200, json={"text": "x"}))

    monkeypatch.setattr(tenant_egress, "make_guarded_transport", make)
    return calls


@pytest.fixture
def platform_wire(monkeypatch: pytest.MonkeyPatch) -> list[httpx.Request]:
    """The plain inner transport replaced by a recorder; any DNS lookup would be a failure."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"text": " the patient has a fever "})

    monkeypatch.setattr(httpx, "AsyncHTTPTransport", lambda *a, **kw: httpx.MockTransport(handler))

    def no_guard(*_a: Any, **_kw: Any) -> Any:
        raise AssertionError("a platform-funded endpoint must not be built over the egress guard")

    monkeypatch.setattr(tenant_egress, "make_guarded_transport", no_guard)
    return seen


# ── AC-A7: tenant rows unchanged ─────────────────────────────────────────────


class TestTenantRowsUnchanged:
    @pytest.mark.parametrize("funding", ["tenant", None, "mystery"])
    async def test_a_non_platform_entry_builds_the_guarded_client(
        self, funding: str | None, guard_calls: list[Any]
    ) -> None:
        """A tenant row, an unstamped entry and an unknown stamp all read as the tenant's."""
        client_mod._http_client(await _load(_entry(funding=funding)))
        assert guard_calls == [("httpx", ())]

    async def test_a_hand_built_config_is_guarded(self, guard_calls: list[Any]) -> None:
        client_mod._http_client(_config())
        assert len(guard_calls) == 1

    async def test_a_tenant_config_builds_the_guarded_client(self, guard_calls: list[Any]) -> None:
        client_mod._http_client(_config(allowed_private_hosts=("gpu.corp.example.org",)))
        assert guard_calls == [("httpx", ("gpu.corp.example.org",))]


# ── AC-A4: a SYSTEM row ──────────────────────────────────────────────────────


class TestSystemOpenAICompatible:
    async def test_a_platform_entry_loads_platform_funded(self) -> None:
        config = await _load(_entry())
        assert config.platform_funded is True
        assert config.base_url == SYSTEM_URL

    async def test_the_call_goes_to_the_connection_s_private_base_url(
        self, platform_wire: list[httpx.Request]
    ) -> None:
        result = await openai_compatible_recognize_utterance(
            _config(platform_funded=True), SAMPLES, SR, language="en", prompt=None
        )

        assert result["text"].strip() == "the patient has a fever"
        assert str(platform_wire[0].url) == f"{SYSTEM_URL}/audio/transcriptions"

    async def test_the_endpoint_receives_only_the_bearer_key(
        self, platform_wire: list[httpx.Request], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The complete header set, with instrumentation adding trace + platform headers."""
        original_send = httpx.AsyncClient.send

        async def instrumented_send(self: httpx.AsyncClient, request: httpx.Request, **kw: Any):
            request.headers["traceparent"] = (
                "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"
            )
            request.headers["baggage"] = "tenant=t-1"
            request.headers["X-Service-Token"] = "platform-svc-token"
            request.headers["X-Tenant-Id"] = "tenant-a"
            request.headers["X-Request-Id"] = "req-1"
            return await original_send(self, request, **kw)

        monkeypatch.setattr(httpx.AsyncClient, "send", instrumented_send)
        bind_request_context(requestId="req-1")
        try:
            await openai_compatible_recognize_utterance(
                _config(platform_funded=True), SAMPLES, SR, language="en", prompt=None
            )
        finally:
            clear_request_context()

        request = platform_wire[0]
        assert set(request.headers.keys()) == EXPECTED_HEADERS
        assert request.headers["authorization"] == f"Bearer {KEY}"
        assert b"platform-svc-token" not in request.content

    async def test_the_platform_client_ignores_proxies_and_redirects(
        self, platform_wire: list[httpx.Request], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("HTTPS_PROXY", "http://proxy.internal:3128")
        client = client_mod._http_client(_config(platform_funded=True))
        assert client.trust_env is False
        assert client.follow_redirects is False
        assert client._mounts == {}

    async def test_a_tenant_and_a_platform_row_on_one_url_are_two_clients(
        self, guard_calls: list[Any], monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(
            httpx, "AsyncHTTPTransport", lambda *a, **kw: httpx.MockTransport(lambda r: None)
        )
        tenant = client_mod._http_client(_config())
        platform = client_mod._http_client(_config(platform_funded=True))
        assert platform is not tenant
        assert client_mod._http_client(_config(platform_funded=True)) is platform
