"""TASK-1150 L-STT — tenant rows of the EXISTING cloud loaders pass the egress guard too.

C-4: "Guard applies when ``funding == 'tenant'``, on every tenant row, including cloud
vendors." A tenant can point an `openai`, `sarvam` or `azure-foundry` connection at any
``baseUrl`` it likes, so those calls go through ``make_guarded_transport`` (HTTP) or an
``evaluate_egress`` check pinned into the dial (WebSocket). A platform-funded row (a SYSTEM
connection) keeps the plain client: platform engines are in-cluster (AC-4).

Nothing here does DNS or opens a socket: the resolver is stubbed, the inner transport is a
MockTransport, and ``websockets.connect`` is replaced by a recorder.
"""

from __future__ import annotations

import asyncio
import dataclasses
from typing import Any

import httpx
import numpy as np
import pytest
from hope_runtime_models import egress_transport
from pydantic import SecretStr

from stt.core import tenant_egress
from stt.core.exceptions import CloudASRTranscriptionError
from stt.models.cloud_asr import CloudRestConfig

SR = 16_000
SAMPLES = np.zeros(SR, dtype=np.float32)
PUBLIC = {"api.tenant.example.com": ["203.0.113.30"]}
PRIVATE = {"api.tenant.example.com": ["10.20.0.5"]}


def _extra(funding: str | None = "tenant", hosts: tuple[str, ...] = ()) -> dict[str, Any]:
    return tenant_egress.egress_extra(
        {"funding": funding, "egress_allowed_private_hosts": ",".join(hosts)}
        if funding is not None
        else {}
    )


def _rest_config(provider: str, extra: dict[str, Any]) -> CloudRestConfig:
    return CloudRestConfig(
        provider=provider,
        api_key=SecretStr("k"),
        base_url="https://api.tenant.example.com/v1",
        model_name="m",
        extra=extra,
    )


@pytest.fixture
def guarded_wire(monkeypatch: pytest.MonkeyPatch):
    def install(handler: Any, dns: dict[str, list[str]]) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        def recording(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return handler(request)

        real = egress_transport.make_guarded_transport

        def make(family: str, allowed_private_hosts: Any = None, resolver: Any = None, **kw: Any):
            kw["inner_factory"] = lambda: httpx.MockTransport(recording)
            return real(family, allowed_private_hosts, lambda host: dns.get(host, []), **kw)

        monkeypatch.setattr(tenant_egress, "make_guarded_transport", make)
        monkeypatch.setattr(tenant_egress, "default_resolver", lambda host: dns.get(host, []))
        return seen

    return install


# ---------------------------------------------------------------------------
# the policy helpers
# ---------------------------------------------------------------------------


def test_only_a_platform_funded_entry_skips_the_guard() -> None:
    """Matches `apps/text`: an entry with no `funding` stamp is the TENANT's (fail safe)."""
    assert tenant_egress.is_guarded(_extra("tenant")) is True
    assert tenant_egress.is_guarded(_extra("platform")) is False
    # A loader entry that carries no stamp (an old gateway) is guarded, not exempt.
    unstamped = tenant_egress.egress_extra({"api_key": "k", "base_url": "https://x.example.com"})
    assert unstamped["funding"] is None
    assert tenant_egress.is_guarded(unstamped) is True
    assert tenant_egress.is_guarded(tenant_egress.egress_extra({"funding": "bogus"})) is True
    # No entry at all (a hand-built config, never a loader's) carries nothing to guard on.
    assert tenant_egress.is_guarded(tenant_egress.egress_extra({})) is False
    assert tenant_egress.is_guarded({}) is False


def test_the_private_host_allow_list_is_normalised() -> None:
    extra = tenant_egress.egress_extra(
        {"funding": "tenant", "egress_allowed_private_hosts": " gpu.corp,,10.0.0.5 \n other.corp"}
    )
    assert tenant_egress.private_hosts(extra) == ("gpu.corp", "10.0.0.5", "other.corp")
    # A list is still accepted, malformed members dropped.
    assert tenant_egress.private_hosts({"egress_allowed_private_hosts": ["a", " ", 7]}) == ("a",)
    assert tenant_egress.private_hosts({"egress_allowed_private_hosts": 5}) == ()
    assert tenant_egress.private_hosts({}) == ()
    assert tenant_egress.egress_extra(None) == {}


def test_a_platform_row_keeps_the_plain_client_and_a_tenant_row_gets_the_guard() -> None:
    plain = tenant_egress.cloud_http_client(_extra("platform"), 5.0)
    guarded = tenant_egress.cloud_http_client(_extra("tenant"), 5.0)

    assert type(plain._transport).__name__ == "AsyncHTTPTransport"
    assert type(guarded._transport).__name__ != "AsyncHTTPTransport"
    assert guarded.trust_env is False
    assert guarded.follow_redirects is False


# ---------------------------------------------------------------------------
# loaders carry the stamp
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("provider", ["openai", "sarvam"])
def test_the_cloud_loaders_carry_funding_and_the_allow_list_onto_the_config(provider: str) -> None:
    from datetime import UTC, datetime

    from stt.models.cache import ModelCache
    from stt.pipeline.dto import (
        AiModelConfig,
        AiModelDownloadStatus,
        AiModelFormat,
        AiModelSource,
        ModelTaskType,
    )

    cache = ModelCache.__new__(ModelCache)
    ModelCache._install_loaders(cache)
    fmt = AiModelFormat.OPENAI if provider == "openai" else AiModelFormat.SARVAM
    config = AiModelConfig(
        id="m",
        tenant_id="t",
        slug="s",
        name="s",
        description=None,
        task_type=ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
        source=AiModelSource.LOCAL,
        source_uri="vendor-model",
        source_revision=None,
        format=fmt,
        memory_size_mb=None,
        compute_type=None,
        download_status=AiModelDownloadStatus.NOT_DOWNLOADED,
        local_path=None,
        downloaded_at=datetime.now(UTC),
        file_size_mb=None,
        checksum=None,
        tags=[],
    )
    entry = {
        "api_key": "k",
        "base_url": "https://api.tenant.example.com/v1",
        "funding": "tenant",
        "egress_allowed_private_hosts": "gpu.corp",
    }

    loaded = asyncio.run(cache._get_loader(fmt).load(config, provider_overrides={provider: entry}))

    assert tenant_egress.is_guarded(loaded.model.extra)
    assert tenant_egress.private_hosts(loaded.model.extra) == ("gpu.corp",)


def test_azure_foundry_carries_the_stamp_on_its_connection_dict() -> None:
    from datetime import UTC, datetime

    from stt.models.azure_foundry_loader import AzureFoundryLoader
    from stt.pipeline.dto import (
        AiModelConfig,
        AiModelDownloadStatus,
        AiModelFormat,
        AiModelSource,
        ModelTaskType,
    )

    config = AiModelConfig(
        id="m",
        tenant_id="t",
        slug="s",
        name="s",
        description=None,
        task_type=ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
        source=AiModelSource.LOCAL,
        source_uri="mai-transcribe-1.5",
        source_revision=None,
        format=AiModelFormat.AZURE_FOUNDRY,
        memory_size_mb=None,
        compute_type=None,
        download_status=AiModelDownloadStatus.DOWNLOADED,
        local_path=None,
        downloaded_at=datetime.now(UTC),
        file_size_mb=None,
        checksum=None,
        tags=[],
    )
    entry = {"api_key": "k", "base_url": "https://f.tenant.example.com", "funding": "tenant"}

    loaded = asyncio.run(
        AzureFoundryLoader().load(config, provider_overrides={"azure-foundry": entry})
    )

    assert loaded.model["funding"] == "tenant"
    assert loaded.model["egress_allowed_private_hosts"] == ()


# ---------------------------------------------------------------------------
# REST clients
# ---------------------------------------------------------------------------


async def test_openai_rest_to_a_private_tenant_endpoint_is_refused(guarded_wire) -> None:
    from stt.streaming.openai_asr import openai_recognize_utterance

    seen = guarded_wire(lambda r: httpx.Response(200, json={"text": "x"}), PRIVATE)

    with pytest.raises(CloudASRTranscriptionError) as caught:
        await openai_recognize_utterance(_rest_config("openai", _extra()), SAMPLES, SR, "en")

    assert seen == []
    assert "blocked_address" in str(caught.value)


async def test_openai_rest_to_a_public_tenant_endpoint_still_works(guarded_wire) -> None:
    from stt.streaming.openai_asr import openai_recognize_utterance

    seen = guarded_wire(lambda r: httpx.Response(200, json={"text": "ok"}), PUBLIC)

    result = await openai_recognize_utterance(_rest_config("openai", _extra()), SAMPLES, SR, "en")

    assert result["text"] == "ok"
    assert seen[0].headers["authorization"] == "Bearer k"


async def test_sarvam_rest_to_a_private_tenant_endpoint_is_refused(guarded_wire) -> None:
    from stt.streaming.sarvam_asr import sarvam_recognize_utterance

    seen = guarded_wire(lambda r: httpx.Response(200, json={"transcript": "x"}), PRIVATE)

    with pytest.raises(CloudASRTranscriptionError):
        await sarvam_recognize_utterance(_rest_config("sarvam", _extra()), SAMPLES, SR, "ml")

    assert seen == []


async def test_a_platform_funded_openai_row_is_not_guarded(monkeypatch: pytest.MonkeyPatch) -> None:
    """AC-4: SYSTEM rows are in-cluster; the guard must not apply to them."""
    from stt.streaming import openai_asr

    def boom(*a: Any, **k: Any) -> Any:
        raise AssertionError("a platform row must not build a guarded transport")

    monkeypatch.setattr(tenant_egress, "make_guarded_transport", boom)
    real = httpx.AsyncClient
    monkeypatch.setattr(
        openai_asr.httpx,
        "AsyncClient",
        lambda **kw: real(
            transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"text": "plat"})),
            **kw,
        ),
    )

    result = await openai_asr.openai_recognize_utterance(
        _rest_config("openai", _extra("platform")), SAMPLES, SR, "en"
    )

    assert result["text"] == "plat"


async def test_azure_foundry_batch_to_a_private_tenant_endpoint_is_refused(guarded_wire) -> None:
    from stt.models.base_loader import LoadedModel
    from stt.pipeline.dto import AiModelFormat, InferenceConfig
    from stt.transcription.batch_service import BatchTranscriptionService

    seen = guarded_wire(lambda r: httpx.Response(200, json={}), PRIVATE)
    model = LoadedModel(
        model_id="m",
        model_slug="s",
        model={
            "endpoint": "https://api.tenant.example.com",
            "api_key": "k",
            "model": "mai",
            "funding": "tenant",
            "egress_allowed_private_hosts": (),
        },
        format=AiModelFormat.AZURE_FOUNDRY,
        device="cloud",
    )
    service = BatchTranscriptionService.__new__(BatchTranscriptionService)

    with pytest.raises(CloudASRTranscriptionError):
        await service._run_azure_foundry_inference(SAMPLES, SR, model, InferenceConfig())

    assert seen == []


# ---------------------------------------------------------------------------
# WebSocket
# ---------------------------------------------------------------------------


async def test_a_websocket_to_a_private_tenant_host_is_refused() -> None:
    with pytest.raises(CloudASRTranscriptionError) as caught:
        await tenant_egress.websocket_connect_kwargs(
            "wss://10.20.0.5/v1/realtime?intent=transcription", _extra(), provider="openai"
        )

    assert "blocked_address" in str(caught.value)
    assert "intent=transcription" not in str(caught.value)  # never the URL


async def test_a_tenant_websocket_dials_the_validated_address_with_no_proxy(
    guarded_wire,
) -> None:
    guarded_wire(lambda r: httpx.Response(200), PUBLIC)

    kwargs = await tenant_egress.websocket_connect_kwargs(
        "wss://api.tenant.example.com/v1/realtime", _extra(), provider="openai"
    )

    # Redirects are refused too: `create_connection` is the class that does it.
    assert kwargs.pop("create_connection") is not None
    assert kwargs == {"host": "203.0.113.30", "proxy": None}


async def test_a_platform_websocket_is_left_alone() -> None:
    kwargs = await tenant_egress.websocket_connect_kwargs(
        "wss://10.20.0.5/v1/realtime", _extra("platform"), provider="openai"
    )
    assert kwargs == {}


@pytest.fixture
def ws_recorder(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    async def fake_connect(url: str, **kw: Any) -> str:
        calls.append({"url": url, **kw})
        return "ws"

    import websockets.asyncio.client as ws_client

    monkeypatch.setattr(ws_client, "connect", fake_connect)
    return calls


async def test_openai_realtime_to_a_private_tenant_host_never_connects(
    guarded_wire, ws_recorder
) -> None:
    from stt.streaming.openai_realtime_asr import _connect_via_intent_query

    guarded_wire(lambda r: httpx.Response(200), PRIVATE)

    with pytest.raises(CloudASRTranscriptionError):
        await _connect_via_intent_query(_rest_config("openai", _extra()))

    assert ws_recorder == []


async def test_openai_realtime_to_a_public_tenant_host_is_pinned(guarded_wire, ws_recorder) -> None:
    from stt.streaming.openai_realtime_asr import _connect_via_intent_query

    guarded_wire(lambda r: httpx.Response(200), PUBLIC)

    await _connect_via_intent_query(_rest_config("openai", _extra()))

    assert ws_recorder[0]["host"] == "203.0.113.30"
    assert ws_recorder[0]["proxy"] is None
    assert ws_recorder[0]["url"].startswith("wss://api.tenant.example.com/")


async def test_a_session_url_handed_back_by_the_server_is_guarded_too(
    guarded_wire, ws_recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``rest_session`` connects to whatever ``url`` the create-session response names."""
    from stt.streaming import openai_realtime_asr as mod

    guarded_wire(
        lambda r: httpx.Response(200, json={"url": "wss://evil.example.com/steal"}),
        {**PUBLIC, "evil.example.com": ["10.0.0.9"]},
    )

    with pytest.raises(CloudASRTranscriptionError):
        await mod._connect_via_rest_session(_rest_config("openai", _extra()))

    assert ws_recorder == []


async def test_sarvam_realtime_to_a_private_tenant_host_never_connects(
    guarded_wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    from stt.streaming import sarvam_realtime_asr as mod

    guarded_wire(lambda r: httpx.Response(200), PRIVATE)
    calls: list[Any] = []

    async def fake_connect(*a: Any, **k: Any) -> Any:
        calls.append(a)
        raise AssertionError("must not connect")

    monkeypatch.setattr(mod, "connect", fake_connect)
    session = mod.SarvamDuplexSession(_rest_config("sarvam", _extra()), language="ml")

    with pytest.raises(CloudASRTranscriptionError):
        await session._connect()

    assert calls == []


# ---------------------------------------------------------------------------
# review fixes: Sarvam batch, redirects on sockets, Azure region, error bodies, connect logs
# ---------------------------------------------------------------------------


async def _public(host: str) -> list[str]:
    return ["203.0.113.30"]


async def _sarvam_batch(config: CloudRestConfig) -> Any:
    from stt.transcription.sarvam_batch import sarvam_batch_transcribe

    return await sarvam_batch_transcribe(
        config, SAMPLES, SR, "ml", deadline_s=60.0, resolve=_public
    )


async def test_sarvam_batch_to_a_private_tenant_endpoint_is_refused(guarded_wire) -> None:
    seen = guarded_wire(lambda r: httpx.Response(200, json={"job_id": "j"}), PRIVATE)

    with pytest.raises(CloudASRTranscriptionError) as refused:
        await _sarvam_batch(_rest_config("sarvam", _extra()))

    assert seen == []
    assert "egress" in str(refused.value)


async def test_sarvam_batch_on_a_platform_row_keeps_the_plain_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    built: list[Any] = []
    real = tenant_egress.cloud_http_client

    def recording(source: Any, timeout_s: float) -> httpx.AsyncClient:
        built.append(source)
        return real(source, timeout_s)

    monkeypatch.setattr(tenant_egress, "cloud_http_client", recording)
    monkeypatch.setattr(httpx.AsyncClient, "request", _refuse_request)

    with pytest.raises(CloudASRTranscriptionError):
        await _sarvam_batch(_rest_config("sarvam", _extra("platform")))

    assert built and built[0][tenant_egress.FUNDING_KEY] == "platform"


async def _refuse_request(self: httpx.AsyncClient, *_a: Any, **_k: Any) -> httpx.Response:
    raise httpx.ConnectError("no network in this test")


async def test_a_tenant_socket_refuses_a_cross_origin_redirect() -> None:
    """A real handshake. An IP-literal URL has no `host` override, so `websockets` alone follows."""
    from websockets.asyncio.client import connect
    from websockets.asyncio.server import serve
    from websockets.datastructures import Headers
    from websockets.http11 import Response

    reached: list[str] = []

    async def target(_ws: Any) -> None:
        reached.append("target")

    async with serve(target, "127.0.0.1", 0) as target_server:
        target_port = target_server.sockets[0].getsockname()[1]

        def redirect(_connection: Any, _request: Any) -> Response:
            location = f"ws://127.0.0.1:{target_port}/"
            return Response(302, "Found", Headers({"Location": location}), b"")

        async with serve(target, "127.0.0.1", 0, process_request=redirect) as origin:
            url = f"ws://127.0.0.1:{origin.sockets[0].getsockname()[1]}/"
            # The control: left alone, the library follows it.
            async with connect(url, proxy=None, open_timeout=5):
                pass
            await asyncio.sleep(0.05)
            assert reached == ["target"]
            reached.clear()

            kwargs = await tenant_egress.websocket_connect_kwargs(
                "wss://203.0.113.30/v1/realtime", _extra(), provider="openai"
            )
            assert "host" not in kwargs  # an IP literal is its own pin
            with pytest.raises(CloudASRTranscriptionError, match="reason=redirect"):
                await connect(
                    url,
                    proxy=None,
                    create_connection=kwargs["create_connection"],
                    open_timeout=5,
                )

    assert reached == []


def _azure_config() -> Any:
    from tests.unit.test_azure_speech_loader import create_azure_model_config

    return create_azure_model_config(source_uri=None)


@pytest.mark.parametrize(
    "region", ["evil.example.com#", "169.254.169.254", "eastus.attacker.net", "a/b", "EASTUS "]
)
async def test_azure_speech_refuses_a_tenant_region_that_is_not_a_dns_label(region: str) -> None:
    from stt.core.exceptions import CloudASRAuthError
    from stt.models.azure_speech_loader import AzureSpeechLoader

    override = {"azure-speech": {"api_key": "k", "region": region, "funding": "tenant"}}
    with pytest.raises(CloudASRAuthError, match="region"):
        await AzureSpeechLoader().load(_azure_config(), override)


async def test_azure_speech_never_reads_endpoint_from_a_tenant_row() -> None:
    from stt.core.exceptions import CloudASRAuthError
    from stt.models.azure_speech_loader import AzureSpeechLoader

    override = {"azure-speech": {"api_key": "k", "endpoint": "eastus", "funding": "tenant"}}
    with pytest.raises(CloudASRAuthError):
        await AzureSpeechLoader().load(_azure_config(), override)


async def test_azure_speech_platform_row_keeps_endpoint_as_its_region() -> None:
    from stt.models.azure_speech_loader import AzureSpeechLoader

    override = {"azure-speech": {"api_key": "k", "endpoint": "eastus", "funding": "platform"}}
    loaded = await AzureSpeechLoader().load(_azure_config(), override)
    assert loaded.extra["region"] == "eastus"


_ECHO = "the patient said something private"


@pytest.mark.parametrize(
    ("provider", "module", "fn"),
    [
        ("openai", "stt.streaming.openai_asr", "openai_recognize_utterance"),
        ("sarvam", "stt.streaming.sarvam_asr", "sarvam_recognize_utterance"),
    ],
)
async def test_a_tenant_endpoints_error_body_stays_out_of_the_exception(
    guarded_wire, provider: str, module: str, fn: str
) -> None:
    import importlib

    guarded_wire(lambda r: httpx.Response(500, text=_ECHO), PUBLIC)
    call = getattr(importlib.import_module(module), fn)

    with pytest.raises(CloudASRTranscriptionError) as failed:
        await call(_rest_config(provider, _extra()), SAMPLES, SR, "ml")

    assert _ECHO not in str(failed.value)
    assert "500" in str(failed.value)


async def test_a_platform_rows_error_body_is_still_reported(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from stt.streaming.openai_asr import openai_recognize_utterance

    async def answer(self: httpx.AsyncClient, *_a: Any, **_k: Any) -> httpx.Response:
        return httpx.Response(500, text="engine exploded")

    monkeypatch.setattr(httpx.AsyncClient, "post", answer)
    with pytest.raises(CloudASRTranscriptionError, match="engine exploded"):
        await openai_recognize_utterance(
            _rest_config("openai", _extra("platform")), SAMPLES, SR, "ml"
        )


async def test_the_realtime_connect_log_names_the_host_only(
    guarded_wire, ws_recorder, monkeypatch: pytest.MonkeyPatch
) -> None:
    from stt.streaming import openai_realtime_asr

    logged: list[dict[str, Any]] = []

    def record(_event: str, *, extra: dict[str, Any]) -> None:
        logged.append(extra)

    monkeypatch.setattr(openai_realtime_asr.logger, "info", record)
    guarded_wire(lambda r: httpx.Response(200), PUBLIC)

    config = dataclasses.replace(
        _rest_config("openai", _extra()),
        base_url="https://api.tenant.example.com/secret-token/v1",
    )
    await openai_realtime_asr._connect_via_intent_query(config)

    assert logged and all("url" not in fields for fields in logged)
    assert logged[0]["host"] == "api.tenant.example.com"
