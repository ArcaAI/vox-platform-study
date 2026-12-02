"""Whisper on the in-cluster `vllm` service — per-window REST recognition (TASK-1021).

Transcribes one audio window (≤ 30 s) through the OpenAI transcription schema the
`vllm` service implements (contract C-3): ``POST {base_url}/audio/transcriptions``,
multipart WAV, ``response_format=verbose_json``. Mirrors
:mod:`stt.streaming.openai_asr`, with three differences that follow from the
server being OUR hardware rather than a vendor's:

* **Auth is the house peer pattern** (D-10): ``X-Service-Token`` carries this
  service's ``INTERNAL_ACCESS_TOKEN``, ``X-Tenant-Id`` is mandatory, and the
  request id and W3C ``traceparent`` ride along so one clinical utterance is one
  trace across `stt` and `vllm`.
* **Backpressure is local.** A per-process, per-event-loop semaphore keyed by
  ``base_url`` caps in-flight requests at the connection's ``max_concurrent``, and a
  429, or a 503 whose ``error.code`` is transient (capacity, draining, spec read), is
  retried briefly (``Retry-After``, capped) before it is raised as a typed Cloud ASR
  error, which is what ``engine_switch`` fails over on.
* **Finals first** (TASK-1176). Every request says what it is
  (``X-Hope-Decode-Kind: partial | final | batch``). Under a cap, ``reserved_for_finals``
  of the slots are closed to partials, and a partial that finds no room RIGHT NOW is
  skipped (:class:`PartialSkipped`): not sent on this attempt — a partial is never queued
  for a slot — while a final or a batch window waits for the next slot in arrival order.
  While any final waits, every partial on that process and pool is skipped; that is the
  intended order, and under steady final queueing live tentative text pauses until the
  queue clears. With no cap nothing is bounded or skipped (today's behaviour). The bound
  is per speech-service process and event loop: with N replicas the pool sees up to
  N x ``max_concurrent``.
* **Truncation is reported, never guessed.** The server returns
  ``x_hope.truncation`` (D-9); a suspected truncation is logged by its shape only —
  never the transcript.
"""

from __future__ import annotations

import asyncio
import collections
import contextlib
import contextvars
import functools
import ipaddress
import math
import ssl
import time
import weakref
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass
from time import perf_counter as _wait_clock  # slot-wait timing; apart from the retry clock
from typing import Any
from urllib.parse import urlsplit

import httpx
import numpy as np
import structlog
from hope_obs import get_tracer, outbound_context_headers
from hope_otel.trace_propagation import inject_trace_carrier
from opentelemetry.trace import SpanKind, StatusCode

from stt.core.exceptions import CloudASRError, CloudASRTranscriptionError
from stt.core.metering import BYTE_SOURCE_WIRE
from stt.core.metrics import observe_vllm_slot_wait, record_partial_skipped
from stt.models.cloud_asr import (
    raise_for_cloud_status,
    raise_for_cloud_transport,
    wav_bytes_from_samples,
)
from stt.models.vllm_loader import VllmAsrConfig, effective_reserved_for_finals

logger = structlog.get_logger(__name__)
#: A proxy resolved against the CURRENT global provider (``hope_obs.get_tracer``): with no
#: OTLP endpoint it is a no-op tracer, so the span below costs nothing and the outgoing
#: request carries no trace header, exactly as before (TASK-1176 W-35).
_TRACER = get_tracer("stt.vllm")

PROVIDER = "vllm"
#: Retries after the first attempt on a 429 (engine saturated) or 503 (capacity).
_MAX_RETRIES = 2
#: ``Retry-After`` absent or unparseable → this; a larger value is capped at the ceiling.
_DEFAULT_RETRY_AFTER_S = 0.5
_RETRY_AFTER_CEILING_S = 2.0
#: A 503 is retried only when its ``error.code`` names a condition that clears by
#: waiting (C-3): the engine is SATURATED (``engine_capacity``), the replica is
#: ``draining`` (the Service routes the retry to a sibling), or the gateway's
#: serving-spec read failed transiently (``serving_spec_unavailable``). Every other
#: 503 — ``engine_load_failed``, ``ENGINE_BACKEND_UNAVAILABLE``, ``MODEL_NOT_PUBLISHED``,
#: an ``EngineBuildRefused`` code — will not clear by waiting, so it fails over at
#: once, whether or not it carries ``Retry-After`` (the header only sizes the delay).
_TRANSIENT_503_CODES = frozenset({"engine_capacity", "draining", "serving_spec_unavailable"})

#: TASK-1176 — the decode-kind header (pool route contract C-3): ``partial`` for a live
#: partial decode, ``batch`` for every window of a batch (file) transcription, ``final``
#: for everything else — live finals and each window of a split final. Any other value
#: given to this module is sent as ``final``, which is also what the pool assumes when the
#: header is absent.
DECODE_KIND_HEADER = "X-Hope-Decode-Kind"
DECODE_PARTIAL = "partial"
DECODE_FINAL = "final"
DECODE_BATCH = "batch"
_DECODE_KINDS = frozenset({DECODE_PARTIAL, DECODE_FINAL, DECODE_BATCH})


def _normalized_kind(kind: str | None) -> str:
    return kind if kind in _DECODE_KINDS else DECODE_FINAL


#: The kind of the decode being run, set by the streaming inference worker around its
#: engine call (:func:`decode_kind_scope`). A context variable rather than an argument
#: because the worker's engine callables are built elsewhere with fixed signatures;
#: each task (and each window's task) carries its own copy, so one session's partial
#: never marks another's final. Unset is a final; the batch path passes ``batch``.
_DECODE_KIND: contextvars.ContextVar[str] = contextvars.ContextVar(
    "stt_vllm_decode_kind", default=DECODE_FINAL
)

#: ``asyncio.Semaphore`` binds to the loop it first blocks on, and this process runs
#: more than one loop (the API loop and each worker thread's), so the cap is kept per
#: loop. Entries die with their loop. The bound is therefore per process AND per loop:
#: it multiplies with replicas (TASK-1176).
_SEMAPHORES: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, dict[str, _PoolSlots]] = (
    weakref.WeakKeyDictionary()
)


#: TASK-1184 W8 lane D — the in-flight cap is per process, so it multiplies with STT replicas.
#: A declared pool-wide cap is divided by the live STT workers, read from the admission
#: ``workers`` ZSET (``{stt:admission}:workers``, score = heartbeat expiry in ms). The count is
#: cached and refreshed in the background: a request NEVER waits on Redis, and an unreadable
#: count keeps the last value (1 until the first read).
_WORKERS_ZSET = "{stt:admission}:workers"
_WORKER_COUNT_TTL_S = 5.0
_WORKER_COUNT_TIMEOUT_S = 1.0

#: TASK-1184 W8 D2 (E-7) — the connect phase has its own short timeout, apart from the read
#: timeout: a node that is gone leaves its endpoint "ready" in the Service for ~48 s, and a
#: 30 s connect wait per attempt silently dropped utterances. A transport constant, like the
#: worker-count timeout above; capped at ``timeout_s`` when that is smaller.
_CONNECT_TIMEOUT_S = 2.0
#: TASK-1184 OD-W7-33 (lab E-7 repeat): free retries of a request that never reached vLLM. A retry goes
#: back through the same Service, which lists a lost node's pod for ~45 s, so one retry hit it again
#: about half the time; with two pods, four leave ~3 % of requests on the dead pod (worst case +8 s).
MAX_CONNECT_RETRIES = 4
#: OD-W7-33 + D3b (lab E-7 on 1757): a request in flight when its GPU died ends in one of these
#: (ReadTimeout waiting for the answer, WriteTimeout uploading on a pooled connection); a final
#: gets ONE free retry for either, shared.
_IN_FLIGHT_TIMEOUTS = frozenset({"ReadTimeout", "WriteTimeout"})


def split_timeout(timeout_s: float) -> httpx.Timeout:
    """``timeout_s`` for read/write/pool, a short connect timeout (never above ``timeout_s``)."""
    return httpx.Timeout(timeout_s, connect=min(_CONNECT_TIMEOUT_S, timeout_s))


def is_connect_failure(exc: BaseException) -> bool:
    """The request never reached the server (connect refused or timed out): a retry is safe."""
    return isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout))


_worker_counter: Callable[[], Awaitable[int]] | None = None
_worker_count = 1
_worker_count_at = -math.inf
_worker_count_refreshing = False
_REFRESH_TASKS: set[asyncio.Task[int]] = set()


def configure_live_worker_counter(counter: Callable[[], Awaitable[int]] | None) -> None:
    """Install (or, with ``None``, remove) the live-STT-worker counter; resets the cache."""
    global _worker_counter, _worker_count, _worker_count_at
    _worker_counter = counter
    _worker_count = 1
    _worker_count_at = -math.inf


def redis_live_worker_counter(
    redis: Any, *, clock: Callable[[], float] = time.time, key: str = _WORKERS_ZSET
) -> Callable[[], Awaitable[int]]:
    """A counter of workers whose heartbeat expiry is still in the future (alive: score > now)."""

    async def count() -> int:
        return int(await redis.zcount(key, f"({int(clock() * 1000)}", "+inf"))

    return count


async def refresh_live_worker_count() -> int:
    """Read the count now (bounded) and cache it; a failure keeps the previous value."""
    global _worker_count, _worker_count_at, _worker_count_refreshing
    counter = _worker_counter
    if counter is None:
        return _worker_count
    _worker_count_refreshing = True
    try:
        value = await asyncio.wait_for(counter(), timeout=_WORKER_COUNT_TIMEOUT_S)
        if counter is _worker_counter:
            _worker_count = max(1, int(value))
    except Exception as exc:  # noqa: BLE001 — never fatal: the last count keeps serving
        logger.warning("stt.vllm.live_worker_count_failed", error_type=type(exc).__name__)
    finally:
        _worker_count_at = time.monotonic()
        _worker_count_refreshing = False
    return _worker_count


def live_worker_count() -> int:
    """The cached live-worker count (>= 1); schedules a refresh when stale, never awaits."""
    if (
        _worker_counter is not None
        and not _worker_count_refreshing
        and time.monotonic() - _worker_count_at > _WORKER_COUNT_TTL_S
    ):
        try:
            task = asyncio.get_running_loop().create_task(refresh_live_worker_count())
        except RuntimeError:
            return _worker_count
        _REFRESH_TASKS.add(task)
        task.add_done_callback(_REFRESH_TASKS.discard)
    return _worker_count


def effective_cap(config: VllmAsrConfig) -> int | None:
    """``config.max_concurrent`` divided by the live STT workers (min 1) unless per-process."""
    cap = config.max_concurrent
    if cap is None or config.per_process_cap:
        return cap
    return max(1, cap // live_worker_count())


class _ResizableSemaphore:
    """A FIFO counting semaphore whose limit can change while requests hold slots.

    A cap change (a connection edit, a worker-count change) resizes THIS object instead of
    replacing it, so requests already in flight keep counting against the new cap: a
    lowered cap admits nothing until in-flight falls below it. Single event loop, no
    ``await`` between a check and its take.
    """

    def __init__(self, limit: int) -> None:
        self._limit = limit
        self._in_flight = 0
        self._waiters: collections.deque[asyncio.Future[None]] = collections.deque()

    def locked(self) -> bool:
        return self._in_flight >= self._limit or bool(self._waiters)

    def resize(self, limit: int) -> None:
        self._limit = limit
        self._wake()

    def _wake(self) -> None:
        while self._waiters and self._in_flight < self._limit:
            waiter = self._waiters.popleft()
            if not waiter.done():
                self._in_flight += 1  # handed to the waiter before it runs
                waiter.set_result(None)

    async def acquire(self) -> None:
        if self._in_flight < self._limit and not self._waiters:
            self._in_flight += 1
            return
        waiter: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        self._waiters.append(waiter)
        try:
            await waiter
        except asyncio.CancelledError:
            if waiter.done() and not waiter.cancelled():
                self.release()  # the slot was already handed over
            else:
                with contextlib.suppress(ValueError):
                    self._waiters.remove(waiter)
                self._wake()
            raise

    def release(self) -> None:
        self._in_flight -= 1
        self._wake()

    async def __aenter__(self) -> None:
        await self.acquire()

    async def __aexit__(self, *exc_info: object) -> None:
        self.release()


@dataclass
class _PoolSlots:
    """One pool's in-flight bound on one event loop.

    ``semaphore`` holds ``max_concurrent`` slots shared by partials and finals; finals
    wait on it in arrival order. ``partials_in_flight`` counts the slots partials hold,
    so a partial can be refused once it reaches ``max_concurrent - reserved``.
    """

    max_concurrent: int
    semaphore: _ResizableSemaphore
    partials_in_flight: int = 0


class PartialSkipped(Exception):  # noqa: N818 — an outcome, not an error
    """A partial decode was not sent on this attempt: the pool had no room for partials.

    Usually that is its first attempt. It can also be a re-entry after a 429 or a
    transient 503 backoff — that partial WAS sent once, and is counted under
    ``reason="retry_no_slot"`` rather than ``no_slot``. A partial is never queued for a
    slot. Deliberately not a :class:`~stt.core.exceptions.CloudASRError` or
    ``ModelError``: it is no engine failure, so ``engine_switch`` ignores it, nothing
    retries the skip, and the worker publishes no partial for that tick. The next tick
    may succeed.

    A partial split into several windows would count one skip per window; that is not
    reachable today, because a partial is sent as a single window.
    """

    def __init__(self, pool: str) -> None:
        super().__init__(f"partial skipped: no free slot on pool {pool}")
        self.pool = pool


def current_decode_kind() -> str:
    """The decode kind of the running context (``final`` unless marked)."""
    return _DECODE_KIND.get()


@contextlib.contextmanager
def decode_kind_scope(kind: str) -> Iterator[None]:
    """Mark every vLLM request issued inside this block as ``kind`` (unknown → final)."""
    token = _DECODE_KIND.set(_normalized_kind(kind))
    try:
        yield
    finally:
        _DECODE_KIND.reset(token)


@functools.lru_cache(maxsize=64)
def pool_label(base_url: str) -> str:
    """The pool's Service name for metric labels: the host up to its first dot.

    ``http://hope-vllm-asr:8867/v1`` and ``http://hope-vllm-asr.ns.svc:8867/v1`` are both
    ``hope-vllm-asr``. An IP literal is kept whole (cutting it at a dot would merge
    unrelated pools). Never the URL, never the port; ``unknown`` when no host parses.
    """
    try:
        host = urlsplit(base_url).hostname
    except ValueError:
        return "unknown"
    if not host:
        return "unknown"
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return host.split(".", 1)[0] or "unknown"
    return host


class VllmSessionContextError(RuntimeError):
    """A vLLM callable was asked to build without what every request must carry.

    ``X-Tenant-Id`` is mandatory on the wire (C-3) and the route needs a Whisper
    language token, so a callable missing either would fail every utterance — or,
    worse, send another session's tenant. It refuses at BUILD time instead, so the
    session falls through to its fallback chain.
    """


@functools.cache
def _tls_context() -> ssl.SSLContext:
    """One context per process: loading the CA bundle blocks the event loop (BUG-089)."""
    return httpx.create_ssl_context()


def _http_client(timeout_s: float) -> httpx.AsyncClient:
    """The HTTP client for one request (a seam for the wire-level tests).

    The client and its connection stay per request: a ``draining`` retry must be able
    to reach a sibling replica, which a kept-alive connection would not.
    """
    return httpx.AsyncClient(timeout=split_timeout(timeout_s), verify=_tls_context())


def _pool_slots(config: VllmAsrConfig, max_concurrent: int) -> _PoolSlots:
    per_loop = _SEMAPHORES.setdefault(asyncio.get_running_loop(), {})
    current = per_loop.get(config.base_url)
    if current is None:
        current = _PoolSlots(max_concurrent, _ResizableSemaphore(max_concurrent))
        per_loop[config.base_url] = current
    elif current.max_concurrent != max_concurrent:
        # A changed cap resizes the ONE limiter: in-flight requests still count against it,
        # so a lowered cap never lets more than the new cap through.
        current.max_concurrent = max_concurrent
        current.semaphore.resize(max_concurrent)
    return current


@contextlib.asynccontextmanager
async def _slot(
    config: VllmAsrConfig, kind: str = DECODE_FINAL, *, retrying: bool = False
) -> AsyncIterator[None]:
    """The in-flight slot for ``config.base_url`` — unbounded when no cap is declared.

    Also the slot of the tenant OpenAI-compatible adapter (``openai_compatible_asr``),
    which calls it without a kind: a final, i.e. the plain FIFO cap it always had.

    Under a cap a FINAL waits for a slot (FIFO). A BATCH window is admitted exactly like
    a final; giving batch its own slot set or the lowest priority is a later lane. A
    PARTIAL is admitted only while a slot is free right now — no final waiting for one
    either — and partials hold fewer than ``max_concurrent - reserved_for_finals``;
    otherwise it raises :class:`PartialSkipped` at once (``retrying``: this is a re-entry
    after a backoff, counted as ``retry_no_slot``). One event loop and no ``await``
    between the check and the take (an unlocked ``Semaphore.acquire`` does not yield),
    so the check cannot go stale.
    """
    cap = effective_cap(config)
    if cap is None:
        yield
        return
    slots = _pool_slots(config, cap)
    if kind != DECODE_PARTIAL:
        async with slots.semaphore:
            yield
        return
    partial_cap = cap - effective_reserved_for_finals(cap, config.reserved_for_finals)
    if slots.semaphore.locked() or slots.partials_in_flight >= partial_cap:
        pool = pool_label(config.base_url)
        reason = "retry_no_slot" if retrying else "no_slot"
        record_partial_skipped(pool=pool, reason=reason)
        logger.debug("stt.vllm.partial_skipped", pool=pool, reason=reason)
        raise PartialSkipped(pool)
    await slots.semaphore.acquire()  # free (checked above): returns without yielding
    slots.partials_in_flight += 1
    try:
        yield
    finally:
        slots.partials_in_flight -= 1
        slots.semaphore.release()


def _retry_after_s(response: httpx.Response) -> float:
    try:
        value = float(response.headers.get("Retry-After", _DEFAULT_RETRY_AFTER_S))
    except ValueError:
        value = _DEFAULT_RETRY_AFTER_S
    return max(0.0, min(value, _RETRY_AFTER_CEILING_S))


def _is_retryable(response: httpx.Response) -> bool:
    if response.status_code == 429:
        return True
    if response.status_code != 503:
        return False
    try:
        error = response.json().get("error")
    except (ValueError, AttributeError):
        return False
    return isinstance(error, dict) and error.get("code") in _TRANSIENT_503_CODES


def _error_detail(response: httpx.Response) -> str:
    """``<code>: <message>`` from the OpenAI error shape, else the raw body (bounded)."""
    try:
        error = response.json().get("error") or {}
    except (ValueError, AttributeError):
        return response.text[:500]
    if not isinstance(error, dict):
        return response.text[:500]
    code = error.get("code") or error.get("type") or "error"
    message = str(error.get("message") or "")[:300]
    return f"{code}: {message}" if message else str(code)


def _headers(
    tenant_id: str, request_id: str | None, service_token: str, decode_kind: str
) -> dict[str, str]:
    headers = {"X-Tenant-Id": tenant_id, DECODE_KIND_HEADER: decode_kind}
    if service_token:  # empty ⇒ dev bypass on the `vllm` side; never send a blank header
        headers["X-Service-Token"] = service_token
    headers.update(outbound_context_headers())
    if request_id:
        headers["X-Request-Id"] = request_id
    # No trace header here: each attempt takes its own inside its span (`_send_attempt`).
    return headers


def spec_temperature(inference_config: Any) -> float:
    """The agent's decoding temperature from ``InferenceConfig.temperature`` (TASK-1176 F-1).

    The field is a LADDER (faster-whisper takes one); this route takes one value, so only the
    BASE rung is expressible — the same rule as the whisper.cpp adapter. ``spec.py`` sends
    ``[decoding.temperature]`` when the spec has one; the dataclass default ladder starts at
    0.0, so a spec without one keeps the 0 this adapter always sent.
    """
    value = getattr(inference_config, "temperature", None)
    if isinstance(value, (list, tuple)):
        value = value[0] if value else None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    return 0.0


def temperature_field(temperature: float) -> str:
    """The form value: clamped to the route's [0, 1] (it answers 400 outside), shortest form.

    NaN is 0 (today's behaviour) and an infinity is clamped like any other value — never a
    400 on every utterance.
    """
    if math.isnan(temperature):
        return "0"
    return f"{min(max(float(temperature), 0.0), 1.0):g}"


class _TransportFailure(Exception):  # noqa: N818 — internal signal, converted at the retry loop
    """A connect/reset/read failure (a pod died): the window is idempotent, so it is retried."""

    def __init__(self, name: str, *, connect: bool = False) -> None:
        super().__init__(name)
        self.name = name
        #: The request never reached the server (connect phase), so a retry is always safe.
        self.connect = connect


#: The span around one engine attempt (TASK-1176, standard W-35).
ENGINE_SPAN_NAME = "stt.vllm.transcribe"


async def _send_attempt(
    config: VllmAsrConfig,
    url: str,
    data: dict[str, str],
    wav: bytes,
    headers: dict[str, str],
    *,
    pool: str,
    kind: str,
    attempt: int,
    audio_seconds: float,
) -> httpx.Response:
    """One ``POST`` to the pool inside its span: send to response, never the slot wait.

    The span's attributes are an allow-list — pool, decode kind, attempt, model slug, the
    window's duration and the response status. Never the transcript, audio, prompt, tenant,
    session or URL, so the exception is not recorded on the span either (an httpx error's
    message names the URL); a failure is an ERROR status carrying the exception's CLASS.

    The ``traceparent`` is taken INSIDE the span, so this span is an ANCESTOR of the pool's
    span. With ``hope_obs``' httpx auto-instrumentation on (production), httpx's own client
    span sits in between and injects its own ``traceparent``; the allow-list above covers
    THIS span's attributes only. With tracing off the span is the no-op one: the caller's
    ``traceparent``, if any, is forwarded unchanged, and with none no trace header is sent.
    """
    with _TRACER.start_as_current_span(
        ENGINE_SPAN_NAME,
        kind=SpanKind.CLIENT,
        attributes={
            "stt.vllm.pool": pool,
            "stt.vllm.decode": kind,
            "stt.vllm.attempt": attempt,
            "stt.vllm.model": config.model_slug,
            "stt.vllm.audio_seconds": audio_seconds,
        },
        record_exception=False,
        set_status_on_exception=False,
    ) as span:
        try:
            async with _http_client(config.timeout_s) as client:
                response = await client.post(
                    url,
                    data=data,
                    files={"file": ("audio.wav", wav, "audio/wav")},
                    headers={**headers, **inject_trace_carrier()},
                )
        except httpx.RequestError as exc:
            span.set_status(StatusCode.ERROR, type(exc).__name__)
            raise _TransportFailure(type(exc).__name__, connect=is_connect_failure(exc)) from None
        span.set_attribute("http.response.status_code", response.status_code)
        if response.status_code >= 400:
            span.set_status(StatusCode.ERROR)
        return response


async def vllm_recognize_utterance(
    config: VllmAsrConfig,
    samples: np.ndarray,
    sample_rate: int,
    *,
    language: str,
    prompt: str | None,
    tenant_id: str,
    request_id: str | None,
    service_token: str,
    retry: tuple[int, float] | None = None,
    started_at: float | None = None,
    abandoned: asyncio.Event | None = None,
    decode_kind: str | None = None,
    temperature: float = 0.0,
) -> dict[str, Any]:
    """Transcribe one window via ``POST {base_url}/audio/transcriptions``.

    Returns ``{"text", "word_timestamps": [], "language", "truncation",
    "request_bytes", "response_bytes", "byte_source"}`` — the keys of
    :func:`~stt.streaming.openai_asr.openai_recognize_utterance` plus
    ``truncation`` (the server's ``x_hope.truncation``, or ``None``) and ``engine_ms``.
    ``byte_source`` is ``wire``: TASK-1188 P3-OD-1 meters the network of an internal
    self-hosted call too, and these are the body bytes this request put on the wire and
    read back (the whole multipart body, not just the WAV inside it). The gateway's egress
    sums stay third-party only by filtering on the row's deployment, not on this label.
    ``engine_ms`` is vLLM's OWN ``x_hope.decode_ms`` (P3-OD-2): the measured GPU time of
    this decode, ``None`` when the server reported none (never ``0``).

    ``prompt`` is the agent's configured initial prompt, passed through unchanged;
    this client never adds prior-transcript context (TASK-994).

    ``retry`` is ``(max retries, total budget seconds)`` from ``inference.retry.*`` (TASK-1150),
    counted from ``started_at`` (the call's start, shared by its windows; else this window's).
    Absent, ``_MAX_RETRIES`` stands with no time limit. This loop is the only retry on the engine.

    ``abandoned`` is set by :func:`vllm_recognize_windows` once a sibling window has
    failed the file; a window that wins the slot after that is cancelled before it sends.

    ``decode_kind`` (``partial`` | ``final`` | ``batch``; anything else is ``final``) is
    sent as ``X-Hope-Decode-Kind`` and picks the admission rule (:func:`_slot`); absent,
    the context's mark (:func:`decode_kind_scope`) stands, and an unmarked call is a
    final (TASK-1176). ``stt_vllm_slot_wait_seconds`` is observed once per ATTEMPT after
    its slot is taken, so with retries and windows its ``_count`` is not a number of
    decodes; a wait ended by cancellation (or by a skip) is not recorded.

    ``temperature`` is the agent's resolved decoding temperature (:func:`spec_temperature`),
    sent clamped to the route's range [0, 1] (:func:`temperature_field`); the default 0.0 is
    what this adapter always sent before (TASK-1176 F-1).

    Raises:
        PartialSkipped: a partial found no room on a bounded pool on this attempt (not a
            failure; on a re-entry after a backoff it was sent once before).
        CloudASRAuthError: 401/403 — the service token was refused.
        CloudASRQuotaError: 429 after the retries.
        CloudASRTranscriptionError: 503 after the retries, any other 4xx/5xx, a
            transport failure, or no language to send.
    """
    primary = (language or "").split("-")[0].strip().lower()
    if not primary:
        # Whisper-on-vLLM needs the language token (C-3 deviates from OpenAI here);
        # the server would answer 400 `language_required`.
        raise CloudASRTranscriptionError(
            "vllm transcription requires a language: the session resolved none"
        )
    if not tenant_id:
        raise CloudASRTranscriptionError("vllm transcription requires X-Tenant-Id")

    wav = wav_bytes_from_samples(samples, sample_rate)
    data: dict[str, str] = {
        "model": config.model_slug,
        "language": primary,
        "response_format": "verbose_json",
        "temperature": temperature_field(temperature),
    }
    if prompt:
        data["prompt"] = prompt
    kind = _normalized_kind(decode_kind or _DECODE_KIND.get())
    headers = _headers(tenant_id, request_id, service_token, kind)
    url = config.base_url.rstrip("/") + "/audio/transcriptions"
    pool = pool_label(config.base_url)
    audio_seconds = len(samples) / float(sample_rate) if sample_rate else 0.0

    max_retries, budget_s = retry if retry is not None else (_MAX_RETRIES, None)
    started = time.monotonic() if started_at is None else started_at
    attempt = 0
    connect_retries = 0
    read_retried = False
    while True:
        waiting_since = _wait_clock()
        async with _slot(config, kind, retrying=attempt > 0 or connect_retries > 0 or read_retried):
            if abandoned is not None and abandoned.is_set():
                # The failing window released this slot just before its error reached
                # the TaskGroup, so its cancellation of us has not landed yet.
                raise asyncio.CancelledError
            observe_vllm_slot_wait(pool=pool, decode=kind, seconds=_wait_clock() - waiting_since)
            transport_failure: str | None = None
            connect_failed = False
            try:
                response = await _send_attempt(
                    config,
                    url,
                    data,
                    wav,
                    headers,
                    pool=pool,
                    kind=kind,
                    attempt=attempt,
                    audio_seconds=audio_seconds,
                )
            except _TransportFailure as failure:
                transport_failure = failure.name
                connect_failed = failure.connect
        if transport_failure is not None:
            if connect_failed and connect_retries < MAX_CONNECT_RETRIES:
                # TASK-1184 W8 D2 + OD-W7-33: the request never reached vLLM (a lost node), so an
                # immediate retry on a fresh connection is safe with or without a budget and is
                # separate from the budget's attempts; up to MAX_CONNECT_RETRIES of them.
                connect_retries += 1
                logger.info(
                    "stt.vllm.connect_retry",
                    model_slug=config.model_slug,
                    transport_error=transport_failure,
                    retry=connect_retries,
                )
                continue
            if (
                transport_failure in _IN_FLIGHT_TIMEOUTS
                and kind == DECODE_FINAL
                and not read_retried
            ):
                # OD-W7-33 + D3b: a final in flight on a GPU that died ends in Read- or
                # WriteTimeout. A transcription has no side effects, so a final gets ONE free
                # retry; a partial is superseded by the next one and is not retried here.
                read_retried = True
                logger.info(
                    "stt.vllm.read_timeout_retry",
                    model_slug=config.model_slug,
                    transport_error=transport_failure,
                )
                continue
            delay = _DEFAULT_RETRY_AFTER_S
            # Only under the governed budget (``retry`` given); with none, a transport
            # failure fails at once, as before.
            if (
                retry is not None
                and attempt < max_retries
                and (budget_s is None or time.monotonic() - started + delay < budget_s)
            ):
                attempt += 1
                logger.info(
                    "stt.vllm.retry",
                    model_slug=config.model_slug,
                    status=None,
                    transport_error=transport_failure,
                    attempt=attempt,
                    delay_s=delay,
                )
                await asyncio.sleep(delay)
                continue
            raise_for_cloud_transport(PROVIDER, transport_failure)
        if attempt < max_retries and _is_retryable(response):
            delay = _retry_after_s(response)
            if budget_s is not None and time.monotonic() - started + delay >= budget_s:
                logger.warning(
                    "stt.vllm.retry_budget_exhausted",
                    model_slug=config.model_slug,
                    status=response.status_code,
                    attempt=attempt,
                    budget_s=budget_s,
                )
                break
            attempt += 1
            logger.info(
                "stt.vllm.retry",
                model_slug=config.model_slug,
                status=response.status_code,
                attempt=attempt,
                delay_s=delay,
            )
            # Sleep OUTSIDE the slot: a saturated engine is exactly when the slot
            # must go to a request that can use it.
            await asyncio.sleep(delay)
            continue
        break

    if response.status_code >= 400:
        raise_for_cloud_status(PROVIDER, response.status_code, _error_detail(response))

    try:
        payload = response.json()
    except ValueError:
        raise CloudASRTranscriptionError("vllm returned a non-JSON transcription body") from None

    x_hope = payload.get("x_hope") if isinstance(payload, dict) else None
    truncation = x_hope.get("truncation") if isinstance(x_hope, dict) else None
    if isinstance(truncation, dict) and truncation.get("suspected"):
        logger.warning(
            "stt.vllm.truncation_suspected",
            model_slug=config.model_slug,
            reason=truncation.get("reason"),
            voiced_seconds=truncation.get("voiced_seconds"),
            chars=truncation.get("chars"),
        )

    return {
        "text": (payload.get("text") or "").strip(),
        "word_timestamps": [],
        "language": payload.get("language") or primary,
        "truncation": truncation if isinstance(truncation, dict) else None,
        "request_bytes": _request_wire_bytes(response, fallback=len(wav)),
        "response_bytes": len(response.content),
        "byte_source": BYTE_SOURCE_WIRE,
        "engine_ms": _decode_ms(x_hope),
    }


def _request_wire_bytes(response: httpx.Response, *, fallback: int) -> int:
    """The body bytes the answered request put on the wire (TASK-1188 P3-OD-1).

    The multipart body is built from bytes, so httpx states its ``Content-Length``; the WAV
    length is only the fallback for a request that somehow carries none.
    """
    try:
        length = response.request.headers.get("content-length")
    except RuntimeError:  # a Response built without a request
        return fallback
    try:
        return int(length) if length is not None else fallback
    except ValueError:
        return fallback


def _decode_ms(x_hope: Any) -> float | None:
    """vLLM's measured decode time for this request (P3-OD-2), or ``None`` if it gave none."""
    value = x_hope.get("decode_ms") if isinstance(x_hope, dict) else None
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value) if math.isfinite(value) and value >= 0 else None


#: The route's hard ceiling (C-3: ``file`` ≤ 30 s). A window never exceeds it.
MAX_WINDOW_S = 30.0


def split_windows(
    samples: np.ndarray, sample_rate: int, window_s: float | None
) -> list[tuple[int, int]]:
    """``[start, end)`` sample spans of at most ``min(window_s, 30 s)``.

    The segmenter is the whisper.cpp one, reused as-is rather than rewritten: it
    cuts at the quietest 30 ms frame in the back half of each window, which keeps a
    cut out of the middle of a word. ``_split_spans`` reads no adapter state beyond
    the static ``_quietest_in_range``, so a bare instance serves it.
    """
    from stt.streaming.whisper_cpp_asr import WhisperCppAsrAdapter

    limit = MAX_WINDOW_S if not window_s or window_s <= 0 else min(float(window_s), MAX_WINDOW_S)
    splitter = WhisperCppAsrAdapter.__new__(WhisperCppAsrAdapter)
    return splitter._split_spans(np.asarray(samples, dtype=np.float32), sample_rate, limit)


def _first_leaf(group_error: BaseExceptionGroup) -> BaseException:
    """The first failure in a (possibly nested) group, preferring a Cloud ASR error.

    Only the first window's failure is meaningful to the caller; the siblings it
    cancelled contribute nothing but ``CancelledError``, which a ``TaskGroup``
    does not include.
    """
    leaves: list[BaseException] = []

    def walk(error: BaseException) -> None:
        if isinstance(error, BaseExceptionGroup):
            for inner in error.exceptions:
                walk(inner)
        else:
            leaves.append(error)

    walk(group_error)
    typed = [e for e in leaves if isinstance(e, CloudASRError)]
    return (typed or leaves)[0]


async def vllm_recognize_windows(
    config: VllmAsrConfig,
    samples: np.ndarray,
    sample_rate: int,
    *,
    window_s: float | None,
    language: str,
    prompt: str | None,
    tenant_id: str,
    request_id: str | None,
    service_token: str,
    retry: tuple[int, float] | None = None,
    decode_kind: str | None = None,
    temperature: float = 0.0,
) -> dict[str, Any]:
    """Transcribe audio of any length as ≤ 30 s windows, decoded concurrently.

    Windows are cut by :func:`split_windows`, sent together in an
    ``asyncio.TaskGroup`` (the per-``base_url`` semaphore in
    :func:`vllm_recognize_utterance` bounds how many are in flight), and reassembled
    in AUDIO order: one segment per window, its times offset by the window's start.
    Every window carries the same agent prompt — never the previous window's text
    (TASK-994).

    The first window to fail CANCELS its siblings, so a failed utterance leaves no
    orphan decode queued on the GPU — including a queued window that its released
    slot wakes before the cancellation lands (``abandoned``, TASK-1164 AC-6) — and the
    caller receives that window's own typed
    error (the ``ExceptionGroup`` is unwrapped) — which is what ``engine_switch``
    classifies.

    Every window carries the call's decode kind (``decode_kind``, else the context's
    mark, else ``final``) and takes a slot of its own, so the slot-wait histogram gets
    one sample per window attempt (TASK-1176). Every window carries the same
    ``temperature`` (the agent's; default 0.0).
    """
    audio = np.asarray(samples, dtype=np.float32)
    spans = split_windows(audio, sample_rate, window_s)
    started = time.monotonic()
    abandoned = asyncio.Event()
    kind = decode_kind or _DECODE_KIND.get()

    async def window(start: int, end: int) -> dict[str, Any]:
        try:
            return await vllm_recognize_utterance(
                config,
                audio[start:end],
                sample_rate,
                language=language,
                prompt=prompt,
                tenant_id=tenant_id,
                request_id=request_id,
                service_token=service_token,
                retry=retry,
                started_at=started,
                abandoned=abandoned,
                decode_kind=kind,
                temperature=temperature,
            )
        except Exception:
            # Set in the same step as the failure, before any queued window that the
            # released slot just woke can send.
            abandoned.set()
            raise

    try:
        async with asyncio.TaskGroup() as group:
            tasks = [group.create_task(window(start, end)) for start, end in spans]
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
    suspected = [
        r["truncation"]
        for r in results
        if isinstance(r.get("truncation"), dict) and r["truncation"].get("suspected")
    ]
    return {
        "text": " ".join(seg["text"] for seg in segments),
        "word_timestamps": [],
        "segments": segments,
        "language": results[0]["language"] if results else None,
        "truncation": (
            suspected[0] if suspected else (results[-1]["truncation"] if results else None)
        ),
        "request_bytes": sum(int(r["request_bytes"]) for r in results),
        "response_bytes": sum(int(r["response_bytes"]) for r in results),
        "byte_source": BYTE_SOURCE_WIRE,
        # P3-OD-2 — the windows' measured GPU time; None when no window reported one.
        "engine_ms": _sum_engine_ms(results),
    }


def _sum_engine_ms(results: list[dict[str, Any]]) -> float | None:
    measured = [r["engine_ms"] for r in results if isinstance(r.get("engine_ms"), int | float)]
    return float(sum(measured)) if measured else None
