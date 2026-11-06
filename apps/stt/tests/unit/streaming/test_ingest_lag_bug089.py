"""BUG-089: ``stt_ingest_lag_seconds`` must carry real frames.

The series was registered and unit-tested (TASK-985 M-03), but nothing on the audio path
called it, so it read 0 on the cluster through every load sweep. It is the one number that
says whether audio is waiting between the gateway and STT, which is the question #89 asks.
"""

from __future__ import annotations

import time
from unittest.mock import AsyncMock

from prometheus_client import REGISTRY

_PCM = b"\x00\x01" * 160


def _lag(suffix: str) -> float:
    return REGISTRY.get_sample_value(f"stt_ingest_lag_seconds_{suffix}") or 0.0


def _handler(status=None):
    from stt.streaming.execution_profile import ExecutionProfile, PlatformType
    from stt.streaming.schemas import SessionMetadata, SessionStatus
    from stt.streaming.session import StreamSession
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
    session = StreamSession(
        metadata=SessionMetadata(
            session_id="sess_lag",
            tenant_id="t1",
            pipeline_id="p1",
            consultation_id="c1",
            status=status or SessionStatus.ACTIVE,
            sample_rate=16000,
        ),
        redis=AsyncMock(),
        persist_interval_s=5.0,
    )
    return manager._make_frame_handler(session, preprocessor=None)


def _frame(ts: float):
    from stt.streaming.schemas import AudioEncoding, AudioFrame

    return AudioFrame(
        seq=1, sr=16000, enc=AudioEncoding.PCM_S16LE, ch=1, data=_PCM, final=False, ts=ts
    )


async def test_a_frame_observes_the_time_since_the_gateway_forwarded_it() -> None:
    count, total = _lag("count"), _lag("sum")

    await _handler()(_frame(time.time() - 2.0))

    assert _lag("count") == count + 1
    assert 2.0 <= _lag("sum") - total < 3.0


async def test_a_frame_the_session_will_not_use_still_counts_as_read() -> None:
    from stt.streaming.schemas import SessionStatus

    count = _lag("count")

    await _handler(SessionStatus.FINALIZING)(_frame(time.time()))

    assert _lag("count") == count + 1
