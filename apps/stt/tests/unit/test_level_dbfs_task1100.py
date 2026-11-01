"""TASK-1100 L5 — per-final-segment ``level_dbfs`` (raw RMS before normalize)."""

from __future__ import annotations

import math

import numpy as np

from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.preprocessor import AudioUtterance, compute_level_dbfs
from stt.streaming.schemas import SegmentResult


def _sine(amp: float, n: int = 16000) -> np.ndarray:
    t = np.arange(n) / 16000.0
    return (amp * np.sin(2 * np.pi * 440 * t)).astype(np.float32)


def test_full_scale_sine_is_about_minus_3_dbfs() -> None:
    assert compute_level_dbfs(_sine(1.0)) == -3.0


def test_silence_is_at_most_minus_60() -> None:
    level = compute_level_dbfs(np.zeros(16000, dtype=np.float32))
    assert level is not None and level <= -60.0 and math.isfinite(level)


def test_empty_or_nonfinite_is_none() -> None:
    assert compute_level_dbfs(np.zeros(0, dtype=np.float32)) is None
    assert compute_level_dbfs(np.array([np.nan, 1.0], dtype=np.float32)) is None


def test_measured_pre_normalize() -> None:
    # Normalizer amplified by 10x: the raw level is the quiet one (-3 dBFS - 20 dB).
    assert compute_level_dbfs(_sine(1.0), normalizer_gain=10.0) == -23.0


def test_rounded_to_a_tenth() -> None:
    level = compute_level_dbfs(_sine(0.3))
    assert level is not None and level == round(level, 1)


def test_inference_helper_uses_utterance_gain() -> None:
    utt = AudioUtterance(
        samples=_sine(1.0), sample_rate=16000, start_time=0, end_time=1, utterance_index=0,
        is_final=True, normalizer_gain=10.0,
    )
    assert StreamingInferenceWorker._level_dbfs(utt) == -23.0


def test_segment_result_wire_roundtrip_and_optional() -> None:
    r = SegmentResult(text="hi", is_final=True, level_dbfs=-23.0)
    d = r.to_redis_dict()
    assert d["level_dbfs"] == "-23.0"
    assert SegmentResult.from_redis_dict(d).level_dbfs == -23.0
    bare = SegmentResult(text="hi", is_final=True)
    assert "level_dbfs" not in bare.to_redis_dict()
    assert SegmentResult.from_redis_dict(bare.to_redis_dict()).level_dbfs is None
