"""TASK-1184 W0 (lane L-SYN) — the synthetic ASR engine for the CPU-only multi-node lab.

The engine returns deterministic text at a configurable realtime factor, loads no model and
needs no GPU. It exists so resilience experiments (E-2, E-4 to E-6, E-8, E-13 to E-15) can run
before any GPU is attached. Two properties outrank everything else here:

* it can NEVER be selected in production (the refusal tests), and
* it is not a catalogue entry: no spec, agent, tenant or seed can name it. Only the
  deployment switch ``STT_SYNTHETIC_ASR`` reaches it.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
import pytest

from stt.pipeline.dto import AiModelFormat, ModelRef
from stt.processors.asr_engines import ASR_FORMAT_TO_NAME, resolve_asr_engine
from stt.streaming.synthetic_asr import (
    ENV_VAR,
    SyntheticAsrAdapter,
    SyntheticAsrConfig,
    SyntheticAsrConfigError,
    SyntheticAsrInjectedError,
    SyntheticAsrRefusedError,
    parse_config,
    resolve_synthetic_asr,
    synthetic_loaded_model,
)

SR = 16_000
REPO_ROOT = Path(__file__).resolve().parents[4]

ENABLED = json.dumps({"realtime_factor": 0.1})


@pytest.fixture
def synthetic_registered() -> Any:
    """The spec is registered at import only when the switch is on; register it for one test."""
    from stt.processors.asr_capabilities import register_synthetic_engine
    from stt.processors.registry import get_registry

    registry = get_registry()
    was_registered = ("asr", "synthetic") in registry._specs
    register_synthetic_engine()
    yield
    if not was_registered:
        registry._specs.pop(("asr", "synthetic"), None)
        registry._loaded.pop(("asr", "synthetic"), None)


def _tone(seconds: float, freq: float = 220.0, amp: float = 0.3) -> np.ndarray:
    t = np.arange(int(seconds * SR)) / SR
    return (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def _env(**kw: str) -> dict[str, str]:
    return dict(kw)


# --------------------------------------------------------------------------------------
# Config parsing
# --------------------------------------------------------------------------------------


class TestParseConfig:
    def test_unset_means_disabled(self) -> None:
        assert parse_config(None) is None
        assert parse_config("") is None
        assert parse_config("   ") is None

    def test_minimal_config_needs_only_a_realtime_factor(self) -> None:
        cfg = parse_config(ENABLED)
        assert cfg == SyntheticAsrConfig(
            realtime_factor=0.1,
            jitter_ms=0.0,
            error_rate=0.0,
            stall_rate=0.0,
            stall_ms=0.0,
            seed=0,
        )

    def test_every_knob_is_read(self) -> None:
        cfg = parse_config(
            json.dumps(
                {
                    "realtime_factor": 0.25,
                    "jitter_ms": 40,
                    "error_rate": 0.1,
                    "stall_rate": 0.05,
                    "stall_ms": 3000,
                    "seed": 7,
                }
            )
        )
        assert cfg is not None
        assert (cfg.realtime_factor, cfg.jitter_ms, cfg.error_rate) == (0.25, 40.0, 0.1)
        assert (cfg.stall_rate, cfg.stall_ms, cfg.seed) == (0.05, 3000.0, 7)

    @pytest.mark.parametrize(
        "raw",
        [
            "not json",
            "[]",
            "{}",  # a realtime factor is required: there is no tuned default
            '{"realtime_factor": -1}',
            '{"realtime_factor": "fast"}',
            '{"realtime_factor": 0.1, "error_rate": 1.5}',
            '{"realtime_factor": 0.1, "stall_rate": -0.1}',
            '{"realtime_factor": 0.1, "jitter_ms": -5}',
            '{"realtime_factor": 0.1, "stall_rate": 0.5}',  # a stall rate with no stall length
            '{"realtime_factor": 0.1, "surprise": 1}',  # unknown keys are a typo, not a no-op
            '{"realtime_factor": true}',
        ],
    )
    def test_invalid_config_is_refused_by_name(self, raw: str) -> None:
        with pytest.raises(SyntheticAsrConfigError):
            parse_config(raw)


# --------------------------------------------------------------------------------------
# The production refusal (AC: never selectable in production)
# --------------------------------------------------------------------------------------


class TestProductionRefusal:
    @pytest.mark.parametrize(
        "environ",
        [
            _env(NODE_ENV="production"),
            _env(NODE_ENV="PRODUCTION"),
            _env(DEPLOYMENT_ENVIRONMENT="prod"),
            _env(DEPLOYMENT_ENVIRONMENT="production"),
            _env(DEPLOYMENT_ENVIRONMENT="staging"),
            # the base manifest sets NODE_ENV=production; a dev-looking label must not rescue it
            _env(NODE_ENV="production", DEPLOYMENT_ENVIRONMENT="dev"),
            _env(NODE_ENV="development", DEPLOYMENT_ENVIRONMENT="prod"),
            # an unknown name is DEPLOYED, exactly as stt.core.service_auth reads it
            _env(DEPLOYMENT_ENVIRONMENT="somewhere-else"),
            _env(NODE_ENV="prd"),
        ],
    )
    def test_enabled_in_a_deployed_environment_is_refused(self, environ: dict[str, str]) -> None:
        environ[ENV_VAR] = ENABLED
        with pytest.raises(SyntheticAsrRefusedError, match=ENV_VAR):
            resolve_synthetic_asr(environ)

    @pytest.mark.parametrize(
        "environ",
        [
            _env(),
            _env(NODE_ENV="development", DEPLOYMENT_ENVIRONMENT="dev"),
            _env(NODE_ENV="test"),
            _env(NODE_ENV="development", DEPLOYMENT_ENVIRONMENT="lab"),
            _env(DEPLOYMENT_ENVIRONMENT="local"),
        ],
    )
    def test_enabled_in_a_lab_or_dev_environment_resolves(self, environ: dict[str, str]) -> None:
        environ[ENV_VAR] = ENABLED
        cfg = resolve_synthetic_asr(environ)
        assert cfg is not None and cfg.realtime_factor == 0.1

    @pytest.mark.parametrize("env_name", ["production", "prod", "staging", "development"])
    def test_not_enabled_is_never_an_error(self, env_name: str) -> None:
        """Production without the switch is the normal case and must not be touched."""
        assert resolve_synthetic_asr(_env(NODE_ENV=env_name)) is None

    def test_default_reads_the_process_environment(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(ENV_VAR, ENABLED)
        monkeypatch.setenv("NODE_ENV", "production")
        monkeypatch.delenv("DEPLOYMENT_ENVIRONMENT", raising=False)
        with pytest.raises(SyntheticAsrRefusedError):
            resolve_synthetic_asr()

    def test_the_engine_itself_refuses_in_production(
        self, monkeypatch: pytest.MonkeyPatch, synthetic_registered: None
    ) -> None:
        """Defence in depth: even a caller that bypasses the session-manager hook cannot build it."""
        monkeypatch.setenv("NODE_ENV", "production")
        monkeypatch.delenv("DEPLOYMENT_ENVIRONMENT", raising=False)
        monkeypatch.delenv(ENV_VAR, raising=False)
        engine = resolve_asr_engine(AiModelFormat.SYNTHETIC)
        loaded = synthetic_loaded_model(SyntheticAsrConfig(realtime_factor=0.1))
        with pytest.raises(SyntheticAsrRefusedError):
            engine.make_streaming_callable(MagicMock(), loaded, MagicMock())

    def test_the_engine_refuses_when_the_switch_is_off_even_in_dev(
        self, monkeypatch: pytest.MonkeyPatch, synthetic_registered: None
    ) -> None:
        monkeypatch.setenv("NODE_ENV", "development")
        monkeypatch.delenv(ENV_VAR, raising=False)
        engine = resolve_asr_engine(AiModelFormat.SYNTHETIC)
        loaded = synthetic_loaded_model(SyntheticAsrConfig(realtime_factor=0.1))
        with pytest.raises(SyntheticAsrRefusedError):
            engine.make_streaming_callable(MagicMock(), loaded, MagicMock())

    def test_the_engine_builds_when_the_lab_switch_is_on(
        self, monkeypatch: pytest.MonkeyPatch, synthetic_registered: None
    ) -> None:
        monkeypatch.setenv("NODE_ENV", "development")
        monkeypatch.setenv(ENV_VAR, ENABLED)
        engine = resolve_asr_engine(AiModelFormat.SYNTHETIC)
        loaded = synthetic_loaded_model(SyntheticAsrConfig(realtime_factor=0.1))
        callable_ = engine.make_streaming_callable(MagicMock(), loaded, MagicMock())
        assert asyncio.iscoroutinefunction(callable_) or callable(callable_)

    def test_startup_validation_refuses_in_production(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """A pod that starts with the switch on in production must not come up at all."""
        from stt.streaming.synthetic_asr import validate_at_startup

        monkeypatch.setenv(ENV_VAR, ENABLED)
        monkeypatch.setenv("NODE_ENV", "production")
        with pytest.raises(SyntheticAsrRefusedError):
            validate_at_startup()


# --------------------------------------------------------------------------------------
# Not a catalogue entry
# --------------------------------------------------------------------------------------


class TestNotACatalogueEntry:
    def test_no_spec_can_name_it(self) -> None:
        for name in ("synthetic", "SYNTHETIC", "synthetic-asr"):
            with pytest.raises(ValueError, match="Unknown ASR engine"):
                ModelRef.from_value({"hf_model_id": "x", "engine": name})

    def test_it_is_not_a_prisma_model_format(self) -> None:
        schema = "\n".join(
            p.read_text() for p in (REPO_ROOT / "packages/database/src/prisma").rglob("*.prisma")
        )
        block = re.search(r"enum AiModelFormat \{(.*?)\}", schema, re.S)
        assert block is not None
        assert "SYNTHETIC" not in block.group(1).upper()

    def test_no_seed_or_catalogue_file_mentions_it(self) -> None:
        seed_dir = REPO_ROOT / "packages/database"
        offenders = [
            str(p.relative_to(REPO_ROOT))
            for p in seed_dir.rglob("*")
            if p.is_file()
            and "node_modules" not in p.parts
            and "seed" in "/".join(p.parts).lower()
            and p.suffix in {".ts", ".json", ".sql", ".yaml", ".yml"}
            and re.search(
                r"synthetic[-_ ]?asr|STT_SYNTHETIC_ASR", p.read_text(errors="ignore"), re.I
            )
        ]
        assert offenders == []

    def test_it_has_no_model_loader(self) -> None:
        from stt.models.cache import ModelCache

        assert ModelCache()._get_loader(AiModelFormat.SYNTHETIC) is None

    def test_it_is_not_in_the_language_mode_catalogue(self) -> None:
        from stt.pipeline.language_modes import CATALOG_ENGINES

        assert AiModelFormat.SYNTHETIC not in CATALOG_ENGINES

    def test_registered_as_the_synthetic_engine(self) -> None:
        assert ASR_FORMAT_TO_NAME[AiModelFormat.SYNTHETIC] == "synthetic"

    def test_the_registry_does_not_advertise_it_unless_the_switch_is_on(self) -> None:
        """`/health` lists registered engines: a production pod must not show a test engine."""
        env = {k: v for k, v in os.environ.items() if k != ENV_VAR}
        code = (
            "from stt.processors import asr_capabilities; "
            "from stt.processors.registry import get_registry; "
            "import sys; sys.exit(1 if 'synthetic' in get_registry().names('asr') else 0)"
        )
        import subprocess
        import sys

        env["PYTHONPATH"] = os.pathsep.join(sys.path)
        assert subprocess.run([sys.executable, "-c", code], env=env, check=False).returncode == 0
        env[ENV_VAR] = ENABLED
        assert subprocess.run([sys.executable, "-c", code], env=env, check=False).returncode == 1


# --------------------------------------------------------------------------------------
# The adapter
# --------------------------------------------------------------------------------------


class _Clock:
    """Records sleeps instead of waiting."""

    def __init__(self) -> None:
        self.sleeps: list[float] = []

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)


def _adapter(clock: _Clock, **cfg: Any) -> SyntheticAsrAdapter:
    base: dict[str, Any] = {"realtime_factor": 0.1}
    base.update(cfg)
    return SyntheticAsrAdapter(SyntheticAsrConfig(**base), sleep=clock.sleep)


class TestAdapter:
    async def test_text_is_deterministic_for_the_same_audio(self) -> None:
        clock = _Clock()
        a = await _adapter(clock)(_tone(3.0), SR)
        b = await _adapter(clock)(_tone(3.0), SR)
        assert a["text"] == b["text"] and a["text"]

    async def test_different_audio_gives_different_text(self) -> None:
        clock = _Clock()
        a = await _adapter(clock)(_tone(3.0, freq=220), SR)
        b = await _adapter(clock)(_tone(3.0, freq=440), SR)
        assert a["text"] != b["text"]

    async def test_a_longer_window_extends_the_shorter_one(self) -> None:
        """Streaming re-decodes a growing window; a stable prefix is what local agreement needs."""
        clock = _Clock()
        audio = _tone(4.0)
        short = (await _adapter(clock)(audio[: 2 * SR], SR))["text"].split()
        full = (await _adapter(clock)(audio, SR))["text"].split()
        assert len(full) > len(short) > 0
        assert full[: len(short)] == short

    async def test_silence_gives_no_text(self) -> None:
        clock = _Clock()
        out = await _adapter(clock)(np.zeros(2 * SR, dtype=np.float32), SR)
        assert out["text"] == "" and out["segments"] == [] and out["word_timestamps"] == []

    async def test_result_has_the_streaming_contract_shape(self) -> None:
        out = await _adapter(_Clock())(_tone(2.0), SR)
        assert set(out) >= {"text", "language", "word_timestamps", "segments"}
        words = out["word_timestamps"]
        assert [w["word"] for w in words] == out["text"].split()
        assert all(0.0 <= w["start"] < w["end"] <= 2.0 + 1e-6 for w in words)

    async def test_decode_time_is_audio_seconds_times_the_realtime_factor(self) -> None:
        clock = _Clock()
        await _adapter(clock, realtime_factor=0.5)(_tone(4.0), SR)
        assert clock.sleeps == [pytest.approx(2.0)]

    async def test_it_really_waits_when_not_given_a_clock(self) -> None:
        adapter = SyntheticAsrAdapter(SyntheticAsrConfig(realtime_factor=0.05))
        loop = asyncio.get_running_loop()
        t0 = loop.time()
        await adapter(_tone(2.0), SR)
        assert loop.time() - t0 >= 0.09

    async def test_jitter_is_bounded_and_seeded(self) -> None:
        c1, c2, c3 = _Clock(), _Clock(), _Clock()
        a1, a2 = _adapter(c1, jitter_ms=50, seed=3), _adapter(c2, jitter_ms=50, seed=3)
        a3 = _adapter(c3, jitter_ms=50, seed=4)
        for _ in range(20):
            await a1(_tone(1.0), SR)
            await a2(_tone(1.0), SR)
            await a3(_tone(1.0), SR)
        assert c1.sleeps == c2.sleeps != c3.sleeps
        assert all(0.1 <= s <= 0.1 + 0.05 + 1e-9 for s in c1.sleeps)
        assert len(set(c1.sleeps)) > 1

    async def test_error_rate_one_always_fails_and_zero_never_does(self) -> None:
        always = _adapter(_Clock(), error_rate=1.0)
        with pytest.raises(SyntheticAsrInjectedError):
            await always(_tone(1.0), SR)
        never = _adapter(_Clock(), error_rate=0.0)
        for _ in range(50):
            await never(_tone(1.0), SR)

    async def test_error_injection_is_seeded_and_proportionate(self) -> None:
        async def run(seed: int) -> list[bool]:
            adapter = _adapter(_Clock(), error_rate=0.3, seed=seed)
            out: list[bool] = []
            for _ in range(400):
                try:
                    await adapter(_tone(0.5), SR)
                    out.append(False)
                except SyntheticAsrInjectedError:
                    out.append(True)
            return out

        first, again, other = await run(1), await run(1), await run(2)
        assert first == again != other
        assert 0.2 < sum(first) / len(first) < 0.4

    async def test_stall_adds_the_stall_length(self) -> None:
        clock = _Clock()
        await _adapter(clock, stall_rate=1.0, stall_ms=2500)(_tone(1.0), SR)
        assert sum(clock.sleeps) == pytest.approx(2.6)
        assert max(clock.sleeps) >= 2.5

    async def test_it_loads_no_model_and_imports_no_ml_stack(self) -> None:
        loaded = synthetic_loaded_model(SyntheticAsrConfig(realtime_factor=0.1))
        assert loaded.format is AiModelFormat.SYNTHETIC
        assert loaded.model_slug == "synthetic-asr"
        assert loaded.memory_mb == 0
        import subprocess
        import sys

        code = (
            "import sys; import stt.streaming.synthetic_asr; "
            "bad=[m for m in ('torch','onnxruntime','faster_whisper','pywhispercpp','nemo') "
            "if m in sys.modules]; sys.exit(1 if bad else 0)"
        )
        env = {**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)}
        assert subprocess.run([sys.executable, "-c", code], env=env, check=False).returncode == 0


# --------------------------------------------------------------------------------------
# Wired into the live streaming path (session manager)
# --------------------------------------------------------------------------------------


def _manager() -> Any:
    from tests.unit.test_session_manager_model_wiring import _make_manager

    return _make_manager()


def _pipeline_config() -> Any:
    from tests.unit.test_session_manager_model_wiring import _make_pipeline_config

    return _make_pipeline_config()


class TestLiveStreamingWiring:
    async def test_the_lab_switch_replaces_the_asr_model_without_loading_one(
        self, monkeypatch: pytest.MonkeyPatch, synthetic_registered: None
    ) -> None:
        monkeypatch.setenv("NODE_ENV", "development")
        monkeypatch.setenv("DEPLOYMENT_ENVIRONMENT", "lab")
        monkeypatch.setenv(ENV_VAR, json.dumps({"realtime_factor": 0.0}))
        mgr = _manager()
        cache = AsyncMock()
        cache.get_or_load_from_ref = AsyncMock(side_effect=AssertionError("a model was loaded"))
        mgr._warm_and_pin_pipeline_models = AsyncMock(return_value=[])
        with (
            patch("stt.models.get_model_cache", return_value=cache),
            patch(
                "stt.streaming.session_manager._spec_model_config_of",
                return_value=MagicMock(format=AiModelFormat.WHISPER_CPP),
            ),
        ):
            asr, _prompt = await mgr._load_asr_pipeline(_pipeline_config(), "s-syn")
        cache.get_or_load_from_ref.assert_not_awaited()
        assert mgr._session_asr_formats["s-syn"] is AiModelFormat.SYNTHETIC
        out = await asr(_tone(2.0), SR)
        assert out["text"]

    async def test_without_the_switch_the_normal_load_path_runs(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.delenv(ENV_VAR, raising=False)
        mgr = _manager()
        model = MagicMock(model_slug="whisper-test", format=AiModelFormat.WHISPER_CPP)
        cache = AsyncMock()
        cache.get_or_load_from_ref = AsyncMock(return_value=model)
        mgr._warm_and_pin_pipeline_models = AsyncMock(return_value=[])
        mgr._make_asr_callable = lambda *a, **k: AsyncMock(return_value={"text": "real"})
        with (
            patch("stt.models.get_model_cache", return_value=cache),
            patch(
                "stt.streaming.session_manager._spec_model_config_of",
                return_value=MagicMock(format=AiModelFormat.WHISPER_CPP),
            ),
        ):
            await mgr._load_asr_pipeline(_pipeline_config(), "s-real")
        cache.get_or_load_from_ref.assert_awaited_once()

    async def test_session_creation_in_production_with_the_switch_on_is_refused(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setenv("NODE_ENV", "production")
        monkeypatch.delenv("DEPLOYMENT_ENVIRONMENT", raising=False)
        monkeypatch.setenv(ENV_VAR, ENABLED)
        mgr = _manager()
        cache = AsyncMock()
        mgr._warm_and_pin_pipeline_models = AsyncMock(return_value=[])
        with (
            patch("stt.models.get_model_cache", return_value=cache),
            patch(
                "stt.streaming.session_manager._spec_model_config_of",
                return_value=MagicMock(format=AiModelFormat.WHISPER_CPP),
            ),
            pytest.raises(SyntheticAsrRefusedError),
        ):
            await mgr._load_asr_pipeline(_pipeline_config(), "s-prod")
        cache.get_or_load_from_ref.assert_not_awaited()
