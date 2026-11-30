"""TASK-1184 W9 (lab caveat #70, finding F-an) — bounded STT per-session audio memory.

A session used to keep BOTH whole-session buffers (raw and processed) whatever its capture
flags said, and finalize copied them again (2.4-2.85x live). These tests pin:

* the characterisation: for the same audio, every uploaded recording (complete WAVs, the
  Opus input, chunk payloads and chunk numbering) is byte-identical to the pre-W9 code;
* a side that is not captured keeps no whole-session buffer;
* the raw chunk offset advances on every snapshot, so finalize uploads only the remainder;
* the finalize peak is at most live + one upload payload.
"""

from __future__ import annotations

import gc
import hashlib
import io
import json
import tracemalloc
import wave
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import numpy as np
import pytest

from stt.pipeline.dto import DualCaptureConfig
from stt.streaming.session import StreamSession
from tests.unit.test_streaming_recording import _make_manager, _make_session

NONE = DualCaptureConfig()
RAW_ONLY = DualCaptureConfig(enabled=True, capture_raw=True)
PROCESSED_ONLY = DualCaptureConfig(enabled=True, capture_processed=True)
BOTH = DualCaptureConfig(enabled=True, capture_raw=True, capture_processed=True)

SR = 16000
FRAME = 512  # samples, 32 ms


def _sha(data: Any) -> str:
    return hashlib.sha256(bytes(data)).hexdigest()[:16]


def _raw_frame(i: int) -> bytes:
    n = np.arange(i * FRAME, (i + 1) * FRAME, dtype=np.int64)
    return ((n * 7919) % 20000 - 10000).astype(np.int16).tobytes()


def _processed_of(raw: bytes) -> bytes:
    return (np.frombuffer(raw, dtype=np.int16) // 3).astype(np.int16).tobytes()


class _RecordingBlob:
    """Records what was uploaded (digest, size, chunk index) and keeps NO reference to it,
    so the tracemalloc bound below measures the code under test, not the fake."""

    def __init__(self) -> None:
        self.uploads: list[tuple[str, int | None, int, str]] = []

    def _record(self, name: str, data: Any, index: int | None = None) -> str:
        self.uploads.append((name, index, len(data), _sha(data)))
        return f"s3://bucket/{name}/{index}"

    async def upload_streaming_raw_chunk(self, *, chunk_bytes, chunk_index, **_: Any) -> str:
        return self._record("raw_chunk", chunk_bytes, chunk_index)

    async def upload_streaming_processed_chunk(self, *, chunk_bytes, chunk_index, **_: Any) -> str:
        return self._record("processed_chunk", chunk_bytes, chunk_index)

    async def upload_streaming_raw_complete(self, *, wav_bytes, **_: Any) -> str:
        return self._record("raw_complete", wav_bytes)

    async def upload_streaming_processed_complete(self, *, wav_bytes, **_: Any) -> str:
        return self._record("processed_complete", wav_bytes)

    async def upload_streaming_transcript(self, *, transcript_bytes, **_: Any) -> str:
        return "s3://bucket/transcript"

    async def upload_streaming_metadata(self, *, metadata_bytes, **_: Any) -> str:
        self.metadata = json.loads(metadata_bytes)
        return "s3://bucket/metadata"

    async def upload_audio(self, *, audio_bytes, filename, **_: Any) -> str:
        return self._record(f"audio:{filename.rsplit('-', 1)[-1]}", audio_bytes)


def _setup(capture: DualCaptureConfig, *, real_opus: bool = False):
    mgr = _make_manager()
    session = _make_session(consultation_id="c1")
    session.processed_sample_rate = SR
    mgr._sessions[session.session_id] = session
    mgr._apply_dual_capture(session, capture)
    blob = _RecordingBlob()
    mgr._blob_service = blob
    mgr._get_blob_service = MagicMock(return_value=blob)
    mgr.remove_session = AsyncMock()
    mgr._persist_streaming_transcript = AsyncMock()
    gateway = MagicMock()
    gateway.create_media = AsyncMock(return_value={"id": "media"})
    gateway.create_audio_recording = AsyncMock(return_value={"id": "ar"})
    mgr._get_api_client = MagicMock(return_value=gateway)
    opus_inputs: list[tuple[int, int, str]] = []
    if not real_opus:

        def _fake_opus(pcm: Any, sample_rate: int) -> bytes:
            opus_inputs.append((sample_rate, len(pcm), _sha(pcm)))
            return b"OggS" + len(pcm).to_bytes(8, "little")

        session.encode_ogg_opus = _fake_opus  # type: ignore[method-assign]
    return mgr, session, blob, gateway, opus_inputs


def _feed(session: StreamSession, start: int, frames: int) -> int:
    for i in range(start, start + frames):
        raw = _raw_frame(i)
        assert session.record_frame(seq=i, data=raw, sample_rate=SR)
        session.append_processed_audio(_processed_of(raw))
    return start + frames


def _ten_s() -> int:
    return int(10 * SR / FRAME)


async def _drive(capture: DualCaptureConfig):
    """10 s, snapshot, 10 s, snapshot, 5 s, finalize — the uploads a real session makes."""
    mgr, session, blob, gateway, opus_inputs = _setup(capture)
    seq = _feed(session, 0, _ten_s())
    await mgr._upload_snapshot(session)
    seq = _feed(session, seq, _ten_s())
    await mgr._upload_snapshot(session)
    seq = _feed(session, seq, _ten_s() // 2)
    await mgr._finalize_session(session)
    return mgr, session, blob, gateway, opus_inputs, seq


def _wav(pcm: bytes) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm)
    return buf.getvalue()


# Recorded from the pre-W9 code (dev-2.3 @ 48c67ca7c) for the audio `_drive` produces.
# BOTH's raw chunk is pinned by `test_raw_offset_advances_...` instead: W9 (c) changes its
# CONTENT on purpose (the remainder, not the whole session); its NUMBER (0) is pinned here.
GOLDEN: dict[str, list[tuple[str, int | None, int, str]]] = {
    "raw_only": [
        ("raw_chunk", 0, 319488, "c488fc9d6376b8e5"),
        ("raw_chunk", 1, 319488, "81674dd6b7b1068d"),
        ("raw_chunk", 2, 159744, "071d9e81909e86d1"),
        ("raw_complete", None, 798764, "6c5f056867121579"),
        ("audio:raw.ogg", None, 12, "d5c35b1560d76ca7"),
    ],
    "processed_only": [
        ("processed_chunk", 0, 319488, "0bf363957c210b0b"),
        ("processed_chunk", 1, 319488, "ba1609aafd84960f"),
        ("processed_complete", None, 798764, "46b40d865f14e56f"),
        ("audio:processed.ogg", None, 12, "d5c35b1560d76ca7"),
    ],
    "both": [
        ("processed_chunk", 0, 319488, "0bf363957c210b0b"),
        ("processed_chunk", 1, 319488, "ba1609aafd84960f"),
        ("raw_complete", None, 798764, "6c5f056867121579"),
        ("processed_complete", None, 798764, "46b40d865f14e56f"),
        ("audio:raw.ogg", None, 12, "d5c35b1560d76ca7"),
        ("audio:processed.ogg", None, 12, "d5c35b1560d76ca7"),
    ],
}
# (sample rate, PCM length, digest) handed to the Opus encoder, per side.
GOLDEN_OPUS: dict[str, list[tuple[int, int, str]]] = {
    "raw_only": [(16000, 798720, "6b8282575a172441")],
    "processed_only": [(16000, 798720, "f6b6b62073d72af9")],
    "both": [(16000, 798720, "6b8282575a172441"), (16000, 798720, "f6b6b62073d72af9")],
}


@pytest.mark.parametrize(
    "name",
    ["raw_only", "processed_only", "both"],
)
async def test_recordings_are_byte_identical_to_the_pre_w9_code(name: str) -> None:
    capture = {"raw_only": RAW_ONLY, "processed_only": PROCESSED_ONLY, "both": BOTH}[name]
    _, _, blob, gateway, opus_inputs, frames = await _drive(capture)

    uploads = blob.uploads
    if name == "both":
        raw_chunks = [u for u in uploads if u[0] == "raw_chunk"]
        assert [u[1] for u in raw_chunks] == [0]
        uploads = [u for u in uploads if u[0] != "raw_chunk"]
    assert uploads == GOLDEN[name]
    assert opus_inputs == GOLDEN_OPUS[name]

    # Independently of the goldens: the complete WAVs are the whole session's audio.
    raw_all = b"".join(_raw_frame(i) for i in range(frames))
    by_name = {u[0]: u for u in blob.uploads}
    if capture.capture_raw:
        assert by_name["raw_complete"][3] == _sha(_wav(raw_all))
    if capture.capture_processed:
        assert by_name["processed_complete"][3] == _sha(_wav(_processed_of(raw_all)))
    recording = gateway.create_audio_recording.await_args.kwargs
    assert recording["duration_ms"] == round(frames * FRAME / SR * 1000)
    assert recording["codec"] == "opus"


# ---------------------------------------------------------------------------
# (a) a side that is not captured keeps no whole-session buffer
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("capture", "keeps_raw", "keeps_processed"),
    [
        (NONE, False, False),
        (RAW_ONLY, True, False),
        (PROCESSED_ONLY, False, True),
        (BOTH, True, True),
    ],
)
def test_only_captured_sides_keep_a_whole_session_buffer(
    capture: DualCaptureConfig, keeps_raw: bool, keeps_processed: bool
) -> None:
    _, session, *_ = _setup(capture)

    _feed(session, 0, _ten_s())

    expected = _ten_s() * FRAME * 2
    assert len(session.audio_buffer) == (expected if keeps_raw else 0)
    assert len(session.processed_audio_buffer) == (expected if keeps_processed else 0)


def test_flags_resolved_after_audio_arrived_release_what_was_buffered() -> None:
    mgr = _make_manager()
    session = _make_session()
    _feed(session, 0, 10)

    mgr._apply_dual_capture(session, NONE)

    assert len(session.audio_buffer) == 0
    assert len(session.processed_audio_buffer) == 0


async def test_uncaptured_session_still_uploads_transcript_and_metadata() -> None:
    mgr, session, blob, gateway, _, frames = await _drive(NONE)

    assert blob.uploads == []
    gateway.create_audio_recording.assert_not_awaited()
    mgr._persist_streaming_transcript.assert_awaited_once()
    # metadata.json is unchanged: it still reports the audio the session received.
    assert blob.metadata["audio_buffer_bytes"] == frames * FRAME * 2


# ---------------------------------------------------------------------------
# (c) the raw chunk offset advances on every snapshot
# ---------------------------------------------------------------------------


async def test_raw_offset_advances_so_finalize_uploads_only_the_remainder() -> None:
    _, _, blob, _, _, frames = await _drive(BOTH)

    raw_chunks = [u for u in blob.uploads if u[0] == "raw_chunk"]
    tail = b"".join(_raw_frame(i) for i in range(2 * _ten_s(), frames))
    assert raw_chunks == [("raw_chunk", 0, len(tail), _sha(tail))]


# ---------------------------------------------------------------------------
# (b) finalize peak <= live + one upload payload
# ---------------------------------------------------------------------------


async def test_finalize_peak_is_at_most_live_plus_one_payload() -> None:
    # Warm-up: finalize lazily imports modules (soundfile, ...); that is once per process,
    # not per session, so it must not count against the bound.
    warm, warm_session, *_ = _setup(BOTH, real_opus=True)
    _feed(warm_session, 0, 4)
    await warm._finalize_session(warm_session)

    mgr, session, blob, *_ = _setup(BOTH, real_opus=True)
    _feed(session, 0, 24 * _ten_s())  # ~4 minutes per side, no snapshot: the worst case
    payload = len(session.audio_buffer) + 44  # the largest single upload, a complete WAV

    gc.collect()
    tracemalloc.start()
    try:
        live, _ = tracemalloc.get_traced_memory()
        tracemalloc.reset_peak()
        await mgr._finalize_session(session)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    sizes = {u[0]: u[2] for u in blob.uploads}
    assert {"raw_complete", "processed_complete", "audio:raw.ogg"} <= sizes.keys()
    # The Opus step is the one place two buffers meet: its PCM input and the Ogg it encodes.
    opus = max(size for name, size in sizes.items() if name.endswith(".ogg"))
    extra = peak - live
    # 1 MiB of slack for what finalize allocates besides audio (logs, JSON, mocks): the
    # pre-W9 code sat at ~4x the payload, far outside it.
    assert extra <= payload + opus + 1024 * 1024, (
        f"finalize peak {extra / 2**20:.2f} MiB over live; one payload is "
        f"{payload / 2**20:.2f} MiB (+{opus / 2**20:.2f} MiB Opus output)"
    )
