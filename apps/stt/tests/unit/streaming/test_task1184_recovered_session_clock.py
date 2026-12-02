"""TASK-1184 W8 (#53) — a session taken over by another worker keeps its audio clock.

The lab's "duplicate finals at teardown" (E-2-raw/e53-finals) were not re-deliveries: the result
stream of each session shows the creator's finals stopping at ~289 s of a 300 s session, then a
burst of NEW finals indexed 0, 1, 2 … stamped 0.0–10 s, followed by ``finalizing`` / ``closed``.
That is the LAST ~10 s of audio, decoded by a worker that took the session over
(``_recover_sessions``) with a FRESH preprocessor: its clock (``total_samples_fed``) and its
utterance counter started at 0, so every final it published overlapped the session's first seconds
and reused utterance indices the gateway already holds (it dedups on ``(sttSessionId,
utteranceIndex)``). Recovery now resumes the preprocessor at the session's persisted audio clock and
utterance count.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import numpy as np

from stt.streaming.preprocessor import StreamingPreprocessor
from stt.streaming.schemas import SessionMetadata, SessionStatus
from stt.streaming.session_manager import SessionManager


def _spec() -> dict[str, Any]:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "tests" / "contracts" / "resolved-asr-spec.fixture.json"
        if candidate.is_file():
            fixture = json.loads(candidate.read_text(encoding="utf-8"))
            return copy.deepcopy(fixture["platformDefault"]["expected"])
    raise AssertionError("shared ResolvedAsrSpec contract fixture not found")


def _speech(duration_ms: int, sample_rate: int = 16000) -> bytes:
    n = int(sample_rate * duration_ms / 1000)
    t = np.linspace(0, duration_ms / 1000, n)
    return (10000 * np.sin(2 * np.pi * 440 * t)).astype(np.int16).tobytes()


def _vad(probability: float) -> MagicMock:
    svc = MagicMock()
    svc.is_loaded = True
    svc.process_chunk = MagicMock(return_value=probability)
    return svc


async def test_teardown_after_a_takeover_emits_no_final_before_the_last_final_end() -> None:
    spec = _spec()
    last_final_end_s = 289.7
    finals_so_far = 77
    meta = SessionMetadata(
        session_id="s-1",
        tenant_id="t1",
        pipeline_id=spec["runtimeKey"],
        status=SessionStatus.ACTIVE,
        worker_id="stt-dead",
        resolved_spec_json=json.dumps(spec),
        total_duration_seconds=last_final_end_s,
        utterance_count=finals_so_far,
    )
    preprocessor = StreamingPreprocessor(session_id="s-1", vad_service=_vad(1.0))

    mgr = MagicMock(spec=SessionManager)
    mgr._register_resolved_spec = SessionManager._register_resolved_spec.__get__(mgr)
    for name in (
        "_session_specs",
        "_session_language_modes",
        "_sessions",
        "_consumers",
        "_control_listeners",
        "_publishers",
        "_preprocessors",
        "_inference_workers",
        "_commit_policies",
        "_dual_capture",
    ):
        setattr(mgr, name, {})
    mgr._creating = set()
    mgr._redis = MagicMock()
    mgr._redis.scan = AsyncMock(return_value=(0, ["stt:{s-1}:session"]))
    mgr._redis.hgetall = AsyncMock(return_value=dict(meta.to_redis_dict()))
    mgr._redis.exists = AsyncMock(return_value=0)
    mgr._redis.hset = AsyncMock()
    mgr._worker_id = "stt-b"
    mgr._capacity_guard = MagicMock(try_acquire=AsyncMock(return_value=True))
    mgr._load_pipeline_config = AsyncMock(return_value=MagicMock())
    mgr._assemble_session_runtime = AsyncMock(
        return_value=MagicMock(preprocessor=preprocessor, target_sr=16000)
    )
    mgr._make_frame_handler = MagicMock(return_value=AsyncMock())
    mgr._make_batch_handler = MagicMock(return_value=AsyncMock())
    mgr._make_control_handler = MagicMock(return_value=AsyncMock())
    mgr._make_commit_policy = MagicMock(return_value=None)
    mgr._claim_session_lease = AsyncMock(return_value=1)

    await SessionManager._recover_sessions.__get__(mgr)()
    assert mgr._preprocessors["s-1"] is preprocessor

    # The new owner hears the closing second of the consultation, then the session is torn down.
    await preprocessor.feed(_speech(1000))
    tail = await preprocessor.flush()

    assert tail is not None
    assert tail.start_time >= last_final_end_s
    assert tail.utterance_index == finals_so_far
