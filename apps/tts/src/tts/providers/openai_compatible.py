"""OpenAI-compatible text-to-speech adapter for a TENANT's own server (TASK-1150, AC-15/AC-16).

``POST {base}/audio/speech`` with exactly ``model``, ``input``, ``voice``, ``response_format`` and
``speed``, and exactly one header of ours: ``Authorization: Bearer <key>``. The tenant's server is
not the platform: no ``X-Service-Token``, no ``X-Tenant-Id``, no platform credential ever goes to
it, and a test pins the header set, not just those three names.

WHAT THIS ENGINE IS NOT. It has no weights, so it has no warm-up, is never registered at boot and
is invisible to residency; an unreachable server therefore costs nothing until a request names it.
It is built per CONNECTION by the router (``from_spec``) from a resolved TENANT-funded candidate:
the endpoint and timeout are the connection row's, the key is the injected credential (a
non-secret stand-in when the tenant's server needs no auth), the model is the registry row's
``sourceUri``, and the voices and audio formats are what the tenant declared on that model.

TWO THINGS IT REFUSES TO GUESS.

* **Voice.** The standard has no voice-list endpoint, so the only voices that exist are the ones
  declared on the model. A voice outside that set is an error; nothing falls back to a made-up one.
* **Audio.** The format asked for is the format the caller wants (and the model must declare it,
  when it declares any). If the server answers with a different content type, or none, this
  candidate FAILS: the router falls over before the first byte instead of playing MP3 as PCM.

EGRESS. Every call goes through ``make_guarded_transport('httpx', ...)`` with the tenant's
allow-listed private hosts, so a private or metadata address is refused before connecting, the
validated address is the one dialled, and a redirect is refused rather than followed. A refusal
surfaces as ``OpenAICompatibleSynthesisError`` naming the host and the reason, never the URL.

SYSTEM CONNECTIONS (TASK-1166). A platform admin may register a self-hosted server as a SYSTEM
``AiProviderConnection(tts, openai-compatible)``; its candidate arrives with ``funding =
'platform'``. It gets the same wire and the same single header, but no egress guard: it is
platform-operated and may be an in-cluster Service on a private address (A-2), exactly like every
other platform-funded row. A redirect is still refused.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any

import httpx
from hope_runtime_models.egress import EgressBlocked, default_resolver
from hope_runtime_models.egress_transport import make_guarded_transport

from tts.core.logging import get_logger
from tts.providers.base import (
    CONTENT_TYPES,
    AudioChunk,
    AudioFormat,
    CredentialPosture,
    SynthesisRequest,
    is_transient_status,
)
from tts.providers.tenant_egress import private_hosts_from

logger = get_logger(__name__)

#: Resolver the guard uses. A module attribute so a test can stand in for DNS.
_egress_resolver = default_resolver

#: Upper bound on a call when the connection row names no timeout. A resource bound for a
#: request that would otherwise never end, not a tuning knob: the row's ``timeoutS`` wins.
_FALLBACK_TIMEOUT_S = 60.0

#: Content types accepted for each requested format, besides the canonical one. Servers differ on
#: these spellings; none of them is a different encoding.
_ACCEPTED_CONTENT_TYPES: dict[AudioFormat, frozenset[str]] = {
    AudioFormat.PCM: frozenset({CONTENT_TYPES[AudioFormat.PCM], "audio/l16", "audio/x-pcm"}),
    AudioFormat.WAV: frozenset(
        {CONTENT_TYPES[AudioFormat.WAV], "audio/x-wav", "audio/wave", "audio/vnd.wave"}
    ),
    AudioFormat.MP3: frozenset({CONTENT_TYPES[AudioFormat.MP3], "audio/mp3"}),
}


class OpenAICompatibleSynthesisError(RuntimeError):
    """The tenant's server could not produce the audio asked for (the router fails over).

    ``transient`` is the router's retry verdict (TASK-1150 AC-22): another attempt can succeed.
    """

    def __init__(self, message: str, *, transient: bool = False) -> None:
        super().__init__(message)
        self.transient = transient

    @classmethod
    def from_status(cls, status: int) -> OpenAICompatibleSynthesisError:
        # The status only: a server's error body may echo the request or the key.
        return cls(
            f"openai-compatible HTTP {status}",
            transient=is_transient_status(status),
        )


class OpenAICompatibleProvider:
    """TTSEngine for one OpenAI-compatible connection (a tenant's own, or SYSTEM since TASK-1166)."""

    name = "openai-compatible"
    # The standard names no locale list; the voice (declared on the model) is the unit. The
    # router never filters on this, it reads the locale off the voice binding.
    supported_locales: set[str] = set()
    native_streaming = True
    credential_posture = CredentialPosture.TENANT_ENDPOINT

    @classmethod
    def from_spec(
        cls, settings: Any, candidate: Any, override: dict[str, str]
    ) -> OpenAICompatibleProvider | None:
        """Build a REQUEST-SCOPED engine for one resolved tenant connection, or ``None``.

        Refuses (``None``, which the router reads as "this candidate cannot serve") unless ALL of:
        the row's funding is ``tenant`` or ``platform`` (a SYSTEM connection, TASK-1166), a credential was
        injected (the stand-in counts; absence means the gateway folded this connection out), and
        an ``http(s)`` endpoint is named. There is no default endpoint to fall back to.
        """
        connection = candidate.connection
        if connection is None or connection.funding not in ("tenant", "platform"):
            return None
        api_key = override.get("api_key")
        if not api_key:
            return None
        base_url = (override.get("base_url") or connection.base_url or "").strip()
        if not base_url.lower().startswith(("https://", "http://")):
            return None
        model = candidate.model
        return cls(
            base_url=base_url,
            api_key=api_key,
            model=model.source_uri,
            voices={binding.engine_voice for binding in model.voices},
            audio_formats=(
                {AudioFormat(fmt) for fmt in model.audio_formats}
                if model.audio_formats is not None
                else None
            ),
            allowed_private_hosts=private_hosts_from(override),
            timeout_s=float(connection.timeout_s) if connection.timeout_s else _FALLBACK_TIMEOUT_S,
            guarded=connection.funding == "tenant",
        )

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        model: str,
        voices: set[str],
        audio_formats: set[AudioFormat] | None,
        allowed_private_hosts: list[str],
        timeout_s: float,
        guarded: bool = True,
    ) -> None:
        self._url = f"{base_url.rstrip('/')}/audio/speech"
        self._api_key = api_key
        self._model = model
        self._voices = frozenset(voices)
        self._audio_formats = frozenset(audio_formats) if audio_formats is not None else None
        self._allowed_private_hosts = list(allowed_private_hosts)
        self._timeout_s = timeout_s
        # False only for a SYSTEM connection (TASK-1166); the default keeps a hand-built engine guarded.
        self._guarded = guarded
        # Built only from a complete tenant or SYSTEM candidate, so it is always usable; whether the
        # SERVER answers is learned on a request, never at construction or boot.
        self.is_configured = True

    def __repr__(self) -> str:
        return f"OpenAICompatibleProvider(model={self._model!r})"

    async def health(self) -> bool:
        # No probe: a tenant's server being down is a routing outcome for its own requests, and
        # must never fail the platform's readiness.
        return True

    def _check(self, req: SynthesisRequest) -> None:
        if req.provider_voice not in self._voices:
            raise OpenAICompatibleSynthesisError(
                f"voice {req.provider_voice!r} is not declared on model {self._model!r}; "
                "the server has no voice list, so none is substituted"
            )
        if self._audio_formats is not None and req.fmt not in self._audio_formats:
            raise OpenAICompatibleSynthesisError(
                f"model {self._model!r} does not declare audio format {req.fmt.value!r}"
            )

    async def synthesize(self, req: SynthesisRequest) -> AsyncGenerator[AudioChunk, None]:
        self._check(req)
        payload = {
            "model": self._model,
            "input": req.text,
            "voice": req.provider_voice,
            "response_format": req.fmt.value,
            "speed": req.speed,
        }
        # The ONLY header of ours. httpx adds the transport ones (Host, Content-Type, ...).
        headers = {"Authorization": f"Bearer {self._api_key}"}
        accepted = _ACCEPTED_CONTENT_TYPES[req.fmt]

        transport: httpx.AsyncBaseTransport = (
            make_guarded_transport("httpx", self._allowed_private_hosts, _egress_resolver)
            if self._guarded
            else httpx.AsyncHTTPTransport()
        )
        # A tenant endpoint never trusts the host environment (`.netrc`, proxy variables);
        # TASK-1166 follow-up. A platform row keeps httpx's default.
        async with httpx.AsyncClient(
            transport=transport,
            timeout=self._timeout_s,
            follow_redirects=False,
            trust_env=not self._guarded,
        ) as client:
            try:
                async with client.stream(
                    "POST", self._url, json=payload, headers=headers
                ) as response:
                    if response.status_code >= 400:
                        raise OpenAICompatibleSynthesisError.from_status(response.status_code)
                    content_type = (
                        response.headers.get("content-type", "").split(";")[0].strip().lower()
                    )
                    if content_type not in accepted:
                        raise OpenAICompatibleSynthesisError(
                            f"openai-compatible server answered content type "
                            f"{content_type or '(none)'!r}, not {CONTENT_TYPES[req.fmt]!r} as "
                            f"asked ({req.fmt.value}); not emitting it"
                        )
                    held: bytes | None = None
                    async for part in response.aiter_bytes():
                        if not part:
                            continue
                        if held is not None:
                            yield AudioChunk(data=held)
                        held = part
                    if held is None:
                        raise OpenAICompatibleSynthesisError(
                            "openai-compatible server returned no audio"
                        )
                    yield AudioChunk(data=held, is_final=True)
            except EgressBlocked as exc:
                raise _blocked(exc) from None
            except httpx.HTTPError as exc:
                # `from None`: httpx's message carries the request URL.
                raise OpenAICompatibleSynthesisError(
                    f"openai-compatible request failed: {type(exc).__name__}", transient=True
                ) from None


def _blocked(exc: EgressBlocked) -> OpenAICompatibleSynthesisError:
    host = exc.host
    logger.warning("tts.egress.blocked", provider="openai-compatible", host=host, reason=exc.reason)
    if exc.reason == "redirect_not_allowed":
        return OpenAICompatibleSynthesisError(
            f"openai-compatible egress refused: {host!r} answered with a redirect, which is not "
            "followed"
        )
    return OpenAICompatibleSynthesisError(
        f"openai-compatible egress refused for host {host!r} ({exc.reason})"
    )
