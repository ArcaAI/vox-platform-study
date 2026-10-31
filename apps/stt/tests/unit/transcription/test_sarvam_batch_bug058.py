"""BUG-058 — Sarvam batch upload over 30 s goes through Sarvam's ASYNC batch job API.

Mocked-httpx tier: an ``httpx.MockTransport`` plays the vendor (job API v1), so
no real network or credential is used. Covers the client (submit → upload →
start → poll → download → map) and the sync/async routing in
``BatchTranscriptionService._run_sarvam_inference``.
"""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import numpy as np
import pytest
from pydantic import SecretStr

from stt.core.exceptions import (
    CloudASRAuthError,
    CloudASRQuotaError,
    CloudASRTranscriptionError,
)
from stt.core.metering import BYTE_SOURCE_WIRE
from stt.models.base_loader import LoadedModel
from stt.models.cloud_asr import CloudRestConfig
from stt.pipeline.dto import AiModelFormat
from stt.transcription.sarvam_batch import sarvam_batch_transcribe

SR = 16000
KEY = "sk-secret-bug058"
BASE = "https://api.sarvam.example"
UPLOAD_URL = "https://blob.example/container/audio.wav?sig=up"
DOWNLOAD_URL = "https://blob.example/container/0.json?sig=down"
RESULT = {
    "transcript": "hello doctor. I have a cough.",
    "timestamps": {
        "chunks": ["hello doctor.", "I have a cough."],
        "start_time_seconds": [0.1, 31.5],
        "end_time_seconds": [2.0, 34.0],
    },
    "language_code": "en-IN",
}


def _config() -> CloudRestConfig:
    return CloudRestConfig(
        provider="sarvam",
        api_key=SecretStr(KEY),
        base_url=BASE + "/",
        model_name="saaras:v4",
    )


def _samples(seconds: float) -> np.ndarray:
    return np.zeros(int(seconds * SR), dtype=np.float32)


class FakeSarvam:
    """Records every request and answers like the job API."""

    def __init__(
        self,
        *,
        states: list[str] | None = None,
        container: str = "Azure",
        file_state: str = "Success",
        fail: dict[str, tuple[int, str]] | None = None,
        job_error: str = "",
    ) -> None:
        self.states = list(states or ["Completed"])
        self.container = container
        self.file_state = file_state
        self.fail = fail or {}
        self.job_error = job_error
        self.requests: list[httpx.Request] = []

    def _status_body(self, state: str) -> dict:
        return {
            "job_id": "job-1",
            "job_state": state,
            "created_at": "t",
            "updated_at": "t",
            "storage_container_type": self.container,
            "error_message": self.job_error,
            "job_details": [
                {
                    "inputs": [{"file_name": "audio.wav", "file_id": "f-in"}],
                    "outputs": (
                        [{"file_name": "0.json", "file_id": "f-out"}]
                        if self.file_state == "Success"
                        else []
                    ),
                    "state": self.file_state,
                    "error_message": None if self.file_state == "Success" else "bad audio",
                }
            ],
        }

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        url = str(request.url)
        for fragment, (status, text) in self.fail.items():
            if fragment in url:
                return httpx.Response(status, text=text)
        if request.method == "POST" and url == f"{BASE}/speech-to-text/job/v1":
            return httpx.Response(
                202,
                json={
                    "job_id": "job-1",
                    "job_state": "Accepted",
                    "storage_container_type": self.container,
                    "job_parameters": {},
                },
            )
        if url.endswith("/speech-to-text/job/v1/upload-files"):
            return httpx.Response(
                200,
                json={
                    "job_id": "job-1",
                    "job_state": "Accepted",
                    "storage_container_type": self.container,
                    "upload_urls": {"audio.wav": {"file_url": UPLOAD_URL}},
                },
            )
        if url == UPLOAD_URL:
            return httpx.Response(201)
        if url.endswith("/job-1/start"):
            return httpx.Response(200, json=self._status_body("Pending"))
        if url.endswith("/job-1/status"):
            state = self.states.pop(0) if len(self.states) > 1 else self.states[0]
            return httpx.Response(200, json=self._status_body(state))
        if url.endswith("/speech-to-text/job/v1/download-files"):
            return httpx.Response(
                200,
                json={
                    "job_id": "job-1",
                    "job_state": "Completed",
                    "storage_container_type": self.container,
                    "download_urls": {"0.json": {"file_url": DOWNLOAD_URL}},
                },
            )
        if url == DOWNLOAD_URL:
            return httpx.Response(200, content=json.dumps(RESULT).encode())
        return httpx.Response(404, text=f"unexpected {request.method} {url}")


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0
        self.sleeps: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


async def _run(fake: FakeSarvam, clock: FakeClock | None = None, **kwargs):
    clock = clock or FakeClock()
    params = {"deadline_s": 600.0, "poll_initial_s": 2.0, "poll_max_s": 10.0}
    params.update(kwargs)
    return await sarvam_batch_transcribe(
        _config(),
        _samples(75.0),
        SR,
        "ml",
        transport=httpx.MockTransport(fake.handler),
        sleep=clock.sleep,
        clock=clock.clock,
        **params,
    )


class TestClientHappyPath:
    @pytest.mark.asyncio
    async def test_runs_the_job_api_in_order_and_maps_the_result(self):
        fake = FakeSarvam(states=["Running", "Completed"])
        result = await _run(fake)

        calls = [(r.method, str(r.url)) for r in fake.requests]
        assert calls == [
            ("POST", f"{BASE}/speech-to-text/job/v1"),
            ("POST", f"{BASE}/speech-to-text/job/v1/upload-files"),
            ("PUT", UPLOAD_URL),
            ("POST", f"{BASE}/speech-to-text/job/v1/job-1/start"),
            ("GET", f"{BASE}/speech-to-text/job/v1/job-1/status"),
            ("GET", f"{BASE}/speech-to-text/job/v1/job-1/status"),
            ("POST", f"{BASE}/speech-to-text/job/v1/download-files"),
            ("GET", DOWNLOAD_URL),
        ]
        init = json.loads(fake.requests[0].content)
        assert init == {
            "job_parameters": {
                "model": "saaras:v4",
                "language_code": "ml-IN",
                "with_timestamps": True,
            }
        }
        assert json.loads(fake.requests[1].content) == {"job_id": "job-1", "files": ["audio.wav"]}
        assert json.loads(fake.requests[6].content) == {"job_id": "job-1", "files": ["0.json"]}

        assert result["text"] == "hello doctor. I have a cough."
        assert result["segments"] == [
            {"text": "hello doctor.", "start": 0.1, "end": 2.0},
            {"text": "I have a cough.", "start": 31.5, "end": 34.0},
        ]
        assert result["word_timestamps"] == []
        assert result["language"] == "en-IN"
        assert result["byte_source"] == BYTE_SOURCE_WIRE
        assert result["request_bytes"] >= 75 * SR * 2  # at least the PCM payload
        assert result["response_bytes"] >= len(json.dumps(RESULT))

    @pytest.mark.asyncio
    async def test_no_language_asks_the_vendor_to_detect(self):
        fake = FakeSarvam()
        clock = FakeClock()
        await sarvam_batch_transcribe(
            _config(),
            _samples(40.0),
            SR,
            None,
            deadline_s=600.0,
            poll_initial_s=2.0,
            poll_max_s=10.0,
            transport=httpx.MockTransport(fake.handler),
            sleep=clock.sleep,
            clock=clock.clock,
        )
        assert json.loads(fake.requests[0].content)["job_parameters"]["language_code"] == "unknown"


class TestCredentialHygiene:
    @pytest.mark.asyncio
    async def test_key_goes_to_the_vendor_api_only_never_to_presigned_urls(self):
        fake = FakeSarvam()
        await _run(fake)
        for request in fake.requests:
            on_api = str(request.url).startswith(BASE)
            assert (request.headers.get("api-subscription-key") == KEY) is on_api
            assert KEY not in str(request.url)

    @pytest.mark.asyncio
    async def test_azure_container_upload_is_a_block_blob(self):
        fake = FakeSarvam(container="Azure_V1")
        await _run(fake)
        put = next(r for r in fake.requests if r.method == "PUT")
        assert put.headers["x-ms-blob-type"] == "BlockBlob"
        assert put.content[:4] == b"RIFF"

    @pytest.mark.asyncio
    async def test_non_azure_container_gets_no_blob_header(self):
        fake = FakeSarvam(container="Google")
        await _run(fake)
        put = next(r for r in fake.requests if r.method == "PUT")
        assert "x-ms-blob-type" not in put.headers

    @pytest.mark.asyncio
    async def test_errors_never_carry_the_key(self):
        fake = FakeSarvam(fail={"/job-1/start": (500, "boom")})
        with pytest.raises(CloudASRTranscriptionError) as exc:
            await _run(fake)
        assert KEY not in str(exc.value)


class TestPolling:
    @pytest.mark.asyncio
    async def test_backoff_grows_and_is_capped(self):
        fake = FakeSarvam(states=["Pending"] * 5 + ["Running", "Completed"])
        clock = FakeClock()
        await _run(fake, clock)
        assert clock.sleeps == [2.0, 4.0, 8.0, 10.0, 10.0, 10.0]

    @pytest.mark.asyncio
    async def test_deadline_raises_a_retryable_error(self):
        fake = FakeSarvam(states=["Running"])
        clock = FakeClock()
        with pytest.raises(CloudASRTranscriptionError, match="did not finish"):
            await _run(fake, clock, deadline_s=30.0)
        assert clock.now <= 30.0
        # the final sleep is trimmed to the deadline, never past it
        assert sum(clock.sleeps) <= 30.0

    @pytest.mark.asyncio
    async def test_failed_job_surfaces_the_vendor_message(self):
        fake = FakeSarvam(states=["Failed"], job_error="audio unreadable")
        with pytest.raises(CloudASRTranscriptionError, match="audio unreadable"):
            await _run(fake)

    @pytest.mark.asyncio
    async def test_failed_file_surfaces_the_file_error(self):
        fake = FakeSarvam(states=["Completed"], file_state="API Error")
        with pytest.raises(CloudASRTranscriptionError, match="bad audio"):
            await _run(fake)


class TestErrorTaxonomy:
    @pytest.mark.parametrize(
        ("status", "exc_type"),
        [(401, CloudASRAuthError), (403, CloudASRAuthError), (429, CloudASRQuotaError)],
    )
    @pytest.mark.asyncio
    async def test_init_status_maps_to_cloud_asr(self, status, exc_type):
        fake = FakeSarvam(fail={"/speech-to-text/job/v1": (status, "nope")})
        with pytest.raises(exc_type):
            await _run(fake)

    @pytest.mark.asyncio
    async def test_transport_error_is_retryable_transcription_error(self):
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("down", request=request)

        clock = FakeClock()
        with pytest.raises(CloudASRTranscriptionError, match="transport"):
            await sarvam_batch_transcribe(
                _config(),
                _samples(40.0),
                SR,
                "ml",
                deadline_s=600.0,
                poll_initial_s=2.0,
                poll_max_s=10.0,
                transport=httpx.MockTransport(handler),
                sleep=clock.sleep,
                clock=clock.clock,
            )


# =============================================================================
# Routing — BatchTranscriptionService._run_sarvam_inference
# =============================================================================


@pytest.fixture
def service():
    from stt.transcription.batch_service import BatchTranscriptionService

    return BatchTranscriptionService.__new__(BatchTranscriptionService)


def _model() -> LoadedModel:
    return LoadedModel(
        model_id="m1",
        model_slug="sarvam-saaras-v4",
        model=_config(),
        format=AiModelFormat.SARVAM,
        device="cloud",
    )


SYNC_RESULT = {
    "text": "short",
    "word_timestamps": [],
    "request_bytes": 10,
    "response_bytes": 5,
    "byte_source": BYTE_SOURCE_WIRE,
}
ASYNC_RESULT = {
    "text": "long",
    "segments": [{"text": "long", "start": 0.0, "end": 70.0}],
    "word_timestamps": [],
    "language": "ml-IN",
    "request_bytes": 100,
    "response_bytes": 50,
    "byte_source": BYTE_SOURCE_WIRE,
}


async def _route(service, seconds: float, window):
    config = SimpleNamespace(language="ml", max_decode_window_sec=window)
    sync = AsyncMock(return_value=SYNC_RESULT)
    batch = AsyncMock(return_value=ASYNC_RESULT)
    settings = MagicMock(transcription_timeout_seconds=600)
    with (
        patch("stt.streaming.sarvam_asr.sarvam_recognize_utterance", sync),
        patch("stt.transcription.sarvam_batch.sarvam_batch_transcribe", batch),
        patch("stt.transcription.batch_service.get_settings", return_value=settings),
    ):
        raw = await service._run_sarvam_inference(_samples(seconds), SR, _model(), config)
    return raw, sync, batch


class TestRouting:
    @pytest.mark.asyncio
    async def test_long_audio_uses_the_async_job(self, service):
        raw, sync, batch = await _route(service, 75.0, 30.0)
        sync.assert_not_awaited()
        batch.assert_awaited_once()
        assert batch.await_args.kwargs["deadline_s"] == 600.0
        assert raw.text == "long"
        assert raw.segments == ASYNC_RESULT["segments"]
        assert raw.language == "ml-IN"
        assert (raw.request_bytes, raw.response_bytes) == (100, 50)

    @pytest.mark.asyncio
    async def test_exactly_the_window_stays_sync(self, service):
        raw, sync, batch = await _route(service, 30.0, 30.0)
        sync.assert_awaited_once()
        batch.assert_not_awaited()
        assert raw.text == "short"

    @pytest.mark.asyncio
    async def test_just_over_the_window_goes_async(self, service):
        _, sync, batch = await _route(service, 30.1, 30.0)
        sync.assert_not_awaited()
        batch.assert_awaited_once()

    @pytest.mark.parametrize("window", [None, 0.0])
    @pytest.mark.asyncio
    async def test_no_declared_window_goes_async(self, service, window):
        _, sync, batch = await _route(service, 5.0, window)
        sync.assert_not_awaited()
        batch.assert_awaited_once()
