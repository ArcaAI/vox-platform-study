"""Provider-selection router.

The gateway resolves the tenant's TEXT_TO_SPEECH Agent and pushes a
``ResolvedTtsSpec`` with every request (TASK-879); this module executes it. The spec names an
ORDERED chain of candidates — each one an engine, a registry model, a voice binding and the
connection row that serves it — and the router synthesizes through the first healthy candidate.

Failover happens ONLY before the first audio byte: switching engines mid-stream would produce an
audible voice seam, so a mid-stream failure is surfaced as an error instead. Per-engine circuit
breakers skip engines that are failing.

WHAT THIS MODULE NO LONGER DECIDES. There is no locale→provider chain, no allow-list, no voice
catalogue lookup and no per-provider model id here any more. All four were injected config the
gateway resolved from `TenantTtsConfig`; all four are now properties of the agent and the rows it
binds, and they arrive resolved. A request with no spec is REFUSED — never served on a substituted
vendor.
"""

from __future__ import annotations

import asyncio
import hashlib
import random
import time
from collections import OrderedDict
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import aclosing
from dataclasses import replace

from tts.core.config import Settings
from tts.core.logging import get_logger
from tts.core.metrics import (
    TTS_ACTIVE_STREAMS,
    TTS_FAILOVER,
    TTS_PROVIDER_ERRORS,
    TTS_REQUESTS,
    TTS_RTF,
    TTS_TTFA,
    track_model_inference,
)
from tts.core.usage import compute_audio_seconds
from tts.providers.base import (
    AudioChunk,
    AudioFormat,
    CredentialPosture,
    DuplexTTSEngine,
    ProviderNotFoundError,
    ProviderRegistry,
    SynthesisRequest,
    SynthesisStream,
    TTSEngine,
)
from tts.providers.tenant_egress import ALLOWED_PRIVATE_HOSTS_KEY
from tts.routing.attempt_meter import STATUS_CANCELLED, MeteredSynthesisStream, SynthesisAttempt
from tts.routing.chunking import chunk_text
from tts.routing.circuit_breaker import CircuitBreaker
from tts.routing.sentence_adapter import SentenceAdapter
from tts.spec import (
    ResolvedTtsCandidate,
    ResolvedTtsSpec,
    TtsSpecAgent,
    TtsSpecConnection,
    TtsSpecModel,
    TtsSpecParameters,
    TtsSpecRetryLane,
    candidate_chain,
)

logger = get_logger(__name__)

OPERATION_SYNTHESIZE = "synthesize"
OPERATION_DUPLEX = "synthesize.duplex"
CB_FAILURE_THRESHOLD = 5
CB_RECOVERY_TIMEOUT_S = 30.0

#: Tenant-endpoint engines (TASK-1150) kept per process, least recently used out first. A resource
#: bound, not a tuning knob: one engine per tenant CONNECTION would otherwise grow with every
#: endpoint a tenant ever registered. An evicted engine is just rebuilt from the next request's
#: spec; it holds no weights and no client, so dropping it releases nothing that matters.
TENANT_ENGINE_CACHE_MAX = 256

#: The first wait between attempts on one engine, doubled per retry, jittered by a tenth.
RETRY_BACKOFF_BASE_S = 1.0


class _RetryBudget:
    """TASK-1150 (OD-5, OD-6) — one call's retries, and how long it may keep starting attempts.

    Only an error the adapter marks ``transient`` is retried: a rejected request cannot change, and
    an engine that says nothing keeps the single attempt it always had. ``None`` for a spec with no
    retry policy. The budget gates STARTING an attempt; it never cancels one in flight.
    """

    def __init__(self, lane: TtsSpecRetryLane | None) -> None:
        self._lane = lane
        self._started = time.monotonic()

    def _fits(self, wait_s: float) -> bool:
        if self._lane is None:
            return True
        return (time.monotonic() - self._started + wait_s) * 1000.0 < self._lane.total_budget_ms

    def allows_next_candidate(self) -> bool:
        if self._fits(0.0):
            return True
        logger.warning("tts.retry_budget_exhausted", budget_ms=self._lane and self._lane.total_budget_ms)
        return False

    def retry_delay(self, exc: Exception, attempt: int, breaker: CircuitBreaker) -> float | None:
        """Seconds to wait before attempt ``attempt + 1`` on this engine, or ``None`` to move on."""
        if self._lane is None or attempt >= self._lane.max_retries:
            return None
        if getattr(exc, "transient", False) is not True or breaker.is_open():
            return None
        delay = RETRY_BACKOFF_BASE_S * (2**attempt)
        delay += random.uniform(0.0, delay * 0.1)
        return delay if self._fits(delay) else None


class AllProvidersUnavailableError(RuntimeError):
    """No candidate in the resolved chain could serve the request."""

    def __init__(self, voice_id: str) -> None:
        super().__init__(f"no TTS provider available for voice '{voice_id}'")
        self.voice_id = voice_id


class TtsRoutingUnconfiguredError(AllProvidersUnavailableError):
    """The resolved chain is EMPTY — FAIL CLOSED.

    The router carries NO code/env vendor default: which engine speaks, in which voice, from
    which weights, is the tenant's AGENT, resolved by the gateway and pushed with the request.
    When the chain resolves to nothing — every candidate's engine disabled by its connection row,
    or none of them binds the requested voice — we raise rather than substitute a vendor.
    Subclasses ``AllProvidersUnavailableError`` so the endpoints' existing 503 (HTTP) /
    provider-unavailable (WS) handlers already surface it as an unavailable-provider condition.
    """

    def __init__(self, voice_id: str) -> None:
        RuntimeError.__init__(
            self,
            "no TTS candidate is routable for this request — every engine in the resolved chain is "
            "either disabled by its provider connection or cannot speak the requested voice",
        )
        self.voice_id = voice_id


#: TASK-1169 — the one fixed, PHI-free sentence a flagged run-out answers with (frozen contract).
PLATFORM_DEFAULTS_OFF_MESSAGE = (
    "No model could serve this request and platform defaults are off for this task, "
    "so the platform default was not tried."
)
#: TASK-1169 — the stable code the endpoints answer (HTTP ``detail.code``, WS ``code``).
PLATFORM_DEFAULTS_OFF_CODE = "PLATFORM_DEFAULTS_OFF"


class PlatformDefaultsOffError(AllProvidersUnavailableError):
    """TASK-1169 (AC-9, AC-10) — the chain ran out, and the platform default was not in it.

    Raised only when the gateway flagged the request (``platform_defaults_off``: the tenant's
    "Follow platform defaults" switch left the platform tier out) and every candidate failed or
    none was left. A walk the retry budget stopped keeps the plain error. Subclasses
    ``AllProvidersUnavailableError`` so every existing handler still treats it as unavailable.
    """

    def __init__(self, voice_id: str) -> None:
        RuntimeError.__init__(self, PLATFORM_DEFAULTS_OFF_MESSAGE)
        self.voice_id = voice_id


def _platform_defaults_off(voice_id: str, tenant_id: str | None) -> PlatformDefaultsOffError:
    logger.warning(
        "tts.platform_defaults_off",
        tenant_id=tenant_id,
        task_key="tts.synthesize",
        reason="platform-defaults-off",
    )
    return PlatformDefaultsOffError(voice_id)


# Per-tenant BYO credentials the gateway decrypts + injects, keyed by CONNECTION KEY
# (TASK-958) — the tenant connection's ``slug`` for a tenant row, the provider/engine name
# for a platform row:
# ``{"azure-clinic": {"api_key": ..., "region": ...}, "sarvam": {"api_key": ..., "base_url": ...}}``.
# For a tenant's DEFAULT connection the slug IS the provider name, so every payload written
# before multiplicity existed is unchanged and still keys by provider.
ProviderOverrides = dict[str, dict[str, str]]


def override_for(
    candidate: ResolvedTtsCandidate, overrides: ProviderOverrides | None
) -> dict[str, str]:
    """The credential entry that serves THIS candidate.

    A candidate's ``connection_key`` is the only thing that can tell two candidates
    apart when a tenant holds two accounts of one vendor and both name the same engine.
    Without it the chain reads ONE entry twice and a failover spends the key that just
    failed.

    **A DECLARED key is the ONLY key read** (TASK-958, wire review #4). When the
    candidate carries a non-empty ``connection_key``, this returns the entry under it or
    ``{}``; the engine name is not consulted. The gateway folds a connection OUT of
    ``provider_overrides`` deliberately — a disabled, keyless or vetoed sibling has no
    entry, and that absence IS the decision. Falling back to the engine name there would
    serve the candidate on the tenant's DEFAULT vendor account: the wrong key, the wrong
    invoice, and a key the tenant took out of play. ``{}`` instead makes the adapter
    refuse (``from_spec`` returns ``None``), which the router already reads as "this
    candidate cannot serve" and walks past — a routing outcome, which is what the chain
    is for.

    The engine-name read is reached only when NO connection key was declared, and that
    is pure COMPATIBILITY: it keeps a legacy payload — and every platform-tier
    candidate, whose key IS the engine name — resolving exactly as it did. An empty
    string is not a declaration; that is what a mis-serialised field looks like.
    """
    if not overrides:
        return {}
    if candidate.connection_key:
        return overrides.get(candidate.connection_key) or {}
    return overrides.get(candidate.engine or "") or {}


def _connection_id(candidate: ResolvedTtsCandidate) -> str | None:
    """The ``AiProviderConnection`` id that served a candidate, or ``None``.

    ``None`` means the gateway sent no id — a payload that predates TASK-958 — and the
    ledger records the spend with no connection, exactly as it does today. It is never
    guessed from the provider name: two connections of one vendor share that name, which
    is the whole reason this field exists.
    """
    return candidate.connection.connection_id if candidate.connection else None


def _engine_cache_key(candidate: ResolvedTtsCandidate, override: dict[str, str]) -> str:
    """Identity of the ENGINE INSTANCE a candidate needs.

    Everything that changes what the instance loads or authenticates to is in the key: the engine,
    the model it loads (source + mirror + artifacts), the endpoint it reaches, the credential it
    reaches it with, and what the egress guard built into it allows (who funds the row, and which
    private hosts it may reach, so a revoked host is refused from the next request on). Two candidates agreeing on all of that share one instance — which is what
    keeps a resident model resident across requests — and any difference builds a new one rather
    than serving a tenant on another tenant's cached engine.
    """
    model = candidate.model
    connection = candidate.connection
    parts = [
        model.provider or "",
        model.source_uri,
        model.local_path or "",
        repr(sorted(model.artifacts.items())),
        connection.base_url if connection else "",
        connection.region if connection else "",
        str(connection.timeout_s) if connection else "",
        override.get("api_key", ""),
        override.get("base_url", ""),
        override.get("region", ""),
        connection.funding if connection else "",
        override.get(ALLOWED_PRIVATE_HOSTS_KEY, ""),
    ]
    return hashlib.sha256("|".join(part or "" for part in parts).encode("utf-8")).hexdigest()


def _tenant_engine_key(candidate: ResolvedTtsCandidate, override: dict[str, str]) -> str:
    """Identity of a TENANT-ENDPOINT engine: the CONNECTION, never just what it points at.

    Everything ``_engine_cache_key`` hashes, plus the tenant that owns the model, the connection
    that served it and the guard's allow-list. Two tenants who register the same URL, key and model
    still get two engines, so no state is ever shared between them.
    """
    connection = candidate.connection
    parts = [
        _engine_cache_key(candidate, override),
        candidate.model.tenant_id,
        (connection.connection_id or "") if connection else "",
        candidate.connection_key or "",
        override.get("egress_allowed_private_hosts", ""),
    ]
    return hashlib.sha256("|".join(parts).encode("utf-8")).hexdigest()


#: Adapter classes discovered by engine name. Built lazily and ONCE (provider imports are heavy:
#: native SDKs and ML stacks).
_SPEC_ADAPTERS: dict[str, type] | None = None


def _spec_adapters() -> dict[str, type]:
    """Discover every adapter class by its declared ``name``.

    Discovery, not enumeration. The previous implementation was an ``if name == "azure" /
    "sarvam"`` switch, which meant an adapter added later returned ``None`` here, silently fell
    back to the shared registered engine, and served EVERY tenant on the platform key. A
    hand-written list can only cover the adapters someone remembered — which is exactly how
    ambient credential chains survived a cleanup in ``apps/text``.
    """
    global _SPEC_ADAPTERS
    if _SPEC_ADAPTERS is not None:
        return _SPEC_ADAPTERS

    import inspect
    import pkgutil
    from importlib import import_module

    import tts.providers as providers_pkg

    found: dict[str, type] = {}
    for mod in pkgutil.iter_modules(providers_pkg.__path__):
        if mod.name in ("base", "registration"):
            continue
        try:
            module = import_module(f"tts.providers.{mod.name}")
        except Exception:  # noqa: BLE001 - an unimportable optional engine (missing
            # native/ML extra) must not take the spec path down with it.
            continue
        for _, obj in inspect.getmembers(module, inspect.isclass):
            if obj.__module__ != module.__name__:
                continue
            name = getattr(obj, "name", None)
            if not isinstance(name, str):
                continue
            if getattr(obj, "from_spec", None) is None:
                continue
            found[name] = obj
    _SPEC_ADAPTERS = found
    return found


def _is_tenant_endpoint(engine_name: str) -> bool:
    """Whether the adapter registered under ``engine_name`` serves a tenant's own endpoint.

    Asks the adapter's declared posture rather than matching a name, so the next tenant-endpoint
    adapter gets per-connection caching and breakers from its own declaration.
    """
    adapter = _spec_adapters().get(engine_name)
    return getattr(adapter, "credential_posture", None) is CredentialPosture.TENANT_ENDPOINT


def _build_spec_engine(
    settings: Settings,
    candidate: ResolvedTtsCandidate,
    override: dict[str, str],
    *,
    registry_class: type | None = None,
) -> TTSEngine | None:
    """Build a REQUEST-SCOPED engine for one resolved candidate.

    Asks the ADAPTER (``from_spec``) rather than matching the engine name against a literal, so
    spec support travels with the adapter's own declaration. Returns ``None`` when the engine is
    unknown to this image or the adapter refuses the candidate (a BYOK engine with no credential
    refuses here, which is what keeps a keyless row from being mistaken for one).

    ``registry_class`` is a test seam for proving the builder is not a name switch; production
    always resolves through discovery.
    """
    name = candidate.model.provider
    if not name:
        return None
    adapter = registry_class or _spec_adapters().get(name)
    if adapter is None:
        return None
    factory = getattr(adapter, "from_spec", None)
    if factory is None:
        return None
    engine: TTSEngine | None = factory(settings, candidate, override)
    return engine


class TTSRouter:
    def __init__(
        self,
        registry: ProviderRegistry,
        settings: Settings,
        *,
        cb_threshold: int = CB_FAILURE_THRESHOLD,
        cb_recovery_s: float = CB_RECOVERY_TIMEOUT_S,
        tenant_engine_cache_max: int = TENANT_ENGINE_CACHE_MAX,
    ) -> None:
        self._registry = registry
        self._settings = settings
        self._cb_threshold = cb_threshold
        self._cb_recovery_s = cb_recovery_s
        self._breakers: dict[str, CircuitBreaker] = {}
        # Request-scoped engines built from a resolved candidate, cached by what they load and
        # authenticate to (`_engine_cache_key`).
        self._spec_engines: dict[str, TTSEngine] = {}
        # TASK-1150 — engines for a tenant's OWN endpoint, keyed by connection (`_tenant_engine_key`)
        # and BOUNDED. Kept apart from `_spec_engines` on purpose: that map is the residency
        # agent's view of resident local models, and an endpoint client holds nothing resident.
        self._tenant_engines: OrderedDict[str, TTSEngine] = OrderedDict()
        self._tenant_engine_cache_max = max(1, tenant_engine_cache_max)

    def spec_engines(self) -> list[TTSEngine]:
        """The request-scoped engines built so far (TASK-1055: the residency agent's view)."""
        return list(self._spec_engines.values())

    def engine_for_model(self, model: TtsSpecModel) -> TTSEngine | None:
        """The engine a PLATFORM-tier request for ``model`` is served by, built if absent.

        TASK-1055 wave 3 — a console load on a fresh pod. The candidate is the one the gateway
        resolves for a platform-default agent binding ``model`` on its engine's connection row
        (no endpoint fields, no credential); the key and the builder are the request path's own
        (`_engine_cache_key`, `_build_spec_engine`), so the next request for that model reuses
        this instance. Agent fields are placeholders: neither the key nor a local engine's
        ``from_spec`` reads them. No voice is selected, so a voice-conditioned engine (IndicF5)
        refuses here (``None``) rather than clone every later request against a console choice.
        """
        engine_name = model.provider or ""
        adapter = _spec_adapters().get(engine_name)
        if getattr(adapter, "credential_posture", None) is not CredentialPosture.SELF_HOST:
            return None  # a cloud engine holds no weights; nothing to build or load
        candidate = ResolvedTtsCandidate(
            kind="platform-default",
            runtime_key=f"residency:{model.slug}",
            agent=TtsSpecAgent(
                slug="residency",
                version_id=f"residency:{model.slug}",
                version_number=0,
                tenant_id=model.tenant_id,
                source="residency",
            ),
            model=model,
            parameters=TtsSpecParameters(
                voice=None, language=None, speed=None, format=None, sample_rate=None, ssml=False
            ),
            voice=None,
            connection=TtsSpecConnection(
                provider=engine_name, base_url=None, region=None, timeout_s=None, funding="platform"
            ),
            funding_tier="platform",
        )
        key = _engine_cache_key(candidate, {})
        engine = self._spec_engines.get(key)
        if engine is None:
            engine = _build_spec_engine(self._settings, candidate, {})
            if engine is not None:
                self._spec_engines[key] = engine
        return engine

    def breaker(self, name: str) -> CircuitBreaker:
        if name not in self._breakers:
            self._breakers[name] = CircuitBreaker(self._cb_threshold, self._cb_recovery_s)
        return self._breakers[name]

    def _breaker_name(self, candidate: ResolvedTtsCandidate) -> str:
        """What the circuit breaker is keyed by for this candidate.

        The engine name for every engine the platform runs, as it has always been. A TENANT
        endpoint shares one engine NAME across every tenant, so keying by name would let one
        tenant's dead server open the breaker for all of them; it is keyed by the connection
        instead (the row id, else tenant + connection key). Metric labels stay the engine name.
        """
        name = candidate.engine or ""
        if not _is_tenant_endpoint(name):
            return name
        connection = candidate.connection
        connection_id = connection.connection_id if connection else None
        return f"{name}|{connection_id or candidate.model.tenant_id + '|' + (candidate.connection_key or '')}"

    def candidates(
        self, spec: ResolvedTtsSpec, *, voice_id: str | None = None
    ) -> list[ResolvedTtsCandidate]:
        """The resolved chain, minus the engines whose circuit is open.

        Everything else the chain filters on — the funding-gated ``autoSwitch``, the enabled
        connection row, the voice each candidate can actually speak — is decided by
        ``tts.spec.candidate_chain``, because those are the GATEWAY's decisions and this service
        must not re-derive them. The breaker is the one exclusion that is genuinely local: it is
        this process's own recent experience of an engine.
        """
        return [
            c
            for c in candidate_chain(spec, voice_id=voice_id)
            if not self.breaker(self._breaker_name(c)).is_open()
        ]

    def _engine_for(
        self, candidate: ResolvedTtsCandidate, provider_overrides: ProviderOverrides | None
    ) -> TTSEngine | None:
        """The engine instance for one candidate, or ``None`` when this process cannot build one.

        Built from the SPEC — the model it names, the mirror it names, the connection it names and
        the credential that arrived beside it — and cached by exactly those facts. Falls back to
        the boot-registered engine when this image has no spec-buildable adapter for the name;
        that instance carries no model of its own since TASK-879, so it exists mainly to answer
        the readiness probe.

        ``None`` is a ROUTING outcome, not an error, and it has two real causes: the image does
        not contain the engine the agent named (`[indic-parler]` is an optional image variant), or
        the adapter refused the candidate (a cloud engine with no credential, a clone voice with no
        reference recording). Both mean "this candidate cannot serve" — which is what the chain
        exists to survive — so the caller walks on rather than turning a routing fact into a 500.
        """
        name = candidate.engine or ""
        override = override_for(candidate, provider_overrides)
        if _is_tenant_endpoint(name):
            return self._tenant_engine_for(candidate, override)
        key = _engine_cache_key(candidate, override)
        engine = self._spec_engines.get(key)
        if engine is None:
            engine = _build_spec_engine(self._settings, candidate, override)
            if engine is not None:
                self._spec_engines[key] = engine
        if engine is None:
            try:
                engine = self._registry.get(name)
            except ProviderNotFoundError:
                return None
        # A registered CLOUD engine with no credential is not a usable candidate — it would 401
        # the live API. Since TASK-879 every engine the image contains is registered (registration
        # says what this PROCESS holds, the connection row says what may serve), so this is the
        # check that keeps a keyless vendor engine out of the chain: without it, a boot-registered
        # Azure with an empty subscription key would be handed a session and fail on the first
        # sentence instead of being walked past before `ready`.
        return engine if getattr(engine, "is_configured", True) else None

    def _tenant_engine_for(
        self, candidate: ResolvedTtsCandidate, override: dict[str, str]
    ) -> TTSEngine | None:
        """The engine for a tenant's own endpoint: per CONNECTION, bounded, never boot-registered.

        There is no registry fallback (a boot-registered instance of this adapter would be one
        shared client for every tenant), so a candidate the adapter refuses is simply unservable.
        """
        key = _tenant_engine_key(candidate, override)
        engine = self._tenant_engines.get(key)
        if engine is not None:
            self._tenant_engines.move_to_end(key)
            return engine
        engine = _build_spec_engine(self._settings, candidate, override)
        if engine is None:
            return None
        self._tenant_engines[key] = engine
        while len(self._tenant_engines) > self._tenant_engine_cache_max:
            self._tenant_engines.popitem(last=False)
        return engine

    def _request_for(
        self,
        candidate: ResolvedTtsCandidate,
        *,
        text: str,
        voice_id: str | None,
        fmt: AudioFormat,
        speed: float,
        request_id: str,
    ) -> SynthesisRequest:
        """One provider-ready request, resolved entirely from THIS candidate.

        The voice, the locale and the sample rate all come from the candidate rather than from the
        primary: falling over to another engine with the primary's voice name would either fail or,
        worse, silently substitute a different voice.
        """
        binding = candidate.binding_for(voice_id)
        assert (
            binding is not None
        )  # `candidate_chain` already excluded candidates that cannot speak it
        return SynthesisRequest(
            text=text,
            provider_voice=binding.engine_voice,
            locale=binding.locale or candidate.parameters.language or "",
            fmt=fmt,
            speed=speed,
            sample_rate=candidate.sample_rate(),
            request_id=request_id,
        )

    async def synthesize(
        self,
        *,
        spec: ResolvedTtsSpec,
        text: str,
        voice_id: str | None = None,
        fmt: AudioFormat = AudioFormat.PCM,
        speed: float = 1.0,
        request_id: str = "",
        provider_overrides: ProviderOverrides | None = None,
        timing: dict[str, float] | None = None,
        live: bool = False,
        platform_defaults_off: bool = False,
    ) -> AsyncIterator[AudioChunk]:
        """Failover chain, as before. ``live`` picks the retry lane: a speech stream is live, a
        whole-file answer is batch work (the two ``inference.retry.*`` settings say so).
        ``timing`` (TASK-959) is an OUT-parameter: on a successful
        completion this writes ``timing["synthesis_ms"]`` — the same wall-clock ``gen_s`` already
        fed to ``_observe_rtf``, in milliseconds. It has to be an out-parameter rather than a
        return value or a stamp on the last chunk: the caller only learns which chunk was last
        AFTER consuming it (``StopAsyncIteration``), by which point every chunk has already been
        yielded — a dict the caller holds a reference to is the only way to hand back a fact this
        generator does not know until its body resumes past the final ``yield``.
        """
        candidates = self.candidates(spec, voice_id=voice_id)
        requested_voice = voice_id or spec.primary.parameters.voice or ""
        if not candidates:
            TTS_REQUESTS.labels(provider="none", locale="", status="unavailable").inc()
            if platform_defaults_off:
                raise _platform_defaults_off(requested_voice, spec.agent.tenant_id)
            raise TtsRoutingUnconfiguredError(requested_voice)

        last_exc: Exception | None = None
        failed_from: str | None = None
        budget_stopped = False
        retry = spec.fallback.retry
        lane = (retry.live if live else retry.batch) if retry else None
        budget = _RetryBudget(lane)
        for index, candidate in enumerate(candidates):
            if index > 0 and not budget.allows_next_candidate():
                budget_stopped = True
                break
            name = candidate.engine or ""
            req = self._request_for(
                candidate, text=text, voice_id=voice_id, fmt=fmt, speed=speed, request_id=request_id
            )
            locale = req.locale
            if failed_from is not None:
                TTS_FAILOVER.labels(from_provider=failed_from, to_provider=name).inc()
                failed_from = None

            engine = self._engine_for(candidate, provider_overrides)
            if engine is None:
                # Not a failure of this engine — it is not here to fail. No breaker record, no
                # error counter: recording either would attribute an image/credential fact to an
                # engine's reliability.
                failed_from = failed_from or name
                continue
            breaker = self.breaker(self._breaker_name(candidate))
            attempt = 0
            while True:
                emitted = False
                audio_bytes = 0
                started = time.perf_counter()
                metered = SynthesisAttempt(
                    candidate,
                    engine,
                    operation=OPERATION_SYNTHESIZE,
                    attempt=attempt,
                    chars=len(req.text),
                    device=self._device_for(name),
                    request_id=request_id,
                )
                TTS_ACTIVE_STREAMS.labels(provider=name).inc()
                try:
                    source = (
                        engine.synthesize(req)
                        if engine.native_streaming
                        else self._sentence_adapter(engine, req)
                    )
                    # Per-model (= per-provider) running gauge + inference
                    # latency — cross-service {service, model} pair.
                    with track_model_inference(name):
                        async with aclosing(source) as stream:
                            async for chunk in stream:
                                # TASK-959 — time-to-first-audio, stamped on the FIRST chunk only:
                                # the one synthesis-timing fact a caller draining the stream
                                # incrementally (raw/SSE) can report before the total is known.
                                ttfa_ms: float | None = None
                                if not emitted:
                                    elapsed = time.perf_counter() - started
                                    TTS_TTFA.labels(provider=name, locale=locale).observe(elapsed)
                                    ttfa_ms = elapsed * 1000.0
                                    emitted = True
                                audio_bytes += len(chunk.data)
                                metered.audio(chunk)
                                # Stamp the winning provider, its connection (usage attribution) and
                                # its configured device — a caller doesn't know which candidate won
                                # until the first byte ships.
                                yield replace(
                                    chunk,
                                    provider=name,
                                    connection_id=_connection_id(candidate),
                                    device=self._device_for(name),
                                    ttfa_ms=ttfa_ms,
                                )
                    metered.finish()
                    breaker.record_success()
                    gen_s = time.perf_counter() - started
                    self._observe_rtf(name, req, audio_bytes, gen_s)
                    if timing is not None:
                        timing["synthesis_ms"] = gen_s * 1000.0
                    TTS_REQUESTS.labels(provider=name, locale=locale, status="ok").inc()
                    return
                except Exception as exc:
                    metered.fail(exc)
                    breaker.record_failure()
                    TTS_PROVIDER_ERRORS.labels(provider=name, type=type(exc).__name__).inc()
                    last_exc = exc
                    if emitted:
                        # Audio already flowing — never switch providers mid-stream.
                        TTS_REQUESTS.labels(
                            provider=name, locale=locale, status="error_midstream"
                        ).inc()
                        raise
                    delay = budget.retry_delay(exc, attempt, breaker)
                    if delay is not None:
                        attempt += 1
                        logger.warning("tts.retry", provider=name, attempt=attempt, delay_s=round(delay, 2))
                        await asyncio.sleep(delay)
                        continue
                    failed_from = name
                    break
                finally:
                    # Still open only if the caller stopped reading or the task was cancelled.
                    metered.finish(STATUS_CANCELLED)
                    TTS_ACTIVE_STREAMS.labels(provider=name).dec()

        TTS_REQUESTS.labels(provider="none", locale="", status="unavailable").inc()
        if platform_defaults_off and not budget_stopped:
            raise _platform_defaults_off(requested_voice, spec.agent.tenant_id) from last_exc
        raise AllProvidersUnavailableError(requested_voice) from last_exc

    def stream(
        self,
        *,
        spec: ResolvedTtsSpec,
        voice_id: str | None = None,
        fmt: AudioFormat = AudioFormat.PCM,
        speed: float = 1.0,
        request_id: str = "",
        provider_overrides: ProviderOverrides | None = None,
        platform_defaults_off: bool = False,
    ) -> SynthesisStream:
        """Open a duplex stream: incremental text in, audio frames out.

        Prefers a natively-duplex engine (Azure text-stream) when the first candidate supports it
        and the request is PCM at speed 1.0 (TextStream mode has no SSML/rate control — ``speed
        != 1.0`` falls back to the per-sentence adapter over ``synthesize`` so ``<prosody rate>``
        still applies). All other engines are driven per-sentence via ``SentenceAdapter`` with
        before-first-byte failover; the engine is locked once the first audio frame ships.
        """
        requested_voice = voice_id or spec.primary.parameters.voice or ""
        # Buildability is resolved EAGERLY on this path, unlike `synthesize`. A duplex session
        # answers `ready` before any text arrives, so "no engine here can serve you" has to be
        # known now — a `ready` followed by a failure on the first sentence is a worse answer than
        # an up-front error. Building is cheap and cached, so this costs nothing the first
        # sentence would not have paid anyway.
        candidates = [
            c
            for c in self.candidates(spec, voice_id=voice_id)
            if self._engine_for(c, provider_overrides) is not None
        ]
        if not candidates:
            TTS_REQUESTS.labels(provider="none", locale="", status="unavailable").inc()
            if platform_defaults_off:
                raise _platform_defaults_off(requested_voice, spec.agent.tenant_id)
            raise TtsRoutingUnconfiguredError(requested_voice)

        first = candidates[0]
        engine0 = self._engine_for(first, provider_overrides)
        if (
            engine0 is not None
            and isinstance(engine0, DuplexTTSEngine)
            and fmt == AudioFormat.PCM
            and speed == 1.0
        ):
            return MeteredSynthesisStream(
                engine0.open_stream(
                    self._request_for(
                        first,
                        text="",
                        voice_id=voice_id,
                        fmt=fmt,
                        speed=speed,
                        request_id=request_id,
                    )
                ),
                SynthesisAttempt(
                    first,
                    engine0,
                    operation=OPERATION_DUPLEX,
                    attempt=0,
                    chars=0,
                    device=self._device_for(first.engine or ""),
                    request_id=request_id,
                ),
            )

        synth = _ChainSynthesizer(
            self,
            candidates,
            voice_id=voice_id,
            fmt=fmt,
            speed=speed,
            request_id=request_id,
            provider_overrides=provider_overrides,
            retry=spec.fallback.retry.live if spec.fallback.retry else None,
            platform_defaults_off=platform_defaults_off,
            tenant_id=spec.agent.tenant_id,
        )
        binding = first.binding_for(voice_id)
        locale = (binding.locale if binding else None) or first.parameters.language or ""
        return SentenceAdapter(synth, locale=locale, max_chars=self._settings.max_input_chars)

    async def _sentence_adapter(
        self, engine: TTSEngine, req: SynthesisRequest
    ) -> AsyncGenerator[AudioChunk, None]:
        """Feed a non-streaming engine one sentence at a time for early first-audio."""
        for sentence in chunk_text(req.text, req.locale, self._settings.max_input_chars):
            sub = replace(req, text=sentence)
            async with aclosing(engine.synthesize(sub)) as stream:
                async for chunk in stream:
                    yield chunk

    def _device_for(self, name: str) -> str | None:
        """The serving engine's CONFIGURED device (TASK-959), or ``None``.

        Device is a deployment property, not a per-request discovery: each self-hosted engine's
        sub-config on ``Settings`` names its own (``KokoroConfig.device`` etc.), keyed by exactly
        the engine name it registers under (``candidate.engine``). A cloud engine's sub-config
        (Azure, Sarvam) carries no ``device`` field at all, so this returns ``None`` for them —
        never a guess — and the same happens, harmlessly, for an engine name this process does
        not recognise.
        """
        return getattr(getattr(self._settings, name, None), "device", None)

    def _observe_rtf(
        self, name: str, req: SynthesisRequest, audio_bytes: int, gen_s: float
    ) -> None:
        # Shares its byte math with the usage-metering audio-seconds
        # derivation (tts.core.usage.compute_audio_seconds) so
        # the SLO metric and the billed quantity never drift apart. WAV/MP3
        # aren't RTF-observed here (this metric predates format support
        # beyond PCM); compute_audio_seconds itself DOES handle WAV.
        audio_s = compute_audio_seconds(req.fmt, audio_bytes, req.sample_rate)
        if audio_s:
            TTS_RTF.labels(provider=name).observe(gen_s / audio_s)


class _ChainSynthesizer:
    """Per-sentence synth callable for the SentenceAdapter.

    Sentence 1 tries the candidate chain (before-first-byte failover); once the first audio frame
    ships the stream locks to that candidate — every later sentence uses only it, and a failure
    then is surfaced (never a mid-stream voice switch). Mirrors the ``synthesize`` failover rules
    for the duplex path.
    """

    def __init__(
        self,
        router: TTSRouter,
        candidates: list[ResolvedTtsCandidate],
        *,
        voice_id: str | None,
        fmt: AudioFormat,
        speed: float,
        request_id: str,
        provider_overrides: ProviderOverrides | None = None,
        retry: TtsSpecRetryLane | None = None,
        platform_defaults_off: bool = False,
        tenant_id: str | None = None,
    ) -> None:
        self._router = router
        self._platform_defaults_off = platform_defaults_off
        self._tenant_id = tenant_id
        self._retry = retry
        self._candidates = candidates
        self._voice_id = voice_id
        self._fmt = fmt
        self._speed = speed
        self._request_id = request_id
        self._overrides = provider_overrides
        self._locked: ResolvedTtsCandidate | None = None

    def _req(self, candidate: ResolvedTtsCandidate, sentence: str) -> SynthesisRequest:
        return self._router._request_for(
            candidate,
            text=sentence,
            voice_id=self._voice_id,
            fmt=self._fmt,
            speed=self._speed,
            request_id=self._request_id,
        )

    async def __call__(self, sentence: str) -> AsyncGenerator[AudioChunk, None]:
        r = self._router

        if self._locked is not None:
            locked = self._locked
            name = locked.engine or ""
            engine = r._engine_for(locked, self._overrides)
            if engine is None:  # pragma: no cover — the lock implies it built once
                raise AllProvidersUnavailableError(self._voice_id or "")
            metered = SynthesisAttempt(
                locked,
                engine,
                operation=OPERATION_DUPLEX,
                attempt=0,
                chars=len(sentence),
                device=r._device_for(name),
                request_id=self._request_id,
            )
            try:
                with track_model_inference(name):
                    async with aclosing(engine.synthesize(self._req(locked, sentence))) as stream:
                        async for chunk in stream:
                            metered.audio(chunk)
                            yield replace(
                                chunk, provider=name, connection_id=_connection_id(locked)
                            )
                metered.finish()
            except Exception as exc:
                metered.fail(exc)
                raise
            finally:
                metered.finish(STATUS_CANCELLED)
            return

        last_exc: Exception | None = None
        failed_from: str | None = None
        budget_stopped = False
        budget = _RetryBudget(self._retry)
        for index, candidate in enumerate(self._candidates):
            if index > 0 and not budget.allows_next_candidate():
                budget_stopped = True
                break
            name = candidate.engine or ""
            if r.breaker(r._breaker_name(candidate)).is_open():
                continue
            if failed_from is not None:
                TTS_FAILOVER.labels(from_provider=failed_from, to_provider=name).inc()
                failed_from = None
            engine = r._engine_for(candidate, self._overrides)
            if engine is None:
                continue
            breaker = r.breaker(r._breaker_name(candidate))
            req = self._req(candidate, sentence)
            attempt = 0
            while True:
                emitted = False
                started = time.perf_counter()
                metered = SynthesisAttempt(
                    candidate,
                    engine,
                    operation=OPERATION_DUPLEX,
                    attempt=attempt,
                    chars=len(sentence),
                    device=r._device_for(name),
                    request_id=self._request_id,
                )
                try:
                    with track_model_inference(name):
                        async with aclosing(engine.synthesize(req)) as stream:
                            async for chunk in stream:
                                metered.audio(chunk)
                                if not emitted:
                                    TTS_TTFA.labels(provider=name, locale=req.locale).observe(
                                        time.perf_counter() - started
                                    )
                                    emitted = True
                                    self._locked = candidate  # lock the whole stream to this candidate
                                yield replace(
                                    chunk, provider=name, connection_id=_connection_id(candidate)
                                )
                    metered.finish()
                    breaker.record_success()
                    return
                except Exception as exc:
                    metered.fail(exc)
                    breaker.record_failure()
                    TTS_PROVIDER_ERRORS.labels(provider=name, type=type(exc).__name__).inc()
                    last_exc = exc
                    if emitted:
                        raise  # audio already flowing — no mid-stream switch
                    delay = budget.retry_delay(exc, attempt, breaker)
                    if delay is not None:
                        attempt += 1
                        logger.warning("tts.retry", provider=name, attempt=attempt, delay_s=round(delay, 2))
                        await asyncio.sleep(delay)
                        continue
                    failed_from = name
                    break
                finally:
                    metered.finish(STATUS_CANCELLED)

        if self._platform_defaults_off and not budget_stopped:
            raise _platform_defaults_off(self._voice_id or "", self._tenant_id) from last_exc
        raise AllProvidersUnavailableError(self._voice_id or "") from last_exc
