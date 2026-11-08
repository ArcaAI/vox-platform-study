"""Sarvam AI Bulbul TTS provider (cloud).

Best-quality path for code-switched clinical Malayalam. Calls the REST
`POST /text-to-speech` endpoint; the response is a base64 audio string. Output
is native 24 kHz (no resample). `native_streaming=False` → the router's sentence
adapter provides incremental per-sentence chunking; the WebSocket streaming API
is a phase-2 upgrade (`use_streaming`).

⚠️ PHI: the public Sarvam API is NOT India-resident / zero-retention and has no
HIPAA/BAA — point `base_url` at the enterprise VPC/on-prem host before enabling
for real patient data.

NOTE (wav/mp3): with the per-sentence adapter, `wav`/`mp3` yield one container per
sentence. PCM (the realtime/browser path) concatenates gaplessly; single-container
wav/mp3 for multi-sentence text is a follow-up — cloud fallback (Azure) serves it.
"""

from __future__ import annotations

import base64
from collections.abc import AsyncGenerator
from typing import Any

import httpx
from hope_runtime_models.egress import EgressBlocked, default_resolver
from hope_runtime_models.egress_transport import make_guarded_transport
from pydantic import SecretStr

from tts.core.config import SarvamConfig
from tts.core.logging import get_logger
from tts.providers.base import (
    AudioChunk,
    AudioFormat,
    CredentialPosture,
    SynthesisRequest,
    is_transient_status,
)
from tts.providers.tenant_egress import is_tenant_funded, private_hosts_from

logger = get_logger(__name__)

_CODEC = {AudioFormat.PCM: "linear16", AudioFormat.WAV: "wav", AudioFormat.MP3: "mp3"}
_LOCALE = {"ml": "ml-IN", "en": "en-IN"}
_CHUNK_BYTES = 8192

#: Resolver the tenant-row guard uses. A module attribute so a test can stand in for DNS.
_egress_resolver = default_resolver


class SarvamSynthesisError(RuntimeError):
    """Sarvam returned a non-2xx or malformed response (router fails over).

    ``transient`` is the router's retry verdict (TASK-1150 AC-22): another attempt can succeed.
    """

    def __init__(self, message: str, *, transient: bool = False) -> None:
        super().__init__(message)
        self.transient = transient

    @classmethod
    def from_status(cls, status: int) -> SarvamSynthesisError:
        return cls(f"sarvam HTTP {status}", transient=is_transient_status(status))


class SarvamProvider:
    name = "sarvam"
    supported_locales = {"ml-IN", "en-IN"}
    native_streaming = False
    # Cloud vendor credential REQUIRED; it arrives per request as a
    # gateway-injected override (tenant -> SYSTEM AiProviderConnection). There is
    # no env path to it: `SarvamConfig.api_key` carries a dead `validation_alias`
    # and `populate_by_name` is off.
    credential_posture = CredentialPosture.BYOK

    @classmethod
    def from_spec(
        cls, settings: Any, candidate: Any, override: dict[str, str]
    ) -> SarvamProvider | None:
        """Build a REQUEST-SCOPED engine for one resolved TTS spec candidate.

        Three facts, three owners: the KEY is the injected credential, the ENDPOINT and TIMEOUT
        are the connection row's (an injected override wins — a BYO key and the host it is valid
        against travel together), and the MODEL is the registry row the agent bound
        (`sourceUri`). None of them has a process default any more: `base_url` in particular is a
        PHI-safety control, so serving on a fallback host nobody named is exactly the failure to
        avoid — a candidate that names no endpoint is refused here.
        """
        api_key = override.get("api_key")
        if not api_key:
            return None
        connection = candidate.connection
        base_url = override.get("base_url") or (connection.base_url if connection else None)
        if not base_url:
            return None
        update: dict[str, object] = {
            "api_key": SecretStr(api_key),
            "base_url": base_url,
            "model": candidate.model.source_uri,
        }
        timeout_s = connection.timeout_s if connection else None
        if timeout_s:
            update["timeout_s"] = timeout_s
        # TASK-1150 C-4 — a TENANT row's address is the tenant's to choose, so it is reached only
        # through the egress guard (public-only, widened by the tenant's allow-list, no redirects).
        # A platform row is the vendor's own host and is left exactly as it was.
        guard = private_hosts_from(override) if is_tenant_funded(candidate) else None
        return cls(settings.sarvam.model_copy(update=update), allowed_private_hosts=guard)

    def __init__(
        self,
        config: SarvamConfig,
        *,
        client: httpx.AsyncClient | None = None,
        allowed_private_hosts: list[str] | None = None,
    ) -> None:
        self._config = config
        self._client = client  # injectable for tests
        # `None` ⇒ unguarded (a platform row); a list ⇒ guarded, widened by exactly those hosts.
        self._guard_hosts = allowed_private_hosts
        # A keyless instance (empty platform config) is NOT usable — the
        # router excludes it from candidates. A per-tenant override builds its own
        # keyed instance via the router's `_build_override_engine`.
        self.is_configured = bool(config.api_key.get_secret_value())

    def _new_client(self) -> httpx.AsyncClient:
        """A one-call client: guarded for a tenant row, the vendor default for a platform row."""
        if self._guard_hosts is None:
            return httpx.AsyncClient(timeout=self._config.timeout_s)
        # One client per call, closed by the caller: a guarded transport pools per hostname, so a
        # long-lived one would be shared by whatever tenants' endpoints reached this engine.
        transport = make_guarded_transport("httpx", self._guard_hosts, _egress_resolver)
        # trust_env=False: never read `.netrc` credentials or proxy variables for a host a tenant
        # chose (TASK-1166 follow-up).
        return httpx.AsyncClient(
            transport=transport,
            timeout=self._config.timeout_s,
            follow_redirects=False,
            trust_env=False,
        )

    def _target_language(self, locale: str) -> str:
        return _LOCALE.get(locale.split("-")[0], "en-IN")

    async def health(self) -> bool:
        return bool(self._config.api_key.get_secret_value())

    async def synthesize(self, req: SynthesisRequest) -> AsyncGenerator[AudioChunk, None]:
        payload = {
            "text": req.text,
            "target_language_code": self._target_language(req.locale),
            "model": self._config.model,
            # The catalog binding, always. There is no config fallback since
            # lane C: `voice_ml`/`voice_en` both held `ishita`, which is
            # already the catalog's sarvam binding, and the router guarantees
            # `provider_voice` is set (`candidates()` skips a provider the voice
            # is not bound to).
            "speaker": req.provider_voice,
            "speech_sample_rate": str(req.sample_rate),
            "output_audio_codec": _CODEC.get(req.fmt, "linear16"),
            "pace": max(0.5, min(req.speed, 2.0)),
        }
        if self._config.model.startswith("bulbul:v2"):
            payload["enable_preprocessing"] = True

        headers = {
            "api-subscription-key": self._config.api_key.get_secret_value(),
            "Content-Type": "application/json",
        }
        url = f"{self._config.base_url.rstrip('/')}/text-to-speech"

        client = self._client or self._new_client()
        owns = self._client is None
        try:
            try:
                resp = await client.post(url, json=payload, headers=headers)
            except EgressBlocked as exc:
                # The host and the reason, never the URL (it can carry a token in its query).
                logger.warning(
                    "tts.egress.blocked", provider=self.name, host=exc.host, reason=exc.reason
                )
                raise SarvamSynthesisError(
                    f"sarvam egress refused for host {exc.host!r} ({exc.reason})"
                ) from None
            except httpx.HTTPError as exc:
                raise SarvamSynthesisError(f"sarvam request failed: {exc}", transient=True) from exc
            if resp.status_code >= 400:
                raise SarvamSynthesisError.from_status(resp.status_code)
            audios = (resp.json() or {}).get("audios") or []
            if not audios:
                raise SarvamSynthesisError("sarvam response missing audio")
            audio = base64.b64decode(audios[0])
        finally:
            if owns:
                await client.aclose()

        if req.fmt == AudioFormat.PCM:
            for offset in range(0, len(audio), _CHUNK_BYTES):
                yield AudioChunk(data=audio[offset : offset + _CHUNK_BYTES])
        else:
            yield AudioChunk(data=audio, is_final=True)
