"""TASK-1184 E-9 r3b — a recording upload that fails is counted, not only logged.

The lab's object store filled up (XMinioStorageFull) and ~450 streaming chunk uploads failed
with nothing but a "non-fatal" log line: transcription went on, recordings were lost, and
no metric could page on it. Each failure now increments
``stt_streaming_recording_upload_failures_total{artifact}``.
"""

from unittest.mock import AsyncMock, MagicMock

from prometheus_client import REGISTRY

from stt.pipeline.dto import DualCaptureConfig
from stt.streaming.session_manager import SessionManager

METRIC = "stt_streaming_recording_upload_failures_total"


def _count(artifact: str) -> float:
    return REGISTRY.get_sample_value(METRIC, {"artifact": artifact}) or 0.0


def _manager(blob: AsyncMock) -> SessionManager:
    mgr = SessionManager.__new__(SessionManager)
    mgr._chunk_offsets = {"s1": 0}
    mgr._chunk_indices = {"s1": 0}
    mgr._processed_chunk_offsets = {"s1": 0}
    mgr._processed_chunk_indices = {"s1": 0}
    mgr._last_snapshot_at = {}
    mgr._get_blob_service = MagicMock(return_value=blob)
    mgr._dual_capture = {
        "s1": DualCaptureConfig(enabled=True, capture_raw=True, capture_processed=True)
    }
    return mgr


def _session(*, processed: bytes = b"") -> MagicMock:
    session = MagicMock()
    session.session_id = "s1"
    session.tenant_id = "t1"
    session.status.name = "ACTIVE"
    session._denoise_active = bool(processed)
    session.audio_buffer = bytearray(b"\xaa\xbb" * 100)
    session.processed_audio_buffer = bytearray(processed)
    session.encode_wav = MagicMock(return_value=b"RIFF")
    return session


STORE_FULL = RuntimeError(
    "XMinioStorageFull: Storage backend has reached its minimum free drive threshold"
)


async def test_snapshot_chunk_failure_is_counted() -> None:
    blob = AsyncMock()
    blob.upload_streaming_raw_chunk.side_effect = STORE_FULL
    before = _count("chunk")

    await _manager(blob)._upload_snapshot(_session())

    assert _count("chunk") == before + 1


async def test_processed_snapshot_chunk_failure_is_counted() -> None:
    blob = AsyncMock()
    blob.upload_streaming_processed_chunk.side_effect = STORE_FULL
    before = _count("chunk")

    await _manager(blob)._upload_snapshot(_session(processed=b"\x01\x02" * 100))

    assert _count("chunk") == before + 1


async def test_final_raw_chunk_failure_is_counted() -> None:
    blob = AsyncMock()
    blob.upload_streaming_raw_chunk.side_effect = STORE_FULL
    before = _count("final_chunk")

    await _manager(blob)._upload_final_raw_chunk(_session(), blob)

    assert _count("final_chunk") == before + 1


async def test_complete_wav_failure_is_counted_per_side() -> None:
    blob = AsyncMock()
    blob.upload_streaming_raw_complete.side_effect = STORE_FULL
    blob.upload_streaming_processed_complete.side_effect = STORE_FULL
    raw_before, processed_before = _count("raw_wav"), _count("processed_wav")
    mgr, session = _manager(blob), _session(processed=b"\x01\x02" * 100)

    assert await mgr._upload_complete_wav(session, blob, side="raw") is None
    assert await mgr._upload_complete_wav(session, blob, side="processed") is None

    assert _count("raw_wav") == raw_before + 1
    assert _count("processed_wav") == processed_before + 1


async def test_successful_upload_is_not_counted() -> None:
    blob = AsyncMock()
    before = _count("chunk")

    await _manager(blob)._upload_snapshot(_session())

    assert _count("chunk") == before


def test_every_artifact_is_exported_at_zero_before_any_failure() -> None:
    """increase() drops a series' first sample: a label born at 1 would never alert."""
    from stt.core.metrics import STREAMING_RECORDING_ARTIFACTS

    for artifact in STREAMING_RECORDING_ARTIFACTS:
        assert REGISTRY.get_sample_value(METRIC, {"artifact": artifact}) is not None
