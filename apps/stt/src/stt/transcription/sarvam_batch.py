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

The presigned URLs come from the VENDOR RESPONSE, and the vendor is whatever a tenant
admin put in a BYO connection's ``baseUrl`` — so they are untrusted. Before each PUT/GET to
one, :func:`_assert_public_https` requires ``https`` and refuses a host that is, or
resolves to, a non-global address (loopback, private, link-local, CGNAT, unspecified,
reserved, multicast; IPv4-mapped IPv6 unwrapped). A storage-URL failure reports its status
code only, never the body. Residual risk: httpx re-resolves the name at connect time, so a
DNS-rebinding answer between check and connect is not closed on a PLATFORM row; a tenant row's
client pins the address (TASK-1150).

Sarvam's job API has no cancel or delete endpoint (initiate / upload / start / status /
download only; https://docs.sarvam.ai/api-reference/speech-to-text/llms.txt, read
2026-10-31). A job that misses the deadline is therefore left to the vendor and the error
is NON-retryable (:class:`CloudASRJobError`), so a broker retry never uploads the audio a
second time.
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import socket
import time
from collections.abc import Awaitable, Callable, Sequence
from typing import Any, NoReturn
from urllib.parse import urlsplit

import httpx
import numpy as np
from hope_runtime_models.egress_transport import ResponseTooLarge

from stt.core import tenant_egress
from stt.core.exceptions import CloudASRJobError, CloudASRTranscriptionError
from stt.core.metering import BYTE_SOURCE_WIRE
from stt.core.metrics import STT_CLOUD_ASR_ERRORS_TOTAL
from stt.models.cloud_asr import (
    CloudRestConfig,
    raise_for_cloud_status,
    raise_for_cloud_transport,
    wav_bytes_from_samples,
)
from stt.pipeline.spec import ASR_PROFILE_BATCH_RANGES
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
# Per-request ceiling for one HTTP call (upload included); each call is further capped by
# what is left of the deadline.
_REQUEST_TIMEOUT_S = 120.0
# Transport margin (beside OD-3, also a mechanism constant): the caller subtracts it from
# the job's remaining Dramatiq budget, so the poll deadline fires — and the job is failed
# by name — before `TimeLimit` kills the actor mid-request.
DEADLINE_MARGIN_S = 15.0

#: hostname -> its addresses. Injected so tests never touch real DNS.
HostResolver = Callable[[str], Awaitable[Sequence[str]]]


async def _system_resolver(host: str) -> Sequence[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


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
    resolve: HostResolver = _system_resolver,
) -> dict[str, Any]:
    """Transcribe ``samples`` with one Sarvam batch job.

    Returns ``{"text", "segments", "word_timestamps": [], "language",
    "request_bytes", "response_bytes", "byte_source": "wire"}``. ``segments`` are
    the vendor's chunk-level timestamps (``{"text", "start", "end"}``); the batch
    API has no word-level timestamps.

    Raises:
        CloudASRAuthError: 401/403 from the vendor.
        CloudASRQuotaError: 429.
        CloudASRTranscriptionError: any other HTTP or transport error (a presigned
            storage URL's included — its 403 is an expired signature, not a bad key),
            or a ``Failed`` job or file.
        CloudASRJobError: (non-retryable) the job did not finish before
            ``deadline_s``, or a vendor-returned storage URL was refused.
    """
    started = clock()
    # Defence in depth (BUG-058 OD-3 review): whatever the caller passed, the poll loop never
    # runs faster than the contract's floor (`ASR_PROFILE_BATCH_RANGES`).
    poll_low, poll_high = ASR_PROFILE_BATCH_RANGES["batch_poll_interval_sec"]
    max_low, max_high = ASR_PROFILE_BATCH_RANGES["batch_poll_max_interval_sec"]
    poll_initial_s = min(max(poll_initial_s, poll_low), poll_high)
    poll_max_s = min(max(poll_max_s, max_low, poll_initial_s), max_high)
    if deadline_s <= 0:
        _raise_job_error("no job budget left to start a batch job; audio not uploaded")
    api = config.base_url.rstrip("/") + _JOB_PATH
    auth = {"api-subscription-key": config.api_key.get_secret_value()}
    sent = 0
    received = 0
    over_budget = f"batch job did not finish within the job budget ({deadline_s:.0f}s)"

    # TASK-1150 — a tenant row is guarded, and that covers the presigned URLs too: each is judged
    # again and its validated address is the one dialled. `transport` is the wire tests' seam.
    http_client = (
        httpx.AsyncClient(timeout=_REQUEST_TIMEOUT_S, transport=transport)
        if transport is not None
        else tenant_egress.cloud_http_client(config.extra, _REQUEST_TIMEOUT_S)
    )
    async with http_client as client:

        async def send(method: str, url: str, label: str, **kwargs: Any) -> httpx.Response:
            """One request, its timeout capped by the deadline. A timeout the deadline cut
            short is the budget running out: non-retryable, like the poll deadline."""
            remaining = deadline_s - (clock() - started)
            if remaining <= 0:
                _raise_job_error(f"{over_budget}, before the {label} call")
            capped = remaining < _REQUEST_TIMEOUT_S
            try:
                with tenant_egress.egress_refusals(PROVIDER):
                    return await client.request(
                        method, url, timeout=min(_REQUEST_TIMEOUT_S, remaining), **kwargs
                    )
            except ResponseTooLarge:
                raise_for_cloud_transport(PROVIDER, f"{label} ResponseTooLarge")
            except httpx.TimeoutException as exc:
                if capped:
                    _raise_job_error(f"{over_budget}, during the {label} call")
                raise_for_cloud_transport(PROVIDER, f"{label} {type(exc).__name__}")
            except httpx.RequestError as exc:
                raise_for_cloud_transport(PROVIDER, f"{label} {type(exc).__name__}")
            raise AssertionError("unreachable: raise_for_cloud_transport always raises")

        async def call(
            method: str, url: str, *, headers: dict[str, str] | None = None, **kwargs: Any
        ) -> httpx.Response:
            nonlocal sent, received
            response = await send(method, url, "vendor API", headers=headers, **kwargs)
            sent += len(response.request.content or b"")
            received += len(response.content)
            if response.status_code >= 400:
                raise_for_cloud_status(
                    PROVIDER,
                    response.status_code,
                    tenant_egress.error_detail(config.extra, response.text),
                )
            return response

        async def storage_call(method: str, url: str, **kwargs: Any) -> httpx.Response:
            """A request to a vendor-returned presigned URL: guarded, keyless, body-free errors."""
            nonlocal sent, received
            await _assert_public_https(url, resolve)
            host = urlsplit(url).hostname
            response = await send(method, url, f"storage ({host})", **kwargs)
            sent += len(response.request.content or b"")
            received += len(response.content)
            if response.status_code >= 400:
                _raise_job_error(
                    f"storage {method} to {host} failed (HTTP {response.status_code})",
                    retryable=True,
                )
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
        await storage_call(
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
                _raise_job_error(
                    f"batch job {job_id} did not finish within the job budget ({deadline_s:.0f}s); Sarvam has "
                    "no cancel endpoint, so the job is not retried (that would re-upload the audio)"
                )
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
        payload = (await storage_call("GET", download["download_urls"][output]["file_url"])).json()

    return _map_result(payload, request_bytes=sent, response_bytes=received)


def _file_error(status: dict[str, Any]) -> str:
    for detail in status.get("job_details") or []:
        if detail.get("state") not in (None, "Success"):
            return str(detail.get("error_message") or detail.get("state"))
    return "no error message"


def _raise_job_failed(job_id: str, message: str) -> NoReturn:
    _raise_job_error(f"batch job {job_id} failed: {message}", retryable=True)


def _raise_job_error(detail: str, *, retryable: bool = False) -> NoReturn:
    """A job-level failure (not a vendor-API status), counted like any other.

    ``retryable=False`` raises :class:`CloudASRJobError`, which the broker does not retry.
    """
    STT_CLOUD_ASR_ERRORS_TOTAL.labels(provider=PROVIDER, **{"class": "transcription"}).inc()
    message = f"{PROVIDER} batch transcription error: {detail}"
    if retryable:
        raise CloudASRTranscriptionError(message)
    raise CloudASRJobError(message)


def _is_public(address: str) -> bool:
    """``True`` only for a globally routable unicast address; junk is not public."""
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


async def _assert_public_https(url: str, resolve: HostResolver) -> None:
    """Refuse a vendor-returned storage URL that could reach an internal address.

    Requires ``https``, no userinfo, and a host that is — or resolves ONLY to — public
    addresses. Fails closed: an unresolvable name or an empty answer is refused. The error
    names the host only, never the URL (it carries the presigned signature).
    """
    parts = urlsplit(url)
    host = parts.hostname or ""

    def refuse(reason: str) -> NoReturn:
        _raise_job_error(f"vendor storage URL refused ({reason}; host={host or '?'})")

    if parts.scheme != "https":
        refuse("not https")
    if parts.username is not None or parts.password is not None:
        refuse("userinfo not allowed")
    if not host:
        refuse("no host")
    try:
        ipaddress.ip_address(host.split("%", 1)[0])
        addresses: Sequence[str] = [host]
    except ValueError:
        try:
            addresses = await resolve(host)
        except OSError:
            refuse("unresolvable")
    if not addresses or not all(_is_public(a) for a in addresses):
        refuse("non-public address")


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
