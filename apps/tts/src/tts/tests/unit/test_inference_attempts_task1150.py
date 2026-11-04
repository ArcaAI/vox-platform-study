"""TASK-1150 (AC-29, AC-30, AC-31) — one attempt row per candidate attempt, characters in, bytes out."""

from __future__ import annotations

import dataclasses
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
import structlog.contextvars
from hope_obs.inference_attempt import InferenceAttempt

import tts.routing.router as router_mod
from tts.core import inference_attempts
from tts.core.config import Settings
from tts.providers.base import AudioChunk, CredentialPosture, ProviderRegistry, SynthesisRequest
from tts.routing.attempt_meter import compute_fields
from tts.routing.router import AllProvidersUnavailableError, TTSRouter, _ChainSynthesizer
from tts.spec import ResolvedTtsSpec
from tts.tests.fakes import candidate, spec

SECRET = "SECRET-PATIENT-MRN-0042"
TENANT = "11111111-1111-1111-1111-111111111111"


class _Transient(RuntimeError):
    transient = True


@dataclass
class _Engine:
    name: str
    failures: list[Exception] = field(default_factory=list)
    native_streaming: bool = True
    supported_locales: set[str] = field(default_factory=lambda: {"en-IN", "ml-IN", "en"})
    is_configured: bool = True
    credential_posture: CredentialPosture = CredentialPosture.SELF_HOST

    async def health(self) -> bool:
        return True

    async def synthesize(self, req: SynthesisRequest) -> AsyncIterator[AudioChunk]:
        if self.failures:
            raise self.failures.pop(0)
        yield AudioChunk(data=b"AB", is_final=False)
        yield AudioChunk(data=b"CDE", is_final=True)


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


@pytest.fixture(autouse=True)
def _environment(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(router_mod, "_build_spec_engine", lambda *_a, **_k: None)
    monkeypatch.setattr(router_mod.asyncio, "sleep", AsyncMock())
    # What the request middleware binds from `X-Tenant-Id`.
    with structlog.contextvars.bound_contextvars(tenantId=TENANT):
        yield


def _router(*engines: _Engine) -> TTSRouter:
    registry = ProviderRegistry()
    for engine in engines:
        registry.register(engine.name, engine)
    return TTSRouter(registry, Settings(), cb_threshold=50)


async def _synthesize(router: TTSRouter, resolved: ResolvedTtsSpec) -> list[AudioChunk]:
    return [
        chunk
        async for chunk in router.synthesize(
            spec=resolved, text=f"say {SECRET}", request_id="req-1"
        )
    ]


def _no_content(row: InferenceAttempt) -> None:
    for item in dataclasses.fields(row):
        assert SECRET not in str(getattr(row, item.name)), item.name


class TestSynthesize:
    async def test_a_clean_call_is_one_row_with_chars_in_and_bytes_out(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _synthesize(_router(_Engine("kokoro")), spec(candidate("kokoro")))
        assert len(rows) == 1
        row = rows[0]
        assert (row.service, row.operation, row.request_id) == ("tts", "synthesize", "req-1")
        assert (row.status, row.attempt, row.tier, row.candidate_kind) == ("ok", 0, 1, "primary")
        assert row.tenant_id == TENANT
        assert row.request_chars == len(f"say {SECRET}")
        assert row.response_bytes == 5
        assert row.ttft_ms is not None
        assert (row.locality, row.funding_tier, row.deployment) == (
            "local",
            "platform",
            "SELF_HOSTED",
        )
        _no_content(row)

    async def test_a_failed_candidate_then_the_next_are_two_rows(
        self, rows: list[InferenceAttempt]
    ) -> None:
        resolved = spec(
            candidate("kokoro"),
            chain=[
                candidate("azure", kind="platform-default", base_url="https://a.example.org:443/x")
            ],
        )
        router = _router(
            _Engine("kokoro", failures=[RuntimeError(SECRET)]),
            _Engine("azure", credential_posture=CredentialPosture.BYOK),
        )
        await _synthesize(router, resolved)
        assert [(row.provider, row.status) for row in rows] == [("kokoro", "error"), ("azure", "ok")]
        assert rows[0].error_class == "RuntimeError"
        assert rows[0].response_bytes == 0
        assert (rows[1].tier, rows[1].candidate_kind) == (3, "platform-default")
        assert (rows[1].locality, rows[1].endpoint_host) == ("cloud", "a.example.org")
        for row in rows:
            _no_content(row)

    async def test_every_exhausted_candidate_leaves_its_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        router = _router(_Engine("kokoro", failures=[RuntimeError(SECRET)]))
        with pytest.raises(AllProvidersUnavailableError):
            await _synthesize(router, spec(candidate("kokoro")))
        assert [row.status for row in rows] == ["error"]

    async def test_a_reader_that_stops_early_leaves_a_cancelled_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        stream = _router(_Engine("kokoro")).synthesize(
            spec=spec(candidate("kokoro")), text="hello"
        )
        await stream.__anext__()
        await stream.aclose()
        assert [row.status for row in rows] == ["cancelled"]

    async def test_a_recorder_that_raises_changes_nothing(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def _boom(_: InferenceAttempt) -> None:
            raise RuntimeError("recorder down")

        monkeypatch.setattr(inference_attempts, "record_attempt", _boom)
        chunks = await _synthesize(
            _router(_Engine("kokoro")), spec(candidate("kokoro"))
        )
        assert len(chunks) == 2


class TestDuplex:
    async def test_each_sentence_attempt_is_a_row_once_locked_too(
        self, rows: list[InferenceAttempt]
    ) -> None:
        router = _router(_Engine("kokoro"))
        chain = _ChainSynthesizer(
            router,
            [candidate("kokoro")],
            voice_id=None,
            fmt=router_mod.AudioFormat.PCM,
            speed=1.0,
            request_id="req-2",
        )
        for sentence in ("one sentence.", "two."):
            async for _ in chain(sentence):
                pass
        assert [(row.operation, row.status, row.request_chars) for row in rows] == [
            ("synthesize.duplex", "ok", len("one sentence.")),
            ("synthesize.duplex", "ok", len("two.")),
        ]

    async def test_a_native_duplex_engine_is_one_row_when_the_stream_ends(
        self, rows: list[InferenceAttempt]
    ) -> None:
        class _Stream:
            async def push_text(self, text: str) -> None: ...
            async def flush(self) -> None: ...
            async def end_input(self) -> None: ...
            async def aclose(self) -> None: ...
            async def __aiter__(self) -> AsyncIterator[AudioChunk]:
                yield AudioChunk(data=b"PCM", is_final=True)

        class _Native(_Engine):
            def open_stream(self, req: SynthesisRequest) -> Any:
                return _Stream()

        router = _router(_Native("kokoro"))
        with patch.object(router_mod, "DuplexTTSEngine", _Native):
            stream = router.stream(spec=spec(candidate("kokoro")))
        await stream.push_text(f"say {SECRET}")
        chunks = [chunk async for chunk in stream]
        assert len(chunks) == 1
        await stream.aclose()
        assert len(rows) == 1
        assert (rows[0].status, rows[0].request_chars, rows[0].response_bytes) == (
            "ok",
            len(f"say {SECRET}"),
            3,
        )
        _no_content(rows[0])


class TestCompute:
    """OD-13: `enums.prisma:605-609`. Occupancy is labelled; a guess is not written."""

    def test_a_platform_engine_reports_occupancy_on_its_configured_device(self) -> None:
        assert compute_fields("platform", "local", "cuda:0", 2.0) == {
            "gpu_seconds": 2.0,
            "gpu_source": "apportioned",
        }
        assert compute_fields("platform", "local", "cpu", 2.0) == {
            "cpu_seconds": 2.0,
            "cpu_source": "apportioned",
        }

    @pytest.mark.parametrize(
        ("funding", "locality", "device"),
        [
            ("platform", "cloud", "cuda"),  # a cloud vendor
            ("tenant", "local", "cuda"),  # a tenant's own endpoint
            ("platform", "local", None),  # a device nobody configured
            ("platform", "local", "auto"),  # a device nobody resolved
        ],
    )
    def test_nothing_else_claims_a_figure(
        self, funding: str, locality: str, device: str | None
    ) -> None:
        assert compute_fields(funding, locality, device, 2.0) == {}

    async def test_the_row_carries_memory_as_unavailable(
        self, rows: list[InferenceAttempt]
    ) -> None:
        await _synthesize(_router(_Engine("kokoro")), spec(candidate("kokoro")))
        assert (rows[0].memory_mb, rows[0].memory_source) == (None, "unavailable")


class TestEmitter:
    def test_a_missing_token_disables_emission_with_one_warning(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        configured: list[Any] = []
        warnings: list[str] = []
        monkeypatch.setattr(
            inference_attempts, "configure_attempt_emitter", lambda **kw: configured.append(kw)
        )
        monkeypatch.setattr(
            inference_attempts.logger, "warning", lambda event, **_: warnings.append(event)
        )
        inference_attempts.start_attempt_emitter(gateway_url="http://gw", service_token="")
        assert configured == []
        assert warnings == ["tts.inference_attempts.disabled"]

    def test_the_lifespan_starts_and_stops_it(self) -> None:
        from fastapi.testclient import TestClient

        from tts.main import create_app

        with (
            patch.object(inference_attempts, "start_attempt_emitter") as start,
            patch.object(inference_attempts, "shutdown_attempt_emitter") as stop,
        ):
            with TestClient(create_app(Settings())):
                start.assert_called_once()
            stop.assert_called_once()
