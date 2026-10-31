"""BUG-058 OD-3 + BUG-088 OD-1/OD-2 — per-model batch poll cadence and realtime capability.

Both ride ``AiModel._metadata.asr`` → ``ResolvedAsrSpec.models.asr.metadata`` →
``InferenceConfig``:

* ``batchPollIntervalSec`` / ``batchPollMaxIntervalSec`` / ``batchDeadlineMarginSec`` —
  the Sarvam async batch job's poll cadence and deadline margin (tuning: absent falls back
  to the client's named constants);
* ``supportsRealtime`` — whether an OPENAI-format endpoint speaks the Realtime WebSocket.
  Absent = REST-only (OD-2), so a self-hosted OpenAI-compatible server never gets a
  ``/v1/realtime`` connection.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
import pytest
from pydantic import SecretStr, ValidationError

from stt.models.base_loader import LoadedModel
from stt.models.cloud_asr import CloudRestConfig
from stt.pipeline.dto import AiModelFormat, InferenceConfig
from stt.pipeline.spec import ResolvedAsrSpec, pipeline_spec_from_resolved
from stt.processors.asr_engines import OpenAIEngine
from stt.transcription import sarvam_batch
from stt.transcription.workers import job_context as jc

CASE = "cloudBatchCadenceAndRealtime"


def _fixture() -> dict[str, Any]:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "tests" / "contracts" / "resolved-asr-spec.fixture.json"
        if candidate.is_file():
            return json.loads(candidate.read_text())
    raise AssertionError("shared ResolvedAsrSpec contract fixture not found")


FIXTURE = _fixture()


class TestTheContract:
    def test_the_metadata_fields_reach_the_inference_config(self) -> None:
        spec = ResolvedAsrSpec.model_validate(FIXTURE[CASE]["expected"])
        meta = spec.models.asr.metadata
        assert meta is not None
        assert (
            meta.batch_poll_interval_sec,
            meta.batch_poll_max_interval_sec,
            meta.batch_deadline_margin_sec,
            meta.supports_realtime,
        ) == (3.0, 20.0, 10.0, True)

        pipeline, _ = pipeline_spec_from_resolved(spec)
        inference = pipeline.inference
        assert inference.batch_poll_interval_sec == 3.0
        assert inference.batch_poll_max_interval_sec == 20.0
        assert inference.batch_deadline_margin_sec == 10.0
        assert inference.supports_realtime is True

    def test_absent_fields_keep_the_runtime_defaults(self) -> None:
        spec = ResolvedAsrSpec.model_validate(FIXTURE["platformDefault"]["expected"])
        inference = pipeline_spec_from_resolved(spec)[0].inference
        assert inference.batch_poll_interval_sec is None
        assert inference.batch_poll_max_interval_sec is None
        assert inference.batch_deadline_margin_sec is None
        assert inference.supports_realtime is False  # OD-2: absent = REST-only

    @pytest.mark.parametrize(
        ("field", "value"),
        [("supportsRealtime", "yes"), ("batchPollIntervalSec", "fast")],
    )
    def test_a_malformed_value_is_a_contract_drift(self, field: str, value: object) -> None:
        raw = json.loads(json.dumps(FIXTURE[CASE]["expected"]))
        raw["models"]["asr"]["metadata"][field] = value
        with pytest.raises(ValidationError):
            ResolvedAsrSpec.model_validate(raw)


# =============================================================================
# BUG-088 — OpenAIEngine only opens the Realtime socket when the model declares it
# =============================================================================


def _openai_model(base_url: str) -> LoadedModel:
    return LoadedModel(
        model_id="m1",
        model_slug="openai-compatible",
        model=CloudRestConfig(
            provider="openai",
            api_key=SecretStr("sk-test"),
            base_url=base_url,
            model_name="openai/whisper-large-v3-turbo",
        ),
        format=AiModelFormat.OPENAI,
        device="cloud",
    )


class TestOpenAIRealtimeCapability:
    @pytest.mark.parametrize("supports_realtime", [False, None])
    def test_a_rest_only_endpoint_gets_no_duplex_session(self, supports_realtime) -> None:
        """The reporter's setup: `vllm serve` behind a custom base_url, OPENAI format."""
        config = InferenceConfig()
        if supports_realtime is not None:
            config.supports_realtime = supports_realtime
        factory = MagicMock(name="make_openai_duplex_session")
        with patch("stt.processors.asr_engines._resolve_duplex_factory", return_value=factory):
            session = OpenAIEngine().make_streaming_session(
                MagicMock(), _openai_model("http://192.168.112.2:9000/v1"), config
            )
        assert session is None
        factory.assert_not_called()  # never builds a /v1/realtime socket

    def test_a_realtime_capable_model_keeps_the_duplex_session(self) -> None:
        config = InferenceConfig(supports_realtime=True)
        sentinel = object()
        factory = MagicMock(return_value=sentinel)
        model = _openai_model("https://api.openai.com/v1")
        with patch("stt.processors.asr_engines._resolve_duplex_factory", return_value=factory):
            session = OpenAIEngine().make_streaming_session(MagicMock(), model, config)
        assert session is sentinel
        factory.assert_called_once_with(model, config, task="transcribe")

    def test_the_rest_callable_still_serves_the_rest_only_endpoint(self) -> None:
        manager = MagicMock()
        model = _openai_model("http://192.168.112.2:9000/v1")
        OpenAIEngine().make_streaming_callable(manager, model, InferenceConfig())
        manager._make_openai_callable.assert_called_once()


# =============================================================================
# BUG-058 OD-3 — the Sarvam poll cadence comes from the model, constants are the floor
# =============================================================================


def _sarvam_model() -> LoadedModel:
    return LoadedModel(
        model_id="m1",
        model_slug="sarvam-saaras-v4",
        model=CloudRestConfig(
            provider="sarvam",
            api_key=SecretStr("k"),
            base_url="https://api.sarvam.example",
            model_name="saaras:v4",
        ),
        format=AiModelFormat.SARVAM,
        device="cloud",
    )


async def _route(config: Any) -> AsyncMock:
    from stt.transcription.batch_service import BatchTranscriptionService

    service = BatchTranscriptionService.__new__(BatchTranscriptionService)
    batch = AsyncMock(return_value={"text": "x", "segments": [], "word_timestamps": []})
    with (
        patch("stt.transcription.sarvam_batch.sarvam_batch_transcribe", batch),
        patch(
            "stt.transcription.batch_service.get_settings",
            return_value=MagicMock(transcription_timeout_seconds=600),
        ),
        patch.object(jc, "job_time_remaining", return_value=600.0),
    ):
        await service._run_sarvam_inference(
            np.zeros(16000 * 75, dtype=np.float32), 16000, _sarvam_model(), config
        )
    return batch


class TestSarvamCadenceFromTheModel:
    @pytest.mark.asyncio
    async def test_the_model_cadence_is_used(self) -> None:
        config = SimpleNamespace(
            language="ml",
            max_decode_window_sec=30.0,
            batch_poll_interval_sec=3.0,
            batch_poll_max_interval_sec=20.0,
            batch_deadline_margin_sec=10.0,
        )
        kwargs = (await _route(config)).await_args.kwargs
        assert kwargs["poll_initial_s"] == 3.0
        assert kwargs["poll_max_s"] == 20.0
        assert kwargs["deadline_s"] == 600.0 - 10.0

    @pytest.mark.asyncio
    async def test_absent_fields_fail_safe_to_the_named_constants(self) -> None:
        config = SimpleNamespace(
            language="ml",
            max_decode_window_sec=30.0,
            batch_poll_interval_sec=None,
            batch_poll_max_interval_sec=None,
            batch_deadline_margin_sec=None,
        )
        kwargs = (await _route(config)).await_args.kwargs
        assert kwargs["poll_initial_s"] == sarvam_batch.POLL_INITIAL_S
        assert kwargs["poll_max_s"] == sarvam_batch.POLL_MAX_S
        assert kwargs["deadline_s"] == 600.0 - sarvam_batch.DEADLINE_MARGIN_S


# =============================================================================
# BUG-058 OD-3 review — the cadence bounds mirror the TS DTO exactly, at parse AND in the client
# =============================================================================


class TestCadenceBounds:
    def test_the_python_table_mirrors_the_ts_ranges(self) -> None:
        """Same literal as `asr-model-profile.bug088-od3.test.ts` asserts for
        `AI_MODEL_ASR_PROFILE_BATCH_RANGES`; a change on one side must change both."""
        from stt.pipeline.spec import ASR_PROFILE_BATCH_RANGES

        assert ASR_PROFILE_BATCH_RANGES == {
            "batch_poll_interval_sec": (1.0, 60.0),
            "batch_poll_max_interval_sec": (1.0, 300.0),
            "batch_deadline_margin_sec": (0.0, 300.0),
        }

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("batchPollIntervalSec", 0),
            ("batchPollIntervalSec", 0.5),
            ("batchPollIntervalSec", 61),
            ("batchPollMaxIntervalSec", 0),
            ("batchPollMaxIntervalSec", 301),
            ("batchDeadlineMarginSec", -1),
            ("batchDeadlineMarginSec", 301),
        ],
    )
    def test_an_out_of_range_value_is_refused_at_spec_parse(self, field: str, value: float) -> None:
        raw = json.loads(json.dumps(FIXTURE[CASE]["expected"]))
        raw["models"]["asr"]["metadata"][field] = value
        with pytest.raises(ValidationError):
            ResolvedAsrSpec.model_validate(raw)

    @pytest.mark.parametrize(
        ("field", "value"),
        [
            ("batchPollIntervalSec", 1),
            ("batchPollIntervalSec", 60),
            ("batchPollMaxIntervalSec", 300),
            ("batchDeadlineMarginSec", 0),
        ],
    )
    def test_the_bounds_themselves_are_accepted(self, field: str, value: float) -> None:
        raw = json.loads(json.dumps(FIXTURE[CASE]["expected"]))
        raw["models"]["asr"]["metadata"][field] = value
        ResolvedAsrSpec.model_validate(raw)

    @pytest.mark.asyncio
    async def test_a_zero_from_an_unvalidated_config_is_clamped_before_the_client(self) -> None:
        config = SimpleNamespace(
            language="ml",
            max_decode_window_sec=30.0,
            batch_poll_interval_sec=0.0,
            batch_poll_max_interval_sec=0.0,
            batch_deadline_margin_sec=-5.0,
        )
        kwargs = (await _route(config)).await_args.kwargs
        assert kwargs["poll_initial_s"] == 1.0
        assert kwargs["poll_max_s"] == 1.0
        assert kwargs["deadline_s"] == 600.0  # margin clamped to 0

    @pytest.mark.asyncio
    async def test_the_client_never_sleeps_less_than_the_floor(self) -> None:
        """Defence in depth: a direct caller passing 0 must not spin against the vendor."""
        import httpx

        from tests.unit.transcription.test_sarvam_batch_bug058 import (  # type: ignore[import-not-found]
            FakeClock,
            FakeSarvam,
            _config,
            public_resolver,
        )

        fake = FakeSarvam(states=["Pending", "Pending", "Running", "Completed"])
        clock = FakeClock()
        await sarvam_batch.sarvam_batch_transcribe(
            _config(),
            np.zeros(16000 * 40, dtype=np.float32),
            16000,
            "ml",
            deadline_s=600.0,
            poll_initial_s=0.0,
            poll_max_s=0.0,
            transport=httpx.MockTransport(fake.handler),
            sleep=clock.sleep,
            clock=clock.clock,
            resolve=public_resolver,
        )
        assert clock.sleeps and min(clock.sleeps) >= 1.0
