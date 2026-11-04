"""TASK-1150 (AC-15, AC-16, C-3, C-4) — a tenant's OpenAI-compatible server synthesizes speech.

Nothing here touches a network or a model: every request goes to an ``httpx.MockTransport``
installed where the guarded transport would sit. What this file pins:

* the WIRE: ``POST {base}/audio/speech`` with exactly ``model``, ``input``, ``voice``,
  ``response_format``, ``speed``, and exactly one non-transport header, ``Authorization: Bearer``.
  Never ``X-Service-Token``, ``X-Tenant-Id`` or a platform credential (AC-16);
* the FORMAT contract: the format requested is the one the model declares, and a response whose
  content type is not the one asked for fails that candidate instead of emitting wrong audio;
* the VOICE contract: the standard has no voice-list endpoint, so a voice the model does not
  declare is an error and nothing is substituted;
* EGRESS: every call goes through ``make_guarded_transport('httpx', ...)`` with the entry's
  allow-list, and a redirect is never followed;
* ROUTING: the engine is built per connection by asking the adapter, cached in a BOUNDED map, and
  never shared between tenants; one tenant's dead server never opens another tenant's breaker.
"""

from __future__ import annotations

import json
from collections.abc import Callable

import httpx
import pytest

from tts.core.config import Settings
from tts.providers import openai_compatible as oc
from tts.providers.base import (
    AudioChunk,
    AudioFormat,
    CredentialPosture,
    ProviderRegistry,
    SynthesisRequest,
    TTSEngine,
)
from tts.routing.router import TTSRouter, _build_spec_engine
from tts.spec import ResolvedTtsSpec
from tts.tests.fakes import candidate, spec, voice_binding

BASE = "https://tts.clinic.example/v1"
KEY = "tenant-bearer-secret"
ALLOWED_HEADERS = {
    "authorization",
    # Added by httpx itself for any JSON POST; none of them identifies the platform or the tenant.
    "host",
    "accept",
    "accept-encoding",
    "connection",
    "user-agent",
    "content-length",
    "content-type",
}


class _Chunks(httpx.AsyncByteStream):
    def __init__(self, parts: list[bytes]) -> None:
        self._parts = parts

    async def __aiter__(self):
        for part in self._parts:
            yield part


def _settings() -> Settings:
    return Settings(_env_file=None)


def _cand(
    *,
    tenant: str = "tenant-1",
    key: str = "openai-compatible:gpu",
    connection_id: str = "conn-1",
    base_url: str | None = BASE,
    funding: str = "tenant",
    voices: list[str] | None = None,
    voice: str | None = "alloy",
    audio_formats: list[str] | None = None,
):
    ids = voices if voices is not None else ["alloy", "echo"]
    return candidate(
        "openai-compatible",
        slug="kokoro-onprem",
        source_uri="kokoro-v1",
        voices=[voice_binding(v, locale="en-US") for v in ids],
        voice=voice,
        base_url=base_url,
        timeout_s=20,
        funding=funding,
        connection_id=connection_id,
        connection_slug="gpu",
        connection_key=key,
        tenant_id=tenant,
        audio_formats=audio_formats,
    )


def _override(**extra: str) -> dict[str, str]:
    return {"api_key": KEY, **extra}


class _Recorder:
    """A handler plus everything it saw."""

    def __init__(
        self,
        *,
        parts: list[bytes] | None = None,
        content_type: str | None = "audio/pcm",
        status: int = 200,
    ) -> None:
        self.requests: list[httpx.Request] = []
        self._parts = parts if parts is not None else [b"\x01\x02", b"\x03\x04", b"\x05\x06"]
        self._content_type = content_type
        self._status = status

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        headers = {"content-type": self._content_type} if self._content_type else {}
        return httpx.Response(self._status, headers=headers, stream=_Chunks(self._parts))


class _GuardCalls(list):
    """How the guarded transport was asked for, plus the handler currently serving."""

    handler: Callable[[httpx.Request], httpx.Response]


@pytest.fixture
def guard_calls(monkeypatch) -> _GuardCalls:
    """Replace the guarded transport with a recorder that remembers how it was asked for."""
    calls = _GuardCalls()
    calls.handler = _Recorder()

    def fake(family, allowed_private_hosts=None, *args, **kwargs):
        calls.append({"family": family, "allowed_private_hosts": allowed_private_hosts})
        return httpx.MockTransport(lambda request: calls.handler(request))

    monkeypatch.setattr(oc, "make_guarded_transport", fake)
    return calls


def _serve(guard_calls: _GuardCalls, recorder: _Recorder) -> _Recorder:
    guard_calls.handler = recorder
    return recorder


def _engine(cand=None, override=None):
    engine = _build_spec_engine(
        _settings(), cand or _cand(), override if override is not None else _override()
    )
    assert engine is not None
    return engine


def _req(**kw) -> SynthesisRequest:
    base = {"text": "Hello there.", "provider_voice": "alloy", "locale": "en-US"}
    base.update(kw)
    return SynthesisRequest(**base)


async def _collect(engine, req: SynthesisRequest) -> list[AudioChunk]:
    return [chunk async for chunk in engine.synthesize(req)]


# ---------------------------------------------------------------------------
# The wire (AC-15, AC-16)
# ---------------------------------------------------------------------------


class TestWire:
    async def test_posts_exactly_the_standard_fields_with_only_a_bearer_header(self, guard_calls):
        rec = _serve(guard_calls, _Recorder())
        chunks = await _collect(_engine(), _req(speed=1.25))

        assert len(rec.requests) == 1
        request = rec.requests[0]
        assert request.method == "POST"
        assert str(request.url) == f"{BASE}/audio/speech"
        assert json.loads(request.content) == {
            "model": "kokoro-v1",
            "input": "Hello there.",
            "voice": "alloy",
            "response_format": "pcm",
            "speed": 1.25,
        }
        # AC-16: the header SET is pinned, not merely the absence of three names. A platform
        # credential under any other name would still fail this.
        names = {name.lower() for name in request.headers}
        assert names - ALLOWED_HEADERS == set(), f"unexpected headers: {names - ALLOWED_HEADERS}"
        assert request.headers["authorization"] == f"Bearer {KEY}"
        for forbidden in ("x-service-token", "x-tenant-id", "x-internal-token", "cookie"):
            assert forbidden not in names
        assert b"".join(c.data for c in chunks) == b"\x01\x02\x03\x04\x05\x06"

    async def test_a_trailing_slash_on_the_base_url_does_not_double_up(self, guard_calls):
        rec = _serve(guard_calls, _Recorder())
        await _collect(_engine(_cand(base_url=BASE + "/")), _req())
        assert str(rec.requests[0].url) == f"{BASE}/audio/speech"

    async def test_an_injected_base_url_wins_over_the_connection_row(self, guard_calls):
        rec = _serve(guard_calls, _Recorder())
        engine = _engine(override=_override(base_url="https://other.example/v1"))
        await _collect(engine, _req())
        assert str(rec.requests[0].url) == "https://other.example/v1/audio/speech"

    async def test_the_response_body_is_streamed_as_audio_chunks(self, guard_calls):
        _serve(guard_calls, _Recorder(parts=[b"aa", b"bb", b"cc"]))
        chunks = await _collect(_engine(), _req())
        assert [c.data for c in chunks] == [b"aa", b"bb", b"cc"]
        assert [c.is_final for c in chunks] == [False, False, True]

    async def test_a_server_that_answers_no_audio_fails_the_candidate(self, guard_calls):
        _serve(guard_calls, _Recorder(parts=[]))
        with pytest.raises(oc.OpenAICompatibleSynthesisError, match="no audio"):
            await _collect(_engine(), _req())

    @pytest.mark.parametrize("status", [401, 404, 429, 500, 503])
    async def test_an_http_error_names_the_status_and_never_the_body(self, guard_calls, status):
        _serve(guard_calls, _Recorder(parts=[b"secret-detail-from-server"], status=status))
        with pytest.raises(oc.OpenAICompatibleSynthesisError) as err:
            await _collect(_engine(), _req())
        assert str(status) in str(err.value)
        assert "secret-detail" not in str(err.value)
        assert KEY not in str(err.value)


# ---------------------------------------------------------------------------
# Formats
# ---------------------------------------------------------------------------


class TestFormats:
    @pytest.mark.parametrize(
        ("fmt", "wire", "content_type"),
        [
            (AudioFormat.PCM, "pcm", "audio/pcm"),
            (AudioFormat.WAV, "wav", "audio/wav"),
            (AudioFormat.MP3, "mp3", "audio/mpeg"),
        ],
    )
    async def test_each_audio_format_maps_to_its_wire_name_and_content_type(
        self, guard_calls, fmt, wire, content_type
    ):
        rec = _serve(guard_calls, _Recorder(content_type=content_type))
        await _collect(_engine(), _req(fmt=fmt))
        assert json.loads(rec.requests[0].content)["response_format"] == wire

    async def test_a_content_type_parameter_is_ignored(self, guard_calls):
        _serve(guard_calls, _Recorder(content_type="audio/mpeg; charset=binary"))
        chunks = await _collect(_engine(), _req(fmt=AudioFormat.MP3))
        assert chunks

    async def test_a_format_the_model_declares_is_requested(self, guard_calls):
        rec = _serve(guard_calls, _Recorder(content_type="audio/wav"))
        engine = _engine(_cand(audio_formats=["wav", "mp3"]))
        await _collect(engine, _req(fmt=AudioFormat.WAV))
        assert json.loads(rec.requests[0].content)["response_format"] == "wav"

    async def test_a_format_the_model_does_not_declare_fails_before_any_request(self, guard_calls):
        rec = _serve(guard_calls, _Recorder())
        engine = _engine(_cand(audio_formats=["mp3"]))
        with pytest.raises(oc.OpenAICompatibleSynthesisError, match="does not declare"):
            await _collect(engine, _req(fmt=AudioFormat.PCM))
        assert rec.requests == []

    async def test_an_undeclared_format_list_defaults_to_what_the_caller_asked(self, guard_calls):
        rec = _serve(guard_calls, _Recorder(content_type="audio/mpeg"))
        await _collect(_engine(_cand(audio_formats=None)), _req(fmt=AudioFormat.MP3))
        assert json.loads(rec.requests[0].content)["response_format"] == "mp3"

    async def test_a_different_content_type_than_asked_fails_without_emitting_audio(
        self, guard_calls
    ):
        # Asked for PCM, the server sent an MP3. Emitting those bytes as PCM is noise on the line.
        _serve(guard_calls, _Recorder(content_type="audio/mpeg"))
        engine = _engine()
        emitted: list[AudioChunk] = []
        with pytest.raises(oc.OpenAICompatibleSynthesisError, match="content type"):
            async for chunk in engine.synthesize(_req(fmt=AudioFormat.PCM)):
                emitted.append(chunk)
        assert emitted == []

    @pytest.mark.parametrize("content_type", [None, "application/json", "text/html"])
    async def test_a_missing_or_non_audio_content_type_fails(self, guard_calls, content_type):
        _serve(guard_calls, _Recorder(content_type=content_type))
        with pytest.raises(oc.OpenAICompatibleSynthesisError, match="content type"):
            await _collect(_engine(), _req())


# ---------------------------------------------------------------------------
# Voices
# ---------------------------------------------------------------------------


class TestVoices:
    async def test_a_voice_the_model_does_not_declare_is_an_error_and_sends_nothing(
        self, guard_calls
    ):
        rec = _serve(guard_calls, _Recorder())
        with pytest.raises(oc.OpenAICompatibleSynthesisError, match="voice 'nova'"):
            await _collect(_engine(), _req(provider_voice="nova"))
        assert rec.requests == []

    async def test_the_engine_native_name_of_a_declared_voice_is_what_is_sent(self, guard_calls):
        cand = candidate(
            "openai-compatible",
            source_uri="kokoro-v1",
            voices=[voice_binding("en-female-1", locale="en-US", provider_voice="af_heart")],
            voice="en-female-1",
            base_url=BASE,
            funding="tenant",
            connection_key="openai-compatible:gpu",
        )
        rec = _serve(guard_calls, _Recorder())
        await _collect(_engine(cand), _req(provider_voice="af_heart"))
        assert json.loads(rec.requests[0].content)["voice"] == "af_heart"


# ---------------------------------------------------------------------------
# Building the engine (from_spec)
# ---------------------------------------------------------------------------


class TestFromSpec:
    def test_the_adapter_declares_the_tenant_endpoint_posture(self):
        assert oc.OpenAICompatibleProvider.credential_posture is CredentialPosture.TENANT_ENDPOINT
        assert CredentialPosture.TENANT_ENDPOINT not in (
            CredentialPosture.BYOK,
            CredentialPosture.SELF_HOST,
        )

    def test_a_built_engine_is_a_configured_streaming_tts_engine(self, guard_calls):
        engine = _engine()
        assert isinstance(engine, TTSEngine)
        assert engine.is_configured is True
        assert engine.native_streaming is True
        assert engine.name == "openai-compatible"

    @pytest.mark.parametrize(
        ("label", "cand", "override"),
        [
            ("no credential", _cand(), {}),
            ("empty credential", _cand(), {"api_key": ""}),
            ("no endpoint", _cand(base_url=None), _override()),
            # SYSTEM cannot hold this provider (C-1): a platform-funded row is refused whatever it says.
            ("platform funding", _cand(funding="platform"), _override()),
            ("not http", _cand(base_url="ftp://tts.clinic.example"), _override()),
        ],
    )
    def test_a_candidate_it_cannot_serve_is_refused(self, label, cand, override):
        assert _build_spec_engine(_settings(), cand, override) is None, label

    def test_a_keyless_override_does_not_borrow_the_connection_s_endpoint_as_a_credential(self):
        assert _build_spec_engine(_settings(), _cand(), {"base_url": BASE}) is None

    async def test_building_and_probing_health_does_no_io(self, monkeypatch):
        """An unreachable server must never fail boot or readiness (the trap in the brief)."""

        def explode(*_a, **_k):
            raise AssertionError("network touched while building/probing the engine")

        monkeypatch.setattr(oc, "make_guarded_transport", explode)
        engine = _engine()
        assert engine.is_configured is True
        assert await engine.health() is True

    def test_repr_does_not_carry_the_key(self, guard_calls):
        assert KEY not in repr(_engine())


# ---------------------------------------------------------------------------
# Egress (the guard, C-4)
# ---------------------------------------------------------------------------


class TestEgress:
    async def test_the_client_is_built_over_the_httpx_guard_with_the_entry_s_allow_list(
        self, guard_calls
    ):
        engine = _engine(
            override=_override(egress_allowed_private_hosts="gpu.corp.example, tts.lan.example")
        )
        await _collect(engine, _req())
        assert guard_calls[0]["family"] == "httpx"
        assert list(guard_calls[0]["allowed_private_hosts"]) == [
            "gpu.corp.example",
            "tts.lan.example",
        ]

    async def test_an_entry_with_no_allow_list_guards_with_an_empty_one(self, guard_calls):
        await _collect(_engine(), _req())
        assert list(guard_calls[0]["allowed_private_hosts"] or []) == []

    async def test_a_private_address_is_refused_before_a_request_is_sent(self, monkeypatch):
        dialled: list[httpx.Request] = []
        monkeypatch.setattr(
            httpx, "AsyncHTTPTransport", lambda: httpx.MockTransport(lambda r: dialled.append(r))
        )
        monkeypatch.setattr(oc, "_egress_resolver", lambda host: ["10.0.0.5"])

        with pytest.raises(oc.OpenAICompatibleSynthesisError, match="egress") as err:
            await _collect(_engine(), _req())
        assert dialled == []
        # The host and the reason, never the URL or the key.
        assert "tts.clinic.example" in str(err.value)
        assert KEY not in str(err.value)

    async def test_an_allow_listed_private_host_is_reached(self, monkeypatch):
        rec = _Recorder()
        monkeypatch.setattr(httpx, "AsyncHTTPTransport", lambda: httpx.MockTransport(rec))
        monkeypatch.setattr(oc, "_egress_resolver", lambda host: ["10.0.0.5"])

        engine = _engine(override=_override(egress_allowed_private_hosts="tts.clinic.example"))
        chunks = await _collect(engine, _req())
        assert chunks
        # The validated address is what is dialled; the real host rides in `Host`.
        assert rec.requests[0].url.host == "10.0.0.5"
        assert rec.requests[0].headers["host"] == "tts.clinic.example"

    async def test_a_redirect_is_refused_not_followed(self, monkeypatch):
        seen: list[httpx.Request] = []

        def redirect(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return httpx.Response(302, headers={"location": "http://169.254.169.254/latest"})

        monkeypatch.setattr(httpx, "AsyncHTTPTransport", lambda: httpx.MockTransport(redirect))
        monkeypatch.setattr(oc, "_egress_resolver", lambda host: ["93.184.216.34"])

        with pytest.raises(oc.OpenAICompatibleSynthesisError, match="redirect"):
            await _collect(_engine(), _req())
        assert len(seen) == 1, "the redirect target was dialled"


# ---------------------------------------------------------------------------
# Routing: per-connection cache, tenant isolation, breaker isolation
# ---------------------------------------------------------------------------


def _router(**kw) -> TTSRouter:
    return TTSRouter(ProviderRegistry(), _settings(), **kw)


def _spec_for(cand) -> ResolvedTtsSpec:
    return spec(cand)


class TestRouting:
    async def test_the_router_serves_a_tenant_endpoint_candidate_end_to_end(self, guard_calls):
        _serve(guard_calls, _Recorder())
        cand = _cand()
        chunks = [
            chunk
            async for chunk in _router().synthesize(
                spec=_spec_for(cand),
                text="Hello.",
                voice_id="alloy",
                provider_overrides={"openai-compatible:gpu": _override()},
            )
        ]
        assert chunks
        assert {c.provider for c in chunks} == {"openai-compatible"}
        assert {c.connection_id for c in chunks} == {"conn-1"}

    async def test_a_candidate_with_no_entry_under_its_connection_key_is_walked_past(
        self, guard_calls
    ):
        from tts.routing.router import AllProvidersUnavailableError

        _serve(guard_calls, _Recorder())
        with pytest.raises(AllProvidersUnavailableError):
            _ = [
                c
                async for c in _router().synthesize(
                    spec=_spec_for(_cand()),
                    text="Hello.",
                    voice_id="alloy",
                    # Under the ENGINE name, not the declared connection key: must not be read.
                    provider_overrides={"openai-compatible": _override()},
                )
            ]

    async def test_the_same_connection_reuses_one_engine(self, guard_calls):
        r = _router()
        a = r._engine_for(_cand(), {"openai-compatible:gpu": _override()})
        b = r._engine_for(_cand(), {"openai-compatible:gpu": _override()})
        assert a is not None and a is b

    async def test_two_tenants_with_identical_url_key_and_model_never_share_an_engine(
        self, guard_calls
    ):
        r = _router()
        overrides = {"openai-compatible:gpu": _override()}
        a = r._engine_for(_cand(tenant="tenant-a", connection_id="conn-a"), overrides)
        b = r._engine_for(_cand(tenant="tenant-b", connection_id="conn-b"), overrides)
        assert a is not None and b is not None
        assert a is not b

    async def test_the_engine_cache_is_bounded_and_the_oldest_connection_is_evicted(
        self, guard_calls
    ):
        r = _router(tenant_engine_cache_max=2)
        built = []
        for index in range(4):
            engine = r._engine_for(
                _cand(tenant=f"t-{index}", connection_id=f"c-{index}"),
                {"openai-compatible:gpu": _override()},
            )
            built.append(engine)
        assert len(r._tenant_engines) == 2
        # Newest two are resident; the oldest were evicted.
        assert list(r._tenant_engines.values()) == built[2:]

    async def test_a_recently_used_connection_survives_eviction(self, guard_calls):
        r = _router(tenant_engine_cache_max=2)
        overrides = {"openai-compatible:gpu": _override()}
        first = r._engine_for(_cand(tenant="t-0", connection_id="c-0"), overrides)
        r._engine_for(_cand(tenant="t-1", connection_id="c-1"), overrides)
        assert r._engine_for(_cand(tenant="t-0", connection_id="c-0"), overrides) is first
        r._engine_for(_cand(tenant="t-2", connection_id="c-2"), overrides)
        assert first in r._tenant_engines.values()

    async def test_a_tenant_endpoint_engine_is_not_listed_for_residency(self, guard_calls):
        r = _router()
        r._engine_for(_cand(), {"openai-compatible:gpu": _override()})
        assert r.spec_engines() == []

    async def test_one_tenant_s_failing_server_does_not_open_another_tenant_s_breaker(
        self, guard_calls
    ):
        _serve(guard_calls, _Recorder(status=500, parts=[b"x"]))
        r = _router(cb_threshold=1)
        a = _cand(tenant="tenant-a", connection_id="conn-a")
        b = _cand(tenant="tenant-b", connection_id="conn-b")
        overrides = {"openai-compatible:gpu": _override()}

        with pytest.raises(Exception):  # noqa: B017 - the failure type is not the point here
            _ = [
                c
                async for c in r.synthesize(
                    spec=_spec_for(a), text="Hi.", voice_id="alloy", provider_overrides=overrides
                )
            ]
        assert r.candidates(_spec_for(a), voice_id="alloy") == []
        assert [c.runtime_key for c in r.candidates(_spec_for(b), voice_id="alloy")] == [
            b.runtime_key
        ]


# ---------------------------------------------------------------------------
# The spec carries the model's audio formats (C-3), omit-when-absent
# ---------------------------------------------------------------------------


class TestSpecAudioFormats:
    def test_a_model_without_audio_formats_round_trips_with_the_key_omitted(self):
        dumped = _spec_for(_cand()).model_dump(by_alias=True, mode="json")
        assert "audioFormats" not in dumped["primary"]["model"]
        assert ResolvedTtsSpec.model_validate(dumped).primary.model.audio_formats is None

    def test_declared_audio_formats_round_trip(self):
        dumped = _spec_for(_cand(audio_formats=["pcm", "mp3"])).model_dump(
            by_alias=True, mode="json"
        )
        assert dumped["primary"]["model"]["audioFormats"] == ["pcm", "mp3"]
        assert ResolvedTtsSpec.model_validate(dumped).primary.model.audio_formats == ["pcm", "mp3"]

    def test_a_format_outside_the_vocabulary_is_a_contract_error(self):
        dumped = _spec_for(_cand(audio_formats=["pcm"])).model_dump(by_alias=True, mode="json")
        dumped["primary"]["model"]["audioFormats"] = ["flac"]
        with pytest.raises(ValueError):  # noqa: PT011 - pydantic ValidationError is a ValueError
            ResolvedTtsSpec.model_validate(dumped)


class TestRetryVerdictTask1150:
    """The router retries only what the adapter marks transient (TASK-1150 AC-22)."""

    @pytest.mark.parametrize(("status", "transient"), [(503, True), (429, True), (408, True), (500, True), (400, False), (401, False), (422, False)])
    def test_an_http_status_says_whether_it_is_worth_another_attempt(self, status: int, transient: bool) -> None:
        assert oc.OpenAICompatibleSynthesisError.from_status(status).transient is transient

    def test_the_message_carries_the_status_only(self) -> None:
        assert str(oc.OpenAICompatibleSynthesisError.from_status(503)) == "openai-compatible HTTP 503"
