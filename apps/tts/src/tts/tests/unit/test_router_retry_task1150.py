"""TASK-1150 (OD-5, OD-6, AC-22, AC-23, AC-27) — a candidate gets its retries, then the chain walks on.

Only an error the adapter marks transient is retried. An engine that says nothing keeps its single
attempt, and a spec with no retry policy behaves exactly as it did.
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field

import pytest

import tts.routing.router as router_mod
from tts.core.config import Settings
from tts.providers.base import AudioChunk, ProviderRegistry, SynthesisRequest
from tts.routing.router import AllProvidersUnavailableError, TTSRouter
from tts.spec import ResolvedTtsSpec
from tts.tests.fakes import candidate, spec


class _Transient(RuntimeError):
    transient = True


class _Rejected(RuntimeError):
    transient = False


@dataclass
class _Engine:
    name: str
    failures: list[Exception] = field(default_factory=list)
    native_streaming: bool = True
    supported_locales: set[str] = field(default_factory=lambda: {"en-IN", "ml-IN"})
    is_configured: bool = True
    calls: int = 0

    async def health(self) -> bool:
        return True

    async def synthesize(self, req: SynthesisRequest) -> AsyncIterator[AudioChunk]:
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        yield AudioChunk(data=b"A", is_final=True)


@pytest.fixture(autouse=True)
def _no_real_wait(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    slept: list[float] = []

    async def sleep(seconds: float) -> None:
        slept.append(seconds)

    monkeypatch.setattr(router_mod.asyncio, "sleep", sleep)
    return slept


@pytest.fixture(autouse=True)
def _registered_engines_serve(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(router_mod, "_build_spec_engine", lambda *_a, **_k: None)


def _router(*engines: _Engine) -> TTSRouter:
    registry = ProviderRegistry()
    for engine in engines:
        registry.register(engine.name, engine)
    return TTSRouter(registry, Settings(), cb_threshold=50)


def _spec(*names: str, max_retries: int = 2, budget_ms: int = 60000) -> ResolvedTtsSpec:
    head, *rest = [candidate(name, slug=name, version_id=name) for name in names]
    base = spec(head, chain=rest)
    retry = {
        "batch": {"maxRetries": max_retries, "totalBudgetMs": budget_ms},
        "live": {"maxRetries": 1, "totalBudgetMs": budget_ms},
    }
    wire = base.model_dump(by_alias=True, mode="json")
    wire["fallback"]["retry"] = retry
    return ResolvedTtsSpec.model_validate(wire)


async def _speak(router: TTSRouter, resolved: ResolvedTtsSpec) -> list[str | None]:
    return [chunk.provider async for chunk in router.synthesize(spec=resolved, text="hello")]


class TestWire:
    def test_the_retry_block_round_trips_and_is_omitted_when_absent(self) -> None:
        resolved = _spec("a")
        assert resolved.fallback.retry is not None
        assert resolved.fallback.retry.batch.max_retries == 2
        assert resolved.model_dump(by_alias=True, mode="json")["fallback"]["retry"]["live"]["maxRetries"] == 1
        assert "retry" not in spec(candidate()).model_dump(by_alias=True, mode="json")["fallback"]

    @pytest.mark.parametrize("kind", ["tenant-default", "platform-default"])
    def test_the_task_default_kinds_are_on_the_wire(self, kind: str) -> None:
        assert candidate(kind=kind).kind == kind


class TestSynthesize:
    @pytest.mark.asyncio
    async def test_a_transient_failure_is_retried_on_the_same_engine(self) -> None:
        engine = _Engine("a", failures=[_Transient("503")])
        assert await _speak(_router(engine), _spec("a")) == ["a"]
        assert engine.calls == 2

    @pytest.mark.asyncio
    async def test_retries_are_bounded_then_the_chain_walks_on(self) -> None:
        first = _Engine("a", failures=[_Transient("503") for _ in range(9)])
        second = _Engine("b")
        assert await _speak(_router(first, second), _spec("a", "b", max_retries=2)) == ["b"]
        assert first.calls == 3

    @pytest.mark.asyncio
    async def test_a_deterministic_failure_moves_on_at_once(self) -> None:
        first = _Engine("a", failures=[_Rejected("422")])
        second = _Engine("b")
        assert await _speak(_router(first, second), _spec("a", "b")) == ["b"]
        assert first.calls == 1

    @pytest.mark.asyncio
    async def test_an_error_that_says_nothing_is_not_retried(self) -> None:
        first = _Engine("a", failures=[RuntimeError("unknown")])
        second = _Engine("b")
        assert await _speak(_router(first, second), _spec("a", "b")) == ["b"]
        assert first.calls == 1

    @pytest.mark.asyncio
    async def test_no_retry_policy_means_one_attempt(self) -> None:
        first = _Engine("a", failures=[_Transient("503")])
        second = _Engine("b")
        resolved = spec(candidate("a", slug="a"), chain=[candidate("b", slug="b")])
        assert await _speak(_router(first, second), resolved) == ["b"]
        assert first.calls == 1

    @pytest.mark.asyncio
    async def test_a_speech_stream_runs_on_the_live_lane(self) -> None:
        """The setting says a speech stream is live; a whole-file answer is batch work."""
        wire = _spec("a", "b", max_retries=5).model_dump(by_alias=True, mode="json")
        wire["fallback"]["retry"]["live"] = {"maxRetries": 0, "totalBudgetMs": 60000}
        resolved = ResolvedTtsSpec.model_validate(wire)

        first = _Engine("a", failures=[_Transient("503") for _ in range(9)])
        second = _Engine("b")
        got = [
            chunk.provider
            async for chunk in _router(first, second).synthesize(
                spec=resolved, text="hello", live=True
            )
        ]
        assert got == ["b"]
        assert first.calls == 1

    @pytest.mark.asyncio
    async def test_a_spent_budget_starts_nothing_more_and_fails_by_name(self) -> None:
        class _Slow(_Engine):
            async def synthesize(self, req: SynthesisRequest) -> AsyncIterator[AudioChunk]:
                time.sleep(0.01)  # outlasts the 1 ms budget
                async for chunk in super().synthesize(req):
                    yield chunk

        first = _Slow("a", failures=[_Transient("503") for _ in range(9)])
        second = _Engine("b")
        with pytest.raises(AllProvidersUnavailableError):
            await _speak(_router(first, second), _spec("a", "b", budget_ms=1))
        assert first.calls == 1
        assert second.calls == 0


class TestStreamingSynth:
    @pytest.mark.asyncio
    async def test_the_duplex_path_retries_before_the_first_frame_on_the_live_lane(self) -> None:
        engine = _Engine("a", failures=[_Transient("503"), _Transient("503")])
        second = _Engine("b")
        stream_spec = _spec("a", "b", max_retries=3)
        chunks = []
        synth = router_mod._ChainSynthesizer(
            _router(engine, second),
            [stream_spec.primary, *stream_spec.fallback.chain],
            voice_id=None,
            fmt=router_mod.AudioFormat.PCM,
            speed=1.0,
            request_id="r",
            retry=stream_spec.fallback.retry.live,
        )
        async for chunk in synth("hello"):
            chunks.append(chunk.provider)
        # Live lane: one retry, so two attempts on `a`, then `b`.
        assert engine.calls == 2
        assert chunks == ["b"]
