"""TASK-1180 PY-3 — a batch job failure is logged once, by the actor, with its job context.

The actor logs the failure (job ref, error type) and re-raises for the broker's
retry decision. It marks the exception as logged, so Dramatiq's own "Failed to
process message" line — a second traceback that also printed the actor's args
(audio URI, user id, consultation id) — is dropped by ``hope_obs`` (tested in ``packages/py-obs``).
"""

import importlib
from typing import Any

import pytest
from hope_obs import logging as obs_logging

from stt.core.exceptions import AudioCorruptedError, TranscriptionError
from tests.helpers.resolved_spec import resolved_spec as make_spec
from tests.unit.test_transcribe_file_audio_errors import TENANT, _install_worker_stubs

pytestmark = pytest.mark.unit


class _Client:
    async def get_job_status(self, job_id: str, tenant_id: str | None = None) -> str:
        return "PROCESSING"

    async def start_job(self, job_id: str, worker_id: str, tenant_id: str | None = None) -> dict:
        return {}

    async def update_progress(self, **kwargs: Any) -> dict:
        return {}

    async def fail_job(self, **kwargs: Any) -> dict:
        return {}

    async def close(self) -> None:
        return None


@pytest.mark.parametrize(
    "error",
    [
        AudioCorruptedError("Audio file could not be decoded."),
        TranscriptionError("engine failed"),
        RuntimeError("unexpected"),
    ],
    ids=["audio", "transcription", "unexpected"],
)
@pytest.mark.asyncio
async def test_the_reraised_failure_is_marked_logged(monkeypatch, error: Exception) -> None:
    mod = importlib.import_module("stt.transcription.workers.transcribe_file")
    _install_worker_stubs(monkeypatch, mod, _Client())

    class RaisingBatchService:
        async def transcribe(self, **kwargs: Any) -> Any:
            raise error

    monkeypatch.setattr(mod, "get_batch_service", lambda: RaisingBatchService())

    with pytest.raises(type(error)) as raised:
        await mod._transcribe_file_async(
            job_id="job-1180",
            tenant_id=TENANT,
            resolved_spec=make_spec(),
            audio_uri="s3://bucket/patient-audio.wav",
        )

    assert getattr(raised.value, obs_logging._LOGGED_ATTR, False) is True
