"""TASK-1150 L-STT — a tenant's OpenAI-compatible server transcribes (AC-14, AC-16).

The wire is mocked with httpx's own ``MockTransport`` behind the module's client factory;
the guard tests put the REAL guarded transport (``make_guarded_transport``) over a
MockTransport with a stub resolver, so nothing here does DNS or dials a socket.

**AC-16 is the point of this file.** The `vllm` client sends ``X-Tenant-Id`` and
``X-Service-Token``; a tenant endpoint must receive NEITHER — nor the request id, nor a
W3C trace context. The header test compares the COMPLETE header set, so a header added
later by anyone fails it by name.
"""

from __future__ import annotations

import asyncio
import email
import email.policy
import io
import wave
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import httpx
import numpy as np
import pytest
from hope_obs import bind_request_context, clear_request_context
from hope_runtime_models import egress_transport
from pydantic import SecretStr

from stt.core import tenant_egress
from stt.core.exceptions import (
    CloudASRAuthError,
    CloudASRQuotaError,
    CloudASRTranscriptionError,
)
from stt.models.base_loader import LoadedModel
from stt.models.openai_compatible_loader import OpenAICompatibleAsrConfig
from stt.pipeline.dto import AiModelFormat, InferenceConfig
from stt.processors.asr_engines import OpenAICompatibleEngine
from stt.streaming import openai_compatible_asr as client_mod
from stt.streaming.openai_compatible_asr import (
    openai_compatible_recognize_utterance,
    openai_compatible_recognize_windows,
)
from stt.streaming.session_manager import SessionManager
from stt.transcription.batch_service import BatchTranscriptionService

SR = 16_000
SAMPLES = np.zeros(SR, dtype=np.float32)
KEY = "sk-tenant-secret-value"
BASE = "https://gpu.tenant.example.com/v1"
TEXT = "the patient has had a fever for two days"

#: Everything a standard OpenAI-compatible client sends, and nothing else.
ALLOWED_FORM_FIELDS = {"file", "model", "language", "prompt", "response_format", "temperature"}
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


def _config(**over: Any) -> OpenAICompatibleAsrConfig:
    fields: dict[str, Any] = {
        "base_url": BASE,
        "model_name": "whisper-large-v3",
        "api_key": SecretStr(KEY),
        "timeout_s": 5.0,
        "max_concurrent": None,
        "allowed_private_hosts": (),
        "connection_id": "conn-1",
    }
    fields.update(over)
    return OpenAICompatibleAsrConfig(**fields)


def _ok(text: str = TEXT, **extra: Any) -> httpx.Response:
    return httpx.Response(200, json={"text": f" {text} ", **extra})


def _form(request: httpx.Request) -> dict[str, str]:
    raw = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode() + request.content
    msg = email.message_from_bytes(raw, policy=email.policy.HTTP)
    return {
        str(part.get_param("name", header="content-disposition")): (
            part.get_content() if part.get_filename() is None else "<file>"
        )
        for part in msg.iter_parts()
    }


def _wav(request: httpx.Request) -> bytes:
    raw = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode() + request.content
    msg = email.message_from_bytes(raw, policy=email.policy.HTTP)
    for part in msg.iter_parts():
        if part.get_filename() is not None:
            return part.get_payload(decode=True)  # type: ignore[no-any-return]
    raise AssertionError("no file part")


def _duration_s(wav: bytes) -> float:
    with wave.open(io.BytesIO(wav)) as wf:
        return wf.getnframes() / float(wf.getframerate())


@pytest.fixture(autouse=True)
def _platform_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    """A real service token exists in the process: it must STILL not reach the tenant."""
    from stt.core.config.settings import get_settings

    monkeypatch.setattr(get_settings(), "internal_access_token", SecretStr("platform-svc-token"))


@pytest.fixture(autouse=True)
def _fresh_client_cache() -> None:
    client_mod._CLIENTS.clear()


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> Callable[[Any], list[httpx.Request]]:
    """Replace the client factory with a plain MockTransport client."""

    def install(handler: Any) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        async def recording(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            result = handler(request)
            if asyncio.iscoroutine(result):
                result = await result
            return result

        client = httpx.AsyncClient(transport=httpx.MockTransport(recording), trust_env=False)
        monkeypatch.setattr(client_mod, "_http_client", lambda config: client)
        return seen

    return install


@pytest.fixture
def guarded_wire(monkeypatch: pytest.MonkeyPatch):
    """The REAL guarded transport over a MockTransport, with a stub resolver."""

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
        return seen

    return install


async def _call(config: OpenAICompatibleAsrConfig | None = None, **kw: Any) -> dict[str, Any]:
    kwargs: dict[str, Any] = {"language": "en", "prompt": None}
    kwargs.update(kw)
    return await openai_compatible_recognize_utterance(config or _config(), SAMPLES, SR, **kwargs)


# ---------------------------------------------------------------------------
# AC-16 — what the tenant endpoint receives
# ---------------------------------------------------------------------------


async def test_the_tenant_endpoint_receives_only_the_bearer_key(
    guarded_wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The COMPLETE header set, on the real client, with request context bound and an
    instrumentation layer that injects trace + platform headers above the transport."""
    seen = guarded_wire(lambda r: _ok(), {"gpu.tenant.example.com": ["203.0.113.30"]})
    original_send = httpx.AsyncClient.send

    async def instrumented_send(self: httpx.AsyncClient, request: httpx.Request, **kw: Any):
        # What the global httpx instrumentation (and a careless caller) would add.
        request.headers["traceparent"] = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"
        request.headers["tracestate"] = "hope=1"
        request.headers["baggage"] = "tenant=t-1"
        request.headers["X-Service-Token"] = "platform-svc-token"
        request.headers["X-Tenant-Id"] = "tenant-a"
        request.headers["X-Request-Id"] = "req-1"
        return await original_send(self, request, **kw)

    monkeypatch.setattr(httpx.AsyncClient, "send", instrumented_send)
    bind_request_context(requestId="req-1")
    try:
        await _call()
    finally:
        clear_request_context()

    request = seen[0]
    assert set(request.headers.keys()) == EXPECTED_HEADERS
    assert request.headers["authorization"] == f"Bearer {KEY}"
    assert request.headers["host"] == "gpu.tenant.example.com"
    for forbidden in ("x-service-token", "x-tenant-id", "x-request-id", "traceparent"):
        assert forbidden not in request.headers
    assert b"platform-svc-token" not in request.content
    assert b"tenant-a" not in request.content


async def test_the_form_is_limited_to_the_standard_fields(wire) -> None:
    seen = wire(lambda r: _ok())

    await _call(language="en-IN", prompt="Clinical consultation.")

    form = _form(seen[0])
    assert set(form) <= ALLOWED_FORM_FIELDS
    assert form == {
        "file": "<file>",
        "model": "whisper-large-v3",
        "language": "en",  # ISO-639-1 primary subtag
        "prompt": "Clinical consultation.",
        "response_format": "json",
        "temperature": "0",
    }
    assert str(seen[0].url) == f"{BASE}/audio/transcriptions"
    assert seen[0].method == "POST"
    assert b'filename="audio.wav"' in seen[0].content


async def test_language_and_prompt_are_omitted_when_unset(wire) -> None:
    seen = wire(lambda r: _ok())

    await _call(language=None, prompt="")

    assert set(_form(seen[0])) == {"file", "model", "response_format", "temperature"}


async def test_the_standard_text_response_is_parsed(wire) -> None:
    wire(lambda r: _ok(language="english"))

    result = await _call()

    assert result["text"] == TEXT
    assert result["language"] == "english"
    assert result["word_timestamps"] == []
    assert result["request_bytes"] > 0
    assert result["response_bytes"] > 0
    assert result["byte_source"] == "wire"


async def test_a_response_without_text_is_empty_not_an_error(wire) -> None:
    wire(lambda r: httpx.Response(200, json={}))

    assert (await _call())["text"] == ""


# ---------------------------------------------------------------------------
# errors and retries
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "error"),
    [
        (401, CloudASRAuthError),
        (403, CloudASRAuthError),
        (429, CloudASRQuotaError),
        (500, CloudASRTranscriptionError),
        (400, CloudASRTranscriptionError),
    ],
)
async def test_statuses_map_to_the_cloud_asr_taxonomy(
    wire, monkeypatch: pytest.MonkeyPatch, status: int, error: type[Exception]
) -> None:
    monkeypatch.setattr(asyncio, "sleep", AsyncMock())
    wire(lambda r: httpx.Response(status, json={"error": {"code": "nope", "message": "x"}}))

    with pytest.raises(error) as caught:
        await _call()

    assert KEY not in str(caught.value)


async def test_an_error_body_is_never_echoed_into_the_exception(wire) -> None:
    wire(lambda r: httpx.Response(500, text="patient said: SECRET-TRANSCRIPT-FRAGMENT"))

    with pytest.raises(CloudASRTranscriptionError) as caught:
        await _call()

    assert "SECRET-TRANSCRIPT-FRAGMENT" not in str(caught.value)


async def test_a_non_json_body_is_a_typed_error(wire) -> None:
    wire(lambda r: httpx.Response(200, text="<html>proxy</html>"))

    with pytest.raises(CloudASRTranscriptionError):
        await _call()


async def test_a_transport_failure_is_a_typed_error_without_the_url(wire) -> None:
    def boom(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    wire(boom)

    with pytest.raises(CloudASRTranscriptionError) as caught:
        await _call()

    assert "gpu.tenant.example.com" not in str(caught.value)


async def test_a_429_is_retried_and_the_retry_is_not_billed_twice(
    wire, monkeypatch: pytest.MonkeyPatch
) -> None:
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr(asyncio, "sleep", fake_sleep)
    replies = iter([httpx.Response(429, headers={"Retry-After": "1"}), _ok()])
    seen = wire(lambda r: next(replies))

    result = await _call()

    assert len(seen) == 2
    assert sleeps == [1.0]
    one_window = len(_wav(seen[0]))
    # The counters follow the ANSWERED request only: a failed attempt adds no bytes.
    assert result["request_bytes"] == one_window
    assert result["text"] == TEXT


async def test_retries_stop_at_the_ceiling(wire, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(asyncio, "sleep", AsyncMock())
    seen = wire(lambda r: httpx.Response(503))

    with pytest.raises(CloudASRTranscriptionError):
        await _call()

    assert len(seen) == 3  # one attempt + two retries


# ---------------------------------------------------------------------------
# windows
# ---------------------------------------------------------------------------


def _speech_with_pauses(total_s: float, pauses_s: list[float]) -> np.ndarray:
    audio = np.random.default_rng(1).normal(0, 0.2, int(total_s * SR)).astype(np.float32)
    for at in pauses_s:
        audio[int(at * SR) : int((at + 0.5) * SR)] = 0.0
    return audio


async def test_windows_are_decoded_concurrently_and_reassembled_in_audio_order(wire) -> None:
    in_flight = 0
    peak = 0
    all_in_flight = asyncio.Event()

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        if in_flight == 3:
            all_in_flight.set()
        await asyncio.wait_for(all_in_flight.wait(), timeout=2.0)
        duration = _duration_s(_wav(request))
        await asyncio.sleep(duration / 500.0)  # the longest window answers last
        in_flight -= 1
        return _ok(f"w{round(duration)}")

    seen = wire(handler)

    result = await openai_compatible_recognize_windows(
        _config(),
        _speech_with_pauses(70.0, [27.75, 49.75]),
        SR,
        window_s=None,
        language="en",
        prompt="Agent prompt.",
    )

    assert len(seen) == 3
    assert peak == 3
    assert all(_duration_s(_wav(r)) <= 30.0 for r in seen)
    # Every window carries the agent's prompt, never the previous window's text.
    assert {_form(r)["prompt"] for r in seen} == {"Agent prompt."}
    starts = [seg["start"] for seg in result["segments"]]
    assert starts == sorted(starts)
    assert starts[0] == 0.0
    assert result["segments"][-1]["end"] == pytest.approx(70.0, abs=0.01)
    assert result["text"] == " ".join(seg["text"] for seg in result["segments"])
    assert result["request_bytes"] == sum(len(_wav(r)) for r in seen)


async def test_a_failing_window_fails_the_utterance_with_its_own_typed_error(wire) -> None:
    wire(lambda r: httpx.Response(401))

    with pytest.raises(CloudASRAuthError):
        await openai_compatible_recognize_windows(
            _config(),
            _speech_with_pauses(40.0, [19.75]),
            SR,
            window_s=None,
            language="en",
            prompt=None,
        )


async def test_the_models_shorter_window_is_honoured(wire) -> None:
    seen = wire(lambda r: _ok("x"))

    await openai_compatible_recognize_windows(
        _config(), _speech_with_pauses(20.0, []), SR, window_s=7.0, language="en", prompt=None
    )

    assert max(_duration_s(_wav(r)) for r in seen) <= 7.0 + 1e-6


async def test_max_concurrent_caps_in_flight_requests(wire) -> None:
    in_flight = 0
    peak = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal in_flight, peak
        in_flight += 1
        peak = max(peak, in_flight)
        await asyncio.sleep(0.02)
        in_flight -= 1
        return _ok("x")

    wire(handler)

    await openai_compatible_recognize_windows(
        _config(max_concurrent=1),
        _speech_with_pauses(70.0, [27.75, 49.75]),
        SR,
        window_s=None,
        language="en",
        prompt=None,
    )

    assert peak == 1


# ---------------------------------------------------------------------------
# egress — the guarded transport
# ---------------------------------------------------------------------------


async def test_a_private_endpoint_is_refused_before_anything_is_sent(guarded_wire) -> None:
    seen = guarded_wire(lambda r: _ok(), {"gpu.tenant.example.com": ["10.20.0.5"]})

    with pytest.raises(CloudASRTranscriptionError) as caught:
        await _call()

    assert seen == []
    assert "egress" in str(caught.value).lower()
    assert "blocked_address" in str(caught.value)
    assert "/v1/audio" not in str(caught.value)  # the host and the reason, never the URL


async def test_the_metadata_address_is_refused(guarded_wire) -> None:
    seen = guarded_wire(lambda r: _ok(), {"gpu.tenant.example.com": ["169.254.169.254"]})

    with pytest.raises(CloudASRTranscriptionError):
        await _call()

    assert seen == []


async def test_a_named_private_host_may_be_reached_and_is_pinned(guarded_wire) -> None:
    seen = guarded_wire(lambda r: _ok(), {"gpu.corp.example.org": ["10.20.0.5"]})

    await _call(
        _config(
            base_url="http://gpu.corp.example.org:8000/v1",
            allowed_private_hosts=("gpu.corp.example.org",),
        )
    )

    assert str(seen[0].url) == "http://10.20.0.5:8000/v1/audio/transcriptions"
    assert seen[0].headers["host"] == "gpu.corp.example.org:8000"


async def test_a_redirect_is_not_followed(guarded_wire) -> None:
    seen = guarded_wire(
        lambda r: httpx.Response(302, headers={"Location": "https://169.254.169.254/latest"}),
        {"gpu.tenant.example.com": ["203.0.113.30"]},
    )

    with pytest.raises(CloudASRTranscriptionError) as caught:
        await _call()

    assert len(seen) == 1
    assert "redirect" in str(caught.value).lower()


async def test_the_real_client_ignores_environment_proxies(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A proxy mount would take precedence over the guarded transport and bypass it."""
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.internal:3128")
    monkeypatch.setenv("ALL_PROXY", "http://proxy.internal:3128")

    client = client_mod._http_client(_config())

    assert client.trust_env is False
    assert client.follow_redirects is False
    assert client._mounts == {}


async def test_one_client_serves_a_connection_and_a_new_connection_gets_its_own() -> None:
    first = client_mod._http_client(_config())
    again = client_mod._http_client(_config())
    other = client_mod._http_client(_config(connection_id="conn-2"))
    moved = client_mod._http_client(_config(base_url="https://other.example.com/v1"))

    assert again is first
    assert other is not first
    assert moved is not first


def test_the_client_cache_is_bounded() -> None:
    async def fill() -> int:
        for i in range(client_mod.MAX_CACHED_CLIENTS + 10):
            client_mod._http_client(_config(connection_id=f"c-{i}"))
        return sum(len(per_loop) for per_loop in client_mod._CLIENTS.values())

    assert asyncio.run(fill()) <= client_mod.MAX_CACHED_CLIENTS


# ---------------------------------------------------------------------------
# the engine
# ---------------------------------------------------------------------------


def _loaded(config: OpenAICompatibleAsrConfig | None = None) -> LoadedModel:
    return LoadedModel(
        model_id="m",
        model_slug="tenant-gpu-whisper",
        model=config or _config(),
        format=AiModelFormat.OPENAI_COMPATIBLE,
        device="remote",
    )


def _manager() -> MagicMock:
    mgr = MagicMock(spec=SessionManager)
    mgr._make_openai_compatible_callable = lambda *a, **k: (
        SessionManager._make_openai_compatible_callable(mgr, *a, **k)
    )
    return mgr


async def test_the_streaming_callable_sends_windows_with_only_the_agent_prompt(wire) -> None:
    seen = wire(lambda r: _ok("hello"))
    run = SessionManager._make_asr_callable(
        _manager(),
        _loaded(),
        InferenceConfig(language="en"),
        initial_prompt="Clinical consultation.",
        tenant_id="tenant-a",
    )

    result = await run(np.zeros(SR, dtype=np.float32), SR)

    assert result["text"] == "hello"
    assert _form(seen[0])["prompt"] == "Clinical consultation."
    assert _form(seen[0])["language"] == "en"
    assert "x-tenant-id" not in seen[0].headers
    # No carry-forward parameter, so the inference worker never synthesises one.
    import inspect

    assert "prompt" not in inspect.signature(run).parameters
    assert run.declines_carry_forward_prompt is True


async def test_a_long_final_is_split_at_the_models_window(wire) -> None:
    seen = wire(lambda r: _ok("x"))
    run = SessionManager._make_openai_compatible_callable(
        _manager(), _loaded(), InferenceConfig(language="en", max_decode_window_sec=7.0)
    )

    await run(np.random.default_rng(0).normal(0, 0.1, 20 * SR).astype(np.float32), SR)

    assert len(seen) >= 3
    assert max(_duration_s(_wav(r)) for r in seen) <= 7.0 + 1e-6


async def test_an_unpinned_language_is_allowed_and_simply_not_sent(wire) -> None:
    seen = wire(lambda r: _ok())
    run = SessionManager._make_openai_compatible_callable(
        _manager(), _loaded(), InferenceConfig(language=None)
    )

    await run(np.zeros(SR, dtype=np.float32), SR)

    assert "language" not in _form(seen[0])


def test_translate_is_refused_because_the_standard_route_has_no_gloss() -> None:
    with pytest.raises(RuntimeError, match="transcribe"):
        OpenAICompatibleEngine().make_streaming_callable(
            _manager(), _loaded(), InferenceConfig(language="en"), task="translate"
        )


@pytest.mark.parametrize("supports_realtime", [False, True])
def test_a_live_session_routes_to_windows_never_to_the_realtime_socket(
    supports_realtime: bool,
) -> None:
    """BUG-088: format-says-OpenAI is not speaks-Realtime. This engine inherits ``None``,
    so a ``supportsRealtime`` flag cannot open a socket on a tenant server."""
    session = OpenAICompatibleEngine().make_streaming_session(
        _manager(), _loaded(), InferenceConfig(language="en", supports_realtime=supports_realtime)
    )

    assert session is None
    assert "make_streaming_session" not in vars(OpenAICompatibleEngine)


async def test_batch_decodes_windows_and_reassembles_in_order(wire) -> None:
    seen = wire(lambda r: _ok("x"))
    service = BatchTranscriptionService.__new__(BatchTranscriptionService)
    progress: list[float] = []

    result = await service._run_openai_compatible_inference(
        _speech_with_pauses(70.0, [27.75, 49.75]),
        SR,
        _loaded(),
        InferenceConfig(language="en"),
        progress.append,
        initial_prompt="Agent prompt.",
    )

    assert len(seen) == 3
    assert [s["start"] for s in result.segments] == sorted(s["start"] for s in result.segments)
    assert result.segments[-1]["end"] == pytest.approx(70.0, abs=0.01)
    assert {_form(r)["prompt"] for r in seen} == {"Agent prompt."}
    assert result.request_bytes == sum(len(_wav(r)) for r in seen)
    assert result.byte_source == "wire"
    assert progress[-1] == 1.0
    assert all("x-tenant-id" not in r.headers for r in seen)  # no tenant needed, none sent


async def test_the_batch_engine_dispatches_to_its_body() -> None:
    service = SimpleNamespace(_run_openai_compatible_inference=AsyncMock(return_value="raw"))

    out = await OpenAICompatibleEngine().run_batch(
        service,
        "samples",
        SR,
        "model",
        "config",
        None,
        prompt="carry",
        initial_prompt="agent",
        tenant_id="job-tenant",
    )

    assert out == "raw"
    service._run_openai_compatible_inference.assert_awaited_once_with(
        "samples", SR, "model", "config", None, initial_prompt="agent"
    )


class TestRetryLaneTask1150:
    """`inference.retry.*` governs a retryable status; absent, the module's own retries stand."""

    async def test_the_lane_sets_how_many_retries_a_503_gets(self, wire, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        seen = wire(lambda r: httpx.Response(503))
        with pytest.raises(CloudASRTranscriptionError):
            await _call(retry=(0, 60.0))
        assert len(seen) == 1

    async def test_a_lane_can_ask_for_more_than_the_module_default(self, wire, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        seen = wire(lambda r: httpx.Response(503))
        with pytest.raises(CloudASRTranscriptionError):
            await _call(retry=(3, 60.0))
        assert len(seen) == 4

    async def test_a_spent_budget_starts_no_new_attempt(self, wire, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        seen = wire(lambda r: httpx.Response(503, headers={"Retry-After": "5"}))
        with pytest.raises(CloudASRTranscriptionError):
            await _call(retry=(3, 1.0))
        assert len(seen) == 1

    async def test_no_lane_keeps_the_module_default(self, wire, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        seen = wire(lambda r: httpx.Response(503))
        with pytest.raises(CloudASRTranscriptionError):
            await _call()
        assert len(seen) == client_mod._MAX_RETRIES + 1

    async def test_the_live_callable_uses_the_live_lane(self, wire, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        seen = wire(lambda r: httpx.Response(503))
        run = SessionManager._make_openai_compatible_callable(
            _manager(), _loaded(), InferenceConfig(language="en", retry_live=(0, 8.0), retry_batch=(3, 600.0))
        )
        with pytest.raises(CloudASRTranscriptionError):
            await run(np.zeros(SR, dtype=np.float32), SR)
        assert len(seen) == 1


async def _no_wait(_seconds: float) -> None:
    return None


class TestRetriesTheTransientFailures:
    """A timeout and any 5xx are what an unwell self-hosted server produces."""

    @pytest.mark.parametrize("status", [500, 502, 504])
    async def test_a_5xx_is_retried(self, wire, monkeypatch: pytest.MonkeyPatch, status: int) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        answers = iter([httpx.Response(status), _ok()])
        seen = wire(lambda r: next(answers))
        await _call(retry=(1, 60.0))
        assert len(seen) == 2

    async def test_a_timeout_is_retried(self, wire, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        calls = {"n": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            calls["n"] += 1
            if calls["n"] == 1:
                raise httpx.ReadTimeout("slow", request=request)
            return _ok()

        wire(handler)
        result = await _call(retry=(1, 60.0))
        assert calls["n"] == 2
        assert result["text"]

    async def test_a_timeout_past_its_retries_is_the_typed_error(
        self, wire, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        calls = {"n": 0}

        def handler(request: httpx.Request) -> httpx.Response:
            calls["n"] += 1
            raise httpx.ReadTimeout("slow", request=request)

        wire(handler)
        with pytest.raises(CloudASRTranscriptionError, match="ReadTimeout"):
            await _call(retry=(1, 60.0))
        assert calls["n"] == 2

    async def test_a_400_is_never_retried(self, wire, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        seen = wire(lambda r: httpx.Response(400))
        with pytest.raises(CloudASRTranscriptionError):
            await _call(retry=(3, 60.0))
        assert len(seen) == 1

    async def test_the_windows_of_one_call_share_one_budget(
        self, wire, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The limit is on the call, not on each window: a late window has no clock of its own."""
        monkeypatch.setattr(client_mod.asyncio, "sleep", _no_wait)
        clock = {"now": 100.0}
        monkeypatch.setattr(client_mod, "time", SimpleNamespace(monotonic=lambda: clock["now"]))
        seen: list[Any] = []

        def handler(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            clock["now"] += 40.0  # each attempt takes 40 s of a 60 s budget
            return httpx.Response(503)

        wire(handler)
        audio = _speech_with_pauses(50.0, [25.0])
        with pytest.raises(CloudASRTranscriptionError):
            await openai_compatible_recognize_windows(
                _config(),
                audio,
                SR,
                window_s=None,
                language="en",
                prompt=None,
                retry=(5, 60.0),
            )
        # One attempt per window fits, plus at most the retry the first window was still owed.
        assert len(seen) <= 3
