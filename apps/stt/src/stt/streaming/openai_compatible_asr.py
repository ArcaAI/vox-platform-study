"""A tenant's OpenAI-compatible server — per-window REST recognition (TASK-1150, AC-14/AC-16).

Transcribes one audio window (<= 30 s) with ``POST {base_url}/audio/transcriptions``, the
standard OpenAI schema. The windowing is :mod:`stt.streaming.vllm_asr`'s, reused as-is
(``split_windows``, the per-connection concurrency slot, first-failure unwrapping); the wire
is NOT. ``vllm_asr`` authenticates as a platform peer — ``X-Service-Token``, ``X-Tenant-Id``,
a request id and a W3C trace context — and none of that may reach a server the tenant owns.

**What a tenant endpoint receives (AC-16)**

* headers: ``Authorization: Bearer <key>`` plus the transport's own framing. Everything else
  is dropped by an allow-list at the transport, so an instrumentation layer that injects
  ``traceparent`` cannot leak a trace id.
* multipart fields: only ``file``, ``model``, ``language``, ``prompt``, ``response_format``
  and ``temperature``. ``response_format`` is ``json``; the standard ``{"text": ...}`` answer
  is parsed, and nothing vendor-specific is read from it.

**Egress** — every call goes through ``make_guarded_transport`` (see
:mod:`stt.core.tenant_egress`): ``public_only`` per request, the validated address is the one
dialled, no redirects, no proxy from the environment. One client serves one connection and the
cache of clients is bounded.

**Billing** — the byte counters come from the ANSWERED request only, so a retried 429 or a
window that failed and cancelled its siblings never adds bytes twice. This module records no
attempt rows.

Nothing here logs a URL, a key, a prompt or audio.
"""

from __future__ import annotations

import asyncio
import time
import weakref
from collections import OrderedDict
from types import SimpleNamespace
from typing import Any

import httpx
import numpy as np
import structlog
from hope_runtime_models.egress_transport import ResponseTooLarge

from stt.core import tenant_egress
from stt.core.exceptions import CloudASRTranscriptionError
from stt.core.metering import BYTE_SOURCE_WIRE
from stt.models.cloud_asr import (
    raise_for_cloud_status,
    raise_for_cloud_transport,
    wav_bytes_from_samples,
)
from stt.models.openai_compatible_loader import OpenAICompatibleAsrConfig
from stt.streaming.vllm_asr import (
    _DEFAULT_RETRY_AFTER_S,
    MAX_CONNECT_RETRIES,
    _first_leaf,
    _retry_after_s,
    _slot,
    is_connect_failure,
    split_timeout,
    split_windows,
)

logger = structlog.get_logger(__name__)

PROVIDER = "openai-compatible"
#: Retries after the first attempt on a timeout, a 429 (saturated) or a 5xx (unwell, not ready).
_MAX_RETRIES = 2
#: Connections kept per client when the connection declares no ``max_concurrent``.
_DEFAULT_POOL = 16
#: Clients kept per event loop. A resource bound: one per connection a tenant ever used.
MAX_CACHED_CLIENTS = 32

#: One client per (loop, connection): an ``httpx.AsyncClient`` binds to the loop that first
#: used it, and this process runs more than one. The client holds NO credential (the key is a
#: per-request header), so sharing it across the sessions of one connection is safe.
_CLIENTS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, OrderedDict[tuple[Any, ...], httpx.AsyncClient]
] = weakref.WeakKeyDictionary()
_CLOSING: set[asyncio.Task[None]] = set()


def _http_client(config: OpenAICompatibleAsrConfig) -> httpx.AsyncClient:
    """The shared client for ``config``'s connection (a seam for the wire tests).

    Guarded for a tenant row; plain for a SYSTEM row (TASK-1166). Both carry the header allow-list.
    """
    loop = asyncio.get_running_loop()
    per_loop = _CLIENTS.setdefault(loop, OrderedDict())
    key = (
        config.connection_id or "",
        config.base_url,
        config.allowed_private_hosts,
        config.timeout_s,
        config.max_concurrent,
        config.platform_funded,
    )
    client = per_loop.get(key)
    if client is None or client.is_closed:
        pool = config.max_concurrent or _DEFAULT_POOL
        limits = httpx.Limits(max_connections=pool, max_keepalive_connections=pool)
        if config.platform_funded:
            # TASK-1166: a SYSTEM connection may be an in-cluster Service (A-2), so no public-only
            # guard — but the same header allow-list, so nothing of the platform's travels.
            client = tenant_egress.platform_async_client(timeout_s=config.timeout_s, limits=limits)
        else:
            client = tenant_egress.guarded_async_client(
                timeout_s=config.timeout_s,
                allowed_private_hosts=config.allowed_private_hosts,
                limits=limits,
                provider=PROVIDER,
                wire_header_allow_list=True,
            )
        # TASK-1184 W8 D2: a short connect timeout apart from the read timeout (a lost node).
        client.timeout = split_timeout(config.timeout_s)
        per_loop[key] = client
    per_loop.move_to_end(key)
    while len(per_loop) > MAX_CACHED_CLIENTS:
        _, evicted = per_loop.popitem(last=False)
        task = loop.create_task(evicted.aclose())
        _CLOSING.add(task)
        task.add_done_callback(_CLOSING.discard)
    return client


def _limiter(config: OpenAICompatibleAsrConfig) -> Any:
    """The in-flight slot for this CONNECTION — namespaced so it never meets a `vllm` URL's."""
    scope = SimpleNamespace(
        base_url=f"{PROVIDER}:{config.connection_id or config.base_url}",
        max_concurrent=config.max_concurrent,
        per_process_cap=False,
    )
    return _slot(scope)  # type: ignore[arg-type]


def _error_detail(response: httpx.Response) -> str:
    """The server's error CODE only: its message may echo the request."""
    try:
        error = response.json().get("error")
    except (ValueError, AttributeError):
        return "error"
    if isinstance(error, dict):
        code = error.get("code") or error.get("type")
        if isinstance(code, str) and code:
            return code[:64]
    return "error"


async def openai_compatible_recognize_utterance(
    config: OpenAICompatibleAsrConfig,
    samples: np.ndarray,
    sample_rate: int,
    *,
    language: str | None,
    prompt: str | None,
    retry: tuple[int, float] | None = None,
    started_at: float | None = None,
) -> dict[str, Any]:
    """Transcribe one window via ``POST {base_url}/audio/transcriptions``.

    Returns ``{"text", "word_timestamps": [], "language", "request_bytes",
    "response_bytes", "byte_source"}`` — the keys of the other REST adapters.

    ``language`` is optional (the standard route auto-detects) and is sent as the ISO-639-1
    primary subtag when present. ``prompt`` is the agent's configured initial prompt, unchanged;
    this client never adds prior-transcript context (TASK-994).

    ``retry`` is ``(max retries, total budget seconds)`` from ``inference.retry.*`` (TASK-1150): how
    often a timeout, a 429 or a 5xx is retried, and how long after ``started_at`` (the call's start,
    shared by its windows; else this window's) an attempt may still be started. Absent, the module's
    own ``_MAX_RETRIES`` stands and there is no time limit.

    Raises:
        CloudASRAuthError: 401/403.
        CloudASRQuotaError: 429 after the retries.
        CloudASRTranscriptionError: a 5xx after the retries, any other 4xx, a timeout after the
            retries, another transport failure, a refused endpoint, or a body that is not the
            standard JSON.
    """
    primary = (language or "").split("-")[0].strip().lower()
    wav = wav_bytes_from_samples(samples, sample_rate)
    data: dict[str, str] = {
        "model": config.model_name,
        "response_format": "json",
        "temperature": "0",
    }
    if primary:
        data["language"] = primary
    if prompt:
        data["prompt"] = prompt
    headers = {"Authorization": f"Bearer {config.api_key.get_secret_value()}"}
    url = config.base_url.rstrip("/") + "/audio/transcriptions"

    max_retries, budget_s = retry if retry is not None else (_MAX_RETRIES, None)
    started = time.monotonic() if started_at is None else started_at
    attempt = 0
    connect_retries = 0
    while True:
        response: httpx.Response | None = None
        timed_out: str | None = None
        connect_failed = False
        async with _limiter(config):
            try:
                with tenant_egress.egress_refusals(PROVIDER):
                    response = await _http_client(config).post(
                        url,
                        data=data,
                        files={"file": ("audio.wav", wav, "audio/wav")},
                        headers=headers,
                    )
            except httpx.RequestError as exc:
                # A timeout, or a connect/reset/read failure (a pod died): the window is
                # idempotent, so both are retried within the budget (TASK-1184 W8).
                timed_out = type(exc).__name__
                connect_failed = is_connect_failure(exc)
            except ResponseTooLarge:
                raise_for_cloud_transport(PROVIDER, "ResponseTooLarge")
        if connect_failed and connect_retries < MAX_CONNECT_RETRIES:
            # TASK-1184 W8 D2 + OD-W7-33: the request never reached the server (a lost node): an
            # immediate retry, with or without a budget and separate from the budget's attempts.
            connect_retries += 1
            logger.info(
                "stt.openai_compatible.connect_retry",
                model=config.model_name,
                retry=connect_retries,
            )
            continue
        status = response.status_code if response is not None else None
        retryable = timed_out is not None or status == 429 or (status or 0) >= 500
        if attempt < max_retries and retryable:
            delay = _retry_after_s(response) if response is not None else _DEFAULT_RETRY_AFTER_S
            if budget_s is None or time.monotonic() - started + delay < budget_s:
                attempt += 1
                logger.info(
                    "stt.openai_compatible.retry",
                    model=config.model_name,
                    status=status,
                    timed_out=timed_out is not None,
                    attempt=attempt,
                    delay_s=delay,
                )
                # Sleep OUTSIDE the slot: a saturated server is exactly when the slot must go to
                # a request that can use it.
                await asyncio.sleep(delay)
                continue
            logger.warning(
                "stt.openai_compatible.retry_budget_exhausted",
                model=config.model_name,
                status=status,
                timed_out=timed_out is not None,
                attempt=attempt,
                budget_s=budget_s,
            )
        if timed_out is not None:
            raise_for_cloud_transport(PROVIDER, timed_out)
        break

    assert response is not None  # a timeout left the loop by raising
    if response.status_code >= 400:
        raise_for_cloud_status(PROVIDER, response.status_code, _error_detail(response))

    try:
        payload = response.json()
    except ValueError:
        payload = None
    if not isinstance(payload, dict):
        raise CloudASRTranscriptionError(
            f"{PROVIDER} returned a body that is not the standard transcription JSON"
        )
    text = payload.get("text")
    detected = payload.get("language")
    return {
        "text": text.strip() if isinstance(text, str) else "",
        "word_timestamps": [],
        "language": detected if isinstance(detected, str) and detected else primary or None,
        "request_bytes": len(wav),
        "response_bytes": len(response.content),
        # The bytes crossed a network we do not own: a tenant's, but egress all the same.
        "byte_source": BYTE_SOURCE_WIRE,
    }


async def openai_compatible_recognize_windows(
    config: OpenAICompatibleAsrConfig,
    samples: np.ndarray,
    sample_rate: int,
    *,
    window_s: float | None,
    language: str | None,
    prompt: str | None,
    retry: tuple[int, float] | None = None,
) -> dict[str, Any]:
    """Transcribe audio of any length as <= 30 s windows, decoded concurrently.

    Windows are cut by :func:`~stt.streaming.vllm_asr.split_windows`, sent together in an
    ``asyncio.TaskGroup`` (the per-connection slot bounds how many are in flight), and
    reassembled in AUDIO order: one segment per window, its times offset by the window's
    start. Every window carries the same agent prompt — never the previous window's text.

    The first window to fail CANCELS its siblings and the caller receives that window's own
    typed error. A failed utterance returns no result, so it contributes no bytes.
    """
    audio = np.asarray(samples, dtype=np.float32)
    spans = split_windows(audio, sample_rate, window_s)
    started = time.monotonic()
    try:
        async with asyncio.TaskGroup() as group:
            tasks = [
                group.create_task(
                    openai_compatible_recognize_utterance(
                        config,
                        audio[start:end],
                        sample_rate,
                        language=language,
                        prompt=prompt,
                        retry=retry,
                        started_at=started,
                    )
                )
                for start, end in spans
            ]
    except BaseExceptionGroup as group_error:
        raise _first_leaf(group_error) from None
    results = [task.result() for task in tasks]

    segments: list[dict[str, Any]] = []
    for (start, end), result in zip(spans, results, strict=True):
        if result["text"]:
            segments.append(
                {
                    "text": result["text"],
                    "start": round(start / float(sample_rate), 4),
                    "end": round(end / float(sample_rate), 4),
                }
            )
    return {
        "text": " ".join(seg["text"] for seg in segments),
        "word_timestamps": [],
        "segments": segments,
        "language": results[0]["language"] if results else None,
        "request_bytes": sum(int(r["request_bytes"]) for r in results),
        "response_bytes": sum(int(r["response_bytes"]) for r in results),
        "byte_source": BYTE_SOURCE_WIRE,
    }
