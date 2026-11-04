"""TASK-1151 — capture flags decide which audio reaches object storage.

Audio used to upload whenever the buffer held any, so a tenant on `NONE` still had its PHI stored.
Transcript and metadata are not audio and always upload.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest

from stt.pipeline.dto import DualCaptureConfig
from tests.unit.test_streaming_recording import _make_manager, _make_session, _one_second_pcm

NONE = DualCaptureConfig()
RAW_ONLY = DualCaptureConfig(enabled=True, capture_raw=True)
PROCESSED_ONLY = DualCaptureConfig(enabled=True, capture_processed=True)
BOTH = DualCaptureConfig(enabled=True, capture_raw=True, capture_processed=True)


def _blob() -> MagicMock:
    blob = MagicMock()
    for name in (
        "upload_streaming_raw_chunk",
        "upload_streaming_processed_chunk",
        "upload_streaming_raw_complete",
        "upload_streaming_processed_complete",
        "upload_streaming_transcript",
        "upload_streaming_metadata",
        "upload_audio",
    ):
        setattr(blob, name, AsyncMock(return_value=f"s3://bucket/{name}"))
    return blob


def _setup(capture: DualCaptureConfig | None):
    mgr = _make_manager()
    session = _make_session(consultation_id="c1")
    session.record_frame(seq=0, data=_one_second_pcm(), sample_rate=16000)
    session.processed_audio_buffer = bytearray(_one_second_pcm())
    session.processed_sample_rate = 16000
    mgr._sessions[session.session_id] = session
    if capture is not None:
        mgr._dual_capture[session.session_id] = capture
    blob = _blob()
    mgr._blob_service = blob
    mgr.remove_session = AsyncMock()
    gateway = MagicMock()
    gateway.create_media = AsyncMock(return_value={"id": "media"})
    gateway.create_audio_recording = AsyncMock(return_value={"id": "ar"})
    mgr._get_api_client = MagicMock(return_value=gateway)
    return mgr, session, blob, gateway


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("capture", "raw", "processed"),
    [
        (NONE, False, False),
        (None, False, False),
        (RAW_ONLY, True, False),
        (PROCESSED_ONLY, False, True),
        (BOTH, True, True),
    ],
)
async def test_finalize_uploads_only_the_audio_the_flags_allow(capture, raw, processed) -> None:
    mgr, session, blob, gateway = _setup(capture)

    await mgr._finalize_session(session)

    assert blob.upload_streaming_raw_chunk.await_count == (1 if raw else 0)
    assert blob.upload_streaming_raw_complete.await_count == (1 if raw else 0)
    assert blob.upload_streaming_processed_complete.await_count == (1 if processed else 0)
    assert gateway.create_audio_recording.await_count == (1 if raw or processed else 0)
    blob.upload_streaming_transcript.assert_awaited_once()
    blob.upload_streaming_metadata.assert_awaited_once()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("capture", "raw_chunks", "processed_chunks"),
    [(NONE, 0, 0), (None, 0, 0), (RAW_ONLY, 1, 0), (PROCESSED_ONLY, 0, 1), (BOTH, 0, 1)],
)
async def test_snapshot_uploads_only_the_audio_the_flags_allow(
    capture, raw_chunks, processed_chunks
) -> None:
    mgr, session, blob, _ = _setup(capture)

    await mgr._upload_snapshot(session)

    assert blob.upload_streaming_raw_chunk.await_count == raw_chunks
    assert blob.upload_streaming_processed_chunk.await_count == processed_chunks


@pytest.mark.asyncio
async def test_processed_only_with_no_processed_audio_stores_no_raw_audio() -> None:
    mgr, session, blob, gateway = _setup(PROCESSED_ONLY)
    session.processed_audio_buffer = bytearray()

    await mgr._upload_snapshot(session)
    await mgr._finalize_session(session)

    blob.upload_streaming_raw_chunk.assert_not_awaited()
    blob.upload_streaming_raw_complete.assert_not_awaited()
    gateway.create_audio_recording.assert_not_awaited()
    blob.upload_streaming_transcript.assert_awaited_once()
