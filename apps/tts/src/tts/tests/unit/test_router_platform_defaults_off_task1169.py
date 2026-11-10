"""TASK-1169 (AC-9, AC-10) — a flagged chain that runs out names PLATFORM_DEFAULTS_OFF.

The gateway sets ``platform_defaults_off`` only when the tenant's "Follow platform defaults" switch
left the platform default out of the chain. When such a chain runs out (every candidate failed, or
none was left to try), the router raises ``PlatformDefaultsOffError`` — a subclass of
``AllProvidersUnavailableError``, so every existing handler still treats it as unavailable. A walk
the retry budget stopped keeps the plain error, and an unflagged request changes nothing.
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field

import pytest

import tts.routing.router as router_mod
from tts.core.config import Settings
from tts.providers.base import AudioChunk, ProviderRegistry, SynthesisRequest
from tts.routing.router import (
    PLATFORM_DEFAULTS_OFF_MESSAGE,
    AllProvidersUnavailableError,
    PlatformDefaultsOffError,
    TTSRouter,
)
from tts.spec import ResolvedTtsSpec
from tts.tests.fakes import candidate, spec


class _Transient(RuntimeError):
    transient = True


@dataclass
class _Engine:
    name: str
    fail: bool = True
    native_streaming: bool = True
    supported_locales: set[str] = field(default_factory=lambda: {"en-IN", "ml-IN"})
    is_configured: bool = True
    calls: int = 0

    async def health(self) -> bool:
        return True

    async def synthesize(self, req: SynthesisRequest) -> AsyncIterator[AudioChunk]:
        self.calls += 1
        if self.fail:
            raise RuntimeError(f"{self.name} down")
        yield AudioChunk(data=b"A", is_final=True)


class _Slow(_Engine):
    async def synthesize(self, req: SynthesisRequest) -> AsyncIterator[AudioChunk]:
        time.sleep(0.01)  # outlasts the 1 ms budget
        async for chunk in super().synthesize(req):
            yield chunk


@pytest.fixture(autouse=True)
def _no_real_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    async def sleep(_seconds: float) -> None:
        return None

    monkeypatch.setattr(router_mod.asyncio, "sleep", sleep)


@pytest.fixture(autouse=True)
def _registered_engines_serve(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(router_mod, "_build_spec_engine", lambda *_a, **_k: None)


def _router(*engines: _Engine) -> TTSRouter:
    registry = ProviderRegistry()
    for engine in engines:
        registry.register(engine.name, engine)
    return TTSRouter(registry, Settings(), cb_threshold=50)


def _spec(*names: str, budget_ms: int = 60000) -> ResolvedTtsSpec:
    head, *rest = [candidate(name, slug=name, version_id=name) for name in names]
    wire = spec(head, chain=rest).model_dump(by_alias=True, mode="json")
    wire["fallback"]["retry"] = {
        "batch": {"maxRetries": 0, "totalBudgetMs": budget_ms},
        "live": {"maxRetries": 0, "totalBudgetMs": budget_ms},
    }
    return ResolvedTtsSpec.model_validate(wire)


async def _speak(router: TTSRouter, resolved: ResolvedTtsSpec, **kwargs) -> list[bytes]:
    return [c.data async for c in router.synthesize(spec=resolved, text="hello", **kwargs)]


def _chain(router: TTSRouter, resolved: ResolvedTtsSpec, **kwargs) -> router_mod._ChainSynthesizer:
    return router_mod._ChainSynthesizer(
        router,
        [resolved.primary, *resolved.fallback.chain],
        voice_id=None,
        fmt=router_mod.AudioFormat.PCM,
        speed=1.0,
        request_id="r",
        retry=resolved.fallback.retry.live if resolved.fallback.retry else None,
        **kwargs,
    )


class TestSynthesize:
    @pytest.mark.asyncio
    async def test_a_flagged_chain_where_every_candidate_failed_raises_the_named_error(self) -> None:
        a, b = _Engine("a"), _Engine("b")
        with pytest.raises(PlatformDefaultsOffError) as info:
            await _speak(_router(a, b), _spec("a", "b"), platform_defaults_off=True)
        assert isinstance(info.value, AllProvidersUnavailableError)
        assert str(info.value) == PLATFORM_DEFAULTS_OFF_MESSAGE
        assert a.calls == 1 and b.calls == 1

    @pytest.mark.asyncio
    async def test_a_flagged_chain_with_every_breaker_open_raises_the_named_error(self) -> None:
        router = _router(_Engine("a"))
        resolved = _spec("a")
        breaker = router.breaker(router._breaker_name(resolved.primary))
        for _ in range(60):
            breaker.record_failure()
        with pytest.raises(PlatformDefaultsOffError):
            await _speak(router, resolved, platform_defaults_off=True)

    @pytest.mark.asyncio
    async def test_a_flagged_chain_with_no_buildable_engine_raises_the_named_error(self) -> None:
        with pytest.raises(PlatformDefaultsOffError):
            await _speak(_router(), _spec("a"), platform_defaults_off=True)

    @pytest.mark.asyncio
    async def test_without_the_flag_the_plain_error_stays(self) -> None:
        with pytest.raises(AllProvidersUnavailableError) as info:
            await _speak(_router(_Engine("a")), _spec("a"))
        assert not isinstance(info.value, PlatformDefaultsOffError)

    @pytest.mark.asyncio
    async def test_a_budget_stop_is_not_platform_defaults_off(self) -> None:
        first, second = _Slow("a"), _Engine("b", fail=False)
        with pytest.raises(AllProvidersUnavailableError) as info:
            await _speak(_router(first, second), _spec("a", "b", budget_ms=1), platform_defaults_off=True)
        assert not isinstance(info.value, PlatformDefaultsOffError)
        assert second.calls == 0

    @pytest.mark.asyncio
    async def test_a_flagged_chain_that_serves_is_unchanged(self) -> None:
        assert await _speak(_router(_Engine("a", fail=False)), _spec("a"), platform_defaults_off=True) == [b"A"]


class TestStreamingChain:
    @pytest.mark.asyncio
    async def test_a_flagged_sentence_chain_where_every_candidate_failed_raises_the_named_error(self) -> None:
        resolved = _spec("a", "b")
        synth = _chain(_router(_Engine("a"), _Engine("b")), resolved, platform_defaults_off=True)
        with pytest.raises(PlatformDefaultsOffError):
            async for _ in synth("hello"):
                pass

    @pytest.mark.asyncio
    async def test_a_flagged_sentence_chain_with_every_breaker_open_raises_the_named_error(self) -> None:
        router = _router(_Engine("a"))
        resolved = _spec("a")
        breaker = router.breaker(router._breaker_name(resolved.primary))
        for _ in range(60):
            breaker.record_failure()
        synth = _chain(router, resolved, platform_defaults_off=True)
        with pytest.raises(PlatformDefaultsOffError):
            async for _ in synth("hello"):
                pass

    @pytest.mark.asyncio
    async def test_an_unflagged_sentence_chain_keeps_the_plain_error(self) -> None:
        synth = _chain(_router(_Engine("a")), _spec("a"))
        with pytest.raises(AllProvidersUnavailableError) as info:
            async for _ in synth("hello"):
                pass
        assert not isinstance(info.value, PlatformDefaultsOffError)

    @pytest.mark.asyncio
    async def test_a_budget_stop_on_the_sentence_chain_is_not_platform_defaults_off(self) -> None:
        second = _Engine("b", fail=False)
        synth = _chain(_router(_Slow("a"), second), _spec("a", "b", budget_ms=1), platform_defaults_off=True)
        with pytest.raises(AllProvidersUnavailableError) as info:
            async for _ in synth("hello"):
                pass
        assert not isinstance(info.value, PlatformDefaultsOffError)
        assert second.calls == 0

    def test_stream_with_no_buildable_engine_and_the_flag_raises_the_named_error(self) -> None:
        with pytest.raises(PlatformDefaultsOffError):
            _router().stream(spec=_spec("a"), platform_defaults_off=True)

    def test_stream_with_no_buildable_engine_and_no_flag_keeps_the_old_error(self) -> None:
        with pytest.raises(AllProvidersUnavailableError) as info:
            _router().stream(spec=_spec("a"))
        assert not isinstance(info.value, PlatformDefaultsOffError)
