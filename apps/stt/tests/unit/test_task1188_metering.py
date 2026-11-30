"""TASK-1188 Phase 3 lane 3d-py — per-call network, BYO CPU and vLLM's measured GPU time.

* P3-OD-1: an internal self-hosted call over the network (the `vllm` pool) records its request and
  response bytes on the wire, labelled ``wire`` like every other measured call.
* P3-OD-2: the vLLM path meters vLLM's own ``x_hope.decode_ms`` as GPU time (``measured``), not the
  apportioned wall clock; every other engine keeps apportioning.
* H5: a tenant's own self-hosted endpoint records the platform's CPU and never a GPU second.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

import httpx
import numpy as np
import pytest

from stt.core.metering import BYTE_SOURCE_WIRE, DEVICE_CUDA
from stt.models.vllm_loader import VllmAsrConfig
from stt.pipeline.attempt_legs import AttemptLeg, compute_fields
from stt.streaming import vllm_asr
from stt.streaming.usage_segments import EngineUsageAccumulator, EngineUsageCounters
from stt.streaming.vllm_asr import vllm_recognize_utterance, vllm_recognize_windows

SR = 16_000


def _config(base_url: str = "http://vllm-1188.test/v1") -> VllmAsrConfig:
    return VllmAsrConfig(
        base_url=base_url, model_slug="ml-en-vllm", max_concurrent=4, timeout_s=5.0
    )


def _body(decode_ms: float | None = 120.0) -> dict[str, Any]:
    x_hope: dict[str, Any] = {"finish_reason": "stop", "truncation": None}
    if decode_ms is not None:
        x_hope["decode_ms"] = decode_ms
    return {"task": "transcribe", "language": "ml", "text": " hello ", "x_hope": x_hope}


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> Callable[[Any], list[httpx.Request]]:
    def install(handler: Any) -> list[httpx.Request]:
        seen: list[httpx.Request] = []

        async def recording(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            result = handler(request)
            if asyncio.iscoroutine(result):
                result = await result
            return result

        transport = httpx.MockTransport(recording)
        monkeypatch.setattr(
            vllm_asr,
            "_http_client",
            lambda timeout_s: httpx.AsyncClient(transport=transport, timeout=timeout_s),
        )
        return seen

    return install


_CALL: dict[str, Any] = {
    "language": "ml",
    "prompt": None,
    "tenant_id": "tenant-a",
    "request_id": "req-1",
    "service_token": "svc-token",
}


class TestVllmWireBytes:
    async def test_an_utterance_records_its_exact_wire_bytes_as_wire(self, wire) -> None:
        answer = httpx.Response(200, json=_body())
        seen = wire(lambda r: answer)

        result = await vllm_recognize_utterance(
            _config(), np.zeros(SR, dtype=np.float32), SR, **_CALL
        )

        assert result["byte_source"] == BYTE_SOURCE_WIRE
        # The whole multipart body that went on the wire, not just the WAV inside it.
        assert result["request_bytes"] == len(seen[0].content)
        assert result["response_bytes"] == len(answer.content)

    async def test_a_file_sums_its_windows_and_stays_wire(self, wire) -> None:
        wire(lambda r: httpx.Response(200, json=_body(100.0)))

        result = await vllm_recognize_windows(
            _config("http://vllm-1188-w.test/v1"),
            np.zeros(SR * 3, dtype=np.float32),
            SR,
            window_s=1.0,
            **_CALL,
        )

        assert result["byte_source"] == BYTE_SOURCE_WIRE
        assert result["request_bytes"] > 0 and result["response_bytes"] > 0


class TestVllmMeasuredDecode:
    async def test_an_utterance_carries_the_engines_own_decode_ms(self, wire) -> None:
        wire(lambda r: httpx.Response(200, json=_body(250.5)))

        result = await vllm_recognize_utterance(
            _config(), np.zeros(SR, dtype=np.float32), SR, **_CALL
        )

        assert result["engine_ms"] == 250.5

    async def test_no_decode_ms_is_no_measurement_not_zero(self, wire) -> None:
        wire(lambda r: httpx.Response(200, json=_body(None)))

        result = await vllm_recognize_utterance(
            _config(), np.zeros(SR, dtype=np.float32), SR, **_CALL
        )

        assert result["engine_ms"] is None

    async def test_a_file_sums_the_decode_ms_of_its_windows(self, wire) -> None:
        seen = wire(lambda r: httpx.Response(200, json=_body(100.0)))

        result = await vllm_recognize_windows(
            _config("http://vllm-1188-d.test/v1"),
            np.zeros(SR * 3, dtype=np.float32),
            SR,
            window_s=1.0,
            **_CALL,
        )

        assert len(seen) > 1
        assert result["engine_ms"] == pytest.approx(100.0 * len(seen))


def _leg(deployment: str = "SELF_HOSTED", locality: str = "local", funding: str = "platform"):
    return AttemptLeg(
        provider="vllm",
        model="m",
        connection_id=None,
        endpoint_host=None,
        deployment=deployment,
        locality=locality,
        funding_tier=funding,
        candidate_kind="primary",
        tier=1,
    )


class TestAttemptCompute:
    def test_a_measured_engine_time_is_the_gpu_figure(self) -> None:
        fields = compute_fields(_leg(), 3.0, "cpu", engine_seconds=0.4)
        assert fields["gpu_seconds"] == pytest.approx(0.4)
        assert fields["gpu_source"] == "measured"
        # This service's own wall clock is still its CPU occupancy.
        assert fields["cpu_seconds"] == pytest.approx(3.0)
        assert fields["cpu_source"] == "apportioned"

    def test_without_a_measurement_apportioning_is_unchanged(self) -> None:
        assert compute_fields(_leg(), 3.0, "cuda") == {
            "gpu_seconds": 3.0,
            "gpu_source": "apportioned",
        }

    def test_a_tenant_self_hosted_endpoint_records_platform_cpu_and_no_gpu(self) -> None:
        fields = compute_fields(_leg("BYOK", "local", "tenant"), 2.0, "cuda", engine_seconds=1.0)
        assert fields == {"cpu_seconds": 2.0, "cpu_source": "apportioned"}

    def test_a_cloud_vendor_still_claims_nothing(self) -> None:
        assert compute_fields(_leg("BYOK", "cloud", "tenant"), 2.0, "cuda") == {}


class TestStreamingEngineSeconds:
    async def test_the_worker_accumulates_the_engines_measured_time(self) -> None:
        from stt.streaming.inference import StreamingInferenceWorker
        from stt.streaming.preprocessor import AudioUtterance

        async def vllm_like(samples, sample_rate, **kwargs):
            return {
                "text": "hi",
                "request_bytes": 100,
                "response_bytes": 10,
                "byte_source": BYTE_SOURCE_WIRE,
                "engine_ms": 250.0,
            }

        worker = StreamingInferenceWorker()
        worker._asr_pipeline = vllm_like
        utterance = AudioUtterance(
            samples=np.zeros(160, dtype=np.float32),
            sample_rate=16000,
            start_time=0.0,
            end_time=0.01,
            utterance_index=0,
            is_final=True,
        )
        await worker._run_inference(utterance)
        await worker._run_inference(utterance)

        assert worker.cumulative_engine_seconds == pytest.approx(0.5)

    def test_a_segment_carries_the_measured_gpu_time_of_its_engine(self) -> None:
        clock = iter([0.0, 10.0]).__next__
        accumulator = EngineUsageAccumulator("vllm", clock=clock)

        (segment,) = accumulator.close(
            audio_seconds=10.0,
            total_audio_seconds=10.0,
            total_session_seconds=10.0,
            resolve=lambda fmt, conn: ("vllm", "SELF_HOSTED", None),
            total_processing_seconds=4.0,
            counters=EngineUsageCounters(processing_seconds=4.0, engine_seconds=1.25),
            device="cpu",
        )

        assert segment.engine_ms == 1250
        assert segment.engine_device == DEVICE_CUDA
        wire_form = segment.to_dict()
        assert wire_form["engine_ms"] == 1250
        assert wire_form["engine_device"] == DEVICE_CUDA

    def test_a_segment_without_a_measurement_keeps_todays_wire_shape(self) -> None:
        clock = iter([0.0, 10.0]).__next__
        accumulator = EngineUsageAccumulator("whisper_cpp", clock=clock)

        (segment,) = accumulator.close(
            audio_seconds=10.0,
            total_audio_seconds=10.0,
            total_session_seconds=10.0,
            resolve=lambda fmt, conn: ("whisper_cpp", "SELF_HOSTED", None),
            total_processing_seconds=4.0,
            counters=EngineUsageCounters(processing_seconds=4.0),
            device="cuda",
        )

        assert segment.engine_ms is None
        assert "engine_ms" not in segment.to_dict()
        assert "engine_device" not in segment.to_dict()


class TestBatch:
    async def test_the_vllm_batch_engine_carries_bytes_and_measured_decode(self, wire) -> None:
        from stt.models.base_loader import LoadedModel
        from stt.pipeline.dto import AiModelFormat
        from stt.streaming.inference import InferenceConfig
        from stt.transcription.batch_service import BatchTranscriptionService

        wire(lambda r: httpx.Response(200, json=_body(80.0)))
        service = BatchTranscriptionService.__new__(BatchTranscriptionService)
        loaded = LoadedModel(
            model_id="m",
            model_slug="ml-en-vllm",
            model=_config("http://vllm-1188-b.test/v1"),
            format=AiModelFormat.VLLM,
            device="remote",
        )

        raw = await service._run_inference(
            np.zeros(SR, dtype=np.float32),
            SR,
            loaded,
            InferenceConfig(language="ml"),
            tenant_id="job-tenant",
        )

        assert raw.byte_source == BYTE_SOURCE_WIRE
        assert raw.request_bytes and raw.response_bytes
        assert raw.engine_ms == pytest.approx(80.0)
        assert raw.engine_device == DEVICE_CUDA

    async def test_the_callback_sends_the_measured_engine_time_beside_the_wall_clock(self) -> None:
        from unittest.mock import patch

        from stt.core.api_client.gateway import APIGatewayClient

        client = APIGatewayClient(base_url="http://localhost:8868/api/v1", api_key="k")
        captured: dict[str, Any] = {}

        async def capture(method, path, json=None, params=None, headers=None):
            captured["json"] = json
            return {}

        with patch.object(client, "_request", side_effect=capture):
            await client.complete_job(
                "job-1",
                result_text="t",
                processing_time_seconds=4.0,
                device="cpu",
                engine_ms=812.4,
                engine_device="cuda",
            )

        body = captured["json"]
        assert body["processingTimeSeconds"] == 4.0
        assert body["device"] == "cpu"
        assert body["engineMs"] == 812.4
        assert body["engineDevice"] == "cuda"

    async def test_no_measurement_keeps_the_callback_shape_unchanged(self) -> None:
        from unittest.mock import patch

        from stt.core.api_client.gateway import APIGatewayClient

        client = APIGatewayClient(base_url="http://localhost:8868/api/v1", api_key="k")
        captured: dict[str, Any] = {}

        async def capture(method, path, json=None, params=None, headers=None):
            captured["json"] = json
            return {}

        with patch.object(client, "_request", side_effect=capture):
            await client.complete_job("job-1", result_text="t", processing_time_seconds=4.0)

        assert "engineMs" not in captured["json"]
        assert "engineDevice" not in captured["json"]


class TestStreamingAttemptRow:
    def test_a_vllm_leg_records_its_measured_decode_as_gpu(self, monkeypatch) -> None:
        from stt.streaming import attempt_ledger

        rows: list[dict[str, Any]] = []
        monkeypatch.setattr(attempt_ledger, "emit_attempt", lambda **row: rows.append(row))
        ledger = attempt_ledger.SessionAttemptLedger(
            tenant_id="t-1", session_id="s-1", local_device="cpu"
        )
        ledger.open_leg(_leg(), EngineUsageCounters())
        ledger.close("closed", EngineUsageCounters(processing_seconds=2.0, engine_seconds=0.75))

        (row,) = rows
        assert row["gpu_seconds"] == pytest.approx(0.75)
        assert row["gpu_source"] == "measured"
        assert row["cpu_seconds"] == pytest.approx(2.0)
