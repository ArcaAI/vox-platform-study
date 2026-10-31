"""Sarvam AI speech-to-text — ASYNC batch job client (BUG-058, OD-1).

Sarvam's synchronous ``POST /speech-to-text`` rejects audio longer than its sync
cap ("Please use the batch API for longer audio files"), so a long batch file is
sent through the vendor's job API instead (Speech-to-Text Batch API, job API
``v1``; https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/batch-api):

    POST /speech-to-text/job/v1                  -> job_id
    POST /speech-to-text/job/v1/upload-files     -> presigned upload URL
    PUT  <presigned upload URL>                  (the WAV)
    POST /speech-to-text/job/v1/{job_id}/start
    GET  /speech-to-text/job/v1/{job_id}/status  (poll until Completed / Failed)
    POST /speech-to-text/job/v1/download-files   -> presigned download URL
    GET  <presigned download URL>                (the transcript JSON)

Plain ``httpx``, no vendor SDK, same as ``streaming/sarvam_asr.py``. The
``CloudRestConfig`` is the one ``SarvamLoader`` resolved for the job tenant (BYO
key wins, SYSTEM connection otherwise).

Security: the ``api-subscription-key`` header goes ONLY to the connection's
``base_url``. The presigned storage URLs authenticate by their own signature
and never see the key; no URL, log line or exception carries it.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any, NoReturn

import httpx
import numpy as np

from stt.core.exceptions import CloudASRTranscriptionError
from stt.core.metering import BYTE_SOURCE_WIRE
from stt.core.metrics import STT_CLOUD_ASR_ERRORS_TOTAL
from stt.models.cloud_asr import (
    CloudRestConfig,
    raise_for_cloud_status,
    raise_for_cloud_transport,
    wav_bytes_from_samples,
)
from stt.streaming.sarvam_asr import _normalize_language_for_sarvam

logger = logging.getLogger(__name__)

PROVIDER = "sarvam"
_JOB_PATH = "/speech-to-text/job/v1"
_INPUT_NAME = "audio.wav"
_TERMINAL_OK = frozenset({"Completed", "PartiallyCompleted"})
_TERMINAL_FAILED = frozenset({"Failed"})

# Polling CADENCE — how often to check the vendor job's status — not a clinical or
# business threshold. Exponential backoff from the initial interval, capped; injected as
# parameters so a future config source changes only the caller (OD-3, open with the owner:
# promote to `AsrSpecModelMetadata`). The overall DEADLINE is not here: callers pass the
# job's own budget (`stt.transcription.timeoutSeconds`).
POLL_INITIAL_S = 2.0
POLL_MAX_S = 15.0
# Per-request ceiling for one HTTP call (upload included); the job deadline bounds the whole.
_REQUEST_TIMEOUT_S = 120.0


async def sarvam_batch_transcribe(
    config: CloudRestConfig,
    samples: np.ndarray,
    sample_rate: int,
    language: str | None = None,
    *,
    deadline_s: float,
    poll_initial_s: float = POLL_INITIAL_S,
    poll_max_s: float = POLL_MAX_S,
    transport: httpx.AsyncBaseTransport | None = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> dict[str, Any]:
    """Transcribe ``samples`` with one Sarvam batch job.

    Returns ``{"text", "segments", "word_timestamps": [], "language",
    "request_bytes", "response_bytes", "byte_source": "wire"}``. ``segments`` are
    the vendor's chunk-level timestamps (``{"text", "start", "end"}``); the batch
    API has no word-level timestamps.

    Raises:
        CloudASRAuthError: 401/403 from the vendor.
        CloudASRQuotaError: 429.
        CloudASRTranscriptionError: any other HTTP or transport error, a
            ``Failed`` job or file, or the job not finishing before ``deadline_s``.
    """
    started = clock()
    api = config.base_url.rstrip("/") + _JOB_PATH
    auth = {"api-subscription-key": config.api_key.get_secret_value()}
    sent = 0
    received = 0

    async with httpx.AsyncClient(timeout=_REQUEST_TIMEOUT_S, transport=transport) as client:

        async def call(
            method: str, url: str, *, headers: dict[str, str] | None = None, **kwargs: Any
        ) -> httpx.Response:
            nonlocal sent, received
            try:
                response = await client.request(method, url, headers=headers, **kwargs)
            except httpx.RequestError as exc:
                raise_for_cloud_transport(PROVIDER, type(exc).__name__)
            sent += len(response.request.content or b"")
            received += len(response.content)
            if response.status_code >= 400:
                raise_for_cloud_status(PROVIDER, response.status_code, response.text[:500])
            return response

        params: dict[str, Any] = {
            "model": config.model_name,
            "language_code": _normalize_language_for_sarvam(language or config.language_default)
            or "unknown",
            "with_timestamps": True,
        }
        job = (await call("POST", api, headers=auth, json={"job_parameters": params})).json()
        job_id = job["job_id"]

        upload = (
            await call(
                "POST",
                f"{api}/upload-files",
                headers=auth,
                json={"job_id": job_id, "files": [_INPUT_NAME]},
            )
        ).json()
        upload_url = upload["upload_urls"][_INPUT_NAME]["file_url"]
        put_headers = {"Content-Type": "audio/wav"}
        if str(upload.get("storage_container_type", "")).startswith("Azure"):
            put_headers["x-ms-blob-type"] = "BlockBlob"
        await call(
            "PUT",
            upload_url,
            headers=put_headers,
            content=wav_bytes_from_samples(samples, sample_rate),
        )

        await call("POST", f"{api}/{job_id}/start", headers=auth)
        logger.info("Sarvam batch job started (job_id=%s, model=%s)", job_id, config.model_name)

        interval = poll_initial_s
        while True:
            status = (await call("GET", f"{api}/{job_id}/status", headers=auth)).json()
            state = status.get("job_state")
            if state in _TERMINAL_OK:
                break
            if state in _TERMINAL_FAILED:
                _raise_job_failed(job_id, status.get("error_message") or _file_error(status))
            remaining = deadline_s - (clock() - started)
            if remaining <= 0:
                _raise_job_error(f"batch job {job_id} did not finish within {deadline_s:.0f}s")
            await sleep(min(interval, remaining))
            interval = min(interval * 2, poll_max_s)

        output = _output_name(job_id, status)
        download = (
            await call(
                "POST",
                f"{api}/download-files",
                headers=auth,
                json={"job_id": job_id, "files": [output]},
            )
        ).json()
        payload = (await call("GET", download["download_urls"][output]["file_url"])).json()

    return _map_result(payload, request_bytes=sent, response_bytes=received)


def _file_error(status: dict[str, Any]) -> str:
    for detail in status.get("job_details") or []:
        if detail.get("state") not in (None, "Success"):
            return str(detail.get("error_message") or detail.get("state"))
    return "no error message"


def _raise_job_failed(job_id: str, message: str) -> NoReturn:
    _raise_job_error(f"batch job {job_id} failed: {message}")


def _raise_job_error(detail: str) -> NoReturn:
    """A job-level failure (not an HTTP status): retryable, counted like any other."""
    STT_CLOUD_ASR_ERRORS_TOTAL.labels(provider=PROVIDER, **{"class": "transcription"}).inc()
    raise CloudASRTranscriptionError(f"{PROVIDER} batch transcription error: {detail}")


def _output_name(job_id: str, status: dict[str, Any]) -> str:
    details = status.get("job_details") or []
    for detail in details:
        if detail.get("state") == "Success" and detail.get("outputs"):
            return str(detail["outputs"][0]["file_name"])
    _raise_job_failed(job_id, _file_error(status))


def _map_result(
    payload: dict[str, Any], *, request_bytes: int, response_bytes: int
) -> dict[str, Any]:
    stamps = payload.get("timestamps") or {}
    chunks = stamps.get("chunks") or []
    starts = stamps.get("start_time_seconds") or []
    ends = stamps.get("end_time_seconds") or []
    segments: list[dict[str, Any]] = [
        {"text": str(text).strip(), "start": float(start), "end": float(end)}
        for text, start, end in zip(chunks, starts, ends, strict=False)
        if str(text).strip()
    ]
    text = (payload.get("transcript") or "").strip() or " ".join(str(s["text"]) for s in segments)
    return {
        "text": text,
        "segments": segments,
        "word_timestamps": [],
        "language": payload.get("language_code") or None,
        "request_bytes": request_bytes,
        "response_bytes": response_bytes,
        "byte_source": BYTE_SOURCE_WIRE,
    }
