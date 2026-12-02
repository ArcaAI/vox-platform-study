"""TASK-1184 W2 (OD-14) — STT drops a duplicate audio frame by ``seq`` BEFORE it is transcribed.

Zero-loss audio (OD-10) is ack + client replay: after a reconnect the client resends every frame
above the last ``audio_ack``, and some of those already reached ``stt:audio`` (their XADD resolved
but the ack never made it back). Redis keeps no idempotency key on Valkey, so the CONSUMER is the
dedup point (OD-14, entry ids unchanged).

TASK-985 M-66 already refused a duplicate in ``record_frame`` for BILLING, but the frame handler
went on to feed the same bytes to VAD/ASR, so a replayed second of speech was transcribed twice.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

SR = 16_000
PCM = b"\x00\x01" * 320  # 20 ms of pcm_s16le


def _session():
    from stt.streaming.schemas import SessionMetadata, SessionStatus
    from stt.streaming.session import StreamSession

    return StreamSession(
        metadata=SessionMetadata(
            session_id="sess_dedup",
            tenant_id="t1",
            pipeline_id="p1",
            consultation_id="c1",
            status=SessionStatus.ACTIVE,
            sample_rate=SR,
        ),
        redis=AsyncMock(),
        persist_interval_s=5.0,
    )


class _Preprocessor:
    """Records what reached VAD; returns no utterances."""

    target_sample_rate = SR

    def __init__(self) -> None:
        self.fed: list[bytes] = []

    async def feed(self, data: bytes) -> list[Any]:
        self.fed.append(data)
        return []

    def drain_processed_samples(self) -> bytes:
        return b""


def _handler(session: Any, preprocessor: Any):
    from stt.streaming.execution_profile import ExecutionProfile, PlatformType
    from stt.streaming.session_manager import SessionManager

    profile = ExecutionProfile(
        platform=PlatformType.CPU,
        device_name="cpu-test",
        gpu_count=0,
        total_vram_gb=0,
        total_ram_gb=16,
        cpu_cores=4,
        asr_device="cpu",
        asr_compute_type="float32",
        asr_max_batch_size=2,
        asr_model_quantization="fp16",
        embedding_device="cpu",
        embedding_batch_size=2,
        preprocess_pool_size=2,
        max_concurrent_streams=10,
        batch_scheduler_max_wait_ms=500,
        multi_gpu_strategy="none",
    )
    redis = AsyncMock()
    redis.scan = AsyncMock(return_value=(0, []))
    manager = SessionManager(redis=redis, profile=profile, worker_id="test-worker")
    return manager._make_frame_handler(session, preprocessor=preprocessor)


def _frame(seq: int, data: bytes = PCM):
    from stt.streaming.schemas import AudioEncoding, AudioFrame

    return AudioFrame(
        seq=seq, sr=SR, enc=AudioEncoding.PCM_S16LE, ch=1, data=data, final=False, ts=0.0
    )


async def test_a_replayed_frame_is_not_fed_to_the_preprocessor_twice():
    session = _session()
    pre = _Preprocessor()
    handler = _handler(session, pre)

    for seq in (1, 2, 3):
        await handler(_frame(seq, bytes([seq]) * 640))
    # The client reconnects with lastAcked = 1 and replays 2 and 3, then carries on with 4.
    for seq in (2, 3, 4):
        await handler(_frame(seq, bytes([seq]) * 640))

    assert [chunk[0] for chunk in pre.fed] == [1, 2, 3, 4]
    assert session.frames_redelivered == 2
    assert session.last_seq == 4


async def test_record_frame_reports_whether_the_frame_was_accepted():
    session = _session()

    assert session.record_frame(seq=1, data=PCM, sample_rate=SR) is True
    assert session.record_frame(seq=1, data=PCM, sample_rate=SR) is False
    assert session.record_frame(seq=2, data=PCM, sample_rate=SR) is True
