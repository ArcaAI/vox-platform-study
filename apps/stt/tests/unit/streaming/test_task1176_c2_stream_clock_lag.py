"""TASK-1176 lane C2 (standard W-36, finding U-1) — how late a session's audio arrives.

``stt_streaming_stream_clock_lag_seconds`` (no labels): how far a session's audio clock is
behind wall time — ``(now - wall time of the anchor frame) - (audio seconds fed since the
anchor)``, clamped at 0. Observed from the frame handler at most about once a second per
session. The anchor is the session's first audio frame, and it is RE-TAKEN whenever the audio
clock stops or jumps on purpose: capture paused or resumed, frames the platform never saw (a
seq gap), and a recovered session (a new session object).

Driven through the real frame handler with a real ``StreamSession`` and a fake clock.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock

import pytest
from prometheus_client import REGISTRY

from stt.core import metrics
from stt.core.metrics import StreamClock

SR = 16_000
FRAME_S = 0.02
PCM = b"\x00\x01" * int(SR * FRAME_S)  # 20 ms of pcm_s16le


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture
def observed(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    values: list[float] = []
    real = metrics.observe_stream_clock_lag

    def capture(seconds: float) -> None:
        values.append(seconds)
        real(seconds)

    monkeypatch.setattr(metrics, "observe_stream_clock_lag", capture)
    return values


def _session():
    from stt.streaming.schemas import SessionMetadata, SessionStatus
    from stt.streaming.session import StreamSession

    return StreamSession(
        metadata=SessionMetadata(
            session_id="sess_clock",
            tenant_id="t1",
            pipeline_id="p1",
            consultation_id="c1",
            status=SessionStatus.ACTIVE,
            sample_rate=SR,
        ),
        redis=AsyncMock(),
        persist_interval_s=5.0,
    )


def _handler(session: Any):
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
    return manager._make_frame_handler(session, preprocessor=None)


class Feed:
    """Frames in seq order through the handler, advancing the fake clock per frame."""

    def __init__(self) -> None:
        self.clock = FakeClock()
        self.session = _session()
        self.session.stream_clock = StreamClock(clock=self.clock)
        self.handler = _handler(self.session)
        self.seq = 0

    async def frames(self, count: int, *, every_s: float = FRAME_S) -> None:
        from stt.streaming.schemas import AudioEncoding, AudioFrame

        for _ in range(count):
            self.seq += 1
            await self.handler(
                AudioFrame(
                    seq=self.seq,
                    sr=SR,
                    enc=AudioEncoding.PCM_S16LE,
                    ch=1,
                    data=PCM,
                    final=False,
                    ts=0.0,
                )
            )
            self.clock.now += every_s


def test_the_series_is_registered_without_labels() -> None:
    metrics.observe_stream_clock_lag(0.0)
    assert REGISTRY.get_sample_value("stt_streaming_stream_clock_lag_seconds_count") is not None
    assert (
        REGISTRY.get_sample_value("stt_streaming_stream_clock_lag_seconds_bucket", {"le": "30.0"})
        is not None
    )


async def test_real_time_audio_records_about_zero_about_once_a_second(observed) -> None:
    feed = Feed()
    await feed.frames(500)  # 10 s of audio, delivered in real time

    assert 8 <= len(observed) <= 10  # once a second, not once per frame (500)
    assert max(observed) < 0.05


async def test_a_stall_records_its_length_then_decays_as_the_burst_is_consumed(
    observed,
) -> None:
    feed = Feed()
    await feed.frames(100)  # 2 s, real time
    before = len(observed)
    feed.clock.now += 10.0  # the next frame arrives 10 s late ...
    # ... then a burst at 4x real time: 14 s of audio in 3.5 s, which catches up.
    await feed.frames(700, every_s=0.005)
    await feed.frames(150)  # and real time again

    after_stall = observed[before:]
    assert after_stall[0] == pytest.approx(10.0, abs=0.1)
    assert 2 <= len(after_stall) <= 8
    assert after_stall == sorted(after_stall, reverse=True)  # decays, never grows
    assert after_stall[1] < after_stall[0]
    assert after_stall[-1] < 0.05


async def test_a_clock_that_ran_ahead_does_not_hide_a_later_stall(observed) -> None:
    feed = Feed()
    await feed.frames(100, every_s=0.005)  # a start-of-session burst: audio ahead of wall
    await feed.frames(100)
    before = len(observed)
    feed.clock.now += 3.0
    await feed.frames(60)

    assert observed[before] == pytest.approx(3.0, abs=0.1)


async def test_pause_and_resume_reanchor_so_the_pause_is_not_lag(observed) -> None:
    feed = Feed()
    await feed.frames(100)
    feed.session.capture_paused = True
    feed.clock.now += 30.0  # the gateway drops paused audio: no frames at all
    feed.session.capture_paused = False
    await feed.frames(200)

    assert observed
    assert max(observed) < 0.05


async def test_frames_dropped_while_paused_do_not_count_as_audio_or_lag(observed) -> None:
    feed = Feed()
    await feed.frames(100)
    feed.session.capture_paused = True
    await feed.frames(250)  # 5 s of frames that are dropped
    feed.session.capture_paused = False
    await feed.frames(200)

    assert max(observed) < 0.05


async def test_a_seq_gap_reanchors(observed) -> None:
    feed = Feed()
    await feed.frames(100)
    feed.seq += 500  # 10 s of frames the platform never saw ...
    feed.clock.now += 10.0  # ... over 10 s of wall time
    await feed.frames(200)

    assert max(observed) < 0.05


async def test_a_new_session_object_anchors_afresh(observed) -> None:
    """Crash recovery builds a new ``StreamSession`` and a new handler."""
    first = Feed()
    await first.frames(100)
    second = Feed()
    second.clock.now = first.clock.now + 20.0
    await second.frames(100)

    assert max(observed) < 0.05


def test_the_clock_is_pure_arithmetic() -> None:
    clock = FakeClock()
    stream = StreamClock(clock=clock)
    assert stream.on_audio(0.02) is None  # the anchor itself is not observed
    clock.now += 0.5
    assert stream.on_audio(0.52) is None  # under a second since the last observation
    clock.now += 0.6
    assert stream.on_audio(0.62) == pytest.approx(0.5)
    clock.now += 1.0
    assert stream.on_audio(5.0) == 0.0  # ahead of wall time: clamped
