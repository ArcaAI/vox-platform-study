"""Fakes for the batch-on-Temporal tests (TASK-1184 W5).

Only the external boundaries are faked: the gateway API client, object storage, the
effective-config pull, Redis pub/sub, and the decode engine (`batch_service.transcribe`).
The job body (`_transcribe_file_impl`), the activity and the workflow are real.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from temporalio import activity

from stt.transcription.dto import ChunkTranscriptionResult, TranscriptionResult
from tests.helpers.resolved_spec import resolved_spec

TFM = "stt.transcription.workers.transcribe_file"
ACT = "stt.transcription.temporal.activities"


def make_result(text: str = "Patient reports mild discomfort.") -> TranscriptionResult:
    return TranscriptionResult(
        text=text,
        language="en",
        language_probability=0.95,
        duration_seconds=5.0,
        processing_time_seconds=1.2,
        word_timestamps=[],
        sentence_timestamps=[],
        segments=[],
        metadata={},
        engine="whisper_cpp",
        deployment="SELF_HOSTED",
    )


def chunk(i: int) -> ChunkTranscriptionResult:
    return ChunkTranscriptionResult(chunk_index=i, text=f"c{i}", start_time=i, end_time=i + 1)


class FakePublisher:
    """Stands in for `TranscriptionEventPublisher`; records what a client would see."""

    events: list[tuple[str, Any]] = []

    async def connect(self) -> None: ...

    async def close(self) -> None: ...

    async def publish_status(self, job_id: str, status: str, **_: Any) -> None:
        FakePublisher.events.append(("status", status))

    async def publish_progress(self, job_id: str, progress: int, **_: Any) -> None:
        FakePublisher.events.append(("progress", progress))

    async def publish_chunk(self, job_id: str, chunk_result: Any) -> None:
        FakePublisher.events.append(("chunk", chunk_result.chunk_index))

    async def publish_transcript(self, job_id: str, result: Any) -> None:
        FakePublisher.events.append(("transcript", None))

    async def publish_error(self, job_id: str, code: str, message: str) -> None:
        FakePublisher.events.append(("error", code))

    @classmethod
    def chunks(cls) -> list[int]:
        return [value for kind, value in cls.events if kind == "chunk"]

    @classmethod
    def statuses(cls) -> list[str]:
        return [value for kind, value in cls.events if kind == "status"]


#: The decode engine: `(attempt, chunk_callback) -> TranscriptionResult`.
Decode = Callable[[int, Callable[[Any], Awaitable[None]]], Awaitable[TranscriptionResult]]


@dataclass
class BatchHarness:
    api: AsyncMock
    blob: AsyncMock
    decode: Decode | None = None
    #: `activity.info()` of every attempt that reached the decode engine.
    attempts: list[activity.Info] = field(default_factory=list)
    #: The decode memo the job body handed the engine on the current attempt.
    memo: Any = None

    async def _transcribe(self, **kwargs: Any) -> TranscriptionResult:
        info = activity.info()
        self.attempts.append(info)
        self.memo = kwargs.get("decode_memo")
        assert self.decode is not None
        return await self.decode(info.attempt, kwargs["chunk_callback"])


def dispatch_bundle() -> dict[str, Any]:
    return {
        "audio_uri": "minio://hope-audio/t-1/job.wav",
        "consultation_id": None,
        "language": None,
        "audio_bucket_name": "hope-audio",
        "user_id": "u-1",
        "resolved_spec": resolved_spec(),
        "platform_defaults_off": False,
        "unexpected_future_key": "ignored",
    }


@pytest.fixture
def batch_harness():
    FakePublisher.events = []
    api = AsyncMock()
    api.get_job_dispatch = AsyncMock(return_value=dispatch_bundle())
    api.start_job = AsyncMock(return_value={})
    api.get_job_status = AsyncMock(return_value="PROCESSING")
    api.update_job_progress = AsyncMock()
    api.complete_job = AsyncMock()
    api.fail_job = AsyncMock()
    api.create_transcript = AsyncMock(return_value={"contextItemId": "ctx-1"})
    api.close = AsyncMock()

    blob = AsyncMock()
    blob._resolver = MagicMock()  # the per-tenant routing registry is synchronous
    # Decode checkpoints, in memory, with the blob service's own signatures.
    checkpoints: dict[tuple[str, str], bytes] = {}

    async def _put(tenant_id: str, job_id: str, name: str, data: bytes) -> None:
        checkpoints[(job_id, name)] = data

    async def _get(tenant_id: str, job_id: str, name: str) -> bytes | None:
        return checkpoints.get((job_id, name))

    async def _delete(tenant_id: str, job_id: str) -> int:
        doomed = [key for key in checkpoints if key[0] == job_id]
        for key in doomed:
            del checkpoints[key]
        return len(doomed)

    blob.upload_decode_checkpoint = AsyncMock(side_effect=_put)
    blob.download_decode_checkpoint = AsyncMock(side_effect=_get)
    blob.delete_decode_checkpoints = AsyncMock(side_effect=_delete)
    blob.checkpoints = checkpoints
    blob.download_audio = AsyncMock(return_value=b"fake audio")
    blob.upload_transcript = AsyncMock(return_value="minio://t/transcript.json")
    blob.upload_batch_metadata = AsyncMock(return_value="minio://t/metadata.json")

    eff = MagicMock()
    eff.get_provider_overrides = AsyncMock(return_value={})

    harness = BatchHarness(api=api, blob=blob)
    batch = MagicMock()
    batch.transcribe = harness._transcribe

    with (
        patch(f"{TFM}.get_api_client", return_value=api),
        patch(f"{ACT}.get_api_client", return_value=api),
        patch(f"{ACT}.get_blob_service", return_value=blob),
        patch(f"{TFM}.get_blob_service", return_value=blob),
        patch(f"{TFM}.get_effective_config_client", return_value=eff),
        patch(f"{TFM}.get_batch_service", return_value=batch),
        patch(f"{TFM}.TranscriptionEventPublisher", FakePublisher),
        patch(f"{TFM}.refresh_job_concurrency_limit", AsyncMock()),
    ):
        yield harness


async def emit(callback: Callable[[Any], Awaitable[None]], start: int, stop: int, delay: float):
    for i in range(start, stop):
        await asyncio.sleep(delay)
        await callback(chunk(i))
