"""TASK-1184 E-17 T2-R F-T2R-1: batch post-processing must not block the event loop.

The Temporal batch activity heartbeats from an asyncio task on the same loop as the job
body (``temporal/activities.py`` ``_Checkpointer.loop``, every 5 s, 60 s timeout). On the
lab, punctuation of a 52-min transcript ran 76-103 s synchronously inside the async
``transcribe()``, so no heartbeat was sent and Temporal cancelled the job after decode.
"""

import asyncio
import threading
import time
from unittest.mock import AsyncMock, MagicMock, patch

import numpy as np
import pytest

from stt.transcription.dto import AudioSegment, ProcessedAudio, RawTranscription


def _pipeline_config() -> MagicMock:
    cfg = MagicMock()
    cfg.slug = "test-pipeline"
    cfg.spec.preprocessing.vad.enabled = False
    cfg.spec.preprocessing.denoise.enabled = False
    cfg.spec.preprocessing.normalize = False
    cfg.spec.inference.language = "en"
    cfg.spec.diarization.enabled = False
    cfg.spec.postprocessing.punctuation.enabled = True
    cfg.spec.models.asr = MagicMock()
    cfg.spec.models.vad = None
    cfg.spec.models.denoise = None
    return cfg


@pytest.mark.asyncio
async def test_postprocess_runs_off_the_event_loop_so_heartbeats_keep_beating():
    from stt.transcription.batch_service import BatchTranscriptionService

    svc = BatchTranscriptionService()
    real_postprocess = svc._postprocess
    seen: dict[str, object] = {}

    def slow_postprocess(*args, **kwargs):
        seen["thread"] = threading.current_thread()
        time.sleep(0.5)  # stands in for a long punctuation pass (CPU-bound, synchronous)
        return real_postprocess(*args, **kwargs)

    ticks = 0

    async def heartbeat_like_ticker():
        nonlocal ticks
        while True:
            await asyncio.sleep(0.05)
            ticks += 1

    processed = ProcessedAudio(
        samples=np.zeros(16000, dtype=np.float32),
        sample_rate=16000,
        duration_seconds=1.0,
        segments=[AudioSegment(start_time=0.0, end_time=1.0, is_speech=True)],
    )
    raw = RawTranscription(text="test", segments=[])

    with (
        patch.object(
            svc,
            "_load_models",
            new_callable=AsyncMock,
            return_value={"asr": MagicMock(), "vad": None, "denoise": None},
        ),
        patch("stt.transcription.batch_service.get_preprocessor") as mock_preproc,
        patch.object(svc, "_run_inference", new_callable=AsyncMock, return_value=raw),
        patch.object(svc, "_postprocess", side_effect=slow_postprocess),
    ):
        mock_preproc.return_value.process = AsyncMock(return_value=processed)
        ticker = asyncio.create_task(heartbeat_like_ticker())
        try:
            await svc.transcribe(
                job_id="test-job",
                audio_bytes=b"\x00" * 1000,
                pipeline_config=_pipeline_config(),
                tenant_id="tenant-1",
            )
        finally:
            ticker.cancel()

    assert seen["thread"] is not threading.main_thread()
    # 0.5 s of post-processing at a 50 ms tick: the loop must have kept running.
    assert ticks >= 5
