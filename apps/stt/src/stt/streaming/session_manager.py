"""SessionManager — streaming session lifecycle orchestration.

Responsibilities:
* **Create** sessions — validate capacity, persist metadata, start consumers
* **Get / list** sessions — for health endpoints and diagnostics
* **Remove** sessions — clean up resources (consumers, capacity slot, memory)
* **Recovery on startup** — scan ``stt:session:*`` for ``status: active``,
  replay last ~2 s of audio to warm RNNoise / VAD state, resume consuming
* **Background reaper** — every N minutes, finalize sessions with no
  activity for the configured timeout
* **Worker heartbeat** — register ``stt:worker:{worker_id}`` with TTL,
  extend periodically so other workers can detect crashes
"""

from __future__ import annotations

import asyncio
import copy
import hashlib
import inspect
import json
import math
import os
import time
import uuid
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import dataclass, replace
from datetime import datetime
from functools import lru_cache
from types import SimpleNamespace
from typing import Any

import numpy as np
import structlog
from hope_env import real_secret
from hope_env.redis_keys import scan_keys
from hope_obs import redact_id
from prometheus_client import Histogram

from stt.core.api_client.gateway import APIGatewayClient
from stt.core.config.settings import get_settings
from stt.core.exceptions import (
    CloudASRTranscriptionError,
    ModelError,
    ModelNotCacheServedError,
    ResolvedSpecRequiredError,
    SessionManagerDrainingError,
)
from stt.core.metering import BYTE_SOURCE_WIRE, normalize_device
from stt.core.metrics import (
    observe_ingest_lag,
    streaming_inference_queue_dropped,
    streaming_recording_upload_failed,
    streaming_session_ended,
    streaming_session_finished,
    streaming_session_started,
)
from stt.models.cloud_asr import with_inference_retry
from stt.models.served_engine import is_library_selected, served_engine_format
from stt.models.vllm_loader import VLLM_OVERRIDE_KEY, is_vllm_served
from stt.models.whisper_kwargs import build_whisper_generate_kwargs
from stt.pipeline.attempt_legs import leg_of
from stt.pipeline.dto import AiModelConfig, AiModelFormat, DualCaptureConfig, EndpointConfig
from stt.pipeline.language_modes import (
    LANGUAGE_MODE_SOURCES,
    LanguageModeUnsupportedError,
    LanguageResolution,
    default_language_resolution,
    mark_fallback_engine_switch,
    normalize_language_mode,
    resolve_language,
)
from stt.pipeline.spec import ResolvedSpecBundle, bundle_from_resolved, fallback_chain
from stt.storage.blob_service import BlobService
from stt.streaming.admission import (
    admit_session,
    heartbeat_session_admission,
    release_session_admission,
    retire_worker_admission,
    worker_address,
)
from stt.streaming.attempt_ledger import SessionAttemptLedger
from stt.streaming.capacity_guard import CapacityGuard
from stt.streaming.commit_policy import LocalAgreementPolicy, normalize_for_comparison
from stt.streaming.denoise_selection import build_streaming_denoiser
from stt.streaming.duplex_asr import (
    DuplexAsrSession,
    DuplexEndpointing,
    DuplexError,
    DuplexSessionClosed,
    DuplexSpeechActivity,
    DuplexTranscript,
)
from stt.streaming.engine_switch import (
    PLATFORM_DEFAULTS_OFF_CODE,
    PLATFORM_DEFAULTS_OFF_MESSAGE,
    PLATFORM_DEFAULTS_OFF_REASON,
    STT_TASK_KEY,
    SWITCHABLE_ASR_ERRORS,
    EngineSwitchController,
    PlatformDefaultsOffError,
)
from stt.streaming.execution_profile import ExecutionProfile
from stt.streaming.fleet_admission import FleetAdmission, admission_open_key
from stt.streaming.inference import StreamingInferenceWorker
from stt.streaming.log_safe import text_log_fields
from stt.streaming.preprocessor import AudioUtterance, StreamingPreprocessor
from stt.streaming.redis_streams import (
    SESSION_META_SCAN_PATTERNS,
    AudioWatermark,
    ControlListener,
    IngestionConsumer,
    ResultPublisher,
    audio_stream_key,
    control_stream_key,
    parse_session_meta_key,
    published_position,
    result_stream_key,
    session_meta_key,
    stream_id_min,
    teardown_stash_key,
    worker_key,
)
from stt.streaming.schemas import (
    AudioFrame,
    ControlAction,
    SegmentResult,
    SessionControl,
    SessionMetadata,
    SessionStatus,
)
from stt.streaming.segment_outbox import (
    SEG_POSTED_THROUGH,
    EpochRefusedError,
    SegmentOutbox,
    drain_segment_outbox,
)
from stt.streaming.semantic_endpointer import SemanticEndpointer
from stt.streaming.session import StreamSession
from stt.streaming.synthetic_asr import resolve_synthetic_asr, synthetic_loaded_model
from stt.streaming.usage_segments import (
    EngineUsageAccumulator,
    EngineUsageCounters,
    UsageSegment,
    segment_device,
)
from stt.streaming.worker_lease import (
    FencedSessionRedis,
    SessionFencedError,
    SessionLease,
    SessionOwnedError,
    beat_worker_key,
    claim_session_lease,
    read_lease_holder,
    release_session_lease,
    renew_session_leases,
)

logger = structlog.get_logger(__name__)

#: TASK-1184 W8 (§1b) — how far each heartbeat tick ran past its interval. The #61 lab run lost
#: sessions to a heartbeat that lapsed while it awaited the sweeps; this is that lapse, measured.
HEARTBEAT_OVERRUN_SECONDS = Histogram(
    "stt_heartbeat_overrun_seconds",
    "Seconds a worker heartbeat tick started later than its interval (0 = on time).",
    buckets=(0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30),
)

# F-08 — steady-state per-frame enqueue bound (``_make_frame_handler``'s
# ``_on_frame``). Deliberately small: this runs on the single ingestion
# consumer's dispatch path, so a long wait here backs up XACK'ing of the
# Redis ``stt:audio`` stream, which is the actual failure this bound exists to
# prevent. Mirrors the existing ``timeout=1.0`` used for the stop-path sentinel
# enqueue (``_stop_inference_loop``) — short enough that a full queue degrades
# captions (drop + log + metric) rather than stalling raw-audio ingestion.
_STEADY_STATE_ENQUEUE_TIMEOUT_S = 1.0

# TASK-985 M-24 — how many CONSECUTIVE empty decodes of a buffer that carried
# SPEECH are treated as engine failure rather than as a quiet room.
#
# The whole design turns on that qualifier. pywhispercpp discards
# `whisper_full`'s return code, so an engine failure and a genuinely silent
# utterance are the same value at the Python level: an empty segment list. A
# fallback armed by silence would swap the engine mid-consultation for no
# reason; a fallback that never arms leaves the declared chain unreachable by
# construction, which is what the code does today.
#
# Counted PER SESSION here because that is the scope this module owns. The
# poisoned thing is a per-MODEL-CONTEXT backend shared by every session on it,
# so the adapter-side counter (L-DECODE's half, which also covers the two
# unambiguous conditions — an unrecoverable rebuild and a still-poisoned
# backend) arms sooner and is the primary signal. This one is the backstop that
# works with the adapter exactly as it stands.
_EMPTY_DECODE_FAILURE_STREAK = 3

# RMS floor above which a decoded buffer is taken to have carried speech.
# Mirrors the adapter's own `_EMPTY_SPAN_RMS_FLOOR`, which already makes this
# distinction to gate its dead-zone retry. CAUTION, and it is why
# `_decode_carried_speech` prefers a pre-normalization figure when the
# preprocessor supplies one: `AudioUtterance.samples` is PEAK-NORMALIZED (gain
# reaches 20x), so this threshold has been validated as a RETRY gate and never
# as a SILENCE discriminator.
_EMPTY_DECODE_SPEECH_RMS_FLOOR = 0.01

# TASK-985 M-23 — how long an UNCLAIMED teardown summary is kept for the
# gateway's DELETE, and how many may be held at once. Both are bootstrap
# defaults of an in-memory map on a PHI service, so the cap is not optional:
# the TTL bounds how stale a claim may be, the entry cap bounds the damage if
# no DELETE ever comes. An expired entry is not dropped — it is pushed back to
# the gateway (see `_sweep_teardown_summaries`), because a summary nobody came
# for is a ledger row nobody wrote.
_TEARDOWN_STASH_TTL_S = 120.0
_TEARDOWN_STASH_MAX_ENTRIES = 256

# TASK-985 M-04 — headroom added to the inference-drain bound to get the
# tail-wait bound (``_tail_wait_timeout_s``). The tail owner's own work is
# flush + drain, and the drain is the bounded half; a waiter must therefore
# outlast it by a margin or it times out on every session that merely used its
# full drain budget. Five seconds is that margin, not a guess at how long a
# decode takes.
_TAIL_WAIT_GRACE_S = 5.0

# TASK-998 — how long teardown waits for a duplex engine's event stream to
# deliver its closing finals after ``close()``.
#
# A separate bound from the inference drain on purpose: what is being waited for
# is one vendor round trip on a socket that has already been told the stream
# ended, not a GPU backlog. Five seconds is generous for that and still bounded,
# which matters because the wait holds a capacity slot and a model pin — the
# same trade ``_await_tail_flush`` makes, for the same reason.
_DUPLEX_DRAIN_TIMEOUT_S = 5.0


def _parse_stream_id(entry_id: Any) -> tuple[int, int] | None:
    """A Redis stream id (``b"<ms>-<seq>"`` or ``"<ms>-<seq>"``) as a comparable pair."""
    if isinstance(entry_id, bytes):
        entry_id = entry_id.decode("ascii", errors="replace")
    if not isinstance(entry_id, str):
        return None
    ms, sep, seq = entry_id.partition("-")
    if not sep or not ms.isdigit() or not seq.isdigit():
        return None
    return (int(ms), int(seq))


StreamingAsrCallable = Callable[[np.ndarray, int], Awaitable[dict[str, Any]]]

# Cloud ASR engines whose loaders accept a per-tenant ``provider_overrides``
# dict (BYOK). For these formats the model load BYPASSES the shared
# by-slug model cache when a per-session override is present — a decrypted
# tenant key must never be cached under a slug and served to another tenant.
_CLOUD_ASR_OVERRIDE_FORMATS = frozenset(
    {
        AiModelFormat.AZURE_SPEECH,
        AiModelFormat.AZURE_FOUNDRY,
        AiModelFormat.SARVAM,
        AiModelFormat.OPENAI,
        # TASK-1021 — not a vendor key, but the `vllm` connection entry (WHERE to
        # call, per tenant connection) reaches the loader only on this path.
        AiModelFormat.VLLM,
        # TASK-1150 — a tenant's OpenAI-compatible server: BYOK (its bearer key, possibly the
        # `not-needed` stand-in) and reached only through the connection entry.
        AiModelFormat.OPENAI_COMPATIBLE,
    }
)


# Shared Redis Hash holding transcripts whose durable persist
# exhausted its inline retries on a transient error. The reaper loop (any
# worker) re-drives entries with an idempotency key; because it lives on shared
# Redis, a worker restart does not lose the transcript.
TRANSCRIPT_OUTBOX_KEY = "stt:transcript_outbox"

# Retryable 4xx back-off signals — treated as TRANSIENT, not permanent.
_RETRYABLE_4XX = frozenset({408, 425, 429})

# Soft lease (seconds) a worker stamps on an outbox entry while it re-drives it,
# so concurrent workers skip a fresh entry (fewer duplicate POSTs) yet a crashed
# worker's entry becomes re-claimable once the lease expires. Longer than the
# gateway POST timeout, shorter than the reaper scan interval.
OUTBOX_LEASE_TTL_S = 90.0


@dataclass
class _SessionRuntime:
    """Per-session runtime components built by ``_assemble_session_runtime``.

    One assembly shared by session creation and crash recovery
    (the duplicated recovery wiring had already drifted from creation).
    """

    publisher: ResultPublisher
    preprocessor: StreamingPreprocessor
    inference_worker: StreamingInferenceWorker
    vad_service: Any
    asr_pipeline: Any
    denoiser: Any
    vad_enabled: bool
    target_sr: int
    effective_diarization: bool


@dataclass
class _EngineBinding:
    """One engine's ASR callable plus the worker state that engine implies.

    TASK-985 M-34 — an engine switch used to assign `worker._asr_pipeline` and
    `worker._active_pipeline_id` and stop there, so a session that failed over
    ran the FALLBACK decoder against the PRIMARY's initial prompt, language pin,
    decode window, lexicon, punctuation config and gloss. The prompt case is the
    sharpest: `_load_asr_pipeline` composes a bilingual priming prompt for a
    whisper.cpp code-switch pair, and handing that to a CT2 model which wants a
    pinned language is the M-32-shaped trap.

    Front-end GEOMETRY (`partial_window_s`, `max_utterance_sec`) is carried here
    but applied at the next utterance boundary, never mid-utterance: those are
    preprocessor properties, and changing the tail length while an utterance is
    open corrupts the LocalAgreement window the commit policy is comparing
    against.

    Deliberately NOT carried: `_previous_text` / `_last_final_tail`. Those are
    clinical continuity, not engine state — the previous engine's words are the
    right prior for the next utterance, whichever engine decodes it. Do not
    "fix" that by resetting them here.
    """

    asr_callable: StreamingAsrCallable
    pipeline_config: Any
    initial_prompt: str | None
    postprocessing_config: Any = None
    max_decode_window_sec: float | None = None
    language: str | None = None
    gloss_callable: Any = None
    partial_window_s: float | None = None
    max_utterance_sec: float | None = None
    #: TASK-1004 — the ``LanguageResolution`` receipt ``_load_asr_pipeline`` built
    #: for THIS engine; committed as the session's by ``_apply`` in the same body
    #: that installs the callable, so the two can never describe different engines.
    language_resolution: LanguageResolution | None = None


@dataclass
class _StashedTeardown:
    """A teardown summary waiting for the gateway's DELETE (TASK-985 M-23).

    ``pushed_back`` records that this summary has ALREADY been POSTed to the
    gateway by its finalizer (the idle reaper does that, because the reaper
    fires precisely when the gateway is gone and a pod roll inside the stash TTL
    would otherwise lose the row). The entry is still kept so a late DELETE can
    claim it and let the gateway make its own ``interrupted`` call — but the
    expiry sweep must not POST it a second time.
    """

    summary: dict[str, Any]
    expires_at: float
    pushed_back: bool = False


async def _report_degraded(publisher: Any, reason: str) -> None:
    """TASK-1048 — tell the client an optional stage is off for this session. NEVER raises.

    ``publish_degraded_once`` de-duplicates and swallows transport errors itself; this guard
    additionally covers a publisher without it, or one whose call is not awaitable, so a
    degradation report can never be the thing that fails session assembly.
    """
    publish = getattr(publisher, "publish_degraded_once", None)
    if publish is None:
        return
    try:
        result = publish(reason)
        if inspect.isawaitable(result):
            await result
    except Exception as exc:  # noqa: BLE001 — a status frame never fails the session
        logger.warning("stt.stream.degraded_report_failed", reason=reason, error=str(exc))


def _positive_float(value: Any) -> float | None:
    """A real, positive number, or ``None``. ``bool`` is excluded (it is an int)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if value > 0 else None


def _attempt_ledgers_of(manager: Any) -> dict[str, SessionAttemptLedger]:
    """TASK-1150 A-3 — the live ledgers, for the same partial fixtures `_spec_bundles_of` serves."""
    ledgers = getattr(manager, "_session_attempt_ledgers", None)
    if not isinstance(ledgers, dict):
        ledgers = {}
        manager._session_attempt_ledgers = ledgers
    return ledgers


def _spec_bundles_of(manager: Any) -> dict[str, ResolvedSpecBundle]:
    """The per-session spec bundles of ``manager`` (TASK-861), read defensively.

    getattr guard, same posture as ``_draining``: pre-existing unit tests build
    ``MagicMock(spec=SessionManager)`` fixtures that predate ``_session_specs``
    and bind real methods onto them — a method helper would itself be mocked, so
    this is a module function. Real instances always have the dict via
    ``__init__``; anything else reads as "no spec-driven sessions".
    """
    bundles = getattr(manager, "_session_specs", None)
    return bundles if isinstance(bundles, dict) else {}


#: TASK-1004 — the per-session language state, each a ``{session_id: value}`` dict:
#: who declared the mode, the receipt of the engine SERVING the session, and the
#: receipt ``_load_asr_pipeline`` built for an engine that has not taken over yet.
_LANGUAGE_SOURCES = "_session_language_sources"
_LANGUAGE_RECEIPTS = "_session_language_receipts"
_PENDING_LANGUAGE_RECEIPTS = "_pending_language_receipts"


def _language_state_of(manager: Any, name: str) -> dict[str, Any]:
    """One of ``manager``'s TASK-1004 per-session language dicts.

    Same posture as ``_spec_bundles_of`` (``MagicMock(spec=SessionManager)`` doubles
    expose only CLASS attributes), except that these dicts are also WRITTEN: a double
    that predates them gets a real dict attached on first use, so a write is never
    lost into a throwaway.
    """
    state = getattr(manager, name, None)
    if not isinstance(state, dict):
        state = {}
        setattr(manager, name, state)
    return state


def _restore_handoff_chunk_indices(manager: Any, session_id: str, data: Any) -> None:
    """TASK-1184 W3 (G-4) — the chunk counters a hand-off persisted (absent after a crash)."""

    def field(name: str) -> int | None:
        raw = data.get(name, data.get(name.encode())) if hasattr(data, "get") else None
        if isinstance(raw, bytes):
            raw = raw.decode()
        try:
            return int(raw) if raw not in (None, "") else None
        except (TypeError, ValueError):
            return None

    raw_index = field("handoff_raw_chunk_index")
    processed_index = field("handoff_processed_chunk_index")
    if raw_index is not None:
        manager._chunk_indices[session_id] = raw_index
    if processed_index is not None:
        manager._processed_chunk_indices[session_id] = processed_index


def _held_leases_of(manager: Any) -> dict[str, SessionLease]:
    """TASK-1184 — session id → this worker's :class:`SessionLease` on it.

    W3 held only the sessions a sweep took over; since W8 every session this worker serves is
    held, from its creation (the creator lease). Lazily attached, like
    :func:`_recovered_session_ids_of`, so fixtures that build a manager without ``__init__`` keep
    working.
    """
    held = getattr(manager, "_task1184_held_leases", None)
    if not isinstance(held, dict):
        held = {}
        manager._task1184_held_leases = held
    return held


def _lease_ttl_s(manager: Any) -> float:
    return float(getattr(manager, "_heartbeat_ttl_s", 15))


def _lease_interval_s(manager: Any) -> float:
    return float(getattr(manager, "_heartbeat_interval_s", 5))


def _new_lease(manager: Any, session_id: str, epoch: int, claimed_at: float) -> SessionLease:
    """A held lease whose loss (a refused renew, a fenced write) stops the session locally."""

    def _lost(sid: str) -> None:
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # pragma: no cover - leases only change on the event loop
            return
        tasks: set[asyncio.Task[Any]] = getattr(manager, "_task1184_fence_tasks", None) or set()
        manager._task1184_fence_tasks = tasks
        task = loop.create_task(manager._on_lease_lost(sid), name=f"fence-{sid}")
        tasks.add(task)
        task.add_done_callback(tasks.discard)

    return SessionLease(
        session_id=session_id,
        worker_id=manager._worker_id,
        epoch=epoch,
        ttl_s=_lease_ttl_s(manager),
        interval_s=_lease_interval_s(manager),
        on_lost=_lost,
        claimed_at=claimed_at,
    )


async def _claim_lease(manager: Any, session_id: str) -> SessionLease | None:
    """Claim ``session_id`` for this worker and hold it. ``None`` = another worker holds it.

    Raises when Redis cannot answer; the caller decides the posture.
    """
    claimed_at = time.monotonic()
    epoch = await claim_session_lease(
        manager._redis, session_id, manager._worker_id, int(_lease_ttl_s(manager) * 1000)
    )
    if epoch is None:
        return None
    lease = _new_lease(manager, session_id, epoch, claimed_at)
    _held_leases_of(manager)[session_id] = lease
    return lease


async def _claim_creator_lease(
    manager: Any, session_id: str, *, owner_routed: bool = False
) -> SessionLease | None:
    """TASK-1184 W8 (§1a) — the creator holds the session from its first persist.

    A live lease another worker holds (only a retried create can meet one) raises
    :class:`SessionOwnedError` → 409 ``STT_SESSION_OWNED`` — but only on an OWNER-ROUTED create
    (C-W8-3, W8 A2 F6): an unmarked one (an old gateway, routing off, the Service fallback) gets
    the legacy answer, a session created here unfenced, exactly as before W8. Redis unreachable:
    the session is created unfenced (``None``), the same fail-open posture as admission — a
    Redis outage already stops the audio path, and a peer's sweep still finds this worker alive.
    """
    try:
        lease = await _claim_lease(manager, session_id)
        if lease is not None:
            return lease
        holder = await read_lease_holder(manager._redis, session_id)
    except Exception as exc:  # noqa: BLE001 — fail open, as admission does
        logger.warning(
            "stt.stream.creator_lease_unavailable", session_id=session_id, error=str(exc)
        )
        return None
    if not owner_routed:
        logger.warning(
            "stt.stream.creator_lease_held_elsewhere",
            session_id=session_id,
            owner_worker_id=holder,
        )
        return None
    raise SessionOwnedError(session_id, holder or "unknown")


def _session_redis(
    manager: Any, session_id: str, *, lease: SessionLease | None = None
) -> FencedSessionRedis:
    """The client a session's hash and result stream are written through (fenced, §1a).

    The lease is bound NOW (it is claimed before any of the session's writers is built), so a
    writer still running after the lease was lost or released keeps meeting the fence rather than
    finding no lease and writing unfenced. ``lease`` — the one the caller claimed (W8 A2 F2).
    """
    bound = lease if lease is not None else _held_leases_of(manager).get(session_id)
    return FencedSessionRedis(manager._redis, session_id, lambda: bound)


def _session_epoch(manager: Any, session_id: str) -> int | None:
    lease = _held_leases_of(manager).get(session_id)
    return lease.epoch if lease is not None else None


def _control_cursor_persister(manager: Any, session: Any) -> Any:
    """TASK-1184 W8 — persist the control stream's cursor, so recovery resumes there, not at 0-0.

    Written through the fence: a worker that lost the session cannot move its cursor. Never raises.
    """
    session_id = session.session_id
    redis = _session_redis(manager, session_id)

    async def _persist(entry_id: str) -> None:
        try:
            await redis.hset(session_meta_key(session_id), "last_control_id", entry_id)
        except Exception as exc:  # noqa: BLE001 — a lost cursor only replays control
            logger.debug(
                "stt.stream.control_cursor_persist_failed", session_id=session_id, error=str(exc)
            )

    return _persist


def _field_text(data: Any, name: str) -> str:
    raw = data.get(name)
    if raw is None:
        raw = data.get(name.encode()) if isinstance(data, dict) else None
    if isinstance(raw, bytes):
        raw = raw.decode()
    return raw or ""


def _is_local_session(manager: Any, session_id: str) -> bool:
    """Served here, or being created here."""
    return session_id in getattr(manager, "_sessions", {}) or session_id in getattr(
        manager, "_creating", ()
    )


def _watermarks_of(manager: Any) -> dict[str, AudioWatermark]:
    """TASK-1184 W8 A2 (F4/F5) — session id → its published :class:`AudioWatermark`."""
    marks = getattr(manager, "_task1184_watermarks", None)
    if not isinstance(marks, dict):
        marks = {}
        manager._task1184_watermarks = marks
    return marks


def _watermark_fields(manager: Any, session_id: str) -> Any:
    """The publisher's ``watermark``: the resume position a final moves (written with it)."""

    def _fields(result: SegmentResult) -> dict[str, str] | None:
        mark = _watermarks_of(manager).get(session_id)
        if mark is None:
            return None
        index = result.utterance_index
        return mark.advance(
            float(result.end_time), utterance_count=index + 1 if index is not None else None
        )

    return _fields


def _watermark_noter(manager: Any, session: Any) -> Any:
    """The consumer's ``on_dispatched``: each new frame, at the session clock after it."""
    session_id = session.session_id

    def _note(entry_id: str, frame: AudioFrame) -> None:
        mark = _watermarks_of(manager).get(session_id)
        if mark is None or frame.seq < session.last_seq:
            return  # no watermark, or a redelivered frame the session already counted
        mark.note(session.total_duration_seconds, frame.seq, entry_id)

    return _note


#: W8 A3 (I4) — how far behind the live clock an idle watermark stays: the next utterance's
#: pre-speech context (and any onset still being counted) lies inside it.
_IDLE_WATERMARK_MARGIN_S = 1.0


def _advance_idle_watermark(manager: Any, session: Any) -> dict[str, str] | None:
    """TASK-1184 W8 A3 (I4) — through a silence, move the watermark on to near the live clock.

    Only while there is nothing a takeover would have to re-decode: the local VAD is outside
    speech and no utterance is queued or being decoded. A duplex engine endpoints the audio
    itself, so its watermark moves only with its finals. The fields to persist, or ``None``.
    """
    session_id = session.session_id
    mark = _watermarks_of(manager).get(session_id)
    preprocessor = getattr(manager, "_preprocessors", {}).get(session_id)
    if mark is None or not isinstance(preprocessor, StreamingPreprocessor):
        return None
    if preprocessor.passthrough or preprocessor.in_speech:
        return None
    queue = getattr(manager, "_inference_queues", {}).get(session_id)
    if queue is not None:
        # Taken off the queue but not yet `task_done()` = still being decoded.
        in_flight = int(getattr(queue, "_unfinished_tasks", 0) or 0)
        if not queue.empty() or in_flight > 0:
            return None
    before = mark.stream_id
    fields = mark.advance(
        float(session.total_duration_seconds) - _IDLE_WATERMARK_MARGIN_S, utterance_count=None
    )
    return fields if mark.stream_id != before else None


#: TASK-1184 W8 A5 (#71) — session-hash field: the self-hosted connection entries the session
#: was created with, NON-SECRET fields only (where to call), keyed by connection key.
SELF_HOSTED_CONNECTIONS = "selfhosted_connections"

#: The fields of a `vllm` connection entry the loader reads (`VllmLoader.load`). A vLLM entry
#: carries where to call and how hard, never a credential (`credential_posture = SELF_HOSTED`);
#: only these fields are ever persisted, whatever else an entry holds.
_SELF_HOSTED_ENTRY_FIELDS = ("base_url", "max_concurrent", "timeout_s", "reserved_for_finals")


def _self_hosted_entries(
    manager: Any, session_id: str, overrides: dict[str, Any] | None
) -> dict[str, dict[str, Any]]:
    """W8 A5 (#71) — the entries of ``overrides`` that serve one of the session's vLLM chains,
    stripped to the allow-listed fields. A cloud or BYOK entry (a key) is never included.

    The connection entry reaches a loader ONLY as the create request's ``provider_overrides``,
    held in memory: a worker taking the session over (or this one after a restart) had none,
    so every vLLM session failed recovery with "vllm connection not configured".
    """
    bundle = _spec_bundles_of(manager).get(session_id)
    if not overrides or bundle is None:
        return {}
    kept: dict[str, dict[str, Any]] = {}
    for config in getattr(bundle, "model_configs", {}).values():
        if not is_vllm_served(config):
            continue
        key = getattr(config, "connection_key", None) or VLLM_OVERRIDE_KEY
        entry = overrides.get(key)
        if isinstance(entry, dict):
            kept[key] = {f: entry[f] for f in _SELF_HOSTED_ENTRY_FIELDS if f in entry}
    return {key: entry for key, entry in kept.items() if entry.get("base_url")}


def _persisted_self_hosted(data: Any) -> dict[str, dict[str, Any]]:
    """The entries :func:`_self_hosted_entries` kept for a session, read back from its hash."""
    raw = _field_text(data, SELF_HOSTED_CONNECTIONS)
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except ValueError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {
        str(key): {f: entry[f] for f in _SELF_HOSTED_ENTRY_FIELDS if f in entry}
        for key, entry in parsed.items()
        if isinstance(entry, dict)
    }


# ---------------------------------------------------------------------------------------------
# TASK-1184 W8 A6 (#74) — an orphan that cannot be rebuilt is not retried forever
# ---------------------------------------------------------------------------------------------

#: Session-hash fields: failed rebuilds so far, and the earliest next attempt (epoch ms).
RECOVERY_FAILURES = "recovery_failures"
RECOVERY_NEXT_AT = "recovery_next_at"
#: The code on the result-stream error of a session ended as unrecoverable.
SESSION_UNRECOVERABLE_CODE = "STT_SESSION_UNRECOVERABLE"
#: The bound and the back-off cap are governed (`stt.streaming.recoveryMaxAttempts`,
#: `stt.streaming.recoveryBackoffCapS`, read live each sweep); the back-off doubles from the
#: governed orphan-sweep interval, so a few minutes of retries, never forever.
#: How often a serving owner re-arms its session hash's TTL (from the ingest batches).
_META_TTL_REFRESH_S = 60.0


def _meta_ttl_armed_at(manager: Any) -> dict[str, float]:
    armed = getattr(manager, "_task1184_meta_ttl_armed_at", None)
    if not isinstance(armed, dict):
        armed = {}
        manager._task1184_meta_ttl_armed_at = armed
    return armed


def _recovery_max_attempts(manager: Any) -> int:
    value = getattr(manager, "_recovery_max_attempts", None)
    if not isinstance(value, int) or value < 1:
        value = int(get_settings().streaming_recovery_max_attempts)
    return max(1, value)


def _recovery_backoff_cap_s(manager: Any) -> float:
    value = getattr(manager, "_recovery_backoff_cap_s", None)
    if not isinstance(value, (int, float)) or value <= 0:
        value = float(get_settings().streaming_recovery_backoff_cap_s)
    return max(1.0, float(value))


def _recovery_full_scan_interval_s(manager: Any) -> float:
    value = getattr(manager, "_recovery_full_scan_interval_s", None)
    if not isinstance(value, (int, float)) or value <= 0:
        value = float(get_settings().streaming_recovery_full_scan_interval_s)
    return max(1.0, float(value))


def _full_scan_due(manager: Any) -> bool:
    """W8 A7 (#77) — the slow safety-net pass: on the first sweep, then every governed interval."""
    last = getattr(manager, "_task1184_last_full_scan", None)
    now = time.monotonic()
    if isinstance(last, (int, float)) and now - last < _recovery_full_scan_interval_s(manager):
        return False
    manager._task1184_last_full_scan = now
    return True


async def _index_open_session(manager: Any, session_id: str) -> None:
    """W8 A7 — the session is open: the recovery sweep's index holds it. Never raises."""
    try:
        await manager._redis.sadd(admission_open_key(), session_id)
    except Exception as exc:  # noqa: BLE001 — the slow full pass still finds it
        logger.debug("stt.stream.open_index_add_failed", session_id=session_id, error=str(exc))


async def _unindex_session(manager: Any, session_id: str) -> None:
    """W8 A7 — the session ended for good (close, cancel, unrecoverable). Never raises."""
    try:
        await manager._redis.srem(admission_open_key(), session_id)
    except Exception as exc:  # noqa: BLE001 — the next sweep drops a closed member itself
        logger.debug("stt.stream.open_index_remove_failed", session_id=session_id, error=str(exc))


def _text(raw: Any) -> str | None:
    return raw.decode() if isinstance(raw, bytes) else raw


async def _recovery_candidates(manager: Any) -> tuple[list[tuple[str, Any, SessionMetadata]], int]:
    """TASK-1184 W8 A7 (#77) — the sessions a sweep may take over, at O(open sessions).

    The index (``{stt:admission}:open``) names the open sessions; each is qualified by its
    ``status`` and ``worker_id`` alone (HMGET), and only one whose owner is gone is read whole.
    The full keyspace SCAN is the slow safety net (first sweep after boot, then every
    ``stt.streaming.recoveryFullScanIntervalS``): it finds sessions the index lacks (created
    before it existed) and re-indexes them, and it reads a closed hash's status only — before,
    every sweep HGETALLed every hash retained for 24 h. Returns ``(candidates, active)``:
    ``active`` counts every open session seen that is not this worker's (the fair share's input).

    The cheap path degrades to the expensive one, never to a stranded session: an index that
    cannot be read makes this a full pass, and a status that cannot be read alone is read whole.
    """
    redis = manager._redis
    index_key = admission_open_key()
    full = _full_scan_due(manager)
    try:
        indexed = {_text(m) for m in await redis.smembers(index_key)}
    except Exception as exc:  # noqa: BLE001 — no index this sweep: walk the keyspace instead
        logger.debug("stt.stream.open_index_unreadable", error=str(exc))
        indexed, full = set(), True
    if full:
        keys: list[str] = []
        for pattern in SESSION_META_SCAN_PATTERNS:
            for found in await scan_keys(redis, pattern, count=100):
                if found not in keys:
                    keys.append(found)
    else:
        keys = [f"stt:{{{sid}}}:session" for sid in sorted(s for s in indexed if s)]

    alive: dict[str, bool] = {}
    candidates: list[tuple[str, Any, SessionMetadata]] = []
    active = 0
    for key_str in keys:
        parsed_key = parse_session_meta_key(key_str)
        if parsed_key is None or parsed_key[1]:
            # Decision e — a pre-W5b-layout session is never taken over: its keys share no
            # slot with a lease, so it could not be fenced. It ends on the worker it has.
            continue
        session_id = parsed_key[0]
        if _is_local_session(manager, session_id):
            continue
        try:
            data: Any = None
            try:
                status, owner = (
                    _text(v) for v in await redis.hmget(key_str, "status", "worker_id")
                )
            except Exception:  # noqa: BLE001 — read it whole instead
                data = await redis.hgetall(key_str)
                status = _field_text(data, "status") if data else None
                owner = _field_text(data, "worker_id") if data else None
            if status != SessionStatus.ACTIVE.value:
                if session_id in indexed:  # closed, or the hash is gone: no longer open
                    await _unindex_session(manager, session_id)
                continue
            if session_id not in indexed:  # found by the full pass: index it from now on
                await _index_open_session(manager, session_id)
            active += 1
            if owner and owner != manager._worker_id:
                if owner not in alive:
                    alive[owner] = bool(await redis.exists(worker_key(owner)))
                if alive[owner]:
                    continue  # its owner serves it
            if data is None:
                data = await redis.hgetall(key_str)
            if data:
                candidates.append((key_str, data, SessionMetadata.from_redis_dict(data)))
        except Exception as exc:  # noqa: BLE001 — one unreadable hash never stops the sweep
            logger.error("Failed to recover session", key=key_str, error=str(exc))
    return candidates, active


def _now_ms() -> int:
    return int(time.time() * 1000)


def _metadata_ttl_s(manager: Any) -> int:
    value = getattr(manager, "_session_metadata_expire_s", None)
    if isinstance(value, int) and value > 0:
        return value
    return int(get_settings().streaming_session_metadata_expire_s)


def _recovery_backing_off(data: Any) -> bool:
    """A failed rebuild's back-off has not run out: skip the session WITHOUT claiming it."""
    raw = _field_text(data, RECOVERY_NEXT_AT)
    try:
        return bool(raw) and int(raw) > _now_ms()
    except ValueError:
        return False


def _is_stale_orphan(manager: Any, meta: SessionMetadata) -> bool:
    """No activity for longer than a closed session's metadata lives: nobody is coming back."""
    if not meta.last_activity:
        return False
    try:
        last = datetime.fromisoformat(meta.last_activity)
    except ValueError:
        return False
    return (datetime.utcnow() - last).total_seconds() > _metadata_ttl_s(manager)


async def _arm_meta_ttl(manager: Any, session_id: str) -> None:
    """The session hash lives while its owner serves it and expires when nobody does. Never raises."""
    try:
        await manager._redis.expire(session_meta_key(session_id), _metadata_ttl_s(manager))
    except Exception as exc:  # noqa: BLE001 — the next refresh arms it
        logger.debug("stt.stream.meta_ttl_failed", session_id=session_id, error=str(exc))


async def _end_unrecoverable(manager: Any, meta: SessionMetadata, *, reason: str) -> None:
    """TASK-1184 W8 A6 — end a session no worker can rebuild. Called while holding its lease.

    Nothing runs for it, so there is nothing to finalize: it is ABANDONED. The hash says so
    (``closed``, ``end_reason``), the client's stream gets a coded error, and every key of the
    session expires like a closed one's. Never raises.
    """
    session_id = meta.session_id
    logger.warning(
        "stt.stream.session_unrecoverable",
        session_id=session_id,
        tenant_id=meta.tenant_id,
        reason=reason,
        worker_id=manager._worker_id,
    )
    redis = _session_redis(manager, session_id)
    try:
        await redis.hset(
            session_meta_key(session_id),
            mapping={
                "status": SessionStatus.CLOSED.value,
                "closed_at": datetime.utcnow().isoformat(),
                "end_reason": "unrecoverable",
            },
        )
        await ResultPublisher(redis=redis, session_id=session_id).publish_error(
            "The streaming session could not be resumed after a restart.",
            code=SESSION_UNRECOVERABLE_CODE,
        )
    except Exception as exc:  # noqa: BLE001 — the TTLs below still apply
        logger.warning(
            "stt.stream.session_unrecoverable_mark_failed", session_id=session_id, error=str(exc)
        )
    stream_ttl = int(get_settings().streaming_result_stream_expire_s)
    try:
        await manager._redis.expire(session_meta_key(session_id), _metadata_ttl_s(manager))
        # TASK-1184 W2g (#76): never raise the audio stream's short gateway TTL; bound it only if
        # it has none.
        await manager._redis.expire(audio_stream_key(session_id), stream_ttl, nx=True)
        for key in (
            result_stream_key(session_id),
            control_stream_key(session_id),
        ):
            await manager._redis.expire(key, stream_ttl)
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "stt.stream.session_unrecoverable_ttl_failed", session_id=session_id, error=str(exc)
        )
    await _unindex_session(manager, session_id)


async def _note_recovery_failure(manager: Any, meta: SessionMetadata, data: Any) -> None:
    """A rebuild of ``meta`` failed while this worker holds its lease. Never raises.

    Counted in the hash with a doubling back-off, so the next sweeps leave it unclaimed (no
    epoch per sweep); at the bound it is ended as unrecoverable.
    """
    try:
        attempts = int(_field_text(data, RECOVERY_FAILURES) or "0") + 1
    except ValueError:
        attempts = 1
    if attempts >= _recovery_max_attempts(manager):
        await _end_unrecoverable(manager, meta, reason=f"failed {attempts} rebuilds")
        return
    base = float(getattr(manager, "_orphan_sweep_interval_s", 10.0) or 10.0)
    backoff_s = min(_recovery_backoff_cap_s(manager), base * (2 ** (attempts - 1)))
    try:
        await _session_redis(manager, meta.session_id).hset(
            session_meta_key(meta.session_id),
            mapping={
                RECOVERY_FAILURES: str(attempts),
                RECOVERY_NEXT_AT: str(_now_ms() + int(backoff_s * 1000)),
            },
        )
    except Exception as exc:  # noqa: BLE001 — unrecorded: the next sweep retries sooner
        logger.debug(
            "stt.stream.recovery_failure_unrecorded", session_id=meta.session_id, error=str(exc)
        )


# ---------------------------------------------------------------------------------------------
# TASK-1184 W8 F1 (E-19 F-19.1) — a final whose decode fails transiently is not dropped
# ---------------------------------------------------------------------------------------------

#: How long a FINAL whose decode failed transiently keeps being re-decoded, and the first back-off
#: between attempts (doubling, capped). Longer than the live per-call retry budget
#: (`inference.retry.live`) on purpose: a final IS the transcript, while a partial only costs
#: latency. Never longer than the finalize drain (`streaming_inference_drain_timeout_s`).
_FINAL_REDECODE_BUDGET_S = 30.0
_FINAL_REDECODE_BACKOFF_S = 0.5
_FINAL_REDECODE_BACKOFF_CAP_S = 5.0
#: The `status: degraded` reason a final ends in when it could not be decoded: the client gets an
#: explicit gap at that `utterance_index`, never a silent hole.
UTTERANCE_FAILED_REASON = "utterance_failed"


def _is_transient(exc: BaseException) -> bool:
    """Whether waiting could clear ``exc`` — the engine adapters' own classification."""
    return bool(getattr(exc, "transient", False))


async def _redecode_final(
    manager: Any, session_id: str, worker: Any, utt: AudioUtterance, exc: BaseException
) -> SegmentResult | None:
    """Re-decode a FINAL whose decode failed transiently, until the budget is spent.

    E-19: a vLLM ``503 serving_spec_unavailable`` (transient, already retried per call) ended in
    ``Background inference failed`` and the utterance's final was never produced — 12 of 17 node-run
    and 5 of 6 drop2 holes in ``utteranceIndex``. The re-decode runs inside the inference loop, so
    finals stay in order (the published watermark relies on it) and the loop's queue is held — the
    idle watermark cannot move past this utterance while it is retried. Each failed re-attempt is a
    failed decode for the session's governed switch policy (auto-switch, its threshold): an engine
    that keeps failing still fails over, and the next attempt then runs on the fallback at once.
    Returns the published result, or ``None`` when it still failed (or waiting cannot fix it).
    """
    if not utt.is_final or not _is_transient(exc):
        return None
    budget_s = float(getattr(manager, "_final_redecode_budget_s", _FINAL_REDECODE_BUDGET_S))
    backoff = float(getattr(manager, "_final_redecode_backoff_s", _FINAL_REDECODE_BACKOFF_S))
    delay = backoff
    deadline = time.monotonic() + budget_s
    attempts = 0
    last: BaseException = exc
    while time.monotonic() + delay < deadline:
        await asyncio.sleep(delay)
        attempts += 1
        try:
            result: SegmentResult = await worker.process_utterance(session_id, utt)
        except Exception as retry_exc:  # noqa: BLE001 — classified below
            last = retry_exc
            if await _record_redecode_failure(manager, session_id, utt, retry_exc):
                delay = 0.0  # switched: the fallback gets its attempt now
                continue
            if not _is_transient(retry_exc):
                break
            backoff = min(_FINAL_REDECODE_BACKOFF_CAP_S, backoff * 2)
            delay = backoff
            continue
        logger.info(
            "stt.stream.final_redecoded",
            session_id=session_id,
            utterance_index=utt.utterance_index,
            attempts=attempts,
        )
        return result
    logger.error(
        "stt.stream.final_redecode_exhausted",
        session_id=session_id,
        utterance_index=utt.utterance_index,
        attempts=attempts,
        error_type=type(last).__name__,
        error=str(last),
    )
    return None


async def _record_redecode_failure(
    manager: Any, session_id: str, utt: AudioUtterance, exc: BaseException
) -> bool:
    """A failed re-attempt, told to the session's switch controller. True when it switched."""
    controller = getattr(manager, "_switch_controllers", {}).get(session_id)
    if controller is None:
        return False
    try:
        return bool(await controller.record_failure(exc, utterance_index=utt.utterance_index))
    except Exception as switch_exc:  # noqa: BLE001 — stay on the current engine
        logger.error(
            "Engine switch attempt failed; staying on primary",
            session_id=session_id,
            error=str(switch_exc),
        )
        return False


async def _report_utterance_failed(
    manager: Any, session_id: str, worker: Any, utt: AudioUtterance, exc: BaseException
) -> None:
    """Tell the client a FINAL could not be decoded: ``status: degraded`` with
    ``reason: utterance_failed`` and its ``utterance_index`` (the bridge already relays both, no
    protocol change). Carries no text. Never raises."""
    if not utt.is_final:
        return
    logger.error(
        "stt.stream.utterance_failed",
        session_id=session_id,
        utterance_index=utt.utterance_index,
        error_type=type(exc).__name__,
    )
    publisher = getattr(manager, "_publishers", {}).get(session_id) or getattr(
        worker, "_publisher", None
    )
    if publisher is None:
        return
    try:
        await publisher.publish_degraded(
            reason=UTTERANCE_FAILED_REASON, utterance_index=utt.utterance_index
        )
    except Exception as publish_exc:  # noqa: BLE001 — a status frame never fails the session
        logger.warning(
            "stt.stream.utterance_failed_publish_failed",
            session_id=session_id,
            error=str(publish_exc),
        )


async def _deliver_failed_final(
    manager: Any, session_id: str, worker: Any, utt: AudioUtterance, exc: BaseException
) -> SegmentResult | None:
    """A final's decode failed and no engine switch rescued it: re-decode it (transient), else
    report it. The result when it was finally decoded, ``None`` otherwise (partials included)."""
    if not utt.is_final:
        return None
    result = await _redecode_final(manager, session_id, worker, utt, exc)
    if result is None:
        await _report_utterance_failed(manager, session_id, worker, utt, exc)
    return result


def _settled_marker(manager: Any, session_id: str) -> Any:
    """W8 A3 (I1) — the outbox's ``on_settled``: ``seg_posted_through``, through the fence.

    W8 A4 (J2) — the fence is bound NOW, at the outbox's creation: looked up per call, a lease
    already popped by its loss or release read as "unfenced", and an old owner closing its outbox
    wrote a LOWER value over the new owner's. The update only ever raises the index.
    """
    redis = _session_redis(manager, session_id)

    async def _mark(index: int) -> None:
        await redis.hset_max(session_meta_key(session_id), SEG_POSTED_THROUGH, int(index))

    return _mark


async def _repost_unsettled_finals(
    manager: Any, session_id: str, data: Any, published: AudioWatermark
) -> None:
    """TASK-1184 W8 A3 (I1) — hand the new outbox every final the previous owner PUBLISHED but
    never settled (posted, or parked durably): those between ``seg_posted_through`` and the
    watermark. They were waiting in its in-memory outbox when it died, and the watermark is past
    them, so nobody re-decodes them. Read back from the result stream; the gateway dedups on
    ``(sttSessionId, utteranceIndex)``, so a re-post of one it already has is harmless. Never raises.
    """
    outbox = getattr(manager, "_segment_outboxes", {}).get(session_id)
    upper = published.utterance_count  # indices below this are published
    try:
        posted = int(_field_text(data, SEG_POSTED_THROUGH) or "-1")
    except ValueError:
        posted = -1
    if outbox is None or upper - 1 <= posted:
        return
    found: dict[int, SegmentResult] = {}
    cursor = "+"
    try:
        while True:
            entries = await manager._redis.xrevrange(
                result_stream_key(session_id), max=cursor, min="-", count=200
            )
            reached = False
            for entry_id, fields in entries or []:
                eid = entry_id.decode() if isinstance(entry_id, bytes) else entry_id
                cursor = f"({eid}"
                result = SegmentResult.from_redis_dict(fields)
                index = result.utterance_index
                if not result.is_final or result.result_type != "segment" or index is None:
                    continue
                if index <= posted:
                    reached = True
                    break
                if index < upper:
                    found.setdefault(index, result)  # newest wins (a republished correction)
            if reached or not entries or len(entries) < 200:
                break
    except Exception as exc:  # noqa: BLE001 — a takeover must not fail on this
        logger.warning("stt.segments.repost_failed", session_id=session_id, error=str(exc))
    for index in sorted(found):
        outbox.add(found[index])
    if found:
        logger.info(
            "stt.segments.reposted_after_takeover",
            session_id=session_id,
            reposted=len(found),
            posted_through=posted,
        )


async def _persist_chunk_indices(manager: Any, session_id: str) -> None:
    """W8 A3 (I5) — the next recording chunk numbers, so a takeover after a crash numbers its
    chunks after the uploaded ones instead of overwriting them (the hand-off fields). Never
    raises."""
    try:
        await _session_redis(manager, session_id).hset(
            session_meta_key(session_id),
            mapping={
                "handoff_raw_chunk_index": str(manager._chunk_indices.get(session_id, 0)),
                "handoff_processed_chunk_index": str(
                    manager._processed_chunk_indices.get(session_id, 0)
                ),
            },
        )
    except Exception as exc:  # noqa: BLE001 — the next upload writes it again
        logger.debug("stt.stream.chunk_index_persist_failed", session_id=session_id, error=str(exc))


def _resume_duplex(manager: Any, session_id: str, meta: SessionMetadata) -> None:
    clock = float(meta.total_duration_seconds)
    for name, value in (
        ("_duplex_audio_seconds", clock),
        ("_duplex_span_starts", clock),
        ("_duplex_utterance_indices", int(meta.utterance_count)),
    ):
        table = getattr(manager, name, None)
        if isinstance(table, dict):
            table[session_id] = value
    _duplex_time_bases_of(manager)[session_id] = clock


def _duplex_time_bases_of(manager: Any) -> dict[str, float]:
    """W8 A2 (F5) — session id → the session clock a resumed duplex socket's own times count from."""
    bases = getattr(manager, "_task1184_duplex_time_bases", None)
    if not isinstance(bases, dict):
        bases = {}
        manager._task1184_duplex_time_bases = bases
    return bases


def _gateway_status(exc: BaseException) -> int | None:
    details = getattr(exc, "details", None)
    status = details.get("status_code") if isinstance(details, dict) else None
    return status if isinstance(status, int) else None


def _local_builds_of(manager: Any) -> dict[str, asyncio.Event]:
    """TASK-1184 W8 A2 — session id → set when this worker's create/rebuild of it ends."""
    builds = getattr(manager, "_task1184_local_builds", None)
    if not isinstance(builds, dict):
        builds = {}
        manager._task1184_local_builds = builds
    return builds


def _begin_local_build(manager: Any, session_id: str) -> None:
    """A create or a recovery rebuild starts: the session is ``_creating`` until it ends.

    Registered BEFORE the lease claim, so the heartbeat renews the claimed lease for the whole
    build (a cold model load is 4.6-16 s) instead of dropping it as no longer served (F2), and a
    duplicate create of the same id waits for this one instead of re-claiming under it (F3).
    """
    creating = getattr(manager, "_creating", None)
    if not isinstance(creating, set):
        creating = set()
        manager._creating = creating
    creating.add(session_id)
    _local_builds_of(manager).setdefault(session_id, asyncio.Event())


def _end_local_build(manager: Any, session_id: str) -> None:
    creating = getattr(manager, "_creating", None)
    if isinstance(creating, set):
        creating.discard(session_id)
    done = _local_builds_of(manager).pop(session_id, None)
    if done is not None:
        done.set()


async def _await_local_session(manager: Any, session_id: str) -> StreamSession | None:
    """TASK-1184 W8 A2 (F3) — the session this worker already serves under ``session_id``.

    A create still in flight here is waited for. ``None`` = not served here: the caller creates.
    """
    while True:
        session: StreamSession | None = getattr(manager, "_sessions", {}).get(session_id)
        if session is not None:
            return session
        done = _local_builds_of(manager).get(session_id)
        if done is None or session_id not in getattr(manager, "_creating", ()):
            return None
        await done.wait()


def _local_session_count(manager: Any) -> int:
    """Sessions this worker serves or is building (a recovery rebuild is ``_creating``)."""
    serving = set(getattr(manager, "_sessions", {}))
    return len(serving | set(getattr(manager, "_creating", ())))


async def _orphan_fair_share(manager: Any, active_sessions: int) -> int | None:
    """TASK-1184 W8 (§1b) — how many sessions this worker may hold before it stops taking orphans.

    ``ceil(active sessions fleet-wide / live workers)``, from the fleet's worker ZSET;
    ``active_sessions`` counts this worker's own sessions too. ``None`` (no bound) without fleet
    admission, when Redis cannot say, or when this is the only live worker (W8 A2 F1 — the last
    survivor takes every orphan): a sweep that cannot share still takes orphans rather than
    stranding them.
    """
    fleet = getattr(manager, "_fleet_admission", None)
    if fleet is None or active_sessions <= 0:
        return None
    try:
        live = int(await fleet.live_workers())
    except Exception as exc:  # noqa: BLE001
        logger.debug("stt.stream.fair_share_unavailable", error=str(exc))
        return None
    if live <= 1:
        return None
    return -(-active_sessions // live)


async def _bounded(step: str, awaitable: Any, timeout_s: float, **fields: Any) -> None:
    """One heartbeat step, time-boxed. Never raises: a slow step must not starve the next one."""
    try:
        await asyncio.wait_for(awaitable, timeout=timeout_s)
    except TimeoutError:
        logger.warning(
            "stt.stream.heartbeat_step_timeout", step=step, timeout_s=timeout_s, **fields
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("stt.stream.heartbeat_step_failed", step=step, error=str(exc), **fields)


def _pcm_tail(buffer: bytearray, start: int) -> bytes:
    """``buffer[start:]`` as bytes, copied ONCE (TASK-1184 W9).

    ``bytes(buffer[start:])`` copies twice: the bytearray slice, then ``bytes``. The views
    are released before returning, so the buffer can grow again.
    """
    with memoryview(buffer) as view, view[start:] as tail:
        return tail.tobytes()


def _recovered_session_ids_of(manager: Any) -> set[str]:
    """Ids of the sessions THIS process rebuilt in ``_recover_sessions`` (TASK-1013).

    Such a session was counted ``started`` by the process that created it, so its
    normal close is recorded as ``recovered`` rather than ``closed``. Same posture
    as ``_language_state_of``: a ``MagicMock(spec=SessionManager)`` double gets a
    real set attached on first use.
    """
    ids = getattr(manager, "_recovered_session_ids", None)
    if not isinstance(ids, set):
        ids = set()
        manager._recovered_session_ids = ids
    return ids


def _spec_asr_provider_of(manager: Any, session_id: str, slug: str | None) -> str | None:
    """The ``provider`` the session's spec declares for ASR row *slug* (any chain).

    ``None`` for a self-hosted row, a slug no chain names, or a session with no
    registered spec.
    """
    bundle = _spec_bundles_of(manager).get(session_id)
    if bundle is None or not slug:
        return None
    for core in (bundle.spec, *fallback_chain(bundle.spec)):
        if core.models.asr.slug == slug:
            return core.models.asr.provider
    return None


def _default_language_receipt(
    inference_config: Any, engine: Any, provider: str | None
) -> LanguageResolution | None:
    """The ``source=default`` receipt for an engine running with NO declared mode.

    Only when the engine really runs unpinned: a raw non-catalog ``language``
    override (the deprecated path) is not ``auto`` and has no catalog receipt, so
    it answers ``None`` rather than a receipt that would misdescribe it.
    """
    if (
        not isinstance(engine, AiModelFormat)
        or getattr(inference_config, "language", 0) is not None
    ):
        return None
    return default_language_resolution(
        engine,
        provider=provider,
        code_switching=getattr(inference_config, "code_switching", False) is True,
        streaming_english_gloss=getattr(inference_config, "streaming_english_gloss", False) is True,
    )


def _commit_language_receipt(
    manager: Any,
    session_id: str,
    receipt: LanguageResolution | None,
    metadata: Any = None,
) -> None:
    """Make *receipt* the session's: the in-memory answer AND the hash field.

    ``None`` clears both — a receipt describes the engine serving NOW, so keeping
    the previous engine's after a switch would misreport what is being applied.
    """
    receipts = _language_state_of(manager, _LANGUAGE_RECEIPTS)
    if receipt is None:
        receipts.pop(session_id, None)
    else:
        receipts[session_id] = receipt
    if isinstance(metadata, SessionMetadata):
        metadata.language_resolution = receipt.to_json() if receipt is not None else ""


def _recovered_language_source(meta: SessionMetadata, spec_mode: str | None) -> str:
    """Who declared a RECOVERED session's mode (the receipt's ``source``).

    The persisted receipt says it outright. A session persisted before receipts
    existed carries only its effective mode: equal to the agent's own mode reads as
    ``agent``, anything else as ``request``, and no mode at all as ``default``.
    """
    if meta.language_resolution:
        try:
            return LanguageResolution.from_json(meta.language_resolution).source
        except (ValueError, KeyError, TypeError):
            logger.warning(
                "Persisted language resolution is unreadable; deriving its source",
                session_id=meta.session_id,
            )
    if meta.language_mode:
        return "agent" if meta.language_mode == spec_mode else "request"
    return "agent" if spec_mode else "default"


def _duplex_sessions_of(manager: Any) -> dict[str, Any]:
    """The per-session duplex engines of ``manager`` (TASK-998), read defensively.

    Same posture and same reason as ``_spec_bundles_of``: pre-existing unit tests
    build ``MagicMock(spec=SessionManager)`` fixtures and bind real methods onto
    them, and ``spec=`` exposes only what is on the CLASS — an instance dict
    created in ``__init__`` is not, so a direct read raises ``AttributeError``
    inside the very code those tests drive. A module function, because a method
    would itself be mocked away. Anything that is not a real dict reads as "this
    manager has no duplex sessions", which is the correct answer for a double.
    """
    sessions = getattr(manager, "_duplex_sessions", None)
    return sessions if isinstance(sessions, dict) else {}


def _switch_controllers_of(manager: Any) -> dict[str, Any]:
    """The per-session switch controllers of ``manager``, for ``_recover_sessions``.

    Same posture as ``_recovered_session_ids_of``: recovery tests that predate
    TASK-1171 drive it on ``MagicMock(spec=SessionManager)`` doubles that never set
    this ``__init__`` dict, so a real one is attached on first use.
    """
    controllers = getattr(manager, "_switch_controllers", None)
    if not isinstance(controllers, dict):
        controllers = {}
        manager._switch_controllers = controllers
    return controllers


async def _persist_platform_defaults_off_reported(manager: Any, session_id: str) -> None:
    """TASK-1171 OQ-4 — the session's one PLATFORM_DEFAULTS_OFF report was claimed.

    Written to the hash NOW by a single ``HSET`` (as the language receipt is), so a
    crash before the next periodic persist cannot report twice, and set on the
    in-memory metadata so that persist agrees. A module function for the same reason
    as ``_duplex_sessions_of``: a method would be mocked away on the test doubles.
    """
    live = manager._sessions.get(session_id)
    metadata = getattr(live, "metadata", None)
    if metadata is not None:
        metadata.platform_defaults_off_reported = True
    try:
        await manager._redis.hset(
            session_meta_key(session_id), "platform_defaults_off_reported", "1"
        )
    except Exception as exc:  # noqa: BLE001 — never fail the failure path on a persist
        logger.warning(
            "stt.stream.platform_defaults_off_persist_failed",
            session_id=session_id,
            error_type=type(exc).__name__,
        )


async def _publish_duplex_fallback_lost(
    manager: Any, session_id: str, controller: EngineSwitchController, exc: BaseException
) -> None:
    """TASK-1171 AC-16 — the duplex FALLBACK stream died; no engine is left.

    One error entry, like the no-fallback duplex path: coded
    PLATFORM_DEFAULTS_OFF for a flagged session with auto-switch on (once per
    session, persisted), uncoded otherwise (OQ-6). The caller already
    unregistered the dead socket; audio keeps recording, captions stop. A module
    function so the ``MagicMock(spec=SessionManager)`` doubles run it for real.
    """
    logger.error(
        "stt.stream.duplex_fallback_failed",
        session_id=session_id,
        error=str(exc),
        error_type=type(exc).__name__,
    )
    code = PLATFORM_DEFAULTS_OFF_CODE if controller.claim_platform_defaults_off() else None
    if code is not None:
        await _persist_platform_defaults_off_reported(manager, session_id)
    publisher = manager._publishers.get(session_id)
    if publisher is None:
        return
    try:
        await publisher.publish_error(
            "Speech recognition provider stream failed on the fallback engine and "
            "no other engine is left for this session",
            **({"code": code} if code is not None else {}),
        )
    except Exception as pub_exc:  # noqa: BLE001 — never mask the outage
        logger.warning(
            "stt.stream.duplex_error_publish_failed",
            session_id=session_id,
            error=str(pub_exc),
        )


def _spec_asr_slug(pipeline_config: Any) -> str | None:
    """The registry SLUG of the session's ASR row, or ``None``.

    TASK-934 — the identity to log the decode geometry AGAINST: the windows are
    properties of that row, so a log line naming only the session cannot be
    checked against the row an admin edited. A module function for the same
    reason as ``_spec_bundles_of``: ``MagicMock(spec=SessionManager)`` fixtures
    would mock a method away.
    """
    ref = getattr(getattr(pipeline_config, "models", None), "asr", None)
    slug = getattr(ref, "slug", None) if ref is not None else None
    return str(slug) if slug else None


def _spec_model_config_of(
    manager: Any, session_id: str | None, slug: str | None
) -> AiModelConfig | None:
    """The pre-resolved ``AiModelConfig`` for ``slug`` on a spec-driven session, else ``None``."""
    if not session_id or not slug:
        return None
    bundle = _spec_bundles_of(manager).get(session_id)
    return bundle.model_configs.get(slug) if bundle is not None else None


# TASK-985 BP-1 — the SESSION's configuration fingerprint (L-EVAL's gate reads
# it; `streaming_quality.FINGERPRINT_FIELDS` compares BY NAME, so these keys are
# a contract and are camelCase to match it).
#
# M-15 is the reason it exists: the committed evaluation baseline and the served
# configuration drifted apart six times over, every `_note` still described the
# 2026-09-09 config, and nothing in the log could settle which one had actually
# run — so `e3d61eefb` flipped the pair priming prompt on and moved English WER
# 27x with no gate able to see it. The fix is that the fingerprint is written by
# the SESSION and compared by machine: there is no human transcription step left
# in the loop that could drift. Never re-derive it from the seed.
FINGERPRINT_EVENT = "stt.streaming.fingerprint"


def _prompt_hash(prompt: str | None) -> str | None:
    """A stable digest of the COMPOSED priming prompt — never its text.

    The prompt carries the tenant's authored instruction and its hotword list,
    which is clinical vocabulary, so the text may not be logged. A digest still
    answers the only question the gate asks: did the two runs decode under the
    same conditioning?
    """
    if not prompt:
        return None
    return hashlib.sha256(prompt.encode("utf-8")).hexdigest()[:16]


@lru_cache(maxsize=1)
def _image_build_id() -> str | None:
    """`version+sha8` of the RUNNING image, or ``None`` outside a built image.

    This is the identity that pins the compiled whisper.cpp binding: the binding
    is built into the image, and nothing in `pywhispercpp` exposes its own
    upstream commit at runtime. Read once per process — the reader caches, and
    an unbuilt tree (local dev, CI) has no file and answers ``0.0.0-...``.
    """
    try:
        from hope_env import BuildInfoReader

        info = BuildInfoReader().get_build_info()
        sha = (getattr(info, "git_commit_sha", None) or "")[:8]
        version = getattr(info, "version", None)
        if not version:
            return None
        return f"{version}+{sha}" if sha else str(version)
    except Exception:  # noqa: BLE001 — a fingerprint field is never worth a raise
        return None


def _declared_compute_type(loaded_model: Any) -> str | None:
    """The assigned model row's own compute type, as recorded by its loader
    (``LoadedModel.extra["compute_type"]``, TASK-934) — fed to the engine binding
    resolver ahead of the execution profile's precision vocabulary so the
    ``ASR engine binding resolved`` log names the quantisation that actually
    loaded (a q8_0 GGUF row used to log ``q4_k``)."""
    extra = getattr(loaded_model, "extra", None)
    value = extra.get("compute_type") if isinstance(extra, dict) else None
    return value if isinstance(value, str) and value else None


def _language_mode_for_declared_language(language: str | None) -> str | None:
    """The catalog mode a bare ``language`` declaration names, if any.

    TASK-938 — ``language`` and ``language_mode`` are two ways of saying the same
    thing and only one of them used to survive. ``create_session`` backfilled
    ``language_mode`` from the AGENT's own spec whenever the caller omitted it, so
    ``_session_language_modes`` was never empty and ``_load_asr_pipeline``'s mode
    resolution overwrote the declared language on every agent-path session — an
    English declaration decoded unpinned, because the agent's mode is the
    ``ml-en`` pair and a pair deliberately pins nothing. The documented
    precedence ("``languageMode`` takes precedence over ``language``") is about
    what the CALLER declared; a mode the spec supplied is not a declaration.

    Every id in :data:`LANGUAGE_MODE_CATALOG` is an ISO 639-1 code or ``auto`` —
    exactly the vocabulary ``language`` is documented with — so a declaration that
    names one is PROMOTED to it rather than carried as a second, weaker channel.
    Promoting keeps one concept downstream: it persists on ``SessionMetadata`` and
    survives recovery (TASK-891), it is checked against the engine's capability
    matrix (422 when no configured engine serves it), and it picks up the mode's
    own priming prompt. A language OUTSIDE the catalog cannot become a mode; it
    keeps the raw ``inference.language`` override instead, which now survives
    because the spec backfill no longer runs over a declaration.

    TASK-1004 — read through the shared edge normalizer, so a BCP-47 tag whose
    language IS a single-language mode (``en-US``, ``ml-IN``) promotes too, exactly
    as the gateway's normalizer maps it.
    """
    if not language:
        return None

    return normalize_language_mode(language)


class SessionManager:
    """Manages the full lifecycle of streaming sessions.

    Parameters
    ----------
    redis:
        ``redis.asyncio.Redis`` client instance.
    profile:
        The detected ``ExecutionProfile`` (provides ``max_concurrent_streams``).
    worker_id:
        Unique identifier for this worker process (auto-generated if not
        provided).
    """

    def __init__(
        self,
        redis: Any,
        profile: ExecutionProfile,
        worker_id: str | None = None,
    ) -> None:
        self._redis = redis
        self._profile = profile
        self._worker_id = worker_id or f"worker-{uuid.uuid4().hex[:8]}-{os.getpid()}"
        self._capacity_guard = CapacityGuard(profile.max_concurrent_streams)
        # TASK-1184 W4 — the fleet decision (Redis leases); the guard above stays the
        # local safety bound. `_fleet_leases`: session id -> tenant id of every fleet
        # lease this worker took, re-asserted by the heartbeat (`streaming/admission.py`).
        self._fleet_admission = FleetAdmission(redis)
        self._fleet_leases: dict[str, str] = {}
        self._sessions: dict[str, StreamSession] = {}
        # TASK-1013 — see `_recovered_session_ids_of`.
        self._recovered_session_ids: set[str] = set()
        # session_id → model slugs pinned for the active pipeline.
        self._session_pinned_models: dict[str, list[str]] = {}
        self._consumers: dict[str, IngestionConsumer] = {}
        self._control_listeners: dict[str, ControlListener] = {}
        # Per-session engine-switch state. The overrides dict and
        # fallback pointer are held IN MEMORY ONLY (never persisted to Redis /
        # session metadata, never logged); they are needed to lazily build the
        # fallback ASR callable on switch.
        self._switch_controllers: dict[str, EngineSwitchController] = {}
        self._provider_overrides: dict[str, dict[str, Any]] = {}
        self._fallback_pipeline_ids: dict[str, str] = {}
        # TASK-887 — the end-user's ENROLLED voice profiles, resolved by the gateway for
        # the agent's embedding model and pushed on the create body. Biometric PHI: held
        # IN MEMORY ONLY, exactly like `_provider_overrides` — never persisted to Redis
        # session metadata, never logged. A recovered session therefore loses its labels
        # and diarizes generically rather than re-reading a vector from anywhere.
        self._session_voice_profiles: dict[str, list[dict[str, Any]]] = {}
        # TASK-991 — whether `seed_voice_profiles()` actually registered at least one
        # profile on this session's `SpeakerTracker` (its `seeded` count > 0), echoed to
        # the gateway as `voiceProfileSeeded` on the session-create/status response. Only
        # set when diarization is built for the session, so a session without it has no
        # entry and `get_voice_profile_seeded` correctly defaults to `False`.
        self._session_voice_profile_seeded: dict[str, bool] = {}
        # TASK-861 — per-session gateway-resolved spec bundle (the engine chains
        # + every model config, pre-mapped). When present for a session, NO
        # pipeline/model row is read from Postgres for it.
        self._session_specs: dict[str, ResolvedSpecBundle] = {}
        # Per-session end-user language mode id, resolved against the
        # session's ASR engine at load time.
        self._session_language_modes: dict[str, str] = {}
        # TASK-1004 — who declared that mode (the receipt's `source`), the
        # `LanguageResolution` receipt of the engine serving the session, and the
        # receipt `_load_asr_pipeline` built for an engine that has not taken over
        # yet (a switch commits it in `_apply`; create/recovery once assembled).
        self._session_language_sources: dict[str, str] = {}
        self._session_language_receipts: dict[str, LanguageResolution] = {}
        self._pending_language_receipts: dict[str, LanguageResolution] = {}
        # Per-session dual-/multi-mic source count (absent ⇒ 1).
        self._session_channel_counts: dict[str, int] = {}
        # The ASR AiModelFormat actually loaded for this session,
        # stamped in `_load_asr_pipeline` (the single choke point for BOTH
        # session-create and every engine switch, so this can never go stale).
        # Read at teardown to resolve the usage-ledger (engine, deployment) pair
        # via `resolve_usage_attribution` — the same function batch completion
        # uses, so the two paths can never drift.
        self._session_asr_formats: dict[str, AiModelFormat] = {}
        # TASK-958 — the connection the ACTIVE ASR model authenticates as, stamped
        # beside the format at the same choke point. `engine` names a vendor and a
        # tenant may hold several accounts of one, so the format alone can no longer
        # say which credential a session spent; `(connection_key, connection_id)` can.
        # Like `_session_asr_formats`, this is a SINGLE slot holding whichever engine
        # loaded last, so it answers only "what was live at teardown" — the teardown
        # summary's own scalar. Per-SPAN billing takes its own copy at each span
        # boundary (TASK-958 G3, `_start_usage_segments`/`_advance_usage_segments`);
        # reading this slot for every span billed a platform-funded primary leg to
        # whichever sibling a failover ended on, funding included.
        self._session_connections: dict[str, tuple[str | None, str | None]] = {}
        # TASK-874 — per-session ENGINE-TIME accounting. `_session_asr_formats`
        # above is a single slot holding whichever engine loaded LAST, so on its
        # own it bills a switched session entirely to the engine that finished.
        # This records a span per live engine instead, and the teardown summary
        # carries them as `segments` — one ledger row each, funding derived from
        # the credential row that actually served that span.
        self._session_usage_segments: dict[str, EngineUsageAccumulator] = {}
        # TASK-1150 A-3 — one attempt row per engine a session ran on, written on removal.
        self._session_attempt_ledgers: dict[str, SessionAttemptLedger] = {}
        self._publishers: dict[str, ResultPublisher] = {}
        self._preprocessors: dict[str, StreamingPreprocessor] = {}
        self._inference_workers: dict[str, StreamingInferenceWorker] = {}
        self._inference_queues: dict[str, asyncio.Queue[AudioUtterance | None]] = {}
        self._inference_tasks: dict[str, asyncio.Task[None]] = {}
        # TASK-998 — per-session DUPLEX state. Present only for a session whose
        # engine returned a `DuplexAsrSession`; every local engine leaves all
        # five dicts empty, which is what makes the duplex path additive.
        #
        # `_duplex_sessions` holds the live vendor session, `_duplex_tasks` the
        # task consuming its `events()`. The three scalars are the accounting a
        # vendor stream cannot get from the preprocessor, because there are no
        # utterances to read it off: the audio clock used as the timing fallback
        # when the vendor reports no span (the contract forbids inventing 0.0),
        # the start of the utterance currently in flight, and the ordinal that
        # advances on each FINAL.
        self._duplex_sessions: dict[str, DuplexAsrSession] = {}
        self._duplex_tasks: dict[str, asyncio.Task[None]] = {}
        self._duplex_audio_seconds: dict[str, float] = {}
        self._duplex_span_starts: dict[str, float] = {}
        self._duplex_utterance_indices: dict[str, int] = {}
        # Strong references to the re-arm tasks `_apply` fires when a switch
        # leaves a duplex engine — without them the loop may GC one mid-flight,
        # leaving the session on a callable with no segmenter feeding it. Same
        # reason, same shape as `_stash_pushback_tasks`.
        self._duplex_rearm_tasks: set[asyncio.Task[None]] = set()
        self._partial_tasks: dict[str, asyncio.Task[None]] = {}
        self._final_published_gates: dict[str, asyncio.Event] = {}
        # Per-session LocalAgreement-2 commit policies
        # (only sessions whose pipeline enables streaming.commit_policy).
        self._commit_policies: dict[str, LocalAgreementPolicy] = {}
        # Per-pipeline embedding services, cached per model id
        # (the seeded default pipeline declares one, so every session would
        # otherwise reload the model).
        self._pipeline_embedding_services: dict[str, Any] = {}
        self._pipeline_embedding_lock = asyncio.Lock()
        self._heartbeat_task: asyncio.Task[None] | None = None
        self._maintenance_task: asyncio.Task[None] | None = None
        self._reaper_task: asyncio.Task[None] | None = None
        self._snapshot_task: asyncio.Task[None] | None = None
        self._blob_service: BlobService | None = None
        self._last_snapshot_at: dict[str, float] = {}
        self._chunk_indices: dict[str, int] = {}
        self._processed_chunk_indices: dict[str, int] = {}
        self._chunk_offsets: dict[str, int] = {}
        self._processed_chunk_offsets: dict[str, int] = {}
        # Per-session resolved dual-capture flags (raw/processed registration).
        self._dual_capture: dict[str, DualCaptureConfig] = {}
        # Monotonic timestamp of the last XTRIM per session.
        self._last_audio_trim_at: dict[str, float] = {}
        # Per-session lock serializing the four finalize
        # entrypoints so a second entrant is a no-op (no duplicate Media rows).
        self._finalize_locks: dict[str, asyncio.Lock] = {}
        # F-32 / TASK-985 M-04 — the closing tail's COMPLETION latch, one
        # `asyncio.Event` per session.
        #
        # The flush/drain pair runs BEFORE (and outside) the finalize lock at
        # every trigger site, so without a latch two near-simultaneous triggers
        # both flush the preprocessor tail and both drain the queue — publishing
        # the closing utterance twice (F-32). A `set[str]` closed that, but it
        # answers only "is someone else doing the tail?" while all four call
        # sites read the answer as "is the tail DONE?" — which is how the
        # closing utterance came to be CANCELLED mid-decode by a later
        # finalizer's `remove_session` (TASK-985 M-04). Mutual exclusion without
        # a happens-before edge is exactly half of what those call sites need.
        #
        # An Event supplies both: membership is still the test-and-set (see
        # ``_begin_tail_flush``), and the later trigger now has something to
        # AWAIT. Dropped in ``remove_session`` alongside the finalize lock.
        self._tail_flush_done: dict[str, asyncio.Event] = {}
        # Per-session outbox shipping finals to the gateway as they happen
        # (`segment_outbox.py`). Only sessions bound to a consultation have one.
        self._segment_outboxes: dict[str, SegmentOutbox] = {}
        # Held for the whole of a capture pause/resume. A finalize trigger waits
        # on it before claiming the tail latch, so the pause's own flush of the
        # open utterance can never interleave with the finalize flush.
        self._capture_locks: dict[str, asyncio.Lock] = {}
        # Out-of-band finalizers (control FINALIZE, HTTP DELETE) wait on this for
        # the audio consumer to read what is already on `stt:audio`; set per
        # consumed batch, on the in-band terminal frame, and on removal. Only
        # present while someone waits. See `_await_audio_backlog`.
        self._ingest_progress: dict[str, asyncio.Event] = {}
        # Sessions whose in-band terminal frame has been read off `stt:audio`.
        self._terminal_frame_seen: set[str] = set()
        # TASK-985 M-23 — teardown summaries built by a NON-HTTP finalizer,
        # held for the gateway's DELETE to claim. Deliberately NOT dropped by
        # ``remove_session``: the session is gone precisely when this matters.
        self._pending_teardown_summaries: dict[str, _StashedTeardown] = {}
        # Strong references to the fire-and-forget push-backs fired by stash
        # eviction — without them the event loop may GC a task mid-flight.
        self._stash_pushback_tasks: set[asyncio.Task[None]] = set()
        # TASK-985 M-24 — consecutive empty decodes of buffers that carried
        # speech, per session. See ``_note_decode_outcome``.
        self._empty_decode_streaks: dict[str, int] = {}
        # TASK-985 M-34 — front-end geometry a switch asked for, waiting for the
        # next utterance boundary. See ``_adopt_pending_front_end_geometry``.
        self._pending_front_end_geometry: dict[str, _EngineBinding] = {}
        # TASK-985 N-1 — sessions that hold a capacity slot but are not yet in
        # `self._sessions` (they are inside `create_session`, typically behind a
        # cold model load). See ``_reconcile_capacity_guard``.
        self._creating: set[str] = set()
        self._running = False
        # PLANNED scale-down flag — distinct from the startup
        # crash-recovery replay path above. Set by begin_drain(); rejects new
        # sessions in create_session() while leaving self._sessions
        # completely untouched. See
        self._draining = False

        # Cache settings values at init time to avoid calling get_settings()
        # in methods that may run during unit tests with incomplete env.
        try:
            _settings = get_settings()
            self._reaper_interval_s = _settings.streaming_reaper_interval_s
            self._session_timeout_s = _settings.streaming_session_timeout_s
            # The reaper reaps on audio-idle (default 300s), not the 60s
            # session timeout, so a normal clinical speech pause never finalizes
            # a live session. Wires the previously-dead knob.
            self._audio_idle_timeout_s = _settings.streaming_audio_idle_timeout_s
            self._heartbeat_interval_s = _settings.streaming_worker_heartbeat_s
            self._heartbeat_ttl_s = _settings.streaming_worker_heartbeat_ttl_s
            self._inference_queue_maxsize = int(_settings.streaming_inference_queue_maxsize)
            self._inference_drain_timeout_s = float(_settings.streaming_inference_drain_timeout_s)
            self._inference_stop_timeout_s = float(_settings.streaming_inference_stop_timeout_s)
            # TASK-985 M-04 — how long a LATER finalizer waits for the tail
            # flush + drain claimed by an earlier one. DERIVED from the drain
            # bound rather than declared beside it: the thing being waited for
            # IS that drain, so a control-plane write that raises the drain
            # ceiling must raise this with it or the wait starts timing out on
            # exactly the slow sessions it exists for. An explicit
            # `streaming_tail_wait_timeout_s` (not yet a settings field — see
            # the L-CONFIG request in the ticket) overrides the derivation.
            self._tail_wait_timeout_s = float(
                getattr(_settings, "streaming_tail_wait_timeout_s", None)
                or (self._inference_drain_timeout_s + _TAIL_WAIT_GRACE_S)
            )
            self._transcript_persist_max_attempts = max(
                1, int(_settings.streaming_transcript_persist_max_attempts)
            )
            self._transcript_persist_backoff_s = float(
                _settings.streaming_transcript_persist_backoff_s
            )
            self._transcript_outbox_max_attempts = max(
                1, int(_settings.streaming_transcript_outbox_max_attempts)
            )
            self._snapshot_interval_s = _settings.streaming_snapshot_interval_s
            self._pause_max_s = int(_settings.streaming_pause_max_s)
            # TASK-880 — the partial decode WINDOW was cached here from
            # `stt.streaming.partialWindowS`, one number per process for every engine.
            # It is the ASR row's force-emit window, so it now arrives per session on
            # `ResolvedAsrSpec.models.asr.metadata.partialWindowSec`.
            # TASK-877 — the partial-emit cadence and the whole semantic-endpoint
            # family used to be cached here from `stt.streaming.partialIntervalS`
            # and `stt.semanticEndpoint.*`. Both are per-session AGENT concepts, so
            # all seven platform keys are deleted and the values now arrive on the
            # session's `ResolvedAsrSpec`.
            self._audio_trim_interval_s = float(
                getattr(_settings, "streaming_audio_trim_interval_s", 30.0)
            )
            # TASK-1184 W8 (§1b) — the sweeps run on their own loop, off the heartbeat.
            self._orphan_sweep_interval_s = float(_settings.streaming_orphan_sweep_interval_s)
        except Exception:
            self._reaper_interval_s = 300
            self._session_timeout_s = 60
            self._audio_idle_timeout_s = 300
            self._heartbeat_interval_s = 5
            self._heartbeat_ttl_s = 15
            self._inference_queue_maxsize = 64
            self._inference_drain_timeout_s = 60.0
            self._inference_stop_timeout_s = 30.0
            self._tail_wait_timeout_s = 60.0 + _TAIL_WAIT_GRACE_S
            self._transcript_persist_max_attempts = 3
            self._transcript_persist_backoff_s = 0.5
            self._transcript_outbox_max_attempts = 10
            self._snapshot_interval_s = 30.0
            self._audio_trim_interval_s = 30.0
            self._pause_max_s = 600
            self._orphan_sweep_interval_s = 10.0
            # Semantic endpointing defaults (OFF).
        # TASK-1184 W8 F1 — a final's re-decode never outlasts the finalize drain that waits on it.
        self._final_redecode_budget_s = min(
            _FINAL_REDECODE_BUDGET_S, float(self._inference_drain_timeout_s)
        )
        # TASK-1184 W8 (decision a) — the heartbeat TTL is also every session lease's TTL. Below
        # 3 × the interval a single late beat lapses the leases of a healthy worker, so a governed
        # pair that breaks the rule is raised to it here rather than served as written.
        if self._heartbeat_ttl_s < 3 * self._heartbeat_interval_s:
            logger.warning(
                "stt.stream.heartbeat_ttl_raised",
                configured_ttl_s=self._heartbeat_ttl_s,
                interval_s=self._heartbeat_interval_s,
                effective_ttl_s=3 * self._heartbeat_interval_s,
            )
            self._heartbeat_ttl_s = 3 * self._heartbeat_interval_s

    # ------------------------------------------------------------------
    # Properties
    # ------------------------------------------------------------------

    @property
    def worker_id(self) -> str:
        return self._worker_id

    @property
    def is_draining(self) -> bool:
        """True once begin_drain() has been called on this process.

        Checked by /health/ready (the actual "stop routing new sessions
        here" mechanism, via k8s Service Endpoints removal) and by
        create_session() itself as a defense-in-depth guard for the race
        window between a failed readiness probe and the pod's removal.
        """
        return self._draining

    def begin_drain(self) -> None:
        """Mark this worker draining: reject NEW sessions, let in-flight ones
        finish naturally. Idempotent. Distinct from the startup crash-recovery
        replay path — see for why the two never conflate.
        """
        if not self._draining:
            logger.info(
                "SessionManager draining started",
                worker_id=self._worker_id,
                active_sessions=len(self._sessions),
            )
        self._draining = True
        # TASK-1184 W3 (G-4) — and hand every live session over at its next utterance boundary,
        # instead of holding it until it ends: a consultation outlives any termination grace.
        for session_id, consumer in list(getattr(self, "_consumers", {}).items()):
            consumer.stop_at_boundary(
                lambda sid=session_id: self._at_utterance_boundary(sid),
                lambda _last_id, sid=session_id: self._handoff_session(sid),
            )

    def _at_utterance_boundary(self, session_id: str) -> bool:
        """VAD is not inside an utterance: everything heard so far is either cut into an utterance
        (queued for inference) or silence. A session without a local preprocessor (a duplex
        engine endpoints its own audio) is at a boundary between any two frames."""
        preprocessor = getattr(self, "_preprocessors", {}).get(session_id)
        return preprocessor is None or not preprocessor.in_speech

    async def _handoff_session(self, session_id: str) -> None:
        """TASK-1184 W3 (G-4) — give a session to a peer at an utterance boundary. Never raises.

        The ingestion consumer has already stopped there (acknowledging only what it processed).
        Utterances already cut are transcribed first, the remaining audio is snapshotted, and the
        session is persisted UNASSIGNED with its chunk counters, so a peer's orphan sweep takes it
        on its next tick and numbers further chunks after these. It is then removed locally
        WITHOUT finalizing and without a terminal outcome: nothing is uploaded as complete,
        nothing is billed, the gateway's socket and the client never notice.
        """
        session = self._sessions.get(session_id)
        if session is None:
            return
        try:
            await self._drain_inference_queue(session_id)
            await self._upload_snapshot(session)
            session.metadata.worker_id = ""
            await session.force_persist()
            await self._redis.hset(
                session_meta_key(session_id),
                mapping={
                    "worker_id": "",
                    "handoff_raw_chunk_index": str(self._chunk_indices.get(session_id, 0)),
                    "handoff_processed_chunk_index": str(
                        self._processed_chunk_indices.get(session_id, 0)
                    ),
                },
            )
            logger.info(
                "stt.stream.session_handed_off", session_id=session_id, worker_id=self._worker_id
            )
        except Exception as exc:  # noqa: BLE001 — the local removal below must still happen
            logger.error("stt.stream.session_handoff_failed", session_id=session_id, error=str(exc))
        await self.remove_session(session_id, outcome=None)

    async def wait_for_drain(self, timeout_s: float, poll_interval_s: float = 1.0) -> bool:
        """Block until every in-flight session ends or timeout_s elapses.

        Called by a preStop hook (deployment repo) AFTER begin_drain(), so a
        planned pod removal waits for sessions to finish naturally instead of
        severing them — bounded so a stuck session can never block a rollout
        forever. Returns True once drained, False if timeout_s elapsed with
        sessions still active (never evicts them either way).
        """
        deadline = time.monotonic() + timeout_s
        while self._sessions:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                logger.warning(
                    "Drain timeout with sessions still active",
                    worker_id=self._worker_id,
                    remaining_sessions=len(self._sessions),
                )
                return False
            await asyncio.sleep(min(poll_interval_s, remaining))
        return True

    @property
    def capacity_guard(self) -> CapacityGuard:
        return self._capacity_guard

    @property
    def active_session_count(self) -> int:
        return len(self._sessions)

    @property
    def profile(self) -> ExecutionProfile:
        return self._profile

    # ------------------------------------------------------------------
    # Preprocessor wiring
    # ------------------------------------------------------------------

    def _build_preprocessor_vad_kwargs(self, pipeline_config: Any) -> dict[str, Any]:
        """Build StreamingPreprocessor kwargs from pipeline + profile + settings.

        Shared by session creation and crash recovery:

        - Pipeline YAML wins when its VAD config is present (per-pipeline
          override, unchanged behavior).
        - Without a pipeline VAD config, ``min_silence_duration_ms`` follows
          the hardware profile (500 ms on every profile) instead of the
          preprocessor's legacy hardcoded 700 ms (shaves ~200 ms off
          every final's latency floor).
        - TASK-877 — the partial-emit cadence and the utterance cap come from the
          SESSION's ``ResolvedAsrSpec`` (``streaming.{partialIntervalMs,maxUtteranceSec}``).
          The platform key ``stt.streaming.partialIntervalS`` is deleted: it
          duplicated an agent concept, and a per-session cadence cannot be a
          per-process setting. When the agent says nothing the kwarg is OMITTED so
          the preprocessor's own default stands — never restated here.
        - TASK-880 — the partial decode WINDOW follows the same rule, sourced from the
          ASR MODEL row (``models.asr.metadata.partialWindowSec`` →
          ``StreamingConfig.partial_window_s``) rather than the deleted platform key
          ``stt.streaming.partialWindowS``. It is a property of the model, not of
          the box.
        - TASK-934 — and it is INDEPENDENT of the model's ``maxDecodeWindowSec``.
          This paragraph used to say the two "MUST match so the last partial and the
          final decode the SAME audio"; measured on the served ml-en fine-tune they
          want opposite things. A partial wants a LONG window — the garbage rate of a
          partial decode is 31 % at 6 s, 10 % at 10 s and 0 % at 15 s, because a short
          window gives the language model too little to settle on. A final wants SHORT
          spans — Malayalam CER 0.381 at a 7 s decode window against 0.645 at 30 s.
          So the last partial and the final deliberately decode different audio, and
          the runtime asks for each window per call (``StreamingInferenceWorker.
          _decode_window_kwargs``) instead of forcing one number on both.
        """
        kwargs: dict[str, Any] = {}
        spec_streaming = getattr(pipeline_config, "streaming", None) if pipeline_config else None
        partial_window_s = getattr(spec_streaming, "partial_window_s", None)
        if isinstance(partial_window_s, (int, float)) and not isinstance(partial_window_s, bool):
            kwargs["partial_window_s"] = float(partial_window_s)
        partial_interval_s = getattr(spec_streaming, "partial_interval_s", None)
        if isinstance(partial_interval_s, (int, float)) and not isinstance(
            partial_interval_s, bool
        ):
            kwargs["partial_interval_s"] = float(partial_interval_s)
        # TASK-985 M-13 — the agent's segmentation TUNING is read whether or not
        # the Silero stage is on. Only the MODEL is gated by `vad.enabled`
        # (`_load_vad_service`): the energy fallback is still a segmenter and it
        # obeys the same four numbers.
        #
        # This `if` was the whole of the loss. The spec mapper carries the
        # tuning regardless of `enabled` (`spec.py` writes threshold,
        # min_speech, min_silence and padding into `VadConfig` whenever the
        # agent stated them), so a served session really did hold
        # `min_silence_duration_ms == 350` — and the `else` below substituted a
        # hardware-profile literal of 500 on all five profiles. The admin UI
        # showed 350 ms while 500 ms ran, and the seed comment recording the
        # change described something that had never executed.
        vad_cfg = getattr(getattr(pipeline_config, "preprocessing", None), "vad", None)
        if vad_cfg is not None:
            kwargs["threshold"] = vad_cfg.threshold
            kwargs["min_speech_duration_ms"] = vad_cfg.min_speech_duration_ms
            kwargs["min_silence_duration_ms"] = vad_cfg.min_silence_duration_ms
            if hasattr(vad_cfg, "pre_speech_context_ms"):
                kwargs["pre_speech_context_ms"] = vad_cfg.pre_speech_context_ms
            if hasattr(vad_cfg, "force_emit_after_ms"):
                kwargs["max_utterance_duration_ms"] = vad_cfg.force_emit_after_ms
            if hasattr(vad_cfg, "force_emit_lookback_ms"):
                kwargs["force_emit_lookback_ms"] = vad_cfg.force_emit_lookback_ms
            if hasattr(vad_cfg, "force_emit_overlap_ms"):
                kwargs["force_emit_overlap_ms"] = vad_cfg.force_emit_overlap_ms
        # No `else`: with no pipeline config at all the preprocessor's own
        # constructor defaults stand, which is the rule every other knob on this
        # path already follows. A hardware profile describes the DEVICE, not the
        # clinician's speech.
        # The agent's utterance cap outranks the front-end's force-emit window: it
        # is the session-level bound the agent asked for, applied last so it wins.
        max_utterance_sec = getattr(spec_streaming, "max_utterance_sec", None)
        if isinstance(max_utterance_sec, (int, float)) and not isinstance(max_utterance_sec, bool):
            kwargs["max_utterance_duration_ms"] = int(max_utterance_sec * 1000)
        # Build + attach the semantic endpointer (None when
        # disabled, so the preprocessor keeps the exact fixed silence offset).
        # Shared with crash recovery, so recovered sessions get one too.
        kwargs["endpointer"] = self._make_endpointer(pipeline_config)
        return kwargs

    async def _assemble_session_runtime(
        self,
        *,
        session_id: str,
        tenant_id: str | None,
        consultation_id: str | None,
        user_id: str | None,
        sample_rate: int,
        pipeline_config: Any,
        build_speaker_identifier: bool,
        provider_overrides: dict[str, Any] | None = None,
        active_pipeline_id: str | None = None,
        lease: SessionLease | None = None,
    ) -> _SessionRuntime:
        """Build the per-session runtime components.

        ONE assembly shared by ``create_session`` and ``_recover_sessions`` —
        the recovery path previously kept a hand-copied second wiring that
        drifted (it dropped ``max_segment_text_chars``, both hallucination
        knobs, and the ``enable_prev_text_context`` zeroing, so recovered
        sessions silently ran with code defaults).

        ``build_speaker_identifier=False`` (recovery) skips the embedding
        SpeakerIdentifier: its in-memory tracker state is lost on crash, so a
        recovered session restarts without it.

        ``active_pipeline_id`` is the pipeline this runtime is being
        assembled FOR — i.e. the EFFECTIVE engine, which is the fallback on the
        user-selected start-on-fallback and create-time-load-failure paths, not
        the requested primary. The inference worker stamps it onto every result
        it produces.

        TASK-998 — the ASR load moved AHEAD of the front end, because whether
        this session gets a HOPE VAD at all is now an answer only the loaded
        ENGINE can give (``AsrEngine.make_streaming_session``). Nothing else
        changed order-wise: the front end never depended on anything the ASR load
        produces, and the ASR load never read the preprocessor. The one visible
        consequence is a strict improvement — an ASR load that raises no longer
        leaves a Silero session warmed for a session that will not exist.
        """
        # TASK-1184 W8 — every result XADD is fenced on the session's lease (Lua, one slot).
        # W8 A3 (I3) — with the lease the caller CLAIMED: a lease lost mid-build stays a fence.
        publisher = ResultPublisher(
            redis=_session_redis(self, session_id, lease=lease),
            session_id=session_id,
            watermark=_watermark_fields(self, session_id),
        )

        # TASK-998 — a RE-assembly must not inherit the previous attempt's vendor
        # socket. `create_session` retries this whole method on the fallback when
        # the primary assembly raises, and the primary may have got as far as
        # OPENING a duplex session before the step that failed; the probe below
        # would then overwrite the registration and leak an open socket with no
        # owner. No-op on a first assembly and on every local engine.
        await self._close_duplex_session(session_id, reason="reassemble")

        # ASR (+ the duplex probe, whose answer decides the front end below).
        asr_pipeline, initial_prompt = await self._load_asr_pipeline(
            pipeline_config,
            session_id,
            tenant_id=tenant_id,
            provider_overrides=provider_overrides,
            probe_duplex=True,
        )
        duplex = _duplex_sessions_of(self).get(session_id)

        # VAD + preprocessor (YAML wins, profile silence default).
        #
        # TASK-998 / OD-2 — a duplex engine gets NEITHER. No Silero session is
        # loaded and no semantic endpointer is constructed: the vendor endpoints
        # server-side, and two endpointers in series is the defect this ticket
        # removes. `_build_preprocessor_vad_kwargs` is skipped whole rather than
        # filtered, because every kwarg it returns — the thresholds, the partial
        # cadence, the force-emit windows, the endpointer itself — is
        # segmentation, and passing inert tuning would leave the session
        # LOOKING configured for a segmenter it does not run.
        if duplex is not None:
            vad_service = None
            vad_enabled = False
            vad_kwargs: dict[str, Any] = {"passthrough": True}
        else:
            vad_service = await self._load_vad_service(pipeline_config, session_id)
            vad_enabled = bool(pipeline_config and pipeline_config.preprocessing.vad.enabled)
            vad_kwargs = self._build_preprocessor_vad_kwargs(pipeline_config)
            # TASK-1048 — VAD enabled but it did not load: the preprocessor runs on the
            # energy fallback. Say so; never fail the session over it.
            if vad_enabled and vad_service is None:
                await _report_degraded(publisher, "vad_unavailable")

        target_sr = (
            pipeline_config.preprocessing.target_sample_rate
            if pipeline_config and pipeline_config.preprocessing.target_sample_rate
            else sample_rate
        )

        # TASK-977 — denoise is the AGENT's to enable, never the machine's. No pipeline
        # config is no agent opinion, which resolves OFF: the hardware profile used to
        # switch it on here (`ExecutionProfile.denoise_enabled_default`), and is gone.
        #
        # TASK-1030 (owner decision OD-2, reversing TASK-860 R-5) — an engine that
        # cannot run NEVER breaks the ASR task. `build_streaming_denoiser` returns no
        # denoiser and the degrade; the session transcribes without denoise and the
        # degrade is published to the client as a `denoise_degraded` status frame.
        denoiser, denoise_degraded = build_streaming_denoiser(
            pipeline_config.preprocessing.denoise if pipeline_config else None,
            input_sr=target_sr,
            session_id=session_id,
        )
        if denoise_degraded is not None:
            try:
                await publisher.publish_denoise_degraded(
                    engine=denoise_degraded.engine,
                    reason=denoise_degraded.reason,
                    detail=denoise_degraded.detail,
                )
            except Exception as exc:  # noqa: BLE001 — a status frame never fails the session
                logger.warning(
                    "stt.denoise.degraded_publish_failed", session_id=session_id, error=str(exc)
                )

        normalize = pipeline_config.preprocessing.normalize if pipeline_config else False

        # TASK-977 (D-5) — resampling stays ON by default; the flag is forwarded so
        # a declared `resample: false` is answered instead of silently dropped. The
        # preprocessor refuses it on a genuine rate mismatch (VAD/ASR need the
        # target rate) and honours it only where it is a no-op.
        resample_enabled = (
            getattr(pipeline_config.preprocessing, "resample_enabled", True)
            if pipeline_config
            else True
        )

        denoise_scope = (
            getattr(pipeline_config.preprocessing.denoise, "scope", "vad_only")
            if pipeline_config
            else "vad_only"
        )

        preprocessor = StreamingPreprocessor(
            session_id=session_id,
            sample_rate=sample_rate,
            vad_service=vad_service,
            target_sample_rate=target_sr,
            normalize=normalize,
            resample_enabled=resample_enabled,
            denoiser=denoiser,
            denoise_scope=denoise_scope,
            **vad_kwargs,
        )

        # TASK-998 — connect the vendor now that the front end that feeds it
        # exists. Deliberately inside the assembly: `open()` raises
        # `CloudASRAuthError` on a rejected credential, and failing HERE is what
        # routes a bad BYO key into `create_session`'s existing
        # open-on-the-fallback path instead of stranding a half-built session.
        if duplex is not None:
            try:
                await duplex.open()
            except Exception:
                # The registration must not outlive the failed assembly, or the
                # next thing to read `_duplex_sessions` gets a session nobody
                # opened. Best-effort close, then let the original error travel.
                _duplex_sessions_of(self).pop(session_id, None)
                try:
                    await duplex.close()
                except Exception as close_exc:  # noqa: BLE001 — never mask the open error
                    logger.warning(
                        "stt.stream.duplex_close_after_open_failed",
                        session_id=session_id,
                        error=str(close_exc),
                    )
                raise
            self._duplex_audio_seconds[session_id] = 0.0
            self._duplex_span_starts[session_id] = 0.0
            self._duplex_utterance_indices[session_id] = 0

        # Diarization
        diarization_config = pipeline_config.diarization if pipeline_config else None
        effective_diarization = (
            bool(getattr(diarization_config, "enabled", False)) if diarization_config else False
        )

        # Resolve the per-pipeline embedding service
        # ONCE for the whole session (worker utterance-extraction AND the
        # speaker-identifier below); cached per model id on the manager so the
        # seeded default (ECAPA on every session) doesn't reload the model.
        pipeline_embedding_service = None
        if effective_diarization:
            emb_model_id = self._spec_embedding_model_id(session_id, pipeline_config)
            if emb_model_id:
                try:
                    pipeline_embedding_service = await self._get_pipeline_embedding_service(
                        emb_model_id
                    )
                except Exception:
                    logger.warning(
                        "Failed to load pipeline embedding model %s for session %s",
                        emb_model_id,
                        session_id,
                        exc_info=True,
                    )
                    # TASK-1048 — diarization is off for this session; report it.
                    await _report_degraded(publisher, "diarization_unavailable")

        speaker_identifier = None
        if (
            build_speaker_identifier
            and effective_diarization
            and diarization_config
            # TASK-887 — no embedding service, no embedding diarization. The platform
            # singleton that used to stand in here is gone: it embedded into a space no
            # agent had chosen, so its matches were meaningless and its enrolments landed
            # in a space nothing would ever compare against.
            and pipeline_embedding_service is not None
        ):
            from stt.diarization.speaker_identifier import SpeakerIdentifier
            from stt.diarization.speaker_tracker import SpeakerTracker

            speaker_tracker = SpeakerTracker(
                max_speakers=diarization_config.max_speakers,
                max_embeddings_per_speaker=diarization_config.max_embeddings_per_speaker,
            )

            seg_service = None
            if diarization_config.enable_segmentation_refinement:
                try:
                    # pipeline_config here is a
                    # PipelineSpec (already `.spec`); the previous
                    # `pipeline_config.spec.models.…` raised AttributeError —
                    # swallowed here, so per-pipeline segmentation models
                    # never loaded in streaming.
                    seg_model_id = None
                    if pipeline_config and pipeline_config.models.segmentation:
                        seg_ref = pipeline_config.models.segmentation
                        if seg_ref.is_inline and seg_ref.inline:
                            seg_model_id = seg_ref.inline.hf_model_id
                    if seg_model_id:
                        from stt.diarization.segmentation_service import SegmentationService

                        seg_service = SegmentationService(hf_model_id=seg_model_id)
                        await seg_service.initialize()
                except Exception:
                    logger.warning(
                        "Failed to load segmentation model for session %s",
                        session_id,
                        exc_info=True,
                    )
                    await _report_degraded(publisher, "segmentation_unavailable")

            speaker_identifier = SpeakerIdentifier(
                tracker=speaker_tracker,
                embedding_service=pipeline_embedding_service,
                segmentation_service=seg_service,
                config=diarization_config,
            )

            # TASK-887 — seed the end-user's ENROLLED profiles for THIS agent's embedding
            # model. Pure and local: the gateway resolved and pushed them, so no row is
            # read here and a profile from another model is ignored rather than compared.
            # TASK-991 — retain the result so the session-create/status response can echo
            # a truthful `voiceProfileSeeded` instead of the previous hardcoded `False`.
            # TASK-1048 — seeding is optional: ANY failure leaves the session diarizing with
            # anonymous speaker labels and reports `voice_profiles_unavailable`. Zero
            # enrolled profiles is not a failure and reports nothing.
            try:
                seed_result = self._seed_voice_profiles(
                    speaker_tracker,
                    session_id,
                    self._spec_embedding_slug(pipeline_config),
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "stt.stream.voice_profile_seed_failed",
                    session_id=session_id,
                    error=str(exc),
                )
                seed_result = {"seeded": 0}
                await _report_degraded(publisher, "voice_profiles_unavailable")
            # `seed_voice_profiles` types its contract as `dict[str, object]`, and
            # `seeded` is always a non-negative count — `bool(...)` is "count > 0"
            # without a numeric cast off `object`.
            self._session_voice_profile_seeded[session_id] = bool(seed_result.get("seeded", 0))

        # Inference worker (per-utterance ASR)
        postprocessing_config = pipeline_config.postprocessing if pipeline_config else None

        inference_cfg = pipeline_config.inference if pipeline_config else None
        prev_text_context_words = getattr(inference_cfg, "prev_text_context_words", None)
        if inference_cfg and not getattr(inference_cfg, "enable_prev_text_context", True):
            prev_text_context_words = 0
        max_words_per_second = getattr(inference_cfg, "max_words_per_second", None)
        max_segment_text_chars = getattr(inference_cfg, "max_segment_text_chars", None)
        hallucination_rms_threshold = getattr(inference_cfg, "hallucination_rms_threshold", None)
        hallucination_short_word_count = getattr(
            inference_cfg, "hallucination_short_word_count", None
        )
        # TASK-934 — the model row's own decode window, handed to the worker so
        # it can ask for it per CALL (finals split at it, partials decode in one
        # span). Previously it only reached the engine adapter's constructor,
        # which is what tied a window change to the adapter's lifetime (G-6).
        max_decode_window_sec = getattr(inference_cfg, "max_decode_window_sec", None)

        # Opt-in English gloss (None unless enabled)
        gloss_pipeline = await self._load_gloss_pipeline(pipeline_config, session_id)
        # TASK-1048 — gloss ENABLED in the spec but not built (load failure or an engine
        # that cannot translate): the session runs without it; report it.
        if (
            gloss_pipeline is None
            and getattr(inference_cfg, "streaming_english_gloss", False) is True
        ):
            await _report_degraded(publisher, "gloss_unavailable")

        inference_worker = StreamingInferenceWorker(
            result_publisher=publisher,
            asr_pipeline=asr_pipeline,
            tenant_id=tenant_id,
            consultation_id=consultation_id,
            diarization_config=diarization_config,
            postprocessing_config=postprocessing_config,
            initial_prompt=initial_prompt,
            speaker_identifier=speaker_identifier,
            prev_text_context_words=prev_text_context_words,
            max_words_per_second=max_words_per_second,
            max_segment_text_chars=max_segment_text_chars,
            hallucination_rms_threshold=hallucination_rms_threshold,
            hallucination_short_word_count=hallucination_short_word_count,
            gloss_callable=gloss_pipeline,
            embedding_service=pipeline_embedding_service,
            active_pipeline_id=active_pipeline_id,
            max_decode_window_sec=max_decode_window_sec,
            # TASK-946 — the session's PINNED language, so the worker can tell a decode
            # that contradicts its own pin (a `language=en` session answering in
            # Malayalam script) from one that is simply in another language. `None` for
            # auto-detect and for an unpinned code-switch pair, which is what makes the
            # guard inert on exactly the sessions that declared no expectation.
            language=getattr(inference_cfg, "language", None),
        )

        # TASK-934 — the two windows, once per session, at INFO. The 2026-09-09
        # experiment could not tell whether a model-row edit had reached the
        # runtime at all; this is that answer, in the log, beside the row that
        # was supposed to supply it.
        #
        # TASK-985 CL-2 — and the SEGMENTATION numbers beside them, for the same
        # reason, because M-13 was the same failure one layer down: the admin UI
        # showed 350 ms while 500 ms ran, and nothing in the log could settle it.
        # The values are read from the object that APPLIES them rather than
        # re-derived at this call site — re-deriving them here is how the two
        # drifted apart in the first place.
        #
        # This line is also the session's configuration FINGERPRINT for the
        # evaluation baseline: an A/B whose arms cannot be told apart in the log
        # is not a measurement. Hence the prompt STATE (never the prompt text —
        # it is tenant-authored and can carry clinical vocabulary) and the
        # decoder identity alongside the geometry. One line per session, bounded
        # keys, no PHI.
        fields: dict[str, Any] = {
            "session_id": session_id,
            "model_slug": _spec_asr_slug(pipeline_config),
            "partial_window_s": preprocessor.partial_window_s,
            "max_decode_window_sec": max_decode_window_sec,
            "initial_prompt_chars": len(initial_prompt) if initial_prompt else 0,
            "has_initial_prompt": bool(initial_prompt),
            "language": getattr(inference_cfg, "language", None),
            "vad_model_loaded": vad_service is not None,
        }
        # Merged into a dict rather than splatted as kwargs: the preprocessor's
        # own view names `partial_window_s` too, and a duplicate keyword would
        # raise TypeError and take the whole session create down over a LOG
        # line. Its value wins for any key both sides carry — it is the object
        # that actually applies them, which is the entire point of reading from
        # it instead of re-deriving here.
        effective = getattr(preprocessor, "effective_segmentation", None)
        if isinstance(effective, dict):
            fields.update(effective)
        logger.info("stt.streaming.windows", **fields)

        # BP-1 — the same facts, plus the ones the line above cannot express,
        # under the field NAMES the baseline gate compares by.
        self._log_session_fingerprint(
            session_id=session_id,
            pipeline_config=pipeline_config,
            preprocessor=preprocessor,
            effective=effective if isinstance(effective, dict) else {},
            max_decode_window_sec=max_decode_window_sec,
            initial_prompt=initial_prompt,
            vad_enabled=vad_service is not None,
        )

        return _SessionRuntime(
            publisher=publisher,
            preprocessor=preprocessor,
            inference_worker=inference_worker,
            vad_service=vad_service,
            asr_pipeline=asr_pipeline,
            denoiser=denoiser,
            vad_enabled=vad_enabled,
            target_sr=target_sr,
            effective_diarization=effective_diarization,
        )

    def _log_session_fingerprint(
        self,
        *,
        session_id: str,
        pipeline_config: Any,
        preprocessor: Any,
        effective: dict[str, Any],
        max_decode_window_sec: float | None,
        initial_prompt: str | None,
        vad_enabled: bool,
    ) -> None:
        """Emit the BP-1 session fingerprint (see :data:`FINGERPRINT_EVENT`).

        One INFO line per session, bounded keys, no PHI — the prompt is a DIGEST
        and the model is named by slug and digest, never by content.

        Sourcing rules, because "where did this number come from" is the whole
        point of the gate:

        * geometry comes from the PREPROCESSOR (the object that applies it),
          never re-derived here — re-deriving is how M-13's 350-vs-500 ms drift
          happened;
        * ``agentVersion`` is the session's runtime key, which IS the
          ``agentVersionId`` the gateway resolved the spec against;
        * the two prompt flags are read from ``language_modes`` at call time, so
          a flag flip like ``e3d61eefb`` shows up in the NEXT session's line
          rather than in nobody's;
        * ``sdkOperatingPoint`` is ``None`` on purpose. It names the CALLER
          (``harness`` / ``scribe`` / ``playground``) and nothing on the wire
          declares it to STT today. A null is "not captured", which the gate
          treats as not-comparable for that field; guessing it here would be the
          re-derivation this whole event exists to abolish.

        Never raises: a fingerprint is diagnostic, and a log line must not be
        able to fail a session (the same rule the ``fields`` merge above states).
        """
        try:
            from stt.pipeline.language_modes import (
                WHISPER_CPP_PAIR_PRIMING_PROMPT_ENABLED,
                WHISPER_CPP_SINGLE_PRIMING_PROMPT_ENABLED,
            )

            slug = _spec_asr_slug(pipeline_config)
            model_config = _spec_model_config_of(self, session_id, slug)
            bundle = _spec_bundles_of(self).get(session_id)
            partial_interval_s = effective.get(
                "partial_interval_s", getattr(preprocessor, "partial_interval_s", None)
            )
            engine_format = getattr(model_config, "format", None)
            engine = getattr(engine_format, "value", engine_format)
            build = _image_build_id()
            device = getattr(model_config, "device", None) or getattr(
                self._profile, "asr_device", None
            )
            logger.info(
                FINGERPRINT_EVENT,
                session_id=session_id,
                agentVersion=bundle.runtime_key if bundle is not None else None,
                modelSlug=slug,
                # `checksum` is the weights' own digest where the row carries one;
                # `source_revision` is the next-best identity (a pinned HF revision
                # or version tag) and is what a LOCAL bucket-staged row has.
                modelDigest=getattr(model_config, "checksum", None)
                or getattr(model_config, "source_revision", None),
                maxDecodeWindowSec=max_decode_window_sec,
                partialWindowSec=effective.get(
                    "partial_window_s", getattr(preprocessor, "partial_window_s", None)
                ),
                partialIntervalMs=(
                    round(float(partial_interval_s) * 1000.0)
                    if isinstance(partial_interval_s, (int, float))
                    and not isinstance(partial_interval_s, bool)
                    else None
                ),
                endpointing=effective.get("endpointing"),
                vadEnabled=vad_enabled,
                promptHash=_prompt_hash(initial_prompt),
                pairPromptEnabled=WHISPER_CPP_PAIR_PRIMING_PROMPT_ENABLED,
                singlePromptEnabled=WHISPER_CPP_SINGLE_PRIMING_PROMPT_ENABLED,
                engineBuild=f"{engine}@{build}" if engine and build else build,
                device=normalize_device(device) if isinstance(device, str) else None,
                sdkOperatingPoint=None,
            )
        except Exception as exc:  # noqa: BLE001 — diagnostics never fail a session
            logger.debug(
                "stt.streaming.fingerprint_failed",
                session_id=session_id,
                error=str(exc),
            )

    async def _get_pipeline_embedding_service(self, hf_model_id: str) -> Any:
        """Resolve (and cache) a per-pipeline speaker-embedding service.

        One initialized service per model id for the
        manager's lifetime; single-flight via lock so concurrent session
        creation doesn't double-load the model.
        """
        cached = self._pipeline_embedding_services.get(hf_model_id)
        if cached is not None:
            return cached
        async with self._pipeline_embedding_lock:
            cached = self._pipeline_embedding_services.get(hf_model_id)
            if cached is not None:
                return cached
            from stt.diarization.embedding_service import create_embedding_service

            logger.info("Loading pipeline diarization embedding model: %s", hf_model_id)
            service = create_embedding_service(hf_model_id=hf_model_id)
            await service.initialize()
            self._pipeline_embedding_services[hf_model_id] = service
            return service

    def _make_commit_policy(self, pipeline_config: Any) -> LocalAgreementPolicy | None:
        """Build a LocalAgreement-2 policy when the pipeline enables it.

        Gated by ``streaming.commit_policy``; strict
        equality so MagicMock pipeline configs (unit tests) and unknown
        values keep the policy off (wire format unchanged).
        """
        if pipeline_config is None:
            return None
        streaming_cfg = getattr(pipeline_config, "streaming", None)
        policy_name = getattr(streaming_cfg, "commit_policy", None)
        if policy_name == "local_agreement_2":
            return LocalAgreementPolicy()
        return None

    def _reset_commit_policy(self, session_id: str) -> None:
        """Reset the commit policy when an utterance finalizes (if enabled)."""
        policy = self._commit_policies.get(session_id)
        if policy is not None:
            policy.reset()

    def _check_final_handover(self, session_id: str, text: str) -> None:
        """Reconcile the whole-buffer final with the frozen partial prefix.

        OD-1 (a): text that has slid out of the partial window is settled for
        good and is never revised mid-utterance, so the final — which decodes
        the WHOLE buffer, not a 15 s tail — can legitimately disagree with it.
        The final is the persisted record and wins; the discrepancy is logged so
        the divergence is measurable rather than silent.

        The frozen text is handed over by ``policy.reset()``, which runs when
        the preprocessor closes the utterance — before the final is decoded.
        """
        self._note_attempt(session_id, text=text)
        policy = self._commit_policies.get(session_id)
        if policy is None:
            return
        frozen = policy.take_handover_text()
        if not frozen:
            return
        frozen_norm = normalize_for_comparison(frozen)
        final_norm = normalize_for_comparison(text)
        if frozen_norm and f" {frozen_norm} " in f" {final_norm} ":
            return
        logger.warning(
            "stt.streaming.commit.final_mismatch",
            session_id=session_id,
            **text_log_fields("frozen", frozen),
            **text_log_fields("final", text),
        )

    def _resolve_endpoint_config(self, pipeline_config: Any) -> EndpointConfig | None:
        """The session's own endpoint config, or None when the agent chose ``fixed``.

        TASK-877 — the SPEC is the only source. ``pipeline_spec_from_resolved``
        builds ``preprocessing.endpoint`` from ``streaming.endpointing`` plus the
        optional ``streaming.semantic`` block and the ``endpointing`` model role,
        so an agent that asks for semantic endpointing now gets it. The former
        second branch — the ``stt.semanticEndpoint.*`` platform family — is gone:
        it duplicated an agent concept, and its kill-switch role is served instead
        by the agent's own ``endpointing`` choice plus an unpublished EOU model row.

        Strict ``isinstance`` so MagicMock/duck-typed test configs never enable it
        (mirrors ``_make_commit_policy``).
        """
        preprocessing = getattr(pipeline_config, "preprocessing", None)
        endpoint = getattr(preprocessing, "endpoint", None)
        if isinstance(endpoint, EndpointConfig) and endpoint.enabled:
            return endpoint
        return None

    def _make_endpointer(self, pipeline_config: Any) -> SemanticEndpointer | None:
        """Build a per-session semantic endpointer when enabled.

        Mirrors ``_make_commit_policy``: returns None unless endpointing is
        enabled (globally or per-pipeline), so a session with it off keeps the
        fixed silence-offset behavior. The optional turn/EOU model is lazily
        loaded by the endpointer itself and degrades to the heuristic when
        un-staged — no cloud dependency.
        """
        config = self._resolve_endpoint_config(pipeline_config)
        if config is None or not config.enabled:
            return None
        return SemanticEndpointer(config)

    # ------------------------------------------------------------------
    # Startup / Shutdown
    # ------------------------------------------------------------------

    async def start(self) -> None:
        """Start the session manager: recover sessions, start heartbeat and reaper."""
        self._running = True

        # Register worker heartbeat
        await self._register_worker()
        self._heartbeat_task = asyncio.create_task(self._heartbeat_loop(), name="worker-heartbeat")

        # Recover active sessions from Redis
        await self._recover_sessions()

        # TASK-1184 W8 (§1b) — the sweeps, on their own cadence, never on the heartbeat.
        self._maintenance_task = asyncio.create_task(
            self._maintenance_loop(), name="worker-maintenance"
        )

        # Start background reaper
        self._reaper_task = asyncio.create_task(self._reaper_loop(), name="session-reaper")

        # Start audio snapshot loop
        self._snapshot_task = asyncio.create_task(self._snapshot_loop(), name="audio-snapshot")

        logger.info(
            "SessionManager started",
            worker_id=self._worker_id,
            recovered_sessions=len(self._sessions),
            max_streams=self._profile.max_concurrent_streams,
        )

    async def stop(self) -> None:
        """Gracefully shut down: stop consumers, persist state, unregister worker."""
        self._running = False

        # Cancel background tasks
        for task in (
            self._heartbeat_task,
            getattr(self, "_maintenance_task", None),
            self._reaper_task,
            self._snapshot_task,
        ):
            if task and not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass

        # Stop all consumers and listeners
        for consumer in self._consumers.values():
            await consumer.stop()
        for listener in self._control_listeners.values():
            await listener.stop()

        for sid in list(self._inference_queues):
            await self._drain_inference_queue(sid)
            await self._stop_inference_loop(sid, force_cancel=True)

        # Cancel all in-flight partial tasks
        for task in self._partial_tasks.values():
            if not task.done():
                task.cancel()
        self._partial_tasks.clear()

        # Persist all sessions one final time
        for session in self._sessions.values():
            try:
                await session.force_persist()
            except Exception as exc:
                logger.error(
                    "Failed to persist session on shutdown",
                    session_id=session.session_id,
                    error=str(exc),
                )

        # Unregister worker
        await self._unregister_worker()

        self._sessions.clear()
        self._consumers.clear()
        self._control_listeners.clear()
        self._publishers.clear()
        self._preprocessors.clear()
        self._inference_workers.clear()
        self._inference_queues.clear()
        self._inference_tasks.clear()
        self._commit_policies.clear()

        logger.info("SessionManager stopped", worker_id=self._worker_id)

    # ------------------------------------------------------------------
    # Session CRUD
    # ------------------------------------------------------------------

    async def create_session(
        self,
        session_id: str,
        tenant_id: str,
        *,
        resolved_spec: dict[str, Any] | None,
        consultation_id: str | None = None,
        sample_rate: int = 16000,
        audio_bucket_name: str | None = None,
        user_id: str | None = None,
        language: str | None = None,
        storage: dict[str, Any] | None = None,
        provider_overrides: dict[str, Any] | None = None,
        language_mode: str | None = None,
        start_on: str = "primary",
        auto_switch_enabled: bool | None = None,
        consecutive_failure_threshold: int | None = None,
        channel_count: int = 1,
        voice_profiles: list[dict[str, Any]] | None = None,
        language_mode_source: str | None = None,
        platform_defaults_off: bool = False,
        tenant_max_streams: int | None = None,
        owner_routed: bool = False,
    ) -> StreamSession:
        """Create a new streaming session.

        Returns the ``StreamSession`` if admitted, or ``None`` if at
        capacity.

        Args:
            session_id: Unique session identifier.
            tenant_id: Tenant identifier.
            resolved_spec: The gateway-resolved ``ResolvedAsrSpec`` (wire JSON) — the
                ONLY selector (TASK-1006). The engine chain, its models, the fallback
                and the decoder prompt come from it and this method reads NOTHING from
                Postgres; the session is keyed on its ``runtimeKey`` (primary) and
                ``fallback.spec.runtimeKey`` (fallback), and the request's
                ``auto_switch_enabled`` / ``consecutive_failure_threshold`` /
                ``language_mode`` fill in from it when omitted. ``None`` raises
                ``ResolvedSpecRequiredError`` before a capacity slot is taken.
            consultation_id: Optional consultation context.
            sample_rate: Audio sample rate in Hz.
            audio_bucket_name: Optional tenant-scoped audio bucket override.
            user_id: Optional authenticated user ID.
            language: Optional pipeline language override.
            storage: Optional per-tenant storage provider descriptor. When
                present, selects the provider (MinIO/S3/Azure) and bucket for
                this tenant; when absent, ``audio_bucket_name`` is used.
            provider_overrides: Optional per-tenant BYO cloud-provider
                credential map (gateway-injected wire shape
                ``{provider: {api_key, region?, base_url?, model?}}``). Held in
                memory only; NEVER persisted or logged. Preferred over env creds
                by the cloud ASR loaders (fail-open per credential).
            language_mode: Optional end-user language mode id. Resolved
                against the session's ASR engine at load time into the inference
                config's language/code_switching/streaming_english_gloss. A mode
                the CALLER declared takes precedence over ``language``; a bare
                ``language`` that names a catalog mode is promoted to one, and
                only a caller who declared neither falls back to the agent's own
                mode (TASK-938 — see
                :func:`_language_mode_for_declared_language`). If the primary engine cannot serve
                the mode a configured fallback is tried; if none qualifies the
                create raises ``LanguageModeUnsupportedError`` (mapped to 422).
            start_on: ``'primary'`` (default) or ``'fallback'``.
                When ``'fallback'`` AND the spec declares a fallback chain,
                the runtime is assembled on the fallback pipeline_config from the
                start while the primary stays wired, so a later
                switch-back to the primary builds it lazily. This is a deliberate
                user choice (the primary is NOT attempted at create) and is
                distinct from the load-failure ``created_on_fallback`` path. If
                no fallback is configured, the create fails open on the primary.
            auto_switch_enabled: Tenant governance for the FAILURE-DRIVEN auto
                switch. ``None`` = the controller's own default
                (enabled), so an older gateway that sends nothing keeps the
                previous behaviour. Never affects a user-initiated switch — that
                is an explicit choice, not a policy.
            consecutive_failure_threshold: Tenant governance for how many
                consecutive threshold-class utterance failures arm the auto
                switch. ``None`` = the controller's default (2).
            language_mode_source: TASK-1004 — who declared ``language_mode``
                (``request`` | ``consultation`` | ``agent`` | ``default``), as the
                gateway's precedence resolved it; stamped on the session's
                ``LanguageResolution`` receipt. Absent (or not one of those) ⇒
                ``request`` for a mode the caller sent, ``agent`` for the spec's own
                and ``default`` when there is none.
            owner_routed: TASK-1184 W8 (C-W8-3) — the gateway marked the call
                (``X-Hope-Owner-Routed: 1``). Only then does a live lease another worker
                holds answer 409 ``STT_SESSION_OWNED``; an unmarked create gets the legacy
                answer (created, unfenced).
        """
        # TASK-1006 — the spec is the only selector; refuse before touching
        # capacity, exactly like the draining refusal below.
        if resolved_spec is None:
            raise ResolvedSpecRequiredError(
                f"session {session_id} carries no resolved_spec; the pre-agent "
                "pipeline_id path was removed (TASK-1006)"
            )

        # TASK-1184 W8 A2 (F3) — a duplicate create of a session this worker already serves (or
        # is still building) answers with that session. Claiming again would bump the epoch under
        # the live session: its next fenced write was refused and both creates died.
        existing = await _await_local_session(self, session_id)
        if existing is not None:
            logger.info(
                "stt.stream.create_session_already_local",
                session_id=session_id,
                worker_id=self._worker_id,
            )
            return existing

        # PLANNED scale-down: reject before touching capacity at all. Distinct
        # signal (SessionManagerDrainingError) from the at-capacity
        # `StreamingCapacityExceededError` below (TASK-1184), so callers — and streaming/api/routes.py's HTTP
        # layer — can tell a draining worker apart from a transient ceiling.
        # getattr(..., False): pre-existing unit tests build
        # MagicMock(spec=SessionManager) fixtures that predate this flag and
        # never set it — real instances always have it via __init__.
        if getattr(self, "_draining", False):
            raise SessionManagerDrainingError(
                f"worker {self._worker_id} is draining; rejecting new session {session_id}"
            )

        # TASK-1184 W8 (§1a) — the creator holds the session's fenced lease BEFORE anything is
        # persisted or admitted: only the holder writes its hash, its results or its finalize.
        # A live lease another worker holds raises `SessionOwnedError` (409).
        # W8 A2 (F2) — `_creating` from BEFORE the claim: the heartbeat renews only leases of
        # sessions served or being built, and dropped this one if it beat during admission.
        _begin_local_build(self, session_id)
        try:
            creator_lease = await _claim_creator_lease(self, session_id, owner_routed=owner_routed)

            # TASK-1184 W4 — admission: the local guard, then the fleet (Redis) with the
            # gateway-resolved per-tenant cap. A refusal raises
            # `StreamingCapacityExceededError`, which the route answers 429.
            try:
                await admit_session(
                    self,
                    session_id=session_id,
                    tenant_id=tenant_id,
                    tenant_max_streams=tenant_max_streams,
                )
            except BaseException:
                if creator_lease is not None:
                    await self._release_session_lease(session_id)
                raise
        except BaseException:
            _end_local_build(self, session_id)
            raise
        # TASK-985 N-1 — the session holds a capacity slot from HERE, but only
        # enters `self._sessions` at the end of the block below. In between
        # there is a cold model load — measured at ~4.6 s locally and 16.4 s on
        # the cluster — and the heartbeat's `_reconcile_capacity_guard` runs
        # every 10 s and releases every guard id it cannot find in
        # `self._sessions`. A session merely mid-creation was therefore
        # indistinguishable from a genuinely leaked slot: the slot was freed
        # while the session went on to live, so the cap was silently exceeded
        # and the later `remove_session` release was a no-op. The deployment
        # runbook already documents the resulting 503 as a known, reproduced
        # symptom of a cold start.
        #: TASK-1150 — the engine this create is bringing up, if it got that far.
        starting_key: str | None = None
        # TASK-1004 — whether the mode is the SPEC's own (source `agent`) rather than
        # one the caller declared, and whether the create-time fallback below was
        # taken because the PRIMARY cannot serve the mode (the receipt then says so).
        mode_from_spec = False
        language_driven_fallback = False
        # TASK-1169 AC-17 — True only while the failure in hand means "the engine
        # chain ran out" (the primary failed with no fallback, or the fallback failed
        # too). A flagged session turns exactly that into PlatformDefaultsOffError.
        chain_ran_out = False
        try:
            # TASK-861 — register the spec bundle FIRST so every loader below
            # resolves from it. TASK-1006 — its runtime keys ARE the session's keys:
            # `pipeline_id` below is the primary chain's `runtimeKey` (the ASR
            # Agent VERSION id), `fallback_pipeline_id` the fallback chain's.
            bundle = self._register_resolved_spec(session_id, resolved_spec)
            pipeline_id = bundle.runtime_key
            fallback_pipeline_id = bundle.fallback_runtime_key
            if auto_switch_enabled is None:
                auto_switch_enabled = bundle.spec.fallback.auto_switch
            if consecutive_failure_threshold is None:
                consecutive_failure_threshold = (
                    bundle.spec.fallback.switch_after_consecutive_failures
                )
            if not language_mode:
                # TASK-938 — the spec backfill must not run over an explicit
                # `language`. Promote a declaration that names a catalog mode;
                # keep a non-catalog one on `inference.language` below by
                # leaving the mode UNSET, which is what stops the resolution in
                # `_load_asr_pipeline` from overwriting it. Only a caller who
                # declared neither gets the agent's own mode.
                language_mode = _language_mode_for_declared_language(language)
                if not language_mode and not language:
                    language_mode = bundle.spec.decoding.language_mode
                    mode_from_spec = bool(language_mode)

            # Register per-tenant storage routing before any audio I/O. A
            # `storage` descriptor (multi-provider) wins and also pins the audio
            # bucket; otherwise fall back to the legacy bucket override.
            if storage and tenant_id:
                blob = self._get_blob_service()
                blob._resolver.set_tenant_storage(tenant_id, storage)
            elif audio_bucket_name and tenant_id:
                blob = self._get_blob_service()
                blob._resolver.set_tenant_bucket(tenant_id, "audio", audio_bucket_name)

            # Build metadata
            metadata = SessionMetadata(
                session_id=session_id,
                tenant_id=tenant_id,
                pipeline_id=pipeline_id,
                consultation_id=consultation_id,
                status=SessionStatus.ACTIVE,
                sample_rate=sample_rate,
                worker_id=self._worker_id,
                user_id=user_id,
                # Persisted so crash recovery rebuilds the chain from the spec,
                # not from a database read (TASK-861).
                resolved_spec_json=json.dumps(resolved_spec),
                # TASK-891 — persist the effective language mode (the end user's
                # declaration, or the agent's own when nothing was declared) so a
                # worker restart resolves the SAME mode. `_session_language_modes`
                # alone is process-local, and recovery without it fell through to
                # the spec's mapped primary subtag — pinning `ml` on an `ml-en`
                # session that was deliberately left unpinned.
                language_mode=language_mode or "",
                # TASK-1171 — what recovery needs to rebuild this session's switch
                # controller: the flag and the EFFECTIVE governance (filled from the
                # spec above when the caller sent none).
                platform_defaults_off=bool(platform_defaults_off),
                auto_switch_enabled=auto_switch_enabled,
                consecutive_failure_threshold=consecutive_failure_threshold,
            )

            # Create session object — its hash is written through the lease fence.
            session = StreamSession(metadata=metadata, redis=_session_redis(self, session_id))
            await session.force_persist()
            # TASK-1184 W8 A2 (F4) — nothing is published yet: a worker taking the session over
            # before its first final re-decodes it from the start of the audio stream. Kept only
            # by the lease holder: an unfenced create (Redis down, or an unmarked duplicate of a
            # session another worker holds) must not move the holder's watermark, and a takeover
            # of it falls back to the pending entries, as before.
            if creator_lease is not None:
                mark = AudioWatermark(
                    stream_id="0-0", seq=metadata.last_seq, audio_s=0.0, utterance_count=0
                )
                _watermarks_of(self)[session_id] = mark
                # W8 A5 (#71) — and where its self-hosted engine is served, so a worker that did
                # not create the session can rebuild it (the request's overrides never reach it).
                self_hosted = _self_hosted_entries(self, session_id, provider_overrides)
                try:
                    await _session_redis(self, session_id).hset(
                        session_meta_key(session_id),
                        mapping={
                            **mark.fields(),
                            **(
                                {SELF_HOSTED_CONNECTIONS: json.dumps(self_hosted, sort_keys=True)}
                                if self_hosted
                                else {}
                            ),
                        },
                    )
                except Exception as exc:  # noqa: BLE001 — a takeover then uses pending only
                    logger.debug(
                        "stt.stream.watermark_persist_failed",
                        session_id=session_id,
                        error=str(exc),
                    )
            # W8 A6 (#74) — a hash with no TTL outlived a dead owner forever; the owner re-arms it.
            await _arm_meta_ttl(self, session_id)
            # W8 A7 (#77) — open from here: the recovery sweep's index.
            await _index_open_session(self, session_id)

            # Stash the in-memory-only BYO overrides + fallback
            # pointer before any load, so they are available to the primary ASR
            # load, the create-time fallback path, and later engine swaps.
            self._provider_overrides[session_id] = dict(provider_overrides or {})
            # TASK-887 — the gateway already filtered these to the agent's embedding model
            # and to this user + tenant; `seed_voice_profiles` re-checks the model before
            # registering anything.
            if voice_profiles:
                self._session_voice_profiles[session_id] = list(voice_profiles)
            if fallback_pipeline_id:
                self._fallback_pipeline_ids[session_id] = fallback_pipeline_id
            # Stash the end-user language mode so both the primary and
            # any create-time fallback assembly resolve it against their engine.
            if language_mode:
                self._session_language_modes[session_id] = language_mode
            # TASK-1004 — and who declared it, for the receipt. The gateway names
            # the tier its precedence picked, which holds only for a mode the
            # CALLER sent; a value outside the closed enum is ignored rather than
            # stamped onto a receipt clients will switch on.
            if not language_mode:
                language_mode_source = "default"
            elif mode_from_spec:
                language_mode_source = "agent"
            elif language_mode_source not in LANGUAGE_MODE_SOURCES:
                language_mode_source = "request"
            _language_state_of(self, _LANGUAGE_SOURCES)[session_id] = language_mode_source
            # Stash the dual-/multi-mic source count so the teardown
            # summary (from EVERY finalize path, including the idle reaper) can
            # echo it for usage repricing.
            if channel_count and channel_count > 1:
                self._session_channel_counts[session_id] = channel_count

            # A user-selected start-on-fallback assembles the
            # fallback pipeline_config directly (the primary is NOT attempted at
            # create), while the primary stays wired for a later switch-back.
            # Fail-open: if no fallback is configured, proceed on the primary.
            started_on_fallback = start_on == "fallback" and bool(fallback_pipeline_id)
            created_on_fallback = False

            # Load pipeline config for VAD and ASR model wiring.
            # Pass tenant_id so STT refuses to load
            # a pipeline owned by a different tenant (defense in depth).
            initial_pipeline_id = fallback_pipeline_id if started_on_fallback else pipeline_id
            starting_key = initial_pipeline_id
            # started_on_fallback is True only when bool(fallback_pipeline_id) is
            # True (see its definition above), so the ternary's "then" branch is
            # never None; the "else" branch is the required str `pipeline_id`.
            assert initial_pipeline_id is not None  # narrowed by started_on_fallback
            pipeline_config = await self._load_pipeline_config(
                initial_pipeline_id, tenant_id=tenant_id, session_id=session_id
            )

            if language is not None and pipeline_config:
                pipeline_config.inference.language = language

            if started_on_fallback:
                # User chose the fallback engine up front — assemble it directly.
                logger.info(
                    "Opening session on tenant fallback by request (start_on=fallback)",
                    session_id=session_id,
                    pipeline_id=pipeline_id,
                    fallback_pipeline_id=fallback_pipeline_id,
                )
                runtime = await self._assemble_session_runtime(
                    session_id=session_id,
                    tenant_id=tenant_id,
                    consultation_id=consultation_id,
                    user_id=user_id,
                    sample_rate=sample_rate,
                    pipeline_config=pipeline_config,
                    build_speaker_identifier=True,
                    provider_overrides=provider_overrides,
                    # Effective pipeline: the fallback IS the engine
                    # this session opens on.
                    active_pipeline_id=fallback_pipeline_id,
                )
            else:
                # One shared assembly for creation AND recovery.
                # create-time trigger: if the PRIMARY assembly fails (e.g. the
                # primary ASR engine's credentials/load) and a fallback is
                # configured, open the session directly on the fallback instead
                # of rolling back + raising.
                try:
                    runtime = await self._assemble_session_runtime(
                        session_id=session_id,
                        tenant_id=tenant_id,
                        consultation_id=consultation_id,
                        user_id=user_id,
                        sample_rate=sample_rate,
                        pipeline_config=pipeline_config,
                        build_speaker_identifier=True,
                        provider_overrides=provider_overrides,
                        active_pipeline_id=pipeline_id,
                    )
                except Exception as primary_exc:
                    language_driven_fallback = isinstance(primary_exc, LanguageModeUnsupportedError)
                    if not language_driven_fallback:
                        self._record_failed_start(session_id, tenant_id, pipeline_id, primary_exc)
                    starting_key = fallback_pipeline_id
                    chain_ran_out = True
                    if not fallback_pipeline_id:
                        raise
                    logger.warning(
                        "Primary ASR pipeline failed at create; opening session on fallback",
                        session_id=session_id,
                        pipeline_id=pipeline_id,
                        fallback_pipeline_id=fallback_pipeline_id,
                        error=str(primary_exc),
                    )
                    pipeline_config = await self._load_pipeline_config(
                        fallback_pipeline_id, tenant_id=tenant_id, session_id=session_id
                    )
                    if language is not None and pipeline_config:
                        pipeline_config.inference.language = language
                    runtime = await self._assemble_session_runtime(
                        session_id=session_id,
                        tenant_id=tenant_id,
                        consultation_id=consultation_id,
                        user_id=user_id,
                        sample_rate=sample_rate,
                        pipeline_config=pipeline_config,
                        build_speaker_identifier=True,
                        provider_overrides=provider_overrides,
                        # The sharpest divergence: the client is
                        # told 'active' and never learns it is on an engine it
                        # did not select. Stamp the effective one.
                        active_pipeline_id=fallback_pipeline_id,
                    )
                    created_on_fallback = True
                    chain_ran_out = False
            publisher = runtime.publisher
            preprocessor = runtime.preprocessor
            inference_worker = runtime.inference_worker

            session.processed_sample_rate = runtime.target_sr
            # TASK-985 CL-4 — what LOADED, not what was DECLARED. `vad_enabled`
            # is the agent's flag; `_load_vad_service` swallows a load failure
            # and returns None, so a session running the energy fallback used to
            # persist `vad_active=True` and say so for the rest of its life. The
            # sibling log line two hundred lines above already gets this right
            # (`has_vad=runtime.vad_service is not None`), which is exactly how
            # the inconsistency stayed invisible.
            session._vad_active = runtime.vad_service is not None

            metadata.diarization = runtime.effective_diarization
            # TASK-1004 — the receipt of the engine that actually loaded, persisted
            # with the rest of the metadata below. A fallback reached because the
            # primary cannot serve the mode is served, and SAYS so (D-4).
            receipt = _language_state_of(self, _PENDING_LANGUAGE_RECEIPTS).pop(session_id, None)
            if receipt is not None and language_driven_fallback:
                receipt = mark_fallback_engine_switch(receipt)
            _commit_language_receipt(self, session_id, receipt, metadata)
            await session.force_persist()

            # `publisher` explicitly: `self._publishers` is not populated until
            # a few lines below, and a duplex session's consumer starts here.
            self._register_inference_runtime(session, inference_worker, publisher=publisher)

            self._sessions[session_id] = session
            # Sync the active-streaming-sessions gauge + total counter.
            streaming_session_started(self.active_session_count)
            self._apply_dual_capture(session, self._resolve_dual_capture(pipeline_config))
            self._publishers[session_id] = publisher
            self._preprocessors[session_id] = preprocessor
            self._attach_segment_outbox(session)
            self._inference_workers[session_id] = inference_worker
            # TASK-874 — open the first engine-time span on whatever
            # `_assemble_session_runtime` actually loaded. That is the primary
            # normally, and the FALLBACK on both create-time-fallback paths
            # (user-selected `start_on`, or a primary that failed to load), so a
            # session that opened on the fallback bills its whole first span to
            # the fallback rather than to an engine that never ran.
            self._start_usage_segments(session_id)
            self._open_attempt_ledger(session_id, tenant_id, starting_key)

            # Per-session commit policy (off by default)
            commit_policy = self._make_commit_policy(pipeline_config)
            if commit_policy is not None:
                self._commit_policies[session_id] = commit_policy

            # Wire up Redis consumers and listeners. The audio
            # consumer joins a per-session consumer group under this worker's id
            # so a crash hands its in-flight (unacked) audio off to the
            # recovering worker via XAUTOCLAIM instead of stranding it.
            consumer = IngestionConsumer(
                redis=self._redis,
                session_id=session_id,
                on_frame=self._make_frame_handler(session, preprocessor),
                on_batch=self._make_batch_handler(session),
                consumer_name=self._worker_id,
                lease=_held_leases_of(self).get(session_id),
                on_dispatched=_watermark_noter(self, session),
            )
            control_listener = ControlListener(
                redis=self._redis,
                session_id=session_id,
                on_control=self._make_control_handler(session, preprocessor),
                on_advance=_control_cursor_persister(self, session),
            )

            self._consumers[session_id] = consumer
            self._control_listeners[session_id] = control_listener

            # Per-session engine-switch controller. Created for every
            # session (so the manual-switch / auto-outage paths have a target);
            # switches are no-ops when no fallback is configured.
            switch_controller = self._make_switch_controller(
                session_id=session_id,
                tenant_id=tenant_id,
                primary_pipeline_id=pipeline_id,
                fallback_pipeline_id=fallback_pipeline_id,
                auto_switch_enabled=auto_switch_enabled,
                consecutive_failure_threshold=consecutive_failure_threshold,
                platform_defaults_off=platform_defaults_off,
            )
            self._switch_controllers[session_id] = switch_controller
            # If the primary ASR failed and we opened on the fallback, record the
            # create-time switch so it is observable (status result + metric).
            # These two flags are mutually exclusive: created_on_fallback is the
            # load-failure path, started_on_fallback is the user-selected one.
            if created_on_fallback:
                await switch_controller.note_switched_at_create()
            elif started_on_fallback:
                # Deliberate user choice: primary stays switchable
                # and no provider_switched event is emitted.
                await switch_controller.note_started_on_fallback()

            # Start consuming
            await consumer.start()
            await control_listener.start()

            logger.info(
                "Session created",
                session_id=session_id,
                tenant_id=tenant_id,
                pipeline_id=pipeline_id,
                has_vad=runtime.vad_service is not None,
                has_asr=runtime.asr_pipeline is not None,
                has_denoiser=runtime.denoiser is not None,
                on_fallback=created_on_fallback,
                start_on=start_on,
                started_on_fallback=started_on_fallback,
                active_sessions=self.active_session_count,
            )
            return session
        except Exception as exc:
            if session_id not in _attempt_ledgers_of(self):
                self._record_failed_start(session_id, tenant_id, starting_key, exc)
            _spec_bundles_of(self).pop(session_id, None)
            logger.error(
                "Failed to create session, rolling back",
                session_id=session_id,
                tenant_id=tenant_id,
                pipeline_id=pipeline_id,
                error=str(exc),
            )
            await self.remove_session(session_id)
            if (
                platform_defaults_off
                and chain_ran_out
                and not isinstance(exc, LanguageModeUnsupportedError)
            ):
                logger.warning(
                    "stt.platform_defaults_off",
                    session_id=session_id,
                    tenant_id=tenant_id,
                    task_key=STT_TASK_KEY,
                    reason=PLATFORM_DEFAULTS_OFF_REASON,
                    error_type=type(exc).__name__,
                )
                raise PlatformDefaultsOffError() from exc
            raise
        finally:
            # Discarded on BOTH paths: on success the session is now in
            # `self._sessions` (so the reconciler finds it there), and on
            # failure `remove_session` has already released the slot.
            _end_local_build(self, session_id)

    def get_session(self, session_id: str) -> StreamSession | None:
        """Retrieve an active session by ID, or ``None``."""
        return self._sessions.get(session_id)

    def get_publisher(self, session_id: str) -> ResultPublisher | None:
        """Retrieve the result publisher for a session."""
        return self._publishers.get(session_id)

    def get_switch_controller(self, session_id: str) -> EngineSwitchController | None:
        """Retrieve the engine-switch controller for a session."""
        return self._switch_controllers.get(session_id)

    def get_voice_profile_seeded(self, session_id: str) -> bool:
        """Whether at least one gateway-pushed voice profile was registered on this
        session's `SpeakerTracker`. `False` for a session with no diarization, or one
        where every pushed profile was skipped (wrong embedding model, malformed vector,
        tracker at capacity)."""
        return self._session_voice_profile_seeded.get(session_id, False)

    def get_language_resolution(self, session_id: str) -> dict[str, Any] | None:
        """TASK-1004 — the session's ``LanguageResolution`` receipt, wire form.

        What the engine serving the session NOW applied for the declared mode;
        ``None`` for an unknown session or one with no catalog mode to describe.
        """
        receipt = _language_state_of(self, _LANGUAGE_RECEIPTS).get(session_id)
        return receipt.to_wire() if receipt is not None else None

    async def request_switch(self, session_id: str, target: str = "fallback") -> None:
        """Request a manual mid-session engine switch.

        Called by the internal ``POST /internal/streaming/sessions/{id}/switch``
        route with ``target`` ∈ {``'primary'``, ``'fallback'``}. XADDs a
        ``SWITCH_TO_FALLBACK`` control message (carrying ``target``) onto the
        session's control stream — the same cross-process channel finalize/cancel
        use — so the ``ControlListener`` routes it to the
        ``EngineSwitchController`` and the swap lands at an utterance boundary,
        in order with the audio.

        The pre-checks below reject illegal transitions (→ 409) synchronously so
        the route can acknowledge the accepted switch; the authoritative signal
        that the swap landed is the ``provider_switched`` result frame.

        Raises
        ------
        KeyError
            The session is unknown on this worker (→ 404).
        ValueError
            The target is unavailable — no fallback configured, primary never
            loaded, an unknown target, or already on the requested engine (→ 409).
        """
        if session_id not in self._sessions:
            raise KeyError(session_id)
        controller = self._switch_controllers.get(session_id)
        if controller is None:
            raise ValueError("no_fallback_configured")
        if target == "fallback":
            if not controller.has_fallback:
                raise ValueError("no_fallback_configured")
            if controller.active_engine == "fallback":
                raise ValueError("already_on_fallback")
        elif target == "primary":
            if not controller.can_switch_to_primary:
                raise ValueError("primary_unavailable")
            if controller.active_engine == "primary":
                raise ValueError("already_on_primary")
        else:
            raise ValueError("invalid_target")
        await self._redis.xadd(
            control_stream_key(session_id),
            SessionControl(action=ControlAction.SWITCH_TO_FALLBACK, target=target).to_redis_dict(),
        )

    async def request_switch_to_fallback(self, session_id: str) -> None:
        """Back-compat alias for ``request_switch(session_id, 'fallback')``."""
        await self.request_switch(session_id, "fallback")

    def _make_switch_controller(
        self,
        *,
        session_id: str,
        tenant_id: str | None,
        primary_pipeline_id: str,
        fallback_pipeline_id: str | None,
        auto_switch_enabled: bool | None = None,
        consecutive_failure_threshold: int | None = None,
        platform_defaults_off: bool = False,
        platform_defaults_off_reported: bool = False,
    ) -> EngineSwitchController:
        """Build the per-session ``EngineSwitchController``.

        Wires the three injected primitives against this manager: lazily build
        the fallback ASR callable, swap the reference the inference worker reads,
        and publish the ``provider_switched`` status result.

        TASK-985 — two premises a reader of this code is likely to carry in, and
        both are wrong today:

        * **"The chain has two entries."** The resolver takes ``chain[0]`` only
          (``build-resolved-asr-spec.ts``), the wire carries a single
          ``spec: AsrSpecCore | null``, and ``fallback_runtime_key`` is a
          scalar. The agent's SECOND declared fallback (the CT2 turbo) is dead
          config: dropped with no diagnostic, and unreachable however this
          controller behaves. Carrying the full ordered chain is L-CONTRACT's
          change, not this file's.

        * **"So the fallback is a different engine."** It is not. The one
          surviving entry is the q8_0 sibling of the very same fine-tune, which
          shares every failure mode of the primary — and it would not be reached
          anyway, because this controller arms on EXCEPTIONS while the failure
          actually observed is a decoder returning empty output. M-24 (previous
          commit) is what makes empty output raise; a genuinely heterogeneous
          fallback is expressible today as ``parameters.fallback.agentSlug``
          (``fallbackOf()`` ``kind: 'agent'`` gives it its own engine, decode
          parameters, prompt and windows) — and it needs the state
          re-derivation below to be SAFE, which is why M-34 lands before any
          heterogeneous fallback is configured, not after.
        """

        async def _build_fallback() -> _EngineBinding:
            return await self._build_fallback_asr_callable(
                session_id, fallback_pipeline_id, tenant_id
            )

        async def _build_primary() -> _EngineBinding:
            # Rebuild the PRIMARY ASR callable so a user-initiated
            # switch BACK to the primary engine is possible. Symmetric to the
            # fallback builder; reuses the session's in-memory BYO overrides.
            return await self._build_primary_asr_callable(
                session_id, primary_pipeline_id, tenant_id
            )

        def _apply(binding: Any, pipeline_id: str | None) -> None:
            # `binding` is an `_EngineBinding` from either builder above. The
            # controller treats it as opaque (it only ever hands back what the
            # builder returned), which is what lets the swap carry state
            # without the controller knowing about pipeline specs.
            #
            # A BARE callable is still accepted: a caller that substitutes its
            # own builder (tests do) gets the old callable-only behaviour rather
            # than a crash. `isinstance`, not `getattr` — a mock answers every
            # attribute, so a `getattr(..., "asr_callable", binding)` probe would
            # silently install an auto-created attribute as the ASR pipeline.
            is_binding = isinstance(binding, _EngineBinding)
            worker = self._inference_workers.get(session_id)
            if worker is not None:
                # The inference worker reads this reference each utterance; a
                # plain reassignment is the whole "seamless swap".
                worker._asr_pipeline = binding.asr_callable if is_binding else binding
                # The per-utterance provenance stamp moves with the
                # callable, in this same synchronous body. Do NOT split these
                # two assignments, add an await between them, or introduce a
                # second update path: any divergence attributes utterances to
                # the wrong engine, which is worse than no attribution.
                worker._active_pipeline_id = pipeline_id
                # TASK-985 M-34 — and neither may these. The same argument the
                # provenance stamp makes applies verbatim to the prompt, the
                # decode window and the lexicon: a HALF-APPLIED switch is worse
                # than none, because the session then runs one engine's decoder
                # against another engine's decode parameters. Re-derived from
                # the target's OWN spec (already resolved, already in memory —
                # no DB read, no model reload).
                if is_binding:
                    worker._initial_prompt = binding.initial_prompt
                    worker._max_decode_window_sec = binding.max_decode_window_sec
                    worker._language = binding.language
                    # The script guard is DERIVED from the pin, so reassigning
                    # the pin without it would leave the new engine judged
                    # against the old engine's script expectation.
                    from stt.pipeline.language_modes import is_latin_script_language

                    worker._expects_latin_script = is_latin_script_language(binding.language)
                    worker._postprocessing_config = binding.postprocessing_config
                    worker._punctuation_config = (
                        binding.postprocessing_config.punctuation
                        if binding.postprocessing_config is not None
                        else None
                    )
                    # Built once per binding by the worker's own builder, so the
                    # masking/keying rules cannot drift from construction.
                    try:
                        worker._lexicon_corrector = worker._build_lexicon_corrector(
                            binding.postprocessing_config
                        )
                    except Exception as exc:  # noqa: BLE001 — never fail a swap
                        logger.warning(
                            "stt.stream.switch_lexicon_rebuild_failed",
                            session_id=session_id,
                            error=str(exc),
                        )
                    # And the state DERIVED from the two configs just
                    # reassigned. Reassigning a config without re-deriving what
                    # the worker computed from it at construction is the same
                    # half-applied switch one level down — it survives every
                    # test whose worker is a namespace double, because a field
                    # nobody assigned is a field nobody misses.
                    #
                    # `_partial_lexicon_corrector` (D5-N7) is the width-1
                    # corrector the PARTIAL path reads; left behind, the session
                    # snaps partials to the OLD engine's terms while its finals
                    # use the new ones. `_uses_cadence_fast` is an exact-name
                    # match on `_punctuation_config.model`, and `_republish_
                    # punctuated` reads that same config: both gate the
                    # punctuated-final follow-up on every final.
                    try:
                        worker._partial_lexicon_corrector = worker._build_lexicon_corrector(
                            binding.postprocessing_config, single_token_only=True
                        )
                    except Exception as exc:  # noqa: BLE001 — never fail a swap
                        logger.warning(
                            "stt.stream.switch_lexicon_rebuild_failed",
                            session_id=session_id,
                            partial=True,
                            error=str(exc),
                        )
                    # The flag rules are the row's too: the new engine answers to its own.
                    try:
                        worker._critical_term_flags = worker._build_critical_term_flags(
                            binding.postprocessing_config
                        )
                    except Exception as exc:  # noqa: BLE001 — never fail a swap
                        logger.warning(
                            "stt.stream.switch_critical_term_flags_rebuild_failed",
                            session_id=session_id,
                            error=str(exc),
                        )
                    worker._uses_cadence_fast = worker._resolve_uses_cadence_fast()
                    worker._republish_punctuated = (
                        getattr(worker._punctuation_config, "republish_after_publish", False)
                        is True
                    )
                    worker._gloss_callable = binding.gloss_callable
                    # The signature probe re-runs on its own: it is keyed on
                    # callable identity, which just changed.

            if is_binding:
                # Front-end geometry is a PREPROCESSOR property and changing it
                # mid-utterance corrupts the LocalAgreement window, so it is
                # stashed and adopted at the next utterance boundary.
                self._pending_front_end_geometry[session_id] = binding
                # TASK-1004 — the receipt moves with the callable, in this same
                # synchronous body, for the same reason the provenance stamp does:
                # a receipt describing the engine that just LEFT is a wrong answer.
                live = self._sessions.get(session_id)
                _commit_language_receipt(
                    self,
                    session_id,
                    binding.language_resolution,
                    getattr(live, "metadata", None),
                )

            # TASK-985 N-2 — reset the commit policy and cancel the in-flight
            # partial, in this same synchronous body. For an AUTO switch this is
            # already implied (the reset at the last utterance final ran before
            # the failing decode), but a MANUAL switch arrives on the control
            # stream MID-utterance, and `LocalAgreementPolicy` would then compute
            # `stable_chars` as the agreed prefix of one hypothesis from engine A
            # and one from engine B.
            self._cancel_partial(session_id)
            self._reset_commit_policy(session_id)
            # A new engine starts with a clean empty-decode record (M-24): the
            # streak is evidence about the engine that just left.
            self._empty_decode_streaks.pop(session_id, None)

            # TASK-874 — the engine-TIME span boundary belongs in this same
            # synchronous body, and for the same reason: this is the instant the
            # live engine changes. Placing it at the earlier `_load_asr_pipeline`
            # stamp would close the outgoing engine's span for a fallback build
            # that then raises and never takes over (selection is fail-closed).
            self._advance_usage_segments(session_id)
            self._switch_attempt_leg(session_id, pipeline_id)

            # TASK-998 — a switch AWAY from a duplex engine installs a
            # per-utterance callable on a session whose front end produces no
            # utterances, so the swap is only half done until the local
            # segmenter is back. Here rather than at the failure site because
            # this body is the one thing every switch path runs: auto-outage,
            # the manual control frame, the manual HTTP route and switch-back.
            #
            # The UNREGISTRATION is synchronous, inside the swap, exactly like
            # the callable reassignment above — `_on_frame` reads
            # `_duplex_sessions` per frame, so this is what stops it feeding a
            # socket that is leaving. The shutdown and re-arm are async, so they
            # go to a task with a strong reference held until it completes.
            outgoing_duplex = _duplex_sessions_of(self).pop(session_id, None)
            if outgoing_duplex is not None:
                rearm = asyncio.create_task(
                    self._rearm_local_front_end(session_id, outgoing_duplex),
                    name=f"duplex-rearm-{session_id}",
                )
                self._duplex_rearm_tasks.add(rearm)
                rearm.add_done_callback(self._duplex_rearm_tasks.discard)

        async def _publish(
            from_pipeline: str,
            to_pipeline: str,
            reason: str,
            active: str,
            utterance_index: int | None,
        ) -> None:
            # TASK-1004 — the receipt `_apply` just committed rides on the switch
            # frame (the gateway relays it) and is written to the session hash now,
            # not at the next periodic persist, so a restart in between keeps it.
            receipt = _language_state_of(self, _LANGUAGE_RECEIPTS).get(session_id)
            receipt_json = receipt.to_json() if receipt is not None else None
            publisher = self._publishers.get(session_id)
            if publisher is not None:
                await publisher.publish_provider_switched(
                    from_pipeline=from_pipeline,
                    to_pipeline=to_pipeline,
                    reason=reason,
                    active=active,
                    utterance_index=utterance_index,
                    language_resolution=receipt_json,
                )
            if receipt_json is not None:
                try:
                    await self._redis.hset(
                        session_meta_key(session_id), "language_resolution", receipt_json
                    )
                except Exception as exc:  # noqa: BLE001 — never fail a swap on a persist
                    logger.warning(
                        "stt.stream.language_resolution_persist_failed",
                        session_id=session_id,
                        error=str(exc),
                    )

        async def _publish_platform_defaults_off() -> None:
            # TASK-1169 AC-19 — the controller's one report for the session: one coded
            # error entry on the result stream, which the gateway bridge relays as the
            # frame's code. The session keeps running and audio keeps recording.
            # TASK-1171 OQ-4 — the claim is persisted first, so a crash cannot repeat it.
            await _persist_platform_defaults_off_reported(self, session_id)
            publisher = self._publishers.get(session_id)
            if publisher is not None:
                await publisher.publish_error(
                    PLATFORM_DEFAULTS_OFF_MESSAGE, code=PLATFORM_DEFAULTS_OFF_CODE
                )

        # The auto-switch governance. `create_session` fills both values from the
        # resolved spec's fallback block (`autoSwitch`, `switchAfterConsecutiveFailures`)
        # unless the caller passed an explicit one; they must reach the controller, or it
        # falls back to its own defaults and an agent that turned auto-fallback OFF would
        # still get it. `None` keeps the controller's defaults.
        governance: dict[str, Any] = {}
        if auto_switch_enabled is not None:
            governance["auto_switch_enabled"] = auto_switch_enabled
        if consecutive_failure_threshold is not None:
            governance["consecutive_failure_threshold"] = consecutive_failure_threshold

        return EngineSwitchController(
            session_id=session_id,
            tenant_id=tenant_id,
            primary_pipeline_id=primary_pipeline_id,
            fallback_pipeline_id=fallback_pipeline_id,
            build_fallback=_build_fallback,
            build_primary=_build_primary,
            apply_callable=_apply,
            publish_switch=_publish,
            on_window_failure=lambda exc: self._note_attempt(session_id, exc=exc),
            platform_defaults_off=platform_defaults_off,
            on_platform_defaults_off=_publish_platform_defaults_off,
            platform_defaults_off_reported=platform_defaults_off_reported,
            **governance,
        )

    def _session_audio_seconds(self, session_id: str) -> float:
        """Decoded audio seconds ingested so far — the span boundary marker."""
        session = self._sessions.get(session_id)
        return session.total_duration_seconds if session is not None else 0.0

    def _session_usage_counters(self, session_id: str) -> EngineUsageCounters:
        """The inference worker's cumulative compute/network counters right now.

        TASK-959 — the OTHER span boundary marker. Snapshotted at every engine
        swap and at teardown so the accumulator bills each engine the difference,
        which is what makes a fallback leg carry its own GPU seconds and its own
        bytes instead of the whole session's landing on whichever engine finished.
        A session with no worker yet (nothing ever transcribed) reports zeros —
        a real measurement, not a gap.
        """
        worker = self._inference_workers.get(session_id)
        if worker is None:
            return EngineUsageCounters()
        return EngineUsageCounters(
            processing_seconds=worker.cumulative_processing_seconds,
            request_bytes=worker.cumulative_request_bytes,
            response_bytes=worker.cumulative_response_bytes,
            byte_source=worker.last_byte_source,
            engine_seconds=worker.cumulative_engine_seconds,
        )

    def _start_usage_segments(
        self, session_id: str, asr_format: Any | None = None, **kwargs: Any
    ) -> None:
        """Open the first engine-time span for a session (TASK-874).

        Defaults to whatever `_load_asr_pipeline` stamped — the single source of
        truth for the live engine — so the caller never has to re-derive it.

        A session with no resolved ASR format gets no accumulator: the teardown
        summary then reports no engine and the gateway emits nothing, exactly as
        it does today for a session that failed before load.
        """
        if asr_format is None:
            asr_format = self._session_asr_formats.get(session_id)
        if asr_format is None:
            return
        # TASK-958 G3 — the span records the connection the engine that serves it
        # authenticates as, taken from the same `_load_asr_pipeline` stamp that put
        # the format there. The session-level slot keeps moving as engines switch;
        # this copy does not, which is what lets each span bill its own account.
        kwargs.setdefault("connection", self._session_connections.get(session_id))
        self._session_usage_segments[session_id] = EngineUsageAccumulator(
            asr_format,
            audio_seconds=self._session_audio_seconds(session_id),
            counters=self._session_usage_counters(session_id),
            **kwargs,
        )

    def _attempt_leg(self, session_id: str, runtime_key: str | None) -> Any:
        """The leg of ``runtime_key`` for this session, or ``None`` when its spec holds no such key."""
        bundle = _spec_bundles_of(self).get(session_id)
        if bundle is None or runtime_key not in bundle.pipeline_specs:
            return None
        return leg_of(bundle, runtime_key, self._provider_overrides.get(session_id))

    def _open_attempt_ledger(
        self, session_id: str, tenant_id: str | None, runtime_key: str | None
    ) -> None:
        """TASK-1150 A-3 — the engine now live opens the session's first attempt row."""
        try:
            leg = self._attempt_leg(session_id, runtime_key)
            if leg is None:
                return
            ledger = SessionAttemptLedger(
                tenant_id=tenant_id,
                session_id=session_id,
                local_device=normalize_device(self._profile.asr_device),
            )
            ledger.open_leg(leg, self._session_usage_counters(session_id))
            _attempt_ledgers_of(self)[session_id] = ledger
        except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("stt.inference_attempts.open_failed", error_type=type(exc).__name__)

    def _record_failed_start(
        self, session_id: str, tenant_id: str | None, runtime_key: str | None, exc: BaseException
    ) -> None:
        """An engine that failed to come up at create still got an attempt, and it gets a row."""
        try:
            leg = self._attempt_leg(session_id, runtime_key)
            if leg is None:
                return
            ledger = SessionAttemptLedger(
                tenant_id=tenant_id,
                session_id=session_id,
                local_device=normalize_device(self._profile.asr_device),
            )
            counters = EngineUsageCounters()
            ledger.open_leg(leg, counters)
            ledger.note_window_failure(exc)
            ledger.close("failed", counters)
        except Exception as error:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("stt.inference_attempts.open_failed", error_type=type(error).__name__)

    def _switch_attempt_leg(self, session_id: str, runtime_key: str | None) -> None:
        """The swap's row boundary. Closes the outgoing engine's row, opens the incoming one's."""
        try:
            ledger = _attempt_ledgers_of(self).get(session_id)
            leg = self._attempt_leg(session_id, runtime_key)
            if ledger is not None and leg is not None:
                ledger.switch_to(leg, self._session_usage_counters(session_id))
        except Exception as exc:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("stt.inference_attempts.switch_failed", error_type=type(exc).__name__)

    def _note_attempt(self, session_id: str, *, text: str | None = None, exc: Any = None) -> None:
        """A final transcript or a failed window of the live engine."""
        try:
            ledger = _attempt_ledgers_of(self).get(session_id)
            if ledger is None:
                return
            if text is not None:
                ledger.note_final(text)
            if exc is not None:
                ledger.note_window_failure(exc)
        except Exception as error:  # noqa: BLE001 — a report on a call must never fail that call
            logger.warning("stt.inference_attempts.note_failed", error_type=type(error).__name__)

    def _close_attempt_ledger(self, session_id: str, outcome: str) -> None:
        """The session's last attempt row. A second removal of one id finds nothing to close."""
        try:
            ledger = _attempt_ledgers_of(self).pop(session_id, None)
            if ledger is not None:
                ledger.close(outcome, self._session_usage_counters(session_id))
        except Exception as exc:  # noqa: BLE001 — removal must always complete
            logger.warning("stt.inference_attempts.close_failed", error_type=type(exc).__name__)

    def _advance_usage_segments(self, session_id: str) -> None:
        """Close the live engine's span and open one on the engine now serving."""
        accumulator = self._session_usage_segments.get(session_id)
        asr_format = self._session_asr_formats.get(session_id)
        if accumulator is None or asr_format is None:
            return
        accumulator.switch_to(
            asr_format,
            audio_seconds=self._session_audio_seconds(session_id),
            counters=self._session_usage_counters(session_id),
            connection=self._session_connections.get(session_id),
        )

    async def _build_fallback_asr_callable(
        self,
        session_id: str,
        fallback_pipeline_id: str | None,
        tenant_id: str | None,
    ) -> _EngineBinding:
        """Load the fallback pipeline and build a warm engine binding.

        Resolved LAZILY (only when a switch actually fires) so a configured-but-
        never-used fallback costs nothing. Reuses the session's in-memory BYO
        ``provider_overrides`` so the fallback engine honours the tenant's key.

        TASK-985 M-34 — this returns the whole BINDING, not just the callable.
        It always loaded the fallback's own ``PipelineSpec`` and resolved its
        own prompt (``_load_asr_pipeline`` runs ``resolve_mode_for_engine``
        against the engine that actually loaded) and then discarded everything
        but the callable, so the switch swapped the decoder and left the
        primary's prompt, language pin, decode window, lexicon and punctuation
        config in place. The data was already in hand; only the plumbing was
        missing. Nothing here re-RESOLVES anything — for a spec-driven session
        `_load_pipeline_config` reads the in-memory `ResolvedSpecBundle`, so
        there is no DB read and no second model resolution.
        """
        if not fallback_pipeline_id:
            raise RuntimeError("No fallback pipeline configured for this session")
        fb_config = await self._load_pipeline_config(fallback_pipeline_id, tenant_id=tenant_id)
        overrides = self._provider_overrides.get(session_id)
        asr_callable, initial_prompt = await self._load_asr_pipeline(
            fb_config, session_id, tenant_id=tenant_id, provider_overrides=overrides
        )
        receipt = _language_state_of(self, _PENDING_LANGUAGE_RECEIPTS).pop(session_id, None)
        if asr_callable is None:
            raise RuntimeError(
                f"Fallback pipeline '{fallback_pipeline_id}' produced no ASR callable"
            )
        binding = await self._binding_from_pipeline_config(
            session_id, asr_callable, fb_config, initial_prompt
        )
        binding.language_resolution = receipt
        return binding

    async def _binding_from_pipeline_config(
        self,
        session_id: str,
        asr_callable: StreamingAsrCallable,
        pipeline_config: Any,
        initial_prompt: str | None,
    ) -> _EngineBinding:
        """Package one engine's callable with the worker state it implies.

        TASK-985 M-34. Everything read here is read from the TARGET engine's own
        spec, in the same places ``_assemble_session_runtime`` reads them at
        session create — so a switched session is configured the way a session
        that had STARTED on this engine would be.
        """
        inference_cfg = getattr(pipeline_config, "inference", None)
        postprocessing = getattr(pipeline_config, "postprocessing", None)
        streaming_cfg = getattr(pipeline_config, "streaming", None)
        language = getattr(inference_cfg, "language", None)
        window = getattr(inference_cfg, "max_decode_window_sec", None)
        return _EngineBinding(
            asr_callable=asr_callable,
            pipeline_config=pipeline_config,
            initial_prompt=initial_prompt,
            postprocessing_config=postprocessing,
            # Coerced exactly as `StreamingInferenceWorker.__init__` coerces
            # them, so a re-derived worker is indistinguishable from one that
            # had been constructed on this engine.
            max_decode_window_sec=(
                float(window)
                if isinstance(window, (int, float)) and not isinstance(window, bool)
                else None
            ),
            language=(language.strip() if isinstance(language, str) and language.strip() else None),
            gloss_callable=await self._load_gloss_pipeline(pipeline_config, session_id),
            partial_window_s=_positive_float(getattr(streaming_cfg, "partial_window_s", None)),
            max_utterance_sec=_positive_float(getattr(streaming_cfg, "max_utterance_sec", None)),
        )

    async def _build_primary_asr_callable(
        self,
        session_id: str,
        primary_pipeline_id: str,
        tenant_id: str | None,
    ) -> _EngineBinding:
        """Load the primary pipeline and build a warm engine binding.

        Symmetric to ``_build_fallback_asr_callable`` — used when a user switches
        BACK to the primary engine. Resolved LAZILY (only when a switch-back
        actually fires). Reuses the session's in-memory BYO ``provider_overrides``
        so the primary engine honours the tenant's key. Symmetric in the M-34
        sense too: switching back must restore the primary's prompt and geometry,
        not leave the fallback's behind.
        """
        p_config = await self._load_pipeline_config(primary_pipeline_id, tenant_id=tenant_id)
        overrides = self._provider_overrides.get(session_id)
        asr_callable, initial_prompt = await self._load_asr_pipeline(
            p_config, session_id, tenant_id=tenant_id, provider_overrides=overrides
        )
        receipt = _language_state_of(self, _PENDING_LANGUAGE_RECEIPTS).pop(session_id, None)
        if asr_callable is None:
            raise RuntimeError(f"Primary pipeline '{primary_pipeline_id}' produced no ASR callable")
        binding = await self._binding_from_pipeline_config(
            session_id, asr_callable, p_config, initial_prompt
        )
        binding.language_resolution = receipt
        return binding

    def _seed_voice_profiles(
        self, tracker: Any, session_id: str, model_slug: str | None
    ) -> dict[str, object]:
        """Register the session's gateway-pushed voice profiles on ``tracker``.

        TASK-887 — this replaced ``_preseed_speaker``, which reached into Postgres for the
        consultation's doctor and their embedding. The gateway knows the session's user and
        the agent's embedding model, so it resolves the profiles and pushes them; this side
        only registers what it was handed.
        """
        from stt.diarization.preseed import seed_voice_profiles

        return seed_voice_profiles(
            tracker,
            self._session_voice_profiles.get(session_id),
            model_slug=model_slug,
            log_context=session_id,
        )

    async def end_session(self, session_id: str) -> dict[str, Any] | None:
        """Gracefully end a session — finalize (upload artifacts) then remove.

        This is the public entry-point for API routes (DELETE, POST end).
        It flushes any pending utterance, drains the inference queue, and
        calls ``_finalize_session`` which uploads remaining PCM chunks,
        ``complete.wav``, ``transcript.json``, and ``metadata.json``
        before cleaning up.

        Returns the usage-attribution teardown summary (see
        ``_build_teardown_summary``) so the API Gateway can emit the
        ``transcribe.stream`` ledger row — ``None`` when the session was
        already gone, or when the forced-removal error path below was taken
        (best-effort: a summary is never worth blocking cleanup for).
        """
        session = self._sessions.get(session_id)
        if session is None:
            return None

        try:
            # Out of band like the control FINALIZE: read the audio already
            # written before closing the session to it.
            await self._await_audio_backlog(session)
            if self._sessions.get(session_id) is not session:
                # Another finalizer completed (and stashed) while we waited.
                return None
            # F-32 / TASK-985 M-04 — flush the tail at most once per session,
            # and WAIT for it when another trigger claimed it first.
            await self._run_tail_flush(session, self._preprocessors.get(session_id))
            if self._sessions.get(session_id) is not session:
                return None
            # A `None` below means another finalizer closed the session; the
            # DELETE route then claims the summary it stashed.
            lock = self._finalize_locks.get(session_id)
            if lock is not None and lock.locked():
                return await self._finalize_after_other_finalizer(session, lock)
            # TASK-985 M-23 — this caller RETURNS the summary to the gateway,
            # so it is the one that emits the ledger row; nothing to stash.
            return await self._finalize_session(session, stash_summary=False)
        except Exception as exc:
            logger.error(
                "Failed to end session gracefully; forcing removal",
                session_id=session_id,
                error=str(exc),
            )
            await self.remove_session(session_id)
            return None

    async def _finalize_after_other_finalizer(
        self, session: StreamSession, lock: asyncio.Lock
    ) -> dict[str, Any] | None:
        """``end_session``'s finalize while another finalizer holds the lock.

        That finalizer is mid-teardown (upload, then stash). Waiting for it is
        bounded by ``_tail_wait_timeout_s`` — the budget for a later finalizer
        waiting on an earlier one — and giving up never interrupts it: its
        summary is stashed when it finishes, for a later claim or the push-back.
        Our own teardown, when the lock is free, is never under this bound.
        """
        try:
            await asyncio.wait_for(lock.acquire(), timeout=self._tail_wait_timeout_s)
        except TimeoutError:
            logger.error(
                "stt.stream.teardown_wait_timeout",
                session_id=session.session_id,
                timeout_s=self._tail_wait_timeout_s,
            )
            return None
        try:
            return await self._finalize_session_locked(session, stash_summary=False)
        finally:
            lock.release()

    async def remove_session(self, session_id: str, *, outcome: str | None = "failed") -> None:
        """Remove a session, stopping its consumers and releasing capacity.

        TASK-1013 — ``outcome`` is the terminal ``stt_streaming_sessions_total``
        status (``SESSION_FINISHED_STATUSES``), recorded here and only here, and
        only when this call actually removes a live session: every terminal path
        ends in this method, and a second removal of the same id records nothing.
        The default is ``failed`` — a removal no completed finalize asked for (a
        finalize trigger that raised, a create-time rollback, a failed recovery,
        ``force_end_all_sessions``). The finalizer, the reaper and CANCEL pass
        their own.
        """
        # Stop consumer and listener
        consumer = self._consumers.pop(session_id, None)
        if consumer:
            try:
                await consumer.stop()
            except Exception as exc:
                logger.error(
                    "Failed to stop ingestion consumer during session removal",
                    session_id=session_id,
                    error=str(exc),
                )
        listener = self._control_listeners.pop(session_id, None)
        if listener:
            try:
                await listener.stop()
            except Exception as exc:
                logger.error(
                    "Failed to stop control listener during session removal",
                    session_id=session_id,
                    error=str(exc),
                )

        try:
            await self._stop_inference_loop(session_id, force_cancel=True)
        except Exception as exc:
            logger.error(
                "Failed to stop inference loop during session removal",
                session_id=session_id,
                error=str(exc),
            )

        # TASK-998 — the duplex engine's own stop. Normally already done by
        # `_run_tail_flush` and therefore a no-op; this is the path that covers
        # the ones that never reach a finalizer — a create-time ROLLBACK, a
        # CANCEL, `force_end_all_sessions` on shutdown — where a vendor socket
        # would otherwise be left open with a task still reading it. Reached
        # while the preprocessor is still registered, so the closing tail is
        # still pushed.
        try:
            await self._close_duplex_session(session_id, reason="remove_session")
        except Exception as exc:  # noqa: BLE001 — removal must always complete
            logger.error(
                "Failed to close duplex ASR session during session removal",
                session_id=session_id,
                error=str(exc),
            )
        self._duplex_audio_seconds.pop(session_id, None)
        self._duplex_span_starts.pop(session_id, None)
        self._duplex_utterance_indices.pop(session_id, None)
        _duplex_time_bases_of(self).pop(session_id, None)
        _watermarks_of(self).pop(session_id, None)

        # Normally already closed by the finalizer; this covers CANCEL, a
        # create-time rollback and a finalize that raised.
        await self._close_segment_outbox(session_id)
        self._capture_locks.pop(session_id, None)

        # Before the worker goes: its counters close the last leg. A hand-off (`None`) closes THIS
        # worker's leg as a good one; the worker that takes the session over opens the next.
        self._close_attempt_ledger(session_id, outcome if outcome is not None else "handed_off")

        self._publishers.pop(session_id, None)
        self._preprocessors.pop(session_id, None)
        self._inference_workers.pop(session_id, None)
        self._inference_queues.pop(session_id, None)
        self._inference_tasks.pop(session_id, None)
        self._cancel_partial(session_id)
        self._partial_tasks.pop(session_id, None)
        self._final_published_gates.pop(session_id, None)
        self._commit_policies.pop(session_id, None)
        # Drop the in-memory engine-switch state (controller + BYO
        # overrides + fallback pointer); the overrides are never persisted.
        self._switch_controllers.pop(session_id, None)
        self._provider_overrides.pop(session_id, None)
        self._session_voice_profiles.pop(session_id, None)
        self._session_voice_profile_seeded.pop(session_id, None)
        self._empty_decode_streaks.pop(session_id, None)
        self._pending_front_end_geometry.pop(session_id, None)
        self._fallback_pipeline_ids.pop(session_id, None)
        self._session_language_modes.pop(session_id, None)
        for language_state in (_LANGUAGE_SOURCES, _LANGUAGE_RECEIPTS, _PENDING_LANGUAGE_RECEIPTS):
            _language_state_of(self, language_state).pop(session_id, None)
        self._session_channel_counts.pop(session_id, None)
        _spec_bundles_of(self).pop(session_id, None)
        # The teardown summary (if any) is built BEFORE this
        # runs (see `_finalize_session_locked`), so dropping the tracking dict
        # here is safe cleanup, not a lost read.
        self._session_asr_formats.pop(session_id, None)
        self._session_connections.pop(session_id, None)
        self._session_usage_segments.pop(session_id, None)
        # Drop the per-session finalize lock (a queued waiter
        # already holds its own reference and will no-op on the CLOSED guard).
        self._finalize_locks.pop(session_id, None)
        # F-32 — drop the tail-flush latch with the session so a later session
        # reusing the id gets its own tail flushed. TASK-985 M-04: SET it on the
        # way out. Removal is the end of this session's tail by definition, and
        # a waiter that already holds a reference to the Event would otherwise
        # sit out its full bound waiting for an owner that no longer exists.
        # (Nothing here cancels the owner — `remove_session` is reached only
        # from a finalizer that has passed the latch, or from a rollback where
        # there is no tail.)
        tail_done = self._tail_flush_done.pop(session_id, None)
        if tail_done is not None:
            tail_done.set()
        # Same for a finalizer still waiting on the audio backlog.
        self._terminal_frame_seen.discard(session_id)
        progress = self._ingest_progress.pop(session_id, None)
        if progress is not None:
            progress.set()
        removed = self._sessions.pop(session_id, None)
        _recovered_session_ids_of(self).discard(session_id)
        # TASK-1184 W3 — a session this worker took over gives its owner lease back.
        await self._release_session_lease(session_id)
        # Release pipeline model pins so idle TTL can apply.
        pinned = self._session_pinned_models.pop(session_id, None)
        if pinned:
            try:
                from stt.models import get_model_cache

                await get_model_cache().unpin_many(pinned)
            except Exception as exc:
                logger.warning(
                    "Failed to unpin pipeline models on session removal",
                    session_id=session_id,
                    error=str(exc),
                )
        # Keep the active-streaming-sessions gauge in sync on removal.
        streaming_session_ended(self.active_session_count)
        self._last_snapshot_at.pop(session_id, None)
        self._last_audio_trim_at.pop(session_id, None)
        self._chunk_indices.pop(session_id, None)
        self._processed_chunk_indices.pop(session_id, None)
        self._chunk_offsets.pop(session_id, None)
        self._processed_chunk_offsets.pop(session_id, None)
        self._dual_capture.pop(session_id, None)

        # Release capacity (must happen even if other cleanup fails)
        await release_session_admission(self, session_id)
        try:
            await self._capacity_guard.release(session_id)
        except Exception as exc:
            logger.error(
                "Failed to release capacity during session removal",
                session_id=session_id,
                error=str(exc),
            )

        logger.info(
            "Session removed",
            session_id=session_id,
            active_sessions=self.active_session_count,
        )
        # Last, so an invalid `outcome` (a ValueError) can never skip the
        # capacity release above.
        # TASK-1184 W3 (G-4) — `None` is a HAND-OFF: the session did not end, it moved; the worker
        # that takes it over records its terminal outcome (`recovered`) when it really ends.
        if removed is not None and outcome is not None:
            streaming_session_finished(outcome)

    async def force_end_all_sessions(self) -> list[str]:
        """Force-end all active sessions and return removed session IDs."""
        session_ids = list(self._sessions.keys())
        for session_id in session_ids:
            await self.remove_session(session_id)
        return session_ids

    def list_sessions(self) -> list[dict[str, Any]]:
        """Return diagnostic snapshots for all active sessions."""
        return [s.to_dict() for s in self._sessions.values()]

    # ------------------------------------------------------------------
    # Model loading helpers (VAD + ASR pipeline wiring)
    # ------------------------------------------------------------------

    def _register_resolved_spec(
        self, session_id: str, resolved_spec: dict[str, Any]
    ) -> ResolvedSpecBundle:
        """TASK-861 — validate + map the gateway-resolved spec for ``session_id``.

        Fails CLOSED on an invalid spec or a format this runtime does not execute
        (``pydantic.ValidationError`` / ``UnsupportedAsrSpecError``) — never a
        guessed engine.
        """
        bundle = bundle_from_resolved(resolved_spec)
        bundles = getattr(self, "_session_specs", None)
        if not isinstance(bundles, dict):
            bundles = {}
            self._session_specs = bundles
        bundles[session_id] = bundle
        return bundle

    async def _load_pipeline_config(
        self, pipeline_id: str, tenant_id: str | None = None, *, session_id: str | None = None
    ) -> Any:
        """Load the ``PipelineSpec`` for a runtime key.

        TASK-861: a key registered by any spec-driven session (runtime keys are
        agent VERSION ids, so two sessions on the same key share the same spec)
        resolves from that bundle — a fresh deep copy per call, because callers
        mutate ``inference.language`` — and NEVER touches Postgres. TASK-1006:
        there is no other source; the pre-agent pipeline reader is gone.
        ``tenant_id`` is accepted for call-site symmetry only.

        Raises
        ------
        ResolvedSpecRequiredError
            If no registered spec carries ``pipeline_id``.
        """
        bundles = _spec_bundles_of(self)
        # TASK-935 — the requesting session's OWN bundle wins. Runtime keys are agent
        # VERSION ids, so every session on one agent shares a key, and the specs
        # behind that key are only identical while the model row stands still: a
        # bundle registered earlier (a sibling session, or a session recovered from
        # Redis at startup) carries whatever the row said THEN. The scan below is
        # reached only when the session has no bundle of its own.
        own = bundles.get(session_id) if session_id else None
        if own is not None:
            spec = own.pipeline_specs.get(pipeline_id)
            if spec is not None:
                return copy.deepcopy(spec)
        for bundle in bundles.values():
            spec = bundle.pipeline_specs.get(pipeline_id)
            if spec is not None:
                return copy.deepcopy(spec)

        raise ResolvedSpecRequiredError(
            f"No resolved spec carries runtime key '{pipeline_id}' — cannot build its "
            "engine (the pre-agent pipeline_id path was removed, TASK-1006)"
        )

    async def _load_vad_service(
        self,
        pipeline_config: Any,
        session_id: str,
    ) -> Any:
        """Load Silero VAD service for the streaming preprocessor.

        Uses the singleton ``get_vad_service()`` which shares a single
        ONNX session across all streaming sessions (the model is
        stateless — per-session LSTM state lives in ``VADSessionState``).

        TASK-880 — the WEIGHTS come from the session's own ``AiModel`` row
        (``ResolvedAsrSpec.models.vad.localPath``), not from the deleted platform key
        ``stt.vad.modelPath``. A spec whose VAD row stages no local copy passes ``None``
        and the service resolves from the HuggingFace cache, which is exactly what that
        key's own default (empty = auto-download) did.

        Returns ``None`` if VAD is disabled, not configured, or fails to
        load. The preprocessor degrades gracefully by using an
        energy-based fallback VAD.
        """
        if pipeline_config is None:
            return None

        if not pipeline_config.preprocessing.vad.enabled:
            logger.debug(
                "VAD disabled in pipeline config",
                session_id=session_id,
            )
            return None

        try:
            from stt.vad.silero_service import get_vad_service

            vad_service = get_vad_service(
                model_path=self._spec_vad_local_path(session_id, pipeline_config)
            )
            if not vad_service.is_loaded:
                await vad_service.initialize()

            logger.info(
                "VAD service loaded for streaming session",
                session_id=session_id,
            )
            return vad_service
        except Exception as exc:
            logger.warning(
                "Failed to load VAD for streaming, proceeding without VAD",
                session_id=session_id,
                error=str(exc),
            )
            return None

    def _spec_embedding_model_id(self, session_id: str | None, pipeline_config: Any) -> str | None:
        """The per-session speaker-embedding model id, from an INLINE or a SLUG ref.

        TASK-880 closes the defect TASK-877 recorded and deferred: only the INLINE branch
        existed, while ``pipeline_spec_from_resolved`` emits ``ModelRef(slug=...)`` for
        every agent — so an agent's ``models.embedding`` never reached the embedding
        service and every agent session silently diarized on the platform singleton
        (``stt.diarization.hfModelId``). The spec bundle already carries the resolved row,
        so resolving the slug adds no database read to the agent path.

        Returns ``None`` when there is no embedding ref, or when a slug is not in this
        session's bundle. TASK-887 removed the platform singleton that used to serve in
        that case: ``None`` now means embedding diarization does not run for this session.
        """
        ref = getattr(getattr(pipeline_config, "models", None), "embedding", None)
        if ref is None:
            return None
        if getattr(ref, "is_inline", False) and ref.inline:
            return str(ref.inline.hf_model_id)
        slug = getattr(ref, "slug", None)
        model_config = _spec_model_config_of(self, session_id, slug)
        return getattr(model_config, "source_uri", None) if model_config is not None else None

    @staticmethod
    def _spec_embedding_slug(pipeline_config: Any) -> str | None:
        """The registry SLUG of the session's speaker-embedding model, or ``None``.

        TASK-887 — the slug is the IDENTITY a ``UserVoiceProfile.modelId`` is compared
        against, while :meth:`_spec_embedding_model_id` returns the loader id
        (``source_uri``). Two registry rows can wrap the same HuggingFace repo with
        different revisions or compute types, so the slug is what decides whether a
        profile's vectors belong to this session's space.
        """
        ref = getattr(getattr(pipeline_config, "models", None), "embedding", None)
        slug = getattr(ref, "slug", None) if ref is not None else None
        return str(slug) if slug else None

    def _spec_vad_local_path(self, session_id: str | None, pipeline_config: Any) -> str | None:
        """``ResolvedAsrSpec.models.vad.localPath`` for a spec-driven session, else ``None``."""
        ref = getattr(getattr(pipeline_config, "models", None), "vad", None)
        slug = getattr(ref, "slug", None) if ref is not None else None
        model_config = _spec_model_config_of(self, session_id, slug)
        return getattr(model_config, "local_path", None) if model_config is not None else None

    async def _warm_and_pin_pipeline_models(
        self,
        model_cache: Any,
        pipeline_config: Any,
        *,
        tenant_id: str | None,
        session_id: str,
    ) -> list[str]:
        """Load every model referenced by the pipeline and pin them.

        Failures for optional models (VAD/denoise/embedding) are logged and
        skipped; ASR is already loaded by the caller.

        TASK-977 (D-4) — a DISABLED stage warms nothing. The warm used to key on ref
        presence alone, so a session that would never run VAD still fetched and
        pinned Silero's weights (not a runtime-owned library, so the download is
        real). The gateway lane stops shipping a ref for a disabled stage; this is
        the other half, so neither side has to be trusted alone.
        """
        from stt.pipeline.dto import ModelTaskType

        model_refs = pipeline_config.models
        pinned: list[str] = []

        # Read defensively: the fallback is each stage's OWN dataclass default, so a
        # config carrying no `preprocessing` block behaves exactly like a default
        # `PipelineSpec` rather than turning the warm silently off.
        preprocessing = getattr(pipeline_config, "preprocessing", None)
        vad_enabled = bool(getattr(getattr(preprocessing, "vad", None), "enabled", False))
        denoise_enabled = bool(getattr(getattr(preprocessing, "denoise", None), "enabled", False))
        # The embedding model is DIARIZATION's, and that flag is a sibling of
        # `preprocessing`, not a member of it.
        diarization_enabled = bool(
            getattr(getattr(pipeline_config, "diarization", None), "enabled", False)
        )

        async def _load_optional(
            ref: Any, task_type: ModelTaskType, label: str, *, enabled: bool
        ) -> None:
            if ref is None:
                return
            if not enabled:
                # Debug, not info: after TASK-977 a disabled stage is the NORMAL
                # case, so this fires on most sessions. Deliberately worded apart
                # from the "Skipped warming" refusal below — that one means the
                # cache cannot serve the weights, this one means nobody asked.
                logger.debug(
                    f"Skipping the {label} warm: the stage is disabled",
                    session_id=session_id,
                )
                return
            try:
                db_cfg = None
                if not (ref.is_inline and ref.inline) and ref.slug:
                    # TASK-861 — the session's spec carries every model config.
                    db_cfg = _spec_model_config_of(self, session_id, ref.slug)
                loaded = await model_cache.get_or_load_from_ref(
                    model_ref=ref, task_type=task_type, db_model_config=db_cfg
                )
                slug = loaded.model_slug or (ref.slug if hasattr(ref, "slug") else None)
                if slug:
                    pinned.append(slug)
            except ModelNotCacheServedError as exc:
                # TASK-944 (B2) — NOT a failure. The row declares a serving library
                # this cache does not hold (pyannote-audio / speechbrain /
                # pyrnnoise / deepfilternet); the session manager builds those
                # runtimes itself, from the same spec, further down. Warming one
                # here used to mean a doomed `transformers` resolution — ~9.3 s on
                # every cold session — reported as a WARNING that read like a
                # broken model. Logged at INFO, and only once the cache has SAID so.
                logger.info(
                    f"Skipped warming the {label} model: its runtime owns the weights",
                    session_id=session_id,
                    reason=str(exc),
                )
            except Exception as exc:
                logger.warning(
                    f"Failed to warm {label} model for streaming pipeline",
                    session_id=session_id,
                    error=str(exc),
                )

        # ASR is already loaded; still pin its slug.
        asr_ref = model_refs.asr
        asr_slug = asr_ref.slug if asr_ref and not (asr_ref.is_inline and asr_ref.inline) else None
        if asr_slug:
            pinned.append(asr_slug)
        elif asr_ref and asr_ref.is_inline and asr_ref.inline:
            # Inline ASR uses a synthetic slug from the loaded model; pin after load in caller.
            pass

        await _load_optional(
            model_refs.vad,
            ModelTaskType.VOICE_ACTIVITY_DETECTION,
            "VAD",
            enabled=vad_enabled,
        )
        await _load_optional(
            model_refs.denoise,
            ModelTaskType.AUDIO_TO_AUDIO,
            "denoise",
            enabled=denoise_enabled,
        )
        await _load_optional(
            getattr(model_refs, "embedding", None),
            ModelTaskType.SPEAKER_EMBEDDING,
            "embedding",
            enabled=diarization_enabled,
        )

        # Prefer the cache's view of the ASR slug if inline.
        if not asr_slug:
            try:
                # Already in cache from caller load — find by scanning not needed;
                # pin inline ASR via its loaded slug if present on cache keys later.
                pass
            except Exception:
                pass

        if pinned:
            await model_cache.pin_many(pinned)
            logger.info(
                "Pinned pipeline models for streaming session",
                session_id=session_id,
                slugs=pinned,
            )
        return pinned

    async def _load_cloud_asr_uncached(
        self,
        *,
        model_cache: Any,
        asr_ref: Any,
        db_model_config: Any,
        provider_overrides: dict[str, Any],
    ) -> Any:
        """Load a cloud ASR model directly through its loader (BYOK).

        Bypasses the shared by-slug cache so the injected ``provider_overrides``
        reach the loader and the decrypted key is never cached under a slug.
        Cloud loaders are cheap (no weights): they only validate the key and
        return a lightweight ``LoadedModel``. Falls back to the cache path if no
        loader is registered for the format (defensive; unreachable in practice).
        """
        from stt.pipeline.dto import ModelTaskType

        if asr_ref.is_inline and asr_ref.inline:
            model_config = asr_ref.inline.to_ai_model_config(
                ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION
            )
        elif db_model_config is not None:
            model_config = db_model_config
        else:
            raise RuntimeError("Cloud ASR ref has neither an inline definition nor a DB config")

        # TASK-1021 / TASK-1150 — a vLLM or OpenAI-compatible row is selected by its library,
        # not its artifact format.
        loader = (
            model_cache.loader_for(model_config)
            if is_library_selected(model_config)
            else model_cache._get_loader(model_config.format)
        )
        if loader is None:
            return await model_cache.get_or_load_from_ref(
                model_ref=asr_ref,
                task_type=ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
                db_model_config=db_model_config,
            )
        return await loader.load(model_config, provider_overrides=provider_overrides)

    async def _load_asr_pipeline(
        self,
        pipeline_config: Any,
        session_id: str,
        tenant_id: str | None = None,
        provider_overrides: dict[str, Any] | None = None,
        *,
        probe_duplex: bool = False,
    ) -> tuple[StreamingAsrCallable | None, str | None]:
        """Load ASR model and create a callable pipeline for streaming inference.

        Returns a tuple of (callable, resolved_initial_prompt).

        ``probe_duplex`` (TASK-998) additionally asks the loaded engine for a
        ``DuplexAsrSession`` and, if it returns one, registers it under
        ``session_id``. OPT-IN rather than automatic because only session
        ASSEMBLY can act on the answer: the assembly builds the front end that
        feeds it and starts the task that consumes it, while the ENGINE-SWITCH
        builders call this method too and have nowhere to put a second live
        vendor socket. A switch onto a duplex-capable engine therefore lands on
        that engine's per-utterance callable — correct, and the same thing a
        cloud fallback did before this ticket.
        The callable is ``(samples: np.ndarray, sample_rate: int) -> dict[str, Any]``
        that runs inference on a single utterance.

        ``provider_overrides`` carries per-tenant BYO cloud creds. For
        a cloud ASR engine WITH overrides the model load BYPASSES the shared
        by-slug cache and calls the loader directly, so a decrypted tenant key is
        never cached under a slug and served to another tenant.

        Raises
        ------
        RuntimeError
            If the ASR model cannot be loaded (missing DB config, bad credentials, etc.).
        """
        if pipeline_config is None:
            raise RuntimeError("Cannot load ASR pipeline: pipeline config is None")

        from stt.models import get_model_cache
        from stt.pipeline.dto import ModelTaskType

        model_cache = get_model_cache()
        asr_ref = pipeline_config.models.asr

        # A slug-referenced ASR model resolves from the session's spec bundle
        # (TASK-861); a slug the spec does not carry is a hard error — there is
        # no registry fallback (TASK-1006).
        db_model_config = None
        if not (asr_ref.is_inline and asr_ref.inline) and asr_ref.slug:
            db_model_config = _spec_model_config_of(self, session_id, asr_ref.slug)
            if db_model_config is None:
                raise RuntimeError(
                    f"ASR model '{asr_ref.slug}' is not part of session {session_id}'s resolved spec"
                )

        # Cloud BYOK: bypass the shared by-slug cache when a per-tenant
        # override is present for a cloud ASR engine (a tenant key must not be
        # cached and reused across tenants). Env-only (no override) keeps the
        # existing cache path byte-identical.
        asr_format = None
        if asr_ref.is_inline and asr_ref.inline:
            asr_format = asr_ref.inline.engine
        elif db_model_config is not None:
            asr_format = getattr(db_model_config, "format", None)
            # TASK-1021 / TASK-1150 — a vLLM or OpenAI-compatible row keeps its artifact
            # format; its engine is its library.
            asr_format = served_engine_format(db_model_config) or asr_format

        # TASK-1184 — the lab's TEST-ONLY synthetic engine. The deployment switch replaces the
        # ASR model for EVERY session on this pod, so the lab can run the real agents and specs
        # with no GPU and no catalogue entry. Resolved per load; refused (raises) when the
        # switch is on in a deployed environment — never a quiet fallback to a real engine.
        synthetic = resolve_synthetic_asr()
        if synthetic is not None:
            asr_model = synthetic_loaded_model(synthetic)
        elif provider_overrides and asr_format in _CLOUD_ASR_OVERRIDE_FORMATS:
            asr_model = await self._load_cloud_asr_uncached(
                model_cache=model_cache,
                asr_ref=asr_ref,
                db_model_config=db_model_config,
                provider_overrides=provider_overrides,
            )
        else:
            # Load ASR model via the model cache
            asr_model = await model_cache.get_or_load_from_ref(
                model_ref=asr_ref,
                task_type=ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
                db_model_config=db_model_config,
            )

        # Stamp the format of whichever ASR model just loaded.
        # This runs on session-create AND every engine switch (this method is
        # the sole loader for both), so the LATEST call always reflects the
        # currently active engine for usage-ledger attribution at teardown.
        self._session_asr_formats[session_id] = asr_model.format
        # TASK-958 — same choke point, same staleness guarantee: whichever model just
        # loaded is the one being billed, so its connection is the one to attribute to.
        self._session_connections[session_id] = (
            getattr(db_model_config, "connection_key", None),
            getattr(db_model_config, "connection_id", None),
        )

        # On pipeline use, load ALL referenced models (vad/denoise/
        # embedding) into the cache and pin them for the active session.
        pinned_slugs = await self._warm_and_pin_pipeline_models(
            model_cache, pipeline_config, tenant_id=tenant_id, session_id=session_id
        )
        # Always pin the ASR slug that actually loaded (covers inline defs).
        asr_pin = asr_model.model_slug
        if asr_pin and asr_pin not in pinned_slugs:
            await model_cache.pin(asr_pin)
            pinned_slugs.append(asr_pin)
        if pinned_slugs:
            self._session_pinned_models[session_id] = pinned_slugs

        # Use pipeline inference config directly
        inference_config = pipeline_config.inference

        # Resolve the end-user language mode against the engine that
        # actually loaded. "Selection constrains providers": if this engine
        # cannot serve the mode, raise so create_session falls through to a
        # compatible fallback (or surfaces a 422 when none qualifies).
        #
        # TASK-1004 — `resolve_language` is the SAME call the batch worker makes, and
        # it also returns the `LanguageResolution` receipt for this engine. The
        # receipt is only STASHED here: this method also builds engines that never
        # take over (a switch build that raises later), so the caller commits it
        # once the engine is actually serving.
        mode_id = self._session_language_modes.get(session_id)
        code_switch_prompt: str | None = None
        provider = _spec_asr_provider_of(self, session_id, asr_ref.slug)
        receipt: LanguageResolution | None
        if mode_id:
            resolved, receipt = resolve_language(
                mode_id,
                asr_model.format,
                source=_language_state_of(self, _LANGUAGE_SOURCES).get(session_id, "request"),
                provider=provider,
            )
            inference_config.language = resolved.language
            inference_config.code_switching = resolved.code_switching
            inference_config.streaming_english_gloss = resolved.streaming_english_gloss
            # whisper.cpp code-switch: a bilingual priming prompt (the engine has
            # no translate gloss); applied to the session's initial_prompt below.
            code_switch_prompt = resolved.initial_prompt
        else:
            receipt = _default_language_receipt(inference_config, asr_model.format, provider)
        pending = _language_state_of(self, _PENDING_LANGUAGE_RECEIPTS)
        if receipt is None:
            pending.pop(session_id, None)
        else:
            pending[session_id] = receipt

        # TASK-861 — the agent's LITERAL prompt is the only prompt source; the
        # template-id lookup (a database read) went with the pipeline path (TASK-1006).
        prompt_text = getattr(inference_config, "initial_prompt_text", None)
        initial_prompt: str | None = (
            prompt_text if isinstance(prompt_text, str) and prompt_text else None
        )
        # Prepend the code-switch priming prompt ahead of any
        # template-configured initial prompt; the inference worker further
        # composes this with per-utterance carry-forward text each utterance.
        if code_switch_prompt:
            from stt.core.initial_prompt import compose_prompt

            initial_prompt = compose_prompt(code_switch_prompt, initial_prompt)

        # Whether this pipeline consumes per-word timestamps — only then does the
        # whisper.cpp adapter incur the lossy ``max_len=1`` word-splitting decode;
        # otherwise it runs a clean sentence-level decode (see
        # ``WhisperCppAsrAdapter``). Stashed for ``_make_whisper_cpp_callable`` to
        # read (threading it through the shared engine interface would touch every
        # engine adapter).
        timestamps_cfg = getattr(
            getattr(pipeline_config, "postprocessing", None), "timestamps", None
        )
        self._pending_want_word_timestamps = bool(getattr(timestamps_cfg, "word_timestamps", False))

        # Create the callable ASR pipeline. Built even for a duplex engine: it
        # is what a later engine switch installs on the worker, and it is the
        # declared fallback when the vendor adapter is unavailable.
        asr_pipeline = self._make_asr_callable(
            asr_model,
            inference_config,
            initial_prompt=initial_prompt,
            # TASK-1021 — the SESSION's tenant, for an engine that names it on the
            # wire (`vllm`: `X-Tenant-Id` is mandatory). Explicit, never manager state.
            tenant_id=tenant_id,
        )

        if probe_duplex:
            self._probe_duplex_session(session_id, asr_model, inference_config, pipeline_config)

        logger.info(
            "ASR pipeline loaded for streaming session",
            session_id=session_id,
            model_slug=asr_model.model_slug,
            model_format=asr_model.format.value,
            language=inference_config.language,
        )
        return asr_pipeline, initial_prompt

    async def _load_gloss_pipeline(
        self,
        pipeline_config: Any,
        session_id: str,
    ) -> StreamingAsrCallable | None:
        """Build the opt-in English-gloss callable.

        Reuses the cached ASR model (single-flight ``get_or_load``, so this
        never loads twice). Returns ``None`` unless
        ``inference.streaming_english_gloss`` is enabled and the engine
        supports ``task=translate``. Failures disable the gloss with a
        warning — they never block session creation.
        """
        if pipeline_config is None:
            return None
        inference_config = getattr(pipeline_config, "inference", None)
        # Strict identity check: only an explicit boolean True enables the
        # gloss (guards against mock/duck-typed configs in tests).
        if getattr(inference_config, "streaming_english_gloss", False) is not True:
            return None
        try:
            from stt.models import get_model_cache
            from stt.pipeline.dto import ModelTaskType

            model_cache = get_model_cache()
            asr_model = await model_cache.get_or_load_from_ref(
                model_ref=pipeline_config.models.asr,
                task_type=ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION,
            )
            return self._make_gloss_callable(asr_model, inference_config)
        except Exception as exc:
            logger.warning(
                "Failed to build streaming gloss pipeline — gloss disabled",
                session_id=session_id,
                error=str(exc),
            )
            return None

    def _make_gloss_callable(
        self,
        asr_model: Any,
        inference_config: Any,
    ) -> StreamingAsrCallable | None:
        """``task=translate`` callable on the same cached model.

        Returns ``None`` when the gloss flag is off or the engine cannot
        translate (NeMo, Azure, multimodal LM).
        """
        from stt.pipeline.dto import AiModelFormat

        if getattr(inference_config, "streaming_english_gloss", False) is not True:
            return None

        fmt = getattr(asr_model, "format", None)
        if fmt in (
            AiModelFormat.NEMO,
            AiModelFormat.AZURE_SPEECH,
            # No translate task on the new engines either.
            AiModelFormat.AZURE_FOUNDRY,
            AiModelFormat.PARAKEET_CPP,
        ):
            logger.warning(
                "streaming_english_gloss is not supported for engine %s — gloss disabled",
                fmt,
            )
            return None
        extra = getattr(asr_model, "extra", None)
        if isinstance(extra, dict) and extra.get("multimodal_lm") is True:
            logger.warning(
                "streaming_english_gloss is not supported for multimodal LM "
                "pipelines — gloss disabled",
            )
            return None

        return self._make_asr_callable(asr_model, inference_config, task="translate")

    def _duplex_endpointing(self, pipeline_config: Any) -> DuplexEndpointing:
        """Normalise the agent's endpointing intent for a duplex vendor (TASK-998).

        Under OD-2 no HOPE endpointer runs on this session, but the agent's
        segmentation TUNING is still a statement of what the tenant wants, so it
        is forwarded to the party that now owns the decision. Each adapter maps
        what its vendor exposes and drops the rest — loudly, once per session —
        because emulating a missing knob locally would put back the second
        endpointer this ticket removes.

        Read from ``preprocessing.vad`` regardless of ``vad.enabled``, on the
        same reasoning ``_build_preprocessor_vad_kwargs`` already applies: the
        flag gates the local MODEL, while the four numbers describe the
        clinician's speech and hold whoever segments it.

        ``silence_duration_ms`` takes ``VadConfig.min_silence_duration_ms`` and
        never ``EndpointConfig.min_endpoint_silence_ms``, even under
        ``mode="semantic"``. The contract's field is "trailing silence that ends
        a turn", which is exactly the first; the second is the floor below which
        HOPE's own semantic cut is *not allowed*, a rule about a cutter that is
        not running here.
        """
        preprocessing = getattr(pipeline_config, "preprocessing", None)
        vad_cfg = getattr(preprocessing, "vad", None)
        semantic = self._resolve_endpoint_config(pipeline_config) is not None
        return DuplexEndpointing(
            # The agent asked for content-driven turn detection; the vendors
            # that offer one (OpenAI `semantic_vad`) should use it, and the
            # others fall back to their own server VAD by dropping the knob.
            mode="semantic" if semantic else "server_vad",
            threshold=getattr(vad_cfg, "threshold", None),
            silence_duration_ms=getattr(vad_cfg, "min_silence_duration_ms", None),
            min_speech_duration_ms=getattr(vad_cfg, "min_speech_duration_ms", None),
            # HOPE's pre-speech ring is the same idea as OpenAI's prefix padding:
            # audio retained BEFORE the detected onset. `VadConfig.padding_ms` is
            # the batch path's segment padding and is deliberately not used.
            prefix_padding_ms=getattr(vad_cfg, "pre_speech_context_ms", None),
        )

    def _probe_duplex_session(
        self,
        session_id: str,
        asr_model: Any,
        inference_config: Any,
        pipeline_config: Any,
    ) -> None:
        """Ask the loaded engine for a duplex session; register it if it gives one.

        TASK-998. Construction only — ``open()`` happens in
        ``_assemble_session_runtime``, so a rejected credential fails the
        assembly and reaches ``create_session``'s existing fallback path instead
        of stranding an unopened socket on the manager.

        The endpointing request rides on ``inference_config`` because that is the
        object the engine adapter already receives; it is a plain dataclass, so
        the attribute is a normal assignment and the adapters read it with
        ``getattr(..., "duplex_endpointing", None)``.
        """
        from stt.processors.asr_engines import resolve_asr_engine

        try:
            engine = resolve_asr_engine(asr_model.format)
        except LookupError:
            # An unmapped format cannot be duplex; `_make_asr_callable` above
            # already raised for it if it mattered.
            return

        inference_config.duplex_endpointing = self._duplex_endpointing(pipeline_config)
        session = engine.make_streaming_session(
            self,
            asr_model,
            inference_config,
            task="transcribe",
        )
        if session is None:
            return

        # A duplex session must name its provider: the contract makes it the
        # metering and error-label key, so a session without one cannot be
        # billed or attributed. Checking it here also keeps a duck-typed double
        # from being adopted as a live vendor socket — a `MagicMock` answers
        # every attribute and satisfies the runtime-checkable Protocol, so
        # `isinstance` alone would promote one.
        provider = getattr(session, "provider", None)
        if not isinstance(provider, str) or not provider:
            logger.error(
                "stt.stream.duplex_session_rejected",
                session_id=session_id,
                reason="engine returned a session with no provider label",
                model_format=getattr(asr_model.format, "value", asr_model.format),
            )
            return

        _duplex_sessions_of(self)[session_id] = session
        logger.info(
            "stt.stream.duplex_engine_selected",
            session_id=session_id,
            provider=provider,
            model_format=getattr(asr_model.format, "value", asr_model.format),
            endpointing=inference_config.duplex_endpointing.mode,
        )

    def _make_asr_callable(
        self,
        asr_model: Any,
        inference_config: Any,
        initial_prompt: str | None = None,
        task: str = "transcribe",
        tenant_id: str | None = None,
    ) -> StreamingAsrCallable:
        """Create a standalone callable ASR pipeline for streaming inference.

        Dispatch is registry-driven: the engine adapter is
        resolved from the processor registry by ``AiModelFormat``, so adding
        an engine registers one spec + one adapter instead of editing an
        if/elif chain here AND in batch. ``task="translate"``
        builds the English-gloss variant on the same loaded model
        (Whisper-family engines only — the gloss caller filters out
        NeMo/Azure/multimodal before requesting it).
        """
        from stt.models.base_loader import LoadedModel
        from stt.processors.asr_engines import ASR_FORMAT_TO_NAME, resolve_asr_engine
        from stt.processors.binding import resolve_engine_binding

        loaded_model: LoadedModel = asr_model
        engine = resolve_asr_engine(loaded_model.format)

        # Resolve + log the (device, compute) binding once per
        # session so silent downgrades (e.g. faster-whisper MPS→CPU) are
        # visible; a mismatch warns (observability-first, never blocks).
        engine_name = ASR_FORMAT_TO_NAME.get(loaded_model.format)
        if engine_name is not None and task == "transcribe":
            profile = getattr(self, "_profile", None)
            binding = resolve_engine_binding(
                "asr",
                engine_name,
                mode="streaming",
                compute_pref=[getattr(profile, "asr_compute_type", None)],
                declared_compute_type=_declared_compute_type(loaded_model),
            )
            if binding is not None:
                logger.info(
                    "ASR engine binding resolved",
                    engine=engine_name,
                    device=binding.device,
                    compute=binding.compute,
                )

        callable_: StreamingAsrCallable = engine.make_streaming_callable(
            self,
            loaded_model,
            inference_config,
            initial_prompt=initial_prompt,
            task=task,
            tenant_id=tenant_id,
        )
        return callable_

    def _make_nemo_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
        initial_prompt: str | None = None,
    ) -> StreamingAsrCallable:
        """NeMo (Parakeet) per-utterance streaming callable (moved verbatim
        from the former _make_asr_callable branch)."""
        from stt.models.nemo_adapter import NemoAsrAdapter

        if initial_prompt:
            logger.warning(
                "initial_prompt was supplied for a NeMo (Parakeet) "
                "streaming pipeline; Parakeet does not support text "
                "conditioning. Ignoring.",
            )
        if getattr(inference_config, "code_switching", False):
            logger.warning(
                "code_switching was requested for a NeMo (Parakeet) "
                "streaming pipeline; ignoring (multilingual variants "
                "must be selected at the model level).",
            )

        nemo_adapter = NemoAsrAdapter(loaded_model, inference_config)

        async def run_nemo_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,  # noqa: ARG001 — ignored
        ) -> dict[str, Any]:
            return await asyncio.to_thread(nemo_adapter, samples, sample_rate)

        return run_nemo_inference

    def _make_faster_whisper_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
        task: str = "transcribe",
    ) -> StreamingAsrCallable:
        """faster-whisper/CTranslate2 per-utterance streaming callable (moved
        verbatim from the former _make_asr_callable branch).

        TASK-1009 — with ``stt.fasterWhisper.batch.enabled`` on, a window is
        queued on the model's cross-stream batcher and AWAITED there, so a
        session waiting for its batch holds no worker thread; off (the default),
        every decode runs per call in a worker thread exactly as before. The
        setting is read here, once per session, so a change applies to sessions
        started after it.
        """
        from stt.streaming.faster_whisper_asr import CrossStreamBatching, FasterWhisperAsrAdapter

        # Same guard as `__init__`'s settings read: a unit-test harness may run
        # with an incomplete env, and batching is opt-in, so "unreadable" is "off".
        try:
            batching = CrossStreamBatching.from_settings(get_settings())
        except Exception:  # noqa: BLE001
            batching = None

        fw_adapter = FasterWhisperAsrAdapter(
            loaded_model,
            inference_config,
            batch_size=getattr(self._profile, "asr_max_batch_size", None),
            task=task,
            batching=batching,
        )

        async def run_faster_whisper_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,
        ) -> dict[str, Any]:
            if batching is not None:
                queued = fw_adapter.submit(samples, sample_rate, prompt=prompt)
                if queued is not None:
                    return await asyncio.wrap_future(queued)
            return await asyncio.to_thread(fw_adapter, samples, sample_rate, prompt=prompt)

        return run_faster_whisper_inference

    def _make_parakeet_cpp_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
    ) -> StreamingAsrCallable:
        """parakeet.cpp per-utterance streaming callable.

        Minimal integration: per-utterance decode via the duck-typed binding.
        The model family's native cache-aware stateful streaming does not fit
        the per-utterance callable contract — separate ticket.
        """
        from stt.streaming.parakeet_cpp_asr import ParakeetCppAsrAdapter

        adapter = ParakeetCppAsrAdapter(loaded_model, inference_config)

        async def run_parakeet_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,  # noqa: ARG001 — RNNT has no text conditioning
        ) -> dict[str, Any]:
            return await asyncio.to_thread(adapter, samples, sample_rate)

        return run_parakeet_inference

    def _make_whisper_cpp_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
    ) -> StreamingAsrCallable:
        """whisper.cpp per-utterance streaming callable.

        Per-utterance decode via the pywhispercpp binding — whisper.cpp has no
        native incremental-streaming API either, so this mirrors
        ``_make_parakeet_cpp_callable``'s per-utterance re-run style.
        """
        from stt.streaming.whisper_cpp_asr import WhisperCppAsrAdapter

        adapter = WhisperCppAsrAdapter(
            loaded_model,
            inference_config,
            want_word_timestamps=getattr(self, "_pending_want_word_timestamps", False),
        )

        async def run_whisper_cpp_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,
            max_decode_window_sec: float | None = None,
        ) -> dict[str, Any]:
            # TASK-934 — the decode window is per CALL: the inference worker asks
            # for the model's window on a final and for a single span on a
            # partial (already bounded by `partialWindowSec`). `None` keeps the
            # window this adapter was constructed with.
            return await asyncio.to_thread(
                adapter,
                samples,
                sample_rate,
                prompt=prompt,
                max_decode_window_sec=max_decode_window_sec,
            )

        return run_whisper_cpp_inference

    def _make_azure_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
    ) -> StreamingAsrCallable:
        """Azure Speech per-utterance streaming callable (moved verbatim from
        the former _make_asr_callable branch)."""
        from stt.models.azure_speech_loader import normalize_language_for_azure
        from stt.streaming.azure_asr import azure_recognize_utterance

        speech_config = loaded_model.model  # SpeechConfig instance
        language = normalize_language_for_azure(
            getattr(inference_config, "language", None),
        )
        code_switching = getattr(inference_config, "code_switching", False)

        # Warn about Whisper-specific params that don't apply
        for param in (
            "beam_size",
            "temperature",
            "compression_ratio_threshold",
            "logprob_threshold",
            "no_speech_threshold",
            "condition_on_prev_tokens",
        ):
            if getattr(inference_config, param, None) is not None:
                logger.warning(
                    "Azure Speech streaming: ignoring Whisper-specific param %s",
                    param,
                )

        async def run_azure_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,  # noqa: ARG001 — not used by Azure
        ) -> dict[str, Any]:
            return await asyncio.to_thread(
                azure_recognize_utterance,
                speech_config,
                samples,
                sample_rate,
                language,
                code_switching,
            )

        return run_azure_inference

    def _make_sarvam_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
    ) -> StreamingAsrCallable:
        """Sarvam per-utterance streaming callable (cloud REST).

        Uses per-utterance REST — HOPE already VAD-segments the
        stream, so each utterance is one bounded request. ``loaded_model.model``
        is a ``CloudRestConfig`` from ``SarvamLoader``.
        """
        from stt.streaming.sarvam_asr import sarvam_recognize_utterance

        config = loaded_model.model
        language = getattr(inference_config, "language", None)
        code_switching = getattr(inference_config, "code_switching", False)
        retry = getattr(inference_config, "retry_live", None)

        async def run_sarvam_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,  # noqa: ARG001 — not used by Sarvam REST
        ) -> dict[str, Any]:
            return await with_inference_retry(
                lambda: sarvam_recognize_utterance(
                    config, samples, sample_rate, language, code_switching=code_switching
                ),
                retry,
            )

        return run_sarvam_inference

    def _make_openai_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
    ) -> StreamingAsrCallable:
        """OpenAI per-utterance streaming callable (cloud REST).

        Uses per-utterance REST
        (``POST {base_url}/audio/transcriptions``); realtime WS is a fast-follow.
        ``loaded_model.model`` is a ``CloudRestConfig`` from ``OpenAILoader``.
        """
        from stt.streaming.openai_asr import openai_recognize_utterance

        config = loaded_model.model
        language = getattr(inference_config, "language", None)
        retry = getattr(inference_config, "retry_live", None)

        async def run_openai_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,  # noqa: ARG001 — not used by OpenAI REST
        ) -> dict[str, Any]:
            return await with_inference_retry(
                lambda: openai_recognize_utterance(config, samples, sample_rate, language), retry
            )

        return run_openai_inference

    def _make_vllm_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
        initial_prompt: str | None = None,
        tenant_id: str | None = None,
    ) -> StreamingAsrCallable:
        """Whisper on the in-cluster `vllm` service — per-utterance REST (TASK-1021).

        ``loaded_model.model`` is the ``VllmAsrConfig`` from ``VllmLoader``. Each
        utterance is cut into ≤ 30 s windows (the model's ``maxDecodeWindowSec``
        when the worker sends it) and decoded concurrently.

        The prompt is the agent's ``initial_prompt``, unchanged — empty for the ml-en
        fine-tune. The callable deliberately declares no ``prompt`` parameter, so the
        inference worker never hands it prior-transcript context (TASK-994: the
        fine-tune decodes best with none).

        ``tenant_id`` is the SESSION's, passed explicitly by the caller; nothing is
        read from manager state, so one session's tenant can never reach another's
        callable. Refuses to BUILD without it or a resolved language — both are
        mandatory on the wire — with ``VllmSessionContextError``, so the session falls
        through to its fallback chain instead of failing every utterance.
        """
        from stt.streaming.vllm_asr import (
            VllmSessionContextError,
            spec_temperature,
            vllm_recognize_windows,
        )

        config = loaded_model.model
        language = getattr(inference_config, "language", None)
        if not isinstance(tenant_id, str) or not tenant_id:
            raise VllmSessionContextError(
                "vllm ASR needs the session tenant (X-Tenant-Id is mandatory)"
            )
        if not isinstance(language, str) or not language:
            raise VllmSessionContextError(
                "vllm ASR needs a pinned language: the route requires the Whisper language "
                "token and cannot auto-detect"
            )
        session_tenant: str = tenant_id
        # `real_secret`: an unfilled CHANGE_ME is the ABSENCE of a token (dev bypass on the
        # `vllm` side), never a credential to present (hope_env.placeholders).
        service_token = real_secret(get_settings().internal_access_token)
        default_window = getattr(inference_config, "max_decode_window_sec", None)
        retry = getattr(inference_config, "retry_live", None)
        # TASK-1176 F-1 — the agent's resolved `decoding.temperature` (0 when it has none).
        temperature = spec_temperature(inference_config)

        async def run_vllm_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            max_decode_window_sec: float | None = None,
        ) -> dict[str, Any]:
            window = default_window if max_decode_window_sec is None else max_decode_window_sec
            return await vllm_recognize_windows(
                config,
                samples,
                sample_rate,
                window_s=window,
                language=language,
                prompt=initial_prompt,
                tenant_id=session_tenant,
                request_id=None,
                service_token=service_token,
                retry=retry,
                temperature=temperature,
            )

        # The missing `prompt` parameter is deliberate (see above): tell the inference
        # worker's signature probe not to warn that this session "decodes unconditioned".
        run_vllm_inference.declines_carry_forward_prompt = True  # type: ignore[attr-defined]
        return run_vllm_inference

    def _make_openai_compatible_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
        initial_prompt: str | None = None,
    ) -> StreamingAsrCallable:
        """A tenant's OpenAI-compatible server — per-utterance REST windows (TASK-1150).

        ``loaded_model.model`` is the ``OpenAICompatibleAsrConfig`` from
        ``OpenAICompatibleLoader``. Each utterance is cut into <= 30 s windows (the model's
        ``maxDecodeWindowSec`` when the worker sends it) and decoded concurrently.

        The prompt is the agent's ``initial_prompt``, unchanged. The callable declares no
        ``prompt`` parameter, so the inference worker never hands it prior-transcript context
        (TASK-994). No tenant id is taken: the platform's tenant identity is never sent to a
        tenant's own server (AC-16). A language is optional; absent, the server auto-detects.
        """
        from stt.streaming.openai_compatible_asr import openai_compatible_recognize_windows

        config = loaded_model.model
        language = getattr(inference_config, "language", None)
        default_window = getattr(inference_config, "max_decode_window_sec", None)

        async def run_openai_compatible_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            max_decode_window_sec: float | None = None,
        ) -> dict[str, Any]:
            window = default_window if max_decode_window_sec is None else max_decode_window_sec
            return await openai_compatible_recognize_windows(
                config,
                samples,
                sample_rate,
                window_s=window,
                language=language if isinstance(language, str) and language else None,
                prompt=initial_prompt,
                # A live session stays on the live budget (TASK-1150 OD-6).
                retry=getattr(inference_config, "retry_live", None),
            )

        run_openai_compatible_inference.declines_carry_forward_prompt = True  # type: ignore[attr-defined]
        return run_openai_compatible_inference

    def _make_transformers_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
        initial_prompt: str | None = None,
        task: str = "transcribe",
    ) -> StreamingAsrCallable:
        """Default transformers (Whisper/CTC) streaming callable, including
        the multimodal-LM routing (moved verbatim from the former
        _make_asr_callable default path)."""
        import torch

        model = loaded_model.model
        processor = loaded_model.processor or loaded_model.feature_extractor
        device = loaded_model.device

        if processor is None:
            raise RuntimeError("ASR model has no processor/feature_extractor")

        extra = getattr(loaded_model, "extra", None)
        if isinstance(extra, dict) and extra.get("multimodal_lm") is True:
            return self._make_multimodal_lm_callable(
                loaded_model,
                inference_config,
                initial_prompt=initial_prompt,
            )

        # One-time dtype safety: fp16/bf16 on CPU/MPS causes Whisper hallucinations
        # Cast to float32 once at pipeline creation time.
        model_dtype = getattr(model, "dtype", torch.float32)
        device_str = str(device)
        if device_str in ("cpu", "mps") and model_dtype in (torch.float16, torch.bfloat16):
            logger.warning(
                "Casting ASR model from %s to float32 for safe %s inference",
                model_dtype,
                device_str,
            )
            model = model.float()
            loaded_model.model = model
            model_dtype = torch.float32

        # Pre-build static generate kwargs from pipeline config
        lang = getattr(inference_config, "language", None)
        processor_signature: inspect.Signature | None
        try:
            processor_signature = inspect.signature(processor.__call__)
        except (TypeError, ValueError):
            processor_signature = None
        processor_language_param = (
            processor_signature.parameters.get("language")
            if processor_signature is not None
            else None
        )
        processor_supports_language = processor_language_param is not None
        processor_requires_language = (
            processor_language_param is not None
            and processor_language_param.default is inspect.Signature.empty
        )
        if processor_signature is None:
            processor_supports_attention_mask = True
        else:
            params = processor_signature.parameters
            processor_supports_attention_mask = "return_attention_mask" in params or any(
                p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()
            )

        # Shared decode-kwargs builder (was one of three
        # hand-kept copies; semantics locked by
        # tests/unit/test_batch_inference_kwargs.py).
        static_kwargs = build_whisper_generate_kwargs(
            inference_config,
            task=task,
            return_timestamps=True,
            language=lang,
        )

        if task == "translate":
            # Mirror the batch English-translation pass:
            # force the English output token for the gloss decode.
            static_kwargs["language"] = "en"

        async def run_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,
        ) -> dict[str, Any]:
            def _sync_inference() -> dict[str, Any]:
                return _run_model(samples, sample_rate, prompt=prompt)

            return await asyncio.to_thread(_sync_inference)

        def _run_model(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,
        ) -> dict[str, Any]:
            processor_language: str | None = None
            if processor_supports_language:
                if processor_requires_language and lang is None:
                    raise RuntimeError(
                        "ASR processor requires inference language, but "
                        "inference_config.language is not set."
                    )
                # Pinned language also flows to processors
                # that accept it, regardless of code_switching.
                processor_language = lang

            processor_kwargs: dict[str, Any] = {
                "sampling_rate": sample_rate,
                "return_tensors": "pt",
            }
            if processor_supports_attention_mask:
                processor_kwargs["return_attention_mask"] = True
            if processor_language is not None:
                processor_kwargs["language"] = processor_language

            inputs = processor(samples, **processor_kwargs)

            moved_inputs: dict[str, Any] = {}
            for k, v in inputs.items():
                if not isinstance(v, torch.Tensor):
                    continue
                if v.is_floating_point():
                    moved_inputs[k] = v.to(device=device, dtype=model_dtype)
                else:
                    moved_inputs[k] = v.to(device=device)
            inputs = moved_inputs

            generate_kwargs = dict(static_kwargs)

            if prompt and hasattr(processor, "get_prompt_ids"):
                try:
                    prompt_ids = processor.get_prompt_ids(prompt, return_tensors="pt")
                    generate_kwargs["prompt_ids"] = prompt_ids.to(device)
                except Exception:
                    logger.debug(
                        "Failed to encode prompt_ids for context carry-forward",
                        exc_info=True,
                    )

            with torch.no_grad():
                if hasattr(model, "generate"):
                    outputs = model.generate(
                        **inputs,
                        **generate_kwargs,
                    )
                    text = processor.batch_decode(
                        outputs,
                        skip_special_tokens=True,
                    )[0].strip()

                    word_timestamps: list[dict[str, Any]] = []
                    try:
                        decoded = processor.decode(
                            outputs[0],
                            skip_special_tokens=False,
                            output_offsets=True,
                        )
                        for entry in decoded.get("offsets", []):
                            ts = entry.get("timestamp", (0.0, 0.0))
                            if isinstance(ts, (list, tuple)) and len(ts) == 2:
                                s, e = ts
                            else:
                                s, e = 0.0, 0.0
                            s = s if s is not None else 0.0
                            e = e if e is not None else s
                            w = (entry.get("text", "") or "").strip()
                            if w:
                                word_timestamps.append(
                                    {
                                        "word": w,
                                        "start": s,
                                        "end": e,
                                        "confidence": 1.0,
                                    }
                                )
                    except Exception:
                        pass

                else:
                    # CTC model fallback (Wav2Vec2)
                    logits = model(**inputs).logits
                    predicted_ids = torch.argmax(logits, dim=-1)
                    text = processor.batch_decode(predicted_ids)[0].strip()
                    word_timestamps = []

            return {"text": text, "word_timestamps": word_timestamps}

        return run_inference

    def _make_multimodal_lm_callable(
        self,
        loaded_model: Any,
        inference_config: Any,
        initial_prompt: str | None = None,
    ) -> StreamingAsrCallable:
        """Create streaming callable for multimodal LLM models (Gemma 4)."""
        import torch

        from ..models.multimodal import (
            compute_max_new_tokens,
            prepare_chat_inputs,
        )

        model = loaded_model.model
        processor = loaded_model.processor
        if processor is None:
            raise RuntimeError(
                f"Multimodal LM {loaded_model.model_slug} requires a processor "
                "with apply_chat_template support, but processor is None."
            )
        device = loaded_model.device
        dtype = getattr(model, "dtype", None)
        captured_initial_prompt = initial_prompt

        async def run_inference(
            samples: np.ndarray,
            sample_rate: int,
            *,
            prompt: str | None = None,
        ) -> dict[str, Any]:
            def _sync() -> dict[str, Any]:
                content: list[dict[str, Any]] = []
                if captured_initial_prompt:
                    content.append({"type": "text", "text": captured_initial_prompt})
                content.append({"type": "audio", "audio": samples, "sample_rate": sample_rate})

                messages = [
                    {
                        "role": "user",
                        "content": content,
                    }
                ]

                inputs = prepare_chat_inputs(processor, messages, device, dtype=dtype)
                input_len = inputs["input_ids"].shape[-1]

                duration_s = len(samples) / sample_rate
                max_new = compute_max_new_tokens(duration_s)

                with torch.no_grad():
                    output = model.generate(**inputs, max_new_tokens=max_new)

                text = processor.decode(output[0][input_len:], skip_special_tokens=True)

                return {"text": text, "word_timestamps": []}

            return await asyncio.to_thread(_sync)

        return run_inference

    # ------------------------------------------------------------------
    # Frame and control handlers (wired to consumers)
    # ------------------------------------------------------------------

    def _register_inference_runtime(
        self,
        session: StreamSession,
        inference_worker: StreamingInferenceWorker,
        *,
        publisher: ResultPublisher | None = None,
    ) -> None:
        """Create and register queue/task for per-session ASR inference.

        TASK-998 — a DUPLEX session gets neither. Nothing produces utterances for
        it (the preprocessor runs in passthrough), so an inference loop would be
        a task parked forever on an empty queue, and a queue that exists is a
        queue the teardown path waits on. It gets the vendor event consumer
        instead. ``publisher`` is passed explicitly because at session create this
        runs BEFORE ``self._publishers`` is populated.
        """
        if session.session_id in _duplex_sessions_of(self):
            self._start_duplex_consumer(
                session,
                publisher or self._publishers.get(session.session_id),
                inference_worker,
            )
            return

        inference_queue: asyncio.Queue[AudioUtterance | None] = asyncio.Queue(
            maxsize=self._inference_queue_maxsize
        )
        self._inference_queues[session.session_id] = inference_queue
        gate = asyncio.Event()
        gate.set()  # no final in-flight initially
        self._final_published_gates[session.session_id] = gate
        inference_task = self._start_inference_loop(session, inference_worker, inference_queue)
        self._inference_tasks[session.session_id] = inference_task

    def _start_inference_loop(
        self,
        session: StreamSession,
        inference_worker: StreamingInferenceWorker,
        queue: asyncio.Queue[AudioUtterance | None],
    ) -> asyncio.Task[None]:
        """Spawn a background task that drains *queue* and runs ASR inference.

        The loop terminates when it receives ``None`` (a sentinel) from the
        queue.  Results are recorded on the session as they complete.
        """

        async def _loop() -> None:
            while True:
                utt = await queue.get()
                if utt is None:
                    queue.task_done()
                    break
                try:
                    result = await inference_worker.process_utterance(session.session_id, utt)
                    if result.is_final:
                        session.add_result(result)
                        session.utterance_count = utt.utterance_index + 1
                        self._check_final_handover(session.session_id, result.text)
                    # TASK-985 M-24 — an empty decode of a buffer that carried
                    # SPEECH is failure evidence, not a clean utterance. Left
                    # counting as a success it also RESET the consecutive-failure
                    # run, so the very silence the failure produces disarmed the
                    # threshold switch: an alternating empty/non-empty pattern
                    # could never reach it even once the empty decodes started
                    # raising. Raises at the streak, inside this `try`, so the
                    # classifier below sees it like any other engine failure.
                    empty_with_speech = self._note_decode_outcome(session.session_id, utt, result)
                    # A clean utterance resets the consecutive-failure
                    # run that arms the threshold auto-switch.
                    controller = self._switch_controllers.get(session.session_id)
                    if controller is not None and not empty_with_speech:
                        controller.record_success()
                except Exception as exc:
                    # Classify the failure through the engine-switch
                    # controller; it may swap the ASR engine to the fallback.
                    switched = False
                    controller = self._switch_controllers.get(session.session_id)
                    if controller is not None:
                        try:
                            switched = await controller.record_failure(
                                exc, utterance_index=utt.utterance_index
                            )
                        except Exception as switch_exc:
                            logger.error(
                                "Engine switch attempt failed; staying on primary",
                                session_id=session.session_id,
                                error=str(switch_exc),
                            )
                    failure: BaseException | None = exc
                    if switched:
                        # Buffer handoff: re-run the un-finalized utterance on the
                        # freshly-swapped engine.
                        try:
                            result = await inference_worker.process_utterance(
                                session.session_id, utt
                            )
                            failure = None
                            if result.is_final:
                                session.add_result(result)
                                session.utterance_count = utt.utterance_index + 1
                                self._check_final_handover(session.session_id, result.text)
                        except Exception as retry_exc:
                            failure = retry_exc
                            logger.warning(
                                "Utterance re-run on fallback engine failed",
                                session_id=session.session_id,
                                utterance_index=utt.utterance_index,
                                error=str(retry_exc),
                            )
                    else:
                        logger.error(
                            "Background inference failed",
                            session_id=session.session_id,
                            utterance_index=utt.utterance_index,
                            error=str(exc),
                        )
                    if failure is not None:
                        # TASK-1184 W8 F1 (E-19 F-19.1) — a FINAL is never dropped silently:
                        # re-decoded while its failure is transient, else reported by index.
                        redecoded = await _deliver_failed_final(
                            self, session.session_id, inference_worker, utt, failure
                        )
                        if redecoded is not None and redecoded.is_final:
                            session.add_result(redecoded)
                            session.utterance_count = utt.utterance_index + 1
                            self._check_final_handover(session.session_id, redecoded.text)
                            if controller is not None:
                                controller.record_success()
                finally:
                    # Unblock partials for the next utterance
                    gate = self._final_published_gates.get(session.session_id)
                    if gate is not None:
                        gate.set()
                    queue.task_done()

        return asyncio.create_task(_loop(), name=f"inference-{session.session_id}")

    # ------------------------------------------------------------------
    # Duplex (native-streaming) engines — TASK-998
    # ------------------------------------------------------------------

    async def _push_duplex_audio(
        self,
        session_id: str,
        duplex: DuplexAsrSession,
        preprocessor: StreamingPreprocessor,
        *,
        route_failures: bool = True,
    ) -> None:
        """Hand the preprocessor's conditioned frames to the vendor.

        Also advances the session's AUDIO clock, which is the fallback span for
        an event the vendor timestamps as ``None``. An audio clock and not a wall
        clock on purpose: a server-side relay (a telephony bridge, a recording
        replay) may push faster than realtime, and wall-clock spans would then
        describe the transfer rather than the consultation.

        A push failure is routed through the same classifier as a decode failure
        — a socket that will not accept audio is an engine outage, and the
        session's fallback exists for exactly that. ``route_failures=False`` for
        the TAIL push during teardown or a switch: the session is ending either
        way, and firing a failover from inside ``remove_session`` would swap the
        engine of a session that no longer exists.
        """
        frames = preprocessor.drain_conditioned_frames()
        if frames is None or len(frames) == 0:
            return
        sample_rate = preprocessor.target_sample_rate
        try:
            await duplex.push_audio(frames, sample_rate)
        except SWITCHABLE_ASR_ERRORS as exc:
            if route_failures:
                await self._handle_duplex_failure(session_id, exc)
            else:
                logger.warning(
                    "stt.stream.duplex_tail_push_failed",
                    session_id=session_id,
                    error=str(exc),
                    error_type=type(exc).__name__,
                )
            return
        except Exception as exc:  # noqa: BLE001 — audio ingestion must not die here
            logger.error(
                "stt.stream.duplex_push_failed",
                session_id=session_id,
                error=str(exc),
                error_type=type(exc).__name__,
            )
            return
        if sample_rate > 0:
            self._duplex_audio_seconds[session_id] = self._duplex_audio_seconds.get(
                session_id, 0.0
            ) + (len(frames) / sample_rate)

    def _start_duplex_consumer(
        self,
        session: StreamSession,
        publisher: ResultPublisher | None,
        inference_worker: StreamingInferenceWorker | None,
    ) -> None:
        """Spawn the task that drains one duplex engine's ``events()``.

        The duplex counterpart of ``_start_inference_loop``: it is where results
        become ``SegmentResult``s and reach the publisher, so everything
        downstream of Redis — the gateway relay, the SDK, the durable transcript
        — is unchanged and cannot tell which engine shape produced them.
        """
        session_id = session.session_id
        duplex = _duplex_sessions_of(self).get(session_id)
        if duplex is None:
            return
        self._duplex_tasks[session_id] = asyncio.create_task(
            self._duplex_event_loop(session, duplex, publisher, inference_worker),
            name=f"duplex-{session_id}",
        )

    async def _duplex_event_loop(
        self,
        session: StreamSession,
        duplex: DuplexAsrSession,
        publisher: ResultPublisher | None,
        inference_worker: StreamingInferenceWorker | None,
    ) -> None:
        """Consume vendor events until the stream ends.

        Two ways a fatal failure reaches this loop, and BOTH are handled because
        a provider may use either (verified against the Sarvam adapter): a
        ``DuplexError(is_fatal=True)`` on the stream, and a raised
        ``CloudASR*``. Sarvam does both in sequence — it yields its terminal
        ``DuplexSessionClosed`` and THEN raises the stored exception — which is
        why the terminal event does not end this loop. Returning on it would
        close the generator and swallow the raise, turning an outage into a
        clean-looking end of session with no failover.

        The loop therefore ends only on exhaustion (``StopAsyncIteration``) or on
        an exception, and ``_routed`` makes the double signal idempotent: one
        real failure must count ONCE against the switch threshold, or a
        threshold of two trips on a single outage.
        """
        session_id = session.session_id
        routed = False
        try:
            async for event in duplex.events():
                if isinstance(event, DuplexTranscript):
                    await self._publish_duplex_transcript(
                        session, event, publisher, inference_worker
                    )
                elif isinstance(event, DuplexSpeechActivity):
                    # Advisory only (contract): the vendor already segmented, so
                    # this drives nothing. Kept at DEBUG as the one signal that
                    # says whether the vendor's VAD is firing at all when a
                    # session produces no transcripts.
                    logger.debug(
                        "stt.stream.duplex_speech_activity",
                        session_id=session_id,
                        started=event.started,
                        at_time=event.at_time,
                    )
                elif isinstance(event, DuplexError):
                    logger.warning(
                        "stt.stream.duplex_error",
                        session_id=session_id,
                        code=event.code,
                        message=event.message,
                        is_fatal=event.is_fatal,
                    )
                    # A NON-fatal error is the adapter telling us it papered over
                    # something — a transparent reconnect, and with it a gap in
                    # the audio the vendor heard. It is telemetry and a gap
                    # marker, NEVER failure evidence: counting ordinary network
                    # blips toward the threshold would flip a healthy session
                    # onto its fallback engine.
                    if event.is_fatal and not routed:
                        routed = True
                        # The taxonomy is the contract's, not ours: a fatal
                        # duplex error is classified exactly like the REST path's
                        # transcription failure so `EngineSwitchController` sees
                        # the class it already knows.
                        await self._handle_duplex_failure(
                            session_id,
                            CloudASRTranscriptionError(
                                f"{getattr(duplex, 'provider', 'duplex')} fatal stream error "
                                f"({event.code}): {event.message}"
                            ),
                        )
                elif isinstance(event, DuplexSessionClosed):
                    # Terminal, but NOT this loop's exit: see the docstring.
                    logger.info(
                        "stt.stream.duplex_session_closed",
                        session_id=session_id,
                        reason=event.reason,
                        audio_duration_s=event.audio_duration_s,
                    )
        except asyncio.CancelledError:
            raise
        except SWITCHABLE_ASR_ERRORS as exc:
            if not routed:
                await self._handle_duplex_failure(session_id, exc)
            else:
                logger.debug(
                    "stt.stream.duplex_raise_after_fatal_event",
                    session_id=session_id,
                    error=str(exc),
                )
        except Exception as exc:  # noqa: BLE001 — a dead consumer must be visible
            logger.error(
                "stt.stream.duplex_consumer_failed",
                session_id=session_id,
                error=str(exc),
                error_type=type(exc).__name__,
            )

    async def _publish_duplex_transcript(
        self,
        session: StreamSession,
        event: DuplexTranscript,
        publisher: ResultPublisher | None,
        inference_worker: StreamingInferenceWorker | None,
    ) -> None:
        """Publish one vendor transcript through the ordinary result path.

        ``is_final`` is the VENDOR's finality, straight onto
        ``SegmentResult.is_final``. ``utterance_index`` advances on each final,
        so a partial carries the ordinal of the utterance still in flight —
        the same numbering the preprocessor produces on the local path.

        Timings: the vendor's own where it gave them, otherwise the span from
        the end of the last final to the audio clock now. Never 0.0 — the
        contract is explicit that invented zeros collide with real timings at
        the start of a session.
        """
        session_id = session.session_id
        index = self._duplex_utterance_indices.get(session_id, 0)
        span_start = self._duplex_span_starts.get(session_id, 0.0)
        clock = self._duplex_audio_seconds.get(session_id, 0.0)
        apply_lexicon = getattr(inference_worker, "_apply_lexicon", None)
        if callable(apply_lexicon):
            event = replace(
                event,
                text=apply_lexicon(
                    event.text,
                    session_id,
                    SimpleNamespace(is_final=event.is_final, utterance_index=index),
                ),
            )
        flag_terms = getattr(inference_worker, "_flag_critical_terms", None)

        # W8 A2 (F5) — a vendor times from its own socket; a resumed session's socket opened at
        # the resume point, not at 0.
        base = _duplex_time_bases_of(self).get(session_id, 0.0)
        result = SegmentResult(
            text=event.text,
            language=event.language,
            start_time=base + event.start_time if event.start_time is not None else span_start,
            end_time=base + event.end_time if event.end_time is not None else clock,
            is_final=event.is_final,
            word_timestamps=list(event.word_timestamps),
            utterance_index=index,
            # Provenance comes from the worker even though the worker decoded
            # nothing: it is the object that owns the "which pipeline is live"
            # stamp, and an engine switch rewrites it there.
            pipeline_id=getattr(inference_worker, "_active_pipeline_id", None),
            critical_term_flags=(
                flag_terms(event.text) if event.is_final and flag_terms is not None else []
            ),
        )

        # TASK-959 metering — a duplex vendor reports bytes per session, so a
        # per-event count is optional. Fold in whatever arrives so the usage
        # segments still bill the network leg; a `None` count folds to nothing
        # rather than to a false zero.
        #
        # Wrapped, and deliberately: this is the ONE thing between a vendor
        # transcript and the publisher that is not about the transcript. A
        # missing counter must cost a ledger entry, never a clinical utterance.
        if inference_worker is not None and (
            event.request_bytes is not None or event.response_bytes is not None
        ):
            try:
                inference_worker._accumulate_network_bytes(
                    {
                        "byte_source": BYTE_SOURCE_WIRE,
                        "request_bytes": event.request_bytes or 0,
                        "response_bytes": event.response_bytes or 0,
                    }
                )
            except Exception as exc:  # noqa: BLE001 — metering never drops a transcript
                logger.warning(
                    "stt.stream.duplex_metering_failed",
                    session_id=session_id,
                    error=str(exc),
                )

        if publisher is not None:
            # `publish` drops empty text on its own, which is what keeps a
            # vendor's keepalive/empty interim off the result stream.
            await publisher.publish(result)

        if not event.is_final:
            return

        session.add_result(result)
        session.utterance_count = index + 1
        self._check_final_handover(session_id, result.text)
        self._duplex_utterance_indices[session_id] = index + 1
        # The next utterance starts where this one ended, so a vendor that
        # timestamps nothing still produces non-overlapping spans.
        self._duplex_span_starts[session_id] = result.end_time

    async def _handle_duplex_failure(self, session_id: str, exc: BaseException) -> None:
        """Route a fatal duplex failure into the engine-switch controller.

        Same call the inference loop makes for a decode failure, so the
        classification, the threshold, the tenant's auto-switch governance and
        the ``provider_switched`` event are all the existing ones.

        What is NOT the same is the aftermath. A switch installs a per-utterance
        CALLABLE on the worker, and this session's front end is in passthrough —
        it emits no utterances at all, so the fallback would decode nothing and
        the session would look alive while transcribing silence. Re-arming the
        local path is therefore part of the switch here, not a follow-up:
        segmentation goes back on and the inference queue + loop are created.

        The re-armed front end has NO Silero (none was loaded for a duplex
        session) and no semantic endpointer, so it segments on the energy
        fallback — the documented degraded path a failed Silero load already
        lands on, and the right trade against losing the rest of the
        consultation.
        """
        controller = self._switch_controllers.get(session_id)
        if controller is None:
            logger.error(
                "stt.stream.duplex_failed_no_controller",
                session_id=session_id,
                error=str(exc),
            )
            return
        if controller.switched:
            # TASK-1171 AC-16 — a session is ON a duplex fallback only through
            # create-time assembly (fallback builders never probe duplex), and a
            # switch AWAY from a duplex engine unregisters it synchronously in
            # `_apply`. So a still-registered duplex here is the fallback itself
            # dying: nothing else is left. Unregister it and say so, once.
            if _duplex_sessions_of(self).pop(session_id, None) is not None:
                await _publish_duplex_fallback_lost(self, session_id, controller, exc)
                return
            # One outage reaches this method from more than one place — a failed
            # `push_audio` and the consumer's own raise are the same event seen
            # twice. Saying "no fallback" again would read as a second outage.
            logger.debug(
                "stt.stream.duplex_failure_after_switch",
                session_id=session_id,
                error=str(exc),
            )
            return
        reported_before = controller.platform_defaults_off_reported
        try:
            switched = await controller.record_failure(
                exc, utterance_index=self._duplex_utterance_indices.get(session_id)
            )
        except Exception as switch_exc:  # noqa: BLE001 — a failed switch is not a crash
            logger.error(
                "stt.stream.duplex_switch_attempt_failed",
                session_id=session_id,
                error=str(switch_exc),
            )
            return
        if not switched:
            # Nothing to switch to, and the vendor stream is over. UNREGISTER so
            # the frame handler stops pushing at a dead socket — otherwise every
            # remaining frame of the consultation raises and logs, which buries
            # the one line that matters under thousands that do not. The audio
            # itself keeps recording; only captions stop, and the client is told
            # so rather than left watching a transcript that silently froze.
            _duplex_sessions_of(self).pop(session_id, None)
            logger.error(
                "stt.stream.duplex_failed_no_fallback",
                session_id=session_id,
                error=str(exc),
                error_type=type(exc).__name__,
            )
            # TASK-1169 AC-19 — a flagged session's entry gains the code. If the
            # controller already reported for this failure, that entry IS the one.
            if controller.platform_defaults_off_reported and not reported_before:
                return
            code = PLATFORM_DEFAULTS_OFF_CODE if controller.claim_platform_defaults_off() else None
            if code is not None:
                await _persist_platform_defaults_off_reported(self, session_id)
            publisher = self._publishers.get(session_id)
            if publisher is not None:
                try:
                    await publisher.publish_error(
                        "Speech recognition provider stream failed and no fallback engine "
                        "is configured for this session",
                        **({"code": code} if code is not None else {}),
                    )
                except Exception as pub_exc:  # noqa: BLE001 — never mask the outage
                    logger.warning(
                        "stt.stream.duplex_error_publish_failed",
                        session_id=session_id,
                        error=str(pub_exc),
                    )
        # A successful switch re-arms the local front end, but this method does
        # NOT do it: `_apply` — the swap body the controller calls — owns that,
        # so every switch path (auto here, manual control frame, manual HTTP,
        # switch-back-to-primary) gets it from one place.

    async def _rearm_local_front_end(
        self, session_id: str, duplex: DuplexAsrSession | None = None
    ) -> None:
        """Put a session back on the segmenting path after leaving a duplex engine.

        TASK-998. Three moves, and all three are needed or the session is half
        switched: close the vendor stream, take the preprocessor out of
        passthrough, and create the inference queue + loop the callable path
        consumes (a duplex session never had one — see
        ``_register_inference_runtime``).

        NOT reached when the fallback is ITSELF a duplex engine: the switch
        builders do not probe for one (see ``_load_asr_pipeline``), so such a
        fallback runs on its own per-utterance REST callable. That is the
        pre-TASK-998 behaviour for a cloud engine — correct, if not the new
        design — and hot-swapping one live vendor socket for another is a
        separate change.

        ``duplex`` is passed by ``_apply``, which unregisters it SYNCHRONOUSLY
        inside the swap so the frame handler stops feeding a socket that is on
        its way out before this coroutine is scheduled.
        """
        if duplex is not None:
            await self._finish_duplex_session(session_id, duplex, reason="engine_switch")
        else:
            await self._close_duplex_session(session_id, reason="engine_switch")

        preprocessor = self._preprocessors.get(session_id)
        if preprocessor is not None and getattr(preprocessor, "passthrough", False):
            preprocessor.set_passthrough(False)

        session = self._sessions.get(session_id)
        worker = self._inference_workers.get(session_id)
        if session is None or worker is None:
            logger.warning(
                "stt.stream.duplex_rearm_incomplete",
                session_id=session_id,
                reason="session or worker already gone",
            )
            return
        if session_id in self._inference_queues:
            return
        self._register_inference_runtime(
            session, worker, publisher=self._publishers.get(session_id)
        )
        logger.info("stt.stream.duplex_rearmed_local_front_end", session_id=session_id)

    async def _close_duplex_session(self, session_id: str, *, reason: str) -> None:
        """Unregister a session's duplex engine and shut it down. Idempotent."""
        duplex = _duplex_sessions_of(self).pop(session_id, None)
        if duplex is None:
            return
        await self._finish_duplex_session(session_id, duplex, reason=reason)

    async def _finish_duplex_session(
        self, session_id: str, duplex: DuplexAsrSession, *, reason: str
    ) -> None:
        """Flush, close and drain one already-unregistered duplex engine.

        Order is load-bearing: the conditioned TAIL goes out first, then the
        end-of-utterance signal (which is what makes a vendor under
        ``mode='manual'`` emit its last final at all), then the close, then a
        BOUNDED wait for the consumer to publish whatever the vendor sends on the
        way out. Skipping the wait loses the closing final of the consultation —
        the M-04 failure in a different costume.

        ``push_audio`` and ``signal_utterance_end`` re-raise a stored fatal
        error, so both sit inside the first ``try``: teardown must always reach
        ``close()``, which by contract never raises.
        """
        try:
            preprocessor = self._preprocessors.get(session_id)
            if preprocessor is not None:
                await self._push_duplex_audio(
                    session_id, duplex, preprocessor, route_failures=False
                )
            await duplex.signal_utterance_end()
        except Exception as exc:  # noqa: BLE001 — teardown must always reach close()
            logger.warning(
                "stt.stream.duplex_flush_failed",
                session_id=session_id,
                reason=reason,
                error=str(exc),
            )
        try:
            await duplex.close()
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "stt.stream.duplex_close_failed",
                session_id=session_id,
                reason=reason,
                error=str(exc),
            )

        task = self._duplex_tasks.pop(session_id, None)
        if task is not None and not task.done():
            try:
                # `wait_for` cancels the task on timeout, which is the intended
                # give-up: a consumer still blocked on a closed socket is not
                # going to produce anything a longer wait would catch.
                await asyncio.wait_for(task, timeout=_DUPLEX_DRAIN_TIMEOUT_S)
            except TimeoutError:
                logger.error(
                    "stt.stream.duplex_drain_timeout",
                    session_id=session_id,
                    reason=reason,
                    timeout_s=_DUPLEX_DRAIN_TIMEOUT_S,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "stt.stream.duplex_consumer_raised_on_drain",
                    session_id=session_id,
                    reason=reason,
                    error=str(exc),
                )

    def _adopt_pending_front_end_geometry(
        self, session_id: str, preprocessor: StreamingPreprocessor | None
    ) -> None:
        """Apply a switched engine's front-end geometry at an utterance boundary.

        TASK-985 M-34. ``partial_window_s`` and ``max_utterance_sec`` belong to
        the PREPROCESSOR, and changing the tail length while an utterance is
        open corrupts the LocalAgreement window the commit policy compares
        hypotheses against — so the switch stashes them and this adopts them at
        the next ``is_final``, which is exactly when the policy is reset anyway.

        Applied through a public preprocessor API when one exists (the L-SEG
        request on this ticket). Until then the switched geometry is logged
        rather than reached into: the preprocessor's windows are read in several
        derived forms (`_max_utterance_frames`, the partial cadence), and
        setting the backing fields from here would set some of them and leave
        the rest — the same half-applied state this whole change exists to stop.
        """
        binding = self._pending_front_end_geometry.pop(session_id, None)
        if binding is None or preprocessor is None:
            return
        if binding.partial_window_s is None and binding.max_utterance_sec is None:
            return
        apply_geometry = getattr(preprocessor, "apply_geometry", None)
        if callable(apply_geometry):
            try:
                apply_geometry(
                    partial_window_s=binding.partial_window_s,
                    max_utterance_sec=binding.max_utterance_sec,
                )
                logger.info(
                    "stt.stream.switch_geometry_adopted",
                    session_id=session_id,
                    partial_window_s=binding.partial_window_s,
                    max_utterance_sec=binding.max_utterance_sec,
                )
                return
            except Exception as exc:  # noqa: BLE001 — geometry must not break audio
                logger.warning(
                    "stt.stream.switch_geometry_apply_failed",
                    session_id=session_id,
                    error=str(exc),
                )
                return
        logger.warning(
            "stt.stream.switch_geometry_unapplied",
            session_id=session_id,
            partial_window_s=binding.partial_window_s,
            max_utterance_sec=binding.max_utterance_sec,
            reason="preprocessor exposes no apply_geometry()",
        )

    def _decode_carried_speech(self, utterance: AudioUtterance) -> bool:
        """Did the buffer just decoded actually contain speech?

        TASK-985 M-24 — the distinction the empty-decode heuristic rests on. A
        silent utterance decoding to nothing is CORRECT behaviour and must never
        arm a failover.

        Prefers a pre-normalization RMS stamped by the preprocessor
        (``source_rms``) when one is present — see the L-SEG request on this
        ticket. ``AudioUtterance.samples`` is peak-normalized with a gain that
        reaches 20x, so measuring it is measuring the normalizer as much as the
        room. The fallback is still better than no test at all: the peak window
        is floored, so a normalized silent frame does sit low.
        """
        source_rms = getattr(utterance, "source_rms", None)
        if isinstance(source_rms, (int, float)) and not isinstance(source_rms, bool):
            return float(source_rms) >= _EMPTY_DECODE_SPEECH_RMS_FLOOR
        samples = getattr(utterance, "samples", None)
        if samples is None or len(samples) == 0:
            return False
        try:
            rms = float(np.sqrt(np.mean(np.square(np.asarray(samples, dtype=np.float32)))))
        except Exception:  # noqa: BLE001 — a diagnostic must never break a decode
            return False
        return rms >= _EMPTY_DECODE_SPEECH_RMS_FLOOR

    def _note_decode_outcome(self, session_id: str, utterance: AudioUtterance, result: Any) -> bool:
        """Account one decode against the empty-with-speech failure streak.

        Returns whether THIS decode was empty-with-speech, so the caller can
        withhold ``record_success`` for it. Raises ``ModelError`` once the
        streak reaches the threshold, which is what finally makes the declared
        fallback chain reachable: ``EngineSwitchController`` arms on
        ``CloudASRTranscriptionError`` / ``ModelError``, and whisper.cpp — the
        primary engine class for every served session — can raise neither.

        Prefers the adapter's own verdict (``result.empty_with_speech``, an
        L-INFER request on this ticket) because it can exclude the known-benign
        4.50-4.70 s dead-zone span, whose retry with a pulled-back boundary is
        the one empty-with-speech case that is NOT an engine fault.
        """
        declared = getattr(result, "empty_with_speech", None)
        if isinstance(declared, bool):
            empty_with_speech = declared
        else:
            text = getattr(result, "text", None)
            empty_with_speech = not (isinstance(text, str) and text.strip()) and (
                self._decode_carried_speech(utterance)
            )

        if not empty_with_speech:
            self._empty_decode_streaks.pop(session_id, None)
            return False

        streak = self._empty_decode_streaks.get(session_id, 0) + 1
        self._empty_decode_streaks[session_id] = streak
        threshold = int(getattr(self, "_empty_decode_failure_streak", _EMPTY_DECODE_FAILURE_STREAK))
        logger.warning(
            "stt.stream.empty_decode_with_speech",
            session_id=session_id,
            utterance_index=getattr(utterance, "utterance_index", None),
            streak=streak,
            threshold=threshold,
        )
        if streak >= threshold:
            self._empty_decode_streaks.pop(session_id, None)
            raise ModelError(
                f"{streak} consecutive empty decodes of buffers carrying speech; "
                "treating the ASR backend as failed"
            )
        return True

    async def _drain_inference_queue(self, session_id: str) -> None:
        """Wait for all pending utterances in the inference queue to finish.

        On a drain timeout (e.g. GPU backlog) the utterances still
        queued are transcribed inline before returning, rather than dropped, so
        the closing tail utterance always makes it into the final transcript.

        The background inference loop is a concurrent consumer of the same
        queue, so it is settled (cancelled + awaited) FIRST; the inline drain is
        then the sole consumer and cannot race the loop over the same item.
        """
        queue = self._inference_queues.get(session_id)
        if queue is None:
            return
        try:
            await asyncio.wait_for(queue.join(), timeout=self._inference_drain_timeout_s)
        except TimeoutError:
            logger.warning(
                "Inference queue drain timed out; transcribing remaining utterances inline",
                session_id=session_id,
                remaining=queue.qsize(),
                timeout_s=self._inference_drain_timeout_s,
            )
            await self._settle_inference_loop(session_id)
            await self._drain_remaining_inline(session_id, queue)

    async def _settle_inference_loop(self, session_id: str) -> None:
        """Cancel + await the background inference consumer.

        Stops the loop racing the inline drain over the queue. The tail
        utterance is the LAST item enqueued, so at a drain timeout it is still in
        the queue (the loop is busy on an earlier backlog item); cancelling the
        loop therefore preserves the tail for the inline drain and only forfeits
        the single mid-backlog item the loop was blocked on — an acceptable,
        bounded loss under sustained backlog.
        """
        task = self._inference_tasks.pop(session_id, None)
        if task is None or task.done():
            return
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        except Exception as exc:
            logger.warning(
                "Background inference loop raised while settling for inline drain",
                session_id=session_id,
                error=str(exc),
            )

    async def _drain_remaining_inline(
        self,
        session_id: str,
        queue: asyncio.Queue[AudioUtterance | None],
    ) -> None:
        """Transcribe utterances still queued at drain-timeout inline.

        Only the finite snapshot currently in the queue is processed — finalize
        enqueues nothing further and the background loop only removes items — so
        this is bounded by the queue depth and never blocks unboundedly.
        """
        session = self._sessions.get(session_id)
        if session is None:
            return
        while True:
            try:
                utt = queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            try:
                if utt is not None:
                    await self._run_inline_inference(session, utt)
            finally:
                queue.task_done()

    async def _stop_inference_loop(self, session_id: str, force_cancel: bool = False) -> None:
        """Send sentinel and cancel the background inference task."""
        queue = self._inference_queues.pop(session_id, None)
        if queue is not None:
            try:
                queue.put_nowait(None)  # sentinel
            except asyncio.QueueFull:
                if not force_cancel:
                    try:
                        await asyncio.wait_for(queue.put(None), timeout=1.0)
                    except TimeoutError:
                        logger.warning(
                            "Timed out enqueueing inference sentinel",
                            session_id=session_id,
                            timeout_s=1.0,
                        )
                else:
                    logger.warning(
                        "Inference queue full during forced stop; proceeding to cancellation",
                        session_id=session_id,
                        remaining=queue.qsize(),
                    )

        task = self._inference_tasks.pop(session_id, None)
        if task is not None and not task.done():
            try:
                await asyncio.wait_for(task, timeout=self._inference_stop_timeout_s)
            except TimeoutError:
                if force_cancel:
                    task.cancel()
                    try:
                        await task
                    except asyncio.CancelledError:
                        pass
                else:
                    logger.warning(
                        "Inference task stop timed out",
                        session_id=session_id,
                        timeout_s=self._inference_stop_timeout_s,
                    )

    def _cancel_partial(self, session_id: str) -> None:
        """Cancel any in-flight partial task for this session."""
        task = self._partial_tasks.pop(session_id, None)
        if task is not None and not task.done():
            task.cancel()

    def _fire_partial(
        self,
        session_id: str,
        utterance: AudioUtterance,
        worker: StreamingInferenceWorker | None,
        publisher: ResultPublisher | None,
    ) -> None:
        """Fire a partial inference task if none is already in-flight.

        Uses skip-if-busy instead of cancel-and-replace so that at least
        one partial per inference cycle survives to be published.
        """
        if worker is None or publisher is None:
            return

        existing = self._partial_tasks.get(session_id)
        if existing is not None and not existing.done():
            return

        async def _run_partial() -> None:
            try:
                # Wait for any in-flight final to be published before emitting
                # partials for the next utterance. Timeout ensures we don't
                # block forever if the final pipeline is extremely slow.
                gate = self._final_published_gates.get(session_id)
                if gate is not None:
                    try:
                        await asyncio.wait_for(gate.wait(), timeout=2.0)
                    except TimeoutError:
                        pass  # publish anyway after timeout

                result = await worker.process_partial(session_id, utterance)
                if result.text.strip() and publisher is not None:
                    window_text = result.text
                    # LocalAgreement-2: annotate the partial
                    # with the committed (stable) prefix length.
                    policy = self._commit_policies.get(session_id)
                    if policy is not None:
                        # The utterance's own span anchors the hypothesis: past
                        # ``partial_window_s`` the preprocessor feeds a rolling
                        # TAIL, and text whose audio has left that window is
                        # frozen rather than re-decoded (OD-1 (a)). The caption
                        # is therefore the settled prefix plus this window's
                        # text, and ``stable_chars`` indexes all of it.
                        committed, _tentative = policy.update(
                            window_text,
                            window_start_time=result.start_time,
                            window_end_time=result.end_time,
                        )
                        result.text = policy.published_text
                        result.stable_chars = len(committed)
                        slide = policy.last_slide
                        if slide is not None:
                            logger.debug(
                                "stt.streaming.commit.slide",
                                session_id=session_id,
                                frozen_chars=slide[0],
                                in_window_chars=slide[1],
                            )
                    # Feed the running hypothesis to the semantic
                    # endpointer (mirrors the LocalAgreement-2 policy.update feed
                    # above). The preprocessor reads it at the silence→final cut
                    # to make a content-driven early-endpoint decision. Inert
                    # unless endpointing is enabled (endpointer is None). It sees
                    # the WINDOW's own hypothesis, not the accumulated caption:
                    # end-of-utterance is a judgement about what was just said,
                    # and the frozen prefix is by definition older audio.
                    preprocessor = self._preprocessors.get(session_id)
                    endpointer = getattr(preprocessor, "endpointer", None)
                    if endpointer is not None:
                        endpointer.observe_hypothesis(window_text)
                    await publisher.publish(result)
            except asyncio.CancelledError:
                pass  # Expected when cancelled by a final utterance
            except Exception as exc:
                logger.debug(
                    "Partial inference failed (non-fatal)",
                    session_id=session_id,
                    utterance_index=utterance.utterance_index,
                    error=str(exc),
                )

        self._partial_tasks[session_id] = asyncio.create_task(
            _run_partial(), name=f"partial-{session_id}"
        )

    def _make_batch_handler(self, session: StreamSession) -> Any:
        """Create the per-batch callback for the ingestion consumer.

        After each processed ``XREAD`` batch:
        1. Persist the last processed entry ID into the session hash so
           crash recovery resumes from it instead of replaying from 0-0.
        2. Periodically ``XTRIM MINID`` the consumed portion of the audio
           stream (the result stream is never trimmed here).

        All Redis errors are swallowed (logged) — hygiene must never
        disrupt audio processing.
        """
        session_id = session.session_id
        # TASK-1184 W8 — the resume cursor is part of the session hash: fenced like the rest.
        hash_redis = _session_redis(self, session_id)

        async def _on_batch(last_id: str) -> None:
            session.metadata.last_stream_id = last_id
            self._signal_ingest_progress(session_id)
            idle_marks = _advance_idle_watermark(self, session)
            armed = _meta_ttl_armed_at(self)
            if time.monotonic() - armed.get(session_id, float("-inf")) >= _META_TTL_REFRESH_S:
                armed[session_id] = time.monotonic()
                await _arm_meta_ttl(self, session_id)
            try:
                # TASK-985 M-66 — `last_seq` is persisted on the SAME cadence as
                # `last_stream_id`, which is the cadence of the XACK. Without
                # this the seq guard in `record_frame` is cosmetic on the path
                # that matters: after a crash `last_seq` is whatever the
                # PERIODIC persist left behind, which can be well behind the
                # frames actually counted, and the redelivered entries between
                # the two are re-counted regardless of the guard. This is what
                # bounds the residual double-count to a single `_on_batch`
                # window (COUNT 100 — sub-second of audio), and it is the half
                # most likely to be dropped as tidying.
                await hash_redis.hset(
                    session_meta_key(session_id),
                    mapping={
                        "last_stream_id": last_id,
                        "last_seq": str(session.last_seq),
                        # TASK-1184 W8 (#53) — the audio clock and utterance count a worker taking
                        # the session over resumes at, on the same cadence as `last_seq`.
                        "total_duration_seconds": str(round(session.total_duration_seconds, 4)),
                        "utterance_count": str(session.utterance_count),
                        **(idle_marks or {}),
                    },
                )
            except Exception as exc:
                logger.debug(
                    "Failed to persist last_stream_id (non-fatal)",
                    session_id=session_id,
                    error=str(exc),
                )

            if self._audio_trim_interval_s <= 0:
                return
            now = time.monotonic()
            last_trim = self._last_audio_trim_at.get(session_id)
            if last_trim is not None and now - last_trim < self._audio_trim_interval_s:
                return
            self._last_audio_trim_at[session_id] = now
            # W8 A2 (F4) — never past the published watermark: a takeover re-reads from there.
            mark = _watermarks_of(self).get(session_id)
            minid = stream_id_min(last_id, mark.stream_id) if mark is not None else last_id
            if minid == "0-0":
                return
            try:
                await self._redis.xtrim(audio_stream_key(session_id), minid=minid, approximate=True)
            except Exception as exc:
                logger.debug(
                    "Audio stream trim failed (non-fatal)",
                    session_id=session_id,
                    minid=last_id,
                    error=str(exc),
                )

        return _on_batch

    def _make_frame_handler(
        self,
        session: StreamSession,
        preprocessor: StreamingPreprocessor | None = None,
    ) -> Any:
        """Create an async callback for incoming audio frames.

        When a preprocessor is provided, the handler feeds PCM data
        through VAD → utterance extraction and enqueues detected
        utterances for background ASR inference.  Without one, it
        only records the frame for bookkeeping.
        """
        inference_queue = self._inference_queues.get(session.session_id)
        inference_worker = self._inference_workers.get(session.session_id)
        publisher = self._publishers.get(session.session_id)
        # TASK-998 — read per FRAME, not captured here: a mid-session failover
        # off a duplex engine drops the entry, and a handler holding a stale
        # reference would keep feeding a socket that is already closed.

        async def _on_frame(frame: AudioFrame) -> None:
            observe_ingest_lag(time.time() - frame.ts)
            if session.status != SessionStatus.ACTIVE:
                # TASK-985 M-29 — this is a LOSS, not a no-op, and it used to be
                # silent. `stt:control` and `stt:audio` are two Redis streams
                # with no mutual ordering, so a control FINALIZE flips the
                # status to FINALIZING while unread audio entries are still
                # queued behind it — 80-160 ms of the closing utterance at
                # steady state, more under back-pressure. Count it and say so
                # once, so the residual is measurable after the gateway moves
                # `stop` in-band (a zero-length `final=1` frame on `stt:audio`,
                # which is ordered against the audio by construction).
                session.frames_dropped_after_finalize += 1
                if not session._dropped_after_finalize_warned:
                    session._dropped_after_finalize_warned = True
                    logger.warning(
                        "stt.stream.frame_dropped_after_finalize",
                        session_id=session.session_id,
                        seq=frame.seq,
                        status=session.status.value,
                    )
                return

            if session.capture_paused:
                # Capture is paused: the frame is dropped and the audio clock does
                # not move. Only the in-band terminal frame still means something.
                session.drop_paused_frame(frame.seq)
                if frame.final:
                    await self._finalize_on_terminal_frame(session, preprocessor, frame)
                return

            if not session.record_frame(seq=frame.seq, data=frame.data, sample_rate=frame.sr):
                # TASK-1184 OD-14 — a duplicate by seq (an XAUTOCLAIM redelivery, or a client
                # replaying frames above its last `audio_ack`) is audio this session already
                # heard: never feed it to VAD/ASR a second time. A duplicate terminal frame is
                # likewise already handled — the first one finalized the session.
                return
            if frame.data:
                # TASK-1176 W-36 — how far this session's audio clock is behind wall time
                # (sampled ~1/s; the session re-anchors it on pause/resume and seq gaps).
                session.stream_clock.on_audio(session.total_duration_seconds)

            # Feed audio through preprocessor for real-time VAD + utterance extraction
            if preprocessor is not None:
                utterances = await preprocessor.feed(frame.data)

                processed_pcm = preprocessor.drain_processed_samples()
                if processed_pcm:
                    session.append_processed_audio(processed_pcm)
                    if session.processed_sample_rate is None:
                        session.processed_sample_rate = preprocessor.target_sample_rate

                # TASK-998 / OD-2 — a duplex engine takes the conditioned frames
                # directly and endpoints them itself. The routing loop below
                # needs no branch: a passthrough preprocessor returns no
                # utterances by construction, so it is inert here and every
                # local path stays exactly as it was.
                duplex = _duplex_sessions_of(self).get(session.session_id)
                if duplex is not None:
                    await self._push_duplex_audio(session.session_id, duplex, preprocessor)

                # Route utterances: finals to queue, partials to fire-and-forget
                for utt in utterances:
                    if utt.is_final:
                        self._cancel_partial(session.session_id)
                        # Next utterance starts a fresh policy
                        self._reset_commit_policy(session.session_id)
                        # TASK-985 M-34 — an utterance boundary is the only
                        # safe moment to change the front-end's geometry.
                        self._adopt_pending_front_end_geometry(session.session_id, preprocessor)
                        # Block partials for next utterance until this final publishes
                        gate = self._final_published_gates.get(session.session_id)
                        if gate is not None:
                            gate.clear()
                        # TASK-998 — the captured queue is authoritative and is
                        # what every local session uses (it exists before this
                        # handler is built, so the `or` never evaluates its right
                        # side and the hot path is unchanged). The live lookup
                        # engages in exactly one case: a session that OPENED on a
                        # duplex engine had no queue to capture, and the failover
                        # that re-armed the local front end created one after
                        # this closure was already bound. Without it the
                        # re-armed session would drop every utterance silently.
                        queue = inference_queue or self._inference_queues.get(session.session_id)
                        if queue is not None:
                            # F-08: bounded wait, not a blocking put. This runs on the
                            # single ingestion dispatch loop — a full queue must never
                            # block it (that would stop XACK'ing stt:audio and let its
                            # MAXLEN trim unread raw audio). On timeout the utterance is
                            # DROPPED (captions degrade); the durable audio pipeline is
                            # untouched and keeps draining independently.
                            try:
                                await asyncio.wait_for(
                                    queue.put(utt),
                                    timeout=_STEADY_STATE_ENQUEUE_TIMEOUT_S,
                                )
                            except TimeoutError:
                                streaming_inference_queue_dropped()
                                logger.warning(
                                    "Dropping utterance: inference queue full past "
                                    "steady-state enqueue timeout",
                                    session_id=session.session_id,
                                    timeout_s=_STEADY_STATE_ENQUEUE_TIMEOUT_S,
                                    queue_maxsize=self._inference_queue_maxsize,
                                )
                    else:
                        self._fire_partial(
                            session.session_id,
                            utt,
                            inference_worker,
                            publisher,
                        )

            # Periodic Tier-1 persistence
            await session.persist_if_needed()

            # If final frame, trigger finalization
            if frame.final:
                await self._finalize_on_terminal_frame(session, preprocessor, frame)

        return _on_frame

    async def _finalize_on_terminal_frame(
        self,
        session: StreamSession,
        preprocessor: StreamingPreprocessor | None,
        frame: AudioFrame,
    ) -> None:
        """Finalize on the in-band terminal frame (paused or capturing alike)."""
        # TASK-985 M-29 — the terminal frame is the ORDERED stop signal:
        # appended to `stt:audio` itself, it is reached strictly after
        # every earlier entry, so the "unread audio at FINALIZE" window
        # above is removed rather than narrowed. A zero-length body is
        # deliberate — `record_frame` adds `len(data)//2 == 0` samples,
        # so the marker cannot inflate `total_duration_seconds`, which
        # is the BILLED quantity.
        #
        # Note the consequence for ordering, which is why the tail latch
        # had to land first: once the gateway sends this instead of a
        # control FINALIZE, `_on_frame` becomes the FIRST finalizer and
        # the tail flush starts only after the whole audio backlog has
        # drained — i.e. LATER, which WIDENS the window in which the
        # SDK's DELETE overtakes it. Without `_run_tail_flush`'s
        # completion latch this change makes M-04 more likely, not less.
        logger.info(
            "Final frame received",
            session_id=session.session_id,
            seq=frame.seq,
            bytes=len(frame.data),
        )
        # Every frame sent before `stop` has now been read: release an
        # out-of-band finalizer waiting on the backlog.
        self._terminal_frame_seen.add(session.session_id)
        self._signal_ingest_progress(session.session_id)
        try:
            # F-32 / TASK-985 M-04 — one tail flush per session across
            # all triggers, and a bounded WAIT when another claimed it.
            await self._run_tail_flush(session, preprocessor)
            await self._finalize_session(session)
        except Exception as exc:
            logger.error(
                "Final frame finalization failed; forcing session removal",
                session_id=session.session_id,
                seq=frame.seq,
                error=str(exc),
            )
            await self.remove_session(session.session_id)

    def _make_control_handler(
        self,
        session: StreamSession,
        preprocessor: StreamingPreprocessor | None = None,
    ) -> Callable[[SessionControl], Coroutine[Any, Any, None]]:
        """Create an async callback for session control commands.

        On FINALIZE: flush the preprocessor, drain the inference queue,
        then finalize the session. PAUSE / RESUME stop and restart capture
        without ending the session (:meth:`_pause_capture`).
        """

        async def _on_control(control: SessionControl) -> None:
            if control.action == ControlAction.FINALIZE:
                if session.status == SessionStatus.CLOSED:
                    return

                # `stt:control` is not ordered against `stt:audio`: let the
                # consumer read the audio already written before this session
                # stops accepting frames.
                await self._await_audio_backlog(session)
                if session.status == SessionStatus.CLOSED:
                    # The in-band terminal frame finalized it while we waited.
                    return

                if session.status == SessionStatus.ACTIVE:
                    await session.finalize()
                    publisher = self._publishers.get(session.session_id)
                    if publisher:
                        await publisher.publish_status("finalizing")

                try:
                    # F-32 / TASK-985 M-04 — one tail flush per session across
                    # all triggers, and a bounded WAIT when another claimed it.
                    await self._run_tail_flush(session, preprocessor)
                    await self._finalize_session(session)
                except Exception as exc:
                    logger.error(
                        "Control finalize failed; forcing session removal",
                        session_id=session.session_id,
                        error=str(exc),
                    )
                    await self.remove_session(session.session_id)
            elif control.action == ControlAction.CANCEL:
                await self._cancel_session(session)
            elif control.action == ControlAction.SWITCH_TO_FALLBACK:
                # User-initiated mid-session switch. The
                # control frame's ``target`` names the engine to switch to
                # (``'fallback'`` by default; ``'primary'`` switches back). Same
                # seamless swap as the auto-outage path.
                controller = self._switch_controllers.get(session.session_id)
                if controller is None or not controller.has_fallback:
                    logger.info(
                        "Manual switch requested but no fallback configured; ignoring",
                        session_id=session.session_id,
                    )
                    return
                try:
                    await controller.switch_manual(
                        control.target, utterance_index=session.utterance_count
                    )
                except Exception as exc:
                    logger.error(
                        "Manual engine switch failed; staying on current engine",
                        session_id=session.session_id,
                        target=control.target,
                        error=str(exc),
                    )
            elif control.action == ControlAction.PAUSE:
                await self._pause_capture(session, preprocessor)
            elif control.action == ControlAction.RESUME:
                await self._resume_capture(session)
            else:
                logger.warning(
                    "Unknown control action",
                    session_id=session.session_id,
                    action=control.action.value,
                )

        return _on_control

    def _capture_lock(self, session_id: str) -> asyncio.Lock:
        lock = self._capture_locks.get(session_id)
        if lock is None:
            lock = asyncio.Lock()
            self._capture_locks[session_id] = lock
        return lock

    @staticmethod
    def _audio_offset_ms(session: StreamSession) -> int:
        """The session's audio clock in milliseconds (frozen while paused)."""
        return int(round(session.total_duration_seconds * 1000))

    async def _pause_capture(
        self,
        session: StreamSession,
        preprocessor: StreamingPreprocessor | None,
    ) -> None:
        """Stop capture without ending the session.

        Order is the contract: read the audio already written, stop accepting
        frames, close the open utterance and wait for its final, push pending
        finals to the gateway, and only THEN publish ``paused`` — so the last
        final is on the result stream before the status that says capture
        stopped. The once-per-session tail latch is NOT claimed: it belongs to
        the finalize that may still follow, and after this flush the
        preprocessor holds nothing for it to find.
        """
        session_id = session.session_id
        async with self._capture_lock(session_id):
            if session.status != SessionStatus.ACTIVE:
                return
            if not session.capture_paused:
                await self._await_audio_backlog(session)
                if session.status != SessionStatus.ACTIVE:
                    return
                session.capture_paused = True
                session.capture_paused_at = datetime.utcnow()
                self._cancel_partial(session_id)
                await self._flush_final_utterance(session=session, preprocessor=preprocessor)
                await self._drain_inference_queue_for_pause(session_id)
                outbox = self._segment_outboxes.get(session_id)
                if outbox is not None:
                    await outbox.flush()
                logger.info(
                    "stt.stream.capture_paused",
                    session_id=session_id,
                    audio_offset_ms=self._audio_offset_ms(session),
                )
            # Re-published on a repeated PAUSE: the caller may be waiting for it.
            publisher = self._publishers.get(session_id)
            if publisher is not None:
                await publisher.publish_status(
                    "paused", audio_offset_ms=self._audio_offset_ms(session)
                )

    async def _resume_capture(self, session: StreamSession) -> None:
        """Accept audio again after a pause; the audio clock resumes where it stopped."""
        session_id = session.session_id
        async with self._capture_lock(session_id):
            if session.status != SessionStatus.ACTIVE:
                return
            if session.capture_paused:
                session.capture_paused = False
                session.capture_paused_at = None
                # The idle reaper measures from here, not from the last frame
                # before the pause.
                session.touch_activity()
                logger.info(
                    "stt.stream.capture_resumed",
                    session_id=session_id,
                    audio_offset_ms=self._audio_offset_ms(session),
                    frames_dropped_while_paused=session.frames_dropped_while_paused,
                )
            publisher = self._publishers.get(session_id)
            if publisher is not None:
                await publisher.publish_status(
                    "capturing", audio_offset_ms=self._audio_offset_ms(session)
                )

    async def _drain_inference_queue_for_pause(self, session_id: str) -> None:
        """Wait (bounded) for queued utterances to decode, leaving the loop running.

        Unlike :meth:`_drain_inference_queue` a timeout does NOT settle the
        inference loop: the session keeps capturing after a resume and needs it.
        A final still decoding past the bound is published after ``paused``.
        """
        queue = self._inference_queues.get(session_id)
        if queue is None:
            return
        try:
            await asyncio.wait_for(queue.join(), timeout=self._inference_drain_timeout_s)
        except TimeoutError:
            logger.warning(
                "stt.stream.pause_drain_timeout",
                session_id=session_id,
                remaining=queue.qsize(),
                timeout_s=self._inference_drain_timeout_s,
            )

    def _attach_segment_outbox(self, session: StreamSession) -> None:
        """Give a consultation-bound session its segment outbox (no-op otherwise)."""
        consultation_id = session.consultation_id
        if not consultation_id or session.session_id in self._segment_outboxes:
            return
        # TASK-1184 W8 (decision b) — this session's live writes carry its lease epoch, bound now:
        # after the lease is lost they still carry the OLD epoch, and the gateway refuses them.
        epoch = _session_epoch(self, session.session_id)

        async def _post(body: dict[str, Any]) -> Any:
            if epoch is None:
                return await self._get_api_client().post_stt_segments(body)
            try:
                return await self._get_api_client().post_stt_segments(body, session_epoch=epoch)
            except Exception as exc:
                # W8 A2 (F4) — published under the lease, so parked for the re-drive, not lost.
                if _gateway_status(exc) == 409:
                    raise EpochRefusedError(str(exc)) from exc
                raise

        outbox = SegmentOutbox(
            redis=self._redis,
            session_id=session.session_id,
            tenant_id=session.tenant_id,
            consultation_id=consultation_id,
            post=_post,
            audio_offset_ms=lambda: self._audio_offset_ms(session),
            on_settled=_settled_marker(self, session.session_id),
        )
        self._segment_outboxes[session.session_id] = outbox
        session.final_listener = outbox.add

    async def _close_segment_outbox(self, session_id: str) -> None:
        """Flush and stop a session's segment outbox. Never raises."""
        outbox = self._segment_outboxes.pop(session_id, None)
        if outbox is None:
            return
        try:
            await outbox.close()
        except Exception as exc:  # noqa: BLE001 — teardown must complete
            logger.error(
                "stt.segments.outbox_close_failed",
                session_id=session_id,
                error_type=type(exc).__name__,
            )

    async def _run_inline_inference(
        self,
        session: StreamSession,
        utterance: AudioUtterance,
    ) -> None:
        """Run ASR inference inline (fallback when queue is unavailable)."""
        worker = self._inference_workers.get(session.session_id)
        if worker is None:
            logger.warning(
                "No inference worker for inline fallback",
                session_id=session.session_id,
            )
            return
        try:
            result = await worker.process_utterance(session.session_id, utterance)
            session.add_result(result)
            session.utterance_count = utterance.utterance_index + 1
            if result.is_final:
                self._check_final_handover(session.session_id, result.text)
            self._note_decode_outcome(session.session_id, utterance, result)
        except SWITCHABLE_ASR_ERRORS as exc:
            # TASK-985 N-3 — this handler's broad `except` swallowed every ASR
            # failure, so the switch controller was DEAF on exactly the path
            # that matters most: the tail. The closing utterance is the one
            # utterance most worth recovering, and it is the one whose failure
            # could never arm the fallback.
            #
            # Deliberately NOT re-raised, which is what the design dossier
            # proposed: this method is reached from `_flush_final_utterance`
            # during teardown, whose caller turns any exception into "forcing
            # session removal" — losing the MinIO uploads, the durable
            # transcript and the teardown summary to rescue one utterance.
            # Routing it through `record_failure` arms the fallback exactly as
            # the steady-state loop does, and the retry below is the same
            # buffer-handoff that loop performs.
            await self._recover_inline_after_switch(session, utterance, exc)
        except Exception as exc:
            logger.warning(
                "Inline inference failed",
                session_id=session.session_id,
                error=str(exc),
            )

    async def _recover_inline_after_switch(
        self,
        session: StreamSession,
        utterance: AudioUtterance,
        exc: BaseException,
    ) -> None:
        """Classify an inline ASR failure and re-run the utterance if we switched.

        TASK-985 N-3 — the tail path's equivalent of the inference loop's
        failure branch. Never raises: teardown must complete either way.
        """
        controller = self._switch_controllers.get(session.session_id)
        switched = False
        if controller is not None:
            try:
                switched = await controller.record_failure(
                    exc, utterance_index=utterance.utterance_index
                )
            except Exception as switch_exc:  # noqa: BLE001 — never fail teardown
                logger.error(
                    "Engine switch attempt failed on the inline/tail path",
                    session_id=session.session_id,
                    error=str(switch_exc),
                )
        logger.warning(
            "stt.stream.inline_inference_failed",
            session_id=session.session_id,
            utterance_index=utterance.utterance_index,
            error=str(exc),
            error_type=type(exc).__name__,
            switched=switched,
        )
        worker = self._inference_workers.get(session.session_id)
        if worker is None:
            return
        failure: BaseException | None = exc
        if switched:
            try:
                result = await worker.process_utterance(session.session_id, utterance)
                failure = None
                session.add_result(result)
                session.utterance_count = utterance.utterance_index + 1
                if result.is_final:
                    self._check_final_handover(session.session_id, result.text)
            except Exception as retry_exc:  # noqa: BLE001 — handled below
                failure = retry_exc
                logger.warning(
                    "Tail utterance re-run on fallback engine failed",
                    session_id=session.session_id,
                    utterance_index=utterance.utterance_index,
                    error=str(retry_exc),
                )
        if failure is None:
            return
        # TASK-1184 W8 F1 — the closing final too: re-decoded while transient, else reported.
        try:
            redecoded = await _deliver_failed_final(
                self, session.session_id, worker, utterance, failure
            )
        except Exception as redecode_exc:  # noqa: BLE001 — never fail teardown
            logger.warning(
                "stt.stream.tail_redecode_failed",
                session_id=session.session_id,
                error=str(redecode_exc),
            )
            return
        if redecoded is not None:
            session.add_result(redecoded)
            session.utterance_count = utterance.utterance_index + 1
            self._check_final_handover(session.session_id, redecoded.text)

    def _signal_ingest_progress(self, session_id: str) -> None:
        """Wake a finalizer waiting in :meth:`_await_audio_backlog` (no-op if none waits)."""
        event = self._ingest_progress.get(session_id)
        if event is not None:
            event.set()

    async def _audio_stream_tail_id(self, session_id: str) -> tuple[int, int] | None:
        """The id of the newest entry on ``stt:audio`` right now, or ``None``."""
        try:
            entries = await self._redis.xrevrange(audio_stream_key(session_id), count=1)
        except Exception as exc:
            logger.warning(
                "stt.stream.audio_tail_lookup_failed",
                session_id=session_id,
                error=str(exc),
            )
            return None
        if not isinstance(entries, (list, tuple)) or not entries:
            return None
        return _parse_stream_id(entries[0][0])

    def _audio_consumed_through(self, session: StreamSession, tail: tuple[int, int]) -> bool:
        if session.status != SessionStatus.ACTIVE:
            return True
        if session.session_id in self._terminal_frame_seen:
            return True
        consumed = _parse_stream_id(session.metadata.last_stream_id)
        return consumed is not None and consumed >= tail

    async def _await_audio_backlog(self, session: StreamSession) -> bool:
        """Hold an out-of-band finalize until the audio already on ``stt:audio`` is read.

        The control ``FINALIZE`` and the HTTP DELETE do not travel on
        ``stt:audio``, so either can arrive while the consumer still has frames
        queued; finalizing then makes ``_on_frame`` drop them — from the
        captions and from the stored recording. The target is the stream's tail
        as it stands NOW, which already holds every frame written before the
        finalize was issued. The wait ends when the consumer has read through it,
        when the in-band terminal frame is seen, or when another trigger
        finalizes the session.

        Bounded by ``_tail_wait_timeout_s``: the consumer's per-frame work
        includes the bounded inference enqueue whose drain that budget is derived
        from. On timeout it logs and lets the caller finalize anyway (the
        residue is still counted in ``frames_dropped_after_finalize``). Returns
        ``False`` on timeout.
        """
        session_id = session.session_id
        if session.status != SessionStatus.ACTIVE:
            return True
        consumer = self._consumers.get(session_id)
        if consumer is None or not consumer.is_running:
            return True
        tail = await self._audio_stream_tail_id(session_id)
        if tail is None:
            return True

        progress = self._ingest_progress.setdefault(session_id, asyncio.Event())
        loop = asyncio.get_running_loop()
        deadline = loop.time() + self._tail_wait_timeout_s
        while not self._audio_consumed_through(session, tail):
            remaining = deadline - loop.time()
            if remaining <= 0 or not consumer.is_running:
                break
            # No await between the check above and this clear, so no wake-up is lost.
            progress.clear()
            try:
                await asyncio.wait_for(progress.wait(), timeout=remaining)
            except TimeoutError:
                break
        else:
            return True

        if not consumer.is_running:
            return True
        logger.error(
            "stt.stream.finalize_audio_backlog_timeout",
            session_id=session_id,
            timeout_s=self._tail_wait_timeout_s,
            tail_id=f"{tail[0]}-{tail[1]}",
            consumed_id=session.metadata.last_stream_id,
        )
        return False

    def _begin_tail_flush(self, session_id: str) -> tuple[bool, asyncio.Event]:
        """Claim the one-and-only tail flush/drain for ``session_id``.

        F-32. ``_flush_final_utterance`` + ``_drain_inference_queue`` run before
        (and therefore outside) the per-session finalize lock at all four
        trigger sites — ``end_session``, the final audio frame, the control
        ``FINALIZE`` command and the idle reaper. Two of them racing both
        flushed the preprocessor tail and both drained the queue, so the closing
        utterance could be transcribed and published twice.

        This is a test-and-set with NO ``await`` between the membership check and
        the insert: the asyncio event loop is single-threaded, so the pair is
        atomic with respect to every other coroutine.

        TASK-985 M-04 — it returns ``(owned, done_event)``, not a bare bool.
        ``owned`` is the unchanged F-32 mutual exclusion: exactly one caller
        flushes and drains, and it MUST ``done_event.set()`` in a ``finally``.
        ``done_event`` is the part F-32 lacked — a HAPPENS-BEFORE edge. Every
        later trigger awaits it (bounded, via :meth:`_await_tail_flush`) before
        finalizing, because ``False`` used to be read as "the tail is done" when
        it only ever meant "someone else started it". Under that reading the
        later trigger published the terminal ``closed`` status, built
        ``transcript.json`` and called ``remove_session`` — which cancels the
        inference loop and with it the tail decode still running inside the
        first trigger. The closing utterance was lost from the captions, the
        transcript and the durable record, while the billed audio seconds were
        unaffected.

        Both entries are dropped in ``remove_session`` alongside the finalize
        lock.
        """
        existing = self._tail_flush_done.get(session_id)
        if existing is not None:
            logger.info(
                "Tail flush already claimed for this session; waiting for it to "
                "complete before finalizing",
                session_id=session_id,
                already_done=existing.is_set(),
            )
            return (False, existing)
        event = asyncio.Event()
        self._tail_flush_done[session_id] = event
        return (True, event)

    async def _await_tail_flush(self, session_id: str, tail_done: asyncio.Event) -> bool:
        """Wait (bounded, non-fatal) for another trigger's tail flush + drain.

        Returns ``True`` when the tail completed, ``False`` on timeout.

        BOUNDED and NON-FATAL by design. A wedged teardown holds a GPU slot,
        a model pin and a capacity slot for the life of the process, which is a
        strictly worse outcome than one lost tail utterance — so a timeout logs
        at ERROR and lets the caller finalize anyway.

        Note for the ``_on_frame`` caller: this runs on the single ingestion
        dispatch loop, so while it waits the consumer stops XACK'ing
        ``stt:audio``. Under the in-band terminal-frame design (M-29) the frame
        that brought us here is the LAST entry on that stream, so there is
        nothing left to starve; the bound caps the pathological case regardless.
        """
        if tail_done.is_set():
            return True
        try:
            await asyncio.wait_for(tail_done.wait(), timeout=self._tail_wait_timeout_s)
            return True
        except TimeoutError:
            # L-OBS request: `stt_stream_tail_wait_timeout_total`. Until that
            # counter exists this ERROR is the only signal, so it carries the
            # bound it exceeded rather than just naming the session.
            logger.error(
                "stt.stream.tail_wait_timeout",
                session_id=session_id,
                timeout_s=self._tail_wait_timeout_s,
            )
            return False

    async def _run_tail_flush(
        self,
        session: StreamSession,
        preprocessor: StreamingPreprocessor | None,
    ) -> None:
        """The tail flush + drain, claimed once and awaited by every other trigger.

        TASK-985 M-04 — the ONE body all four finalize triggers share, so the
        latch protocol cannot be half-implemented at one of them. A fifth
        trigger added later gets the invariant by calling this instead of
        re-deriving it.

        ``finally: set()`` is the deadlock guard, not tidiness:
        ``_flush_final_utterance`` swallows its own exceptions but
        ``_drain_inference_queue`` does not, and the reaper must always be able
        to finish.
        """
        session_id = session.session_id
        capture_lock = self._capture_locks.get(session_id)
        if capture_lock is not None and capture_lock.locked():
            # A pause is mid-flush; let it finish so the open utterance is
            # flushed once, by one of us, not interleaved by both.
            async with capture_lock:
                pass
        owned, tail_done = self._begin_tail_flush(session_id)
        if owned:
            # TASK-1184 W8 (#53) — from here only the open utterance may be finalized.
            publisher = self._publishers.get(session_id)
            if isinstance(publisher, ResultPublisher):
                publisher.begin_tail()
            try:
                await self._flush_final_utterance(session=session, preprocessor=preprocessor)
                await self._drain_inference_queue(session_id)
                # TASK-998 — the duplex equivalent of the two lines above, and
                # it belongs INSIDE the claim for the same reason they do: the
                # tail push + end-of-utterance signal + drain must happen once,
                # and every other trigger must be able to wait for it. A local
                # session has no entry and this is a no-op.
                await self._close_duplex_session(session_id, reason="finalize")
            finally:
                tail_done.set()
        else:
            await self._await_tail_flush(session_id, tail_done)

    async def _flush_final_utterance(
        self,
        session: StreamSession,
        preprocessor: StreamingPreprocessor | None,
    ) -> None:
        """Flush preprocessor and enqueue any remaining audio for inference."""
        if preprocessor is None:
            return

        try:
            final_utt = await preprocessor.flush()

            remaining_pcm = preprocessor.drain_processed_samples()
            if remaining_pcm:
                session.append_processed_audio(remaining_pcm)
                if session.processed_sample_rate is None:
                    session.processed_sample_rate = preprocessor.target_sample_rate

            if final_utt is None:
                return

            # Flushed final closes the current utterance
            self._reset_commit_policy(session.session_id)

            queue = self._inference_queues.get(session.session_id)
            if queue is not None:
                try:
                    await asyncio.wait_for(
                        queue.put(final_utt), timeout=self._inference_stop_timeout_s
                    )
                except TimeoutError:
                    logger.warning(
                        "Timed out enqueueing final utterance; falling back to inline",
                        session_id=session.session_id,
                        timeout_s=self._inference_stop_timeout_s,
                    )
                    await self._run_inline_inference(session, final_utt)
            else:
                logger.warning(
                    "Inference queue gone; falling back to inline",
                    session_id=session.session_id,
                )
                await self._run_inline_inference(session, final_utt)
        except SWITCHABLE_ASR_ERRORS as exc:
            # TASK-985 N-3 — an engine failure should have been classified by
            # `_run_inline_inference` (or by the inference loop, for the queued
            # path). Reaching here means a switchable error escaped one of them,
            # which is a HOLE in the fallback wiring rather than a flush
            # problem: log it as such rather than as a generic warning. Still
            # swallowed — teardown must complete — but no longer indistinguishable
            # from a preprocessor hiccup.
            logger.error(
                "stt.stream.tail_flush_switchable_error_escaped",
                session_id=session.session_id,
                error=str(exc),
                error_type=type(exc).__name__,
            )
        except Exception as exc:
            logger.warning(
                "Failed to flush final utterance during finalization",
                session_id=session.session_id,
                error=str(exc),
            )

    def _get_blob_service(self) -> BlobService:
        """Lazy-init BlobService singleton."""
        if self._blob_service is None:
            self._blob_service = BlobService()
        return self._blob_service

    def _get_api_client(self) -> Any:
        """Lazy accessor for the API Gateway client (overridable in tests)."""
        from stt.core.api_client.gateway import get_api_client

        return get_api_client()

    def _resolve_dual_capture(self, pipeline_config: Any) -> DualCaptureConfig:
        """Resolve effective dual-capture flags from a pipeline config.

        ``capture_raw`` requires ``preprocessing.dual_capture`` to be enabled;
        ``capture_processed`` requires ``postprocessing.dual_capture``. Strict
        ``is True`` checks avoid a MagicMock pipeline config (unit tests)
        accidentally enabling capture. ``enabled`` is the OR of the two.
        """
        if pipeline_config is None:
            return DualCaptureConfig()
        try:
            pre = pipeline_config.preprocessing.dual_capture
            post = pipeline_config.postprocessing.dual_capture
            capture_raw = (
                getattr(pre, "enabled", False) is True
                and getattr(pre, "capture_raw", False) is True
            )
            capture_processed = (
                getattr(post, "enabled", False) is True
                and getattr(post, "capture_processed", False) is True
            )
        except Exception:
            return DualCaptureConfig()
        return DualCaptureConfig(
            enabled=capture_raw or capture_processed,
            capture_raw=capture_raw,
            capture_processed=capture_processed,
        )

    def _apply_dual_capture(self, session: StreamSession, capture: DualCaptureConfig) -> None:
        """Record a session's capture flags and keep buffers only for the captured sides.

        TASK-1184 W9 (#70) — a side that is never uploaded keeps no whole-session buffer.
        Called before the session's consumer starts, so no recorded audio is lost.
        """
        self._dual_capture[session.session_id] = capture
        session.set_audio_retention(raw=capture.capture_raw, processed=capture.capture_processed)

    async def _upload_final_raw_chunk(self, session: StreamSession, blob: BlobService) -> None:
        """Upload the raw PCM not yet in a snapshot chunk (finalize). Non-fatal."""
        raw_offset = self._chunk_offsets.get(session.session_id, 0)
        if raw_offset >= len(session.audio_buffer):
            return
        try:
            remaining = _pcm_tail(session.audio_buffer, raw_offset)
            chunk_idx = self._chunk_indices.get(session.session_id, 0)
            await blob.upload_streaming_raw_chunk(
                chunk_bytes=remaining,
                tenant_id=session.tenant_id,
                session_id=session.session_id,
                chunk_index=chunk_idx,
            )
            self._chunk_indices[session.session_id] = chunk_idx + 1
            self._chunk_offsets[session.session_id] = raw_offset + len(remaining)
        except Exception as exc:
            streaming_recording_upload_failed("final_chunk")
            logger.error(
                "Failed to upload remaining raw PCM chunk (non-fatal)",
                session_id=session.session_id,
                error=str(exc),
            )

    async def _upload_complete_wav(
        self, session: StreamSession, blob: BlobService, *, side: str
    ) -> str | None:
        """Encode and upload one side's ``complete.wav`` (finalize). Non-fatal.

        The WAV is the only copy of the buffer (``encode_wav`` reads it through a view), and
        it dies with this call, before the next upload is built.
        """
        try:
            if side == "raw":
                return await blob.upload_streaming_raw_complete(
                    wav_bytes=session.encode_wav(),
                    tenant_id=session.tenant_id,
                    session_id=session.session_id,
                )
            return await blob.upload_streaming_processed_complete(
                wav_bytes=session.encode_wav(
                    audio_data=session.processed_audio_buffer,
                    sample_rate=session.processed_sample_rate,
                ),
                tenant_id=session.tenant_id,
                session_id=session.session_id,
            )
        except Exception as exc:
            streaming_recording_upload_failed(f"{side}_wav")
            logger.error(
                f"Failed to upload {side} complete WAV (non-fatal)",
                session_id=session.session_id,
                error=str(exc),
            )
            return None

    async def _register_dual_capture(
        self,
        session: StreamSession,
        raw_audio_uri: str | None,
        processed_audio_uri: str | None,
    ) -> None:
        """Register dual-capture Media + AudioRecording for a finalized session.

        The raw/processed WAVs are already uploaded to object storage; this
        creates the corresponding ``Media`` rows and an ``AudioRecording``
        carrying ``rawMediaId``/``processedMediaId`` against the consultation.

        No-op unless the pipeline opted in *and* the relevant WAV(s) were
        produced. Requires a ``consultation_id`` on the session (resolved from
        the streaming-start handshake) to attach the recording. All failures
        are logged and swallowed so finalization is never blocked.
        """
        settings = self._dual_capture.get(session.session_id)
        if settings is None or not settings.enabled:
            return

        capture_raw = bool(settings.capture_raw and raw_audio_uri)
        capture_processed = bool(settings.capture_processed and processed_audio_uri)
        if not capture_raw and not capture_processed:
            return

        consultation_id = session.consultation_id
        if not consultation_id:
            logger.warning(
                "dual_capture enabled but session has no consultation_id; "
                "skipping media registration",
                session_id=session.session_id,
            )
            return

        try:
            gateway = self._get_api_client()
            created_by = getattr(session.metadata, "user_id", None)

            raw_media_id: str | None = None
            processed_media_id: str | None = None
            raw_codec: str | None = None
            processed_codec: str | None = None

            if capture_raw:
                raw_media_id, raw_codec = await self._register_capture_media(
                    session,
                    gateway,
                    side="raw",
                    wav_uri=raw_audio_uri,
                    pcm=bytes(session.audio_buffer),
                    sample_rate=session.sample_rate,
                    created_by=created_by,
                )

            if capture_processed:
                processed_media_id, processed_codec = await self._register_capture_media(
                    session,
                    gateway,
                    side="processed",
                    wav_uri=processed_audio_uri,
                    pcm=bytes(session.processed_audio_buffer),
                    sample_rate=session.processed_sample_rate or session.sample_rate,
                    created_by=created_by,
                )

            primary_media_id = processed_media_id or raw_media_id
            await gateway.create_audio_recording(
                media_id=primary_media_id,
                tenant_id=session.tenant_id,
                consultation_id=consultation_id,
                raw_media_id=raw_media_id,
                processed_media_id=processed_media_id,
                sample_rate=session.sample_rate,
                duration_ms=int(round(session.total_duration_seconds * 1000)),
                stt_session_id=session.session_id,
                codec=processed_codec or raw_codec,
            )

            logger.info(
                "Dual-capture media registered",
                session_id=session.session_id,
                consultation_id=consultation_id,
                raw_media_id=raw_media_id,
                processed_media_id=processed_media_id,
            )
        except Exception as exc:
            logger.error(
                "Failed to register dual-capture media (non-fatal)",
                session_id=session.session_id,
                error=str(exc),
            )

    async def _register_capture_media(
        self,
        session: StreamSession,
        gateway: Any,
        *,
        side: str,
        wav_uri: str | None,
        pcm: bytes,
        sample_rate: int,
        created_by: str | None,
    ) -> tuple[str | None, str]:
        """Register one side of the consultation recording as a ``Media`` row.

        The recording is stored as Ogg/Opus next to the consultation; the
        ``complete.wav`` already uploaded stays as it is. If the Opus encode or
        upload fails, the WAV is registered instead, exactly as before.

        Returns ``(media_id, codec)`` — ``"opus"`` for the Ogg path,
        ``"pcm_s16le"`` for the WAV fallback.
        """
        name = f"{session.session_id}-{side}"
        try:
            ogg = await asyncio.to_thread(session.encode_ogg_opus, pcm, sample_rate)
            ogg_uri = await self._get_blob_service().upload_audio(
                audio_bytes=ogg,
                tenant_id=session.tenant_id,
                job_id=session.session_id,
                filename=f"{name}.ogg",
                consultation_id=session.consultation_id,
                content_type="audio/ogg",
            )
            media = await gateway.create_media(
                tenant_id=session.tenant_id,
                name=f"{name}.ogg",
                uri=ogg_uri,
                extension="ogg",
                mime_type="audio/ogg",
                size=len(ogg),
                hash="",
                created_by=created_by,
            )
            codec = "opus"
        except Exception as exc:  # noqa: BLE001 — fall back to the WAV already stored
            logger.warning(
                "stt.stream.recording_opus_failed",
                session_id=session.session_id,
                side=side,
                error_type=type(exc).__name__,
            )
            media = await gateway.create_media(
                tenant_id=session.tenant_id,
                name=f"{name}.wav",
                uri=wav_uri,
                extension="wav",
                mime_type="audio/wav",
                size=len(pcm),
                hash="",
                created_by=created_by,
            )
            codec = "pcm_s16le"
        return (media or {}).get("id") or (media or {}).get("mediaId"), codec

    async def _persist_streaming_transcript(self, session: StreamSession) -> None:
        """Persist a streaming-session transcript as a TRANSCRIPT context item.

        Streaming sessions have no TranscriptionJob, so the
        transcript is keyed directly to the consultation (+ tenant). Persisting
        it fires ``TranscriptionCreated`` on the API side, which triggers the
        harness auto-draft pipeline. The streaming path is deduped server-side by
        ``consultationId`` (an existing transcript is returned without
        re-creating the row or re-emitting the event), so retrying a failed POST
        is safe; a forward-compatible ``Idempotency-Key`` is also sent.

        Unlike the best-effort audio/metadata uploads, this
        transcript is the durable clinical system of record AND the sole harness
        trigger, so a transient gateway blip must NOT lose it:

        * retried up to ``_transcript_persist_max_attempts`` inline with a
          scaling backoff;
        * a PERMANENT (4xx) failure is dropped immediately with a loud alert —
          retrying a client error is futile;
        * a TRANSIENT failure that exhausts the inline retries is enqueued to the
          shared Redis outbox for the reaper (any worker) to re-drive.

        Finalize always proceeds to close + release capacity regardless — the
        durable outbox, not a retained session, carries the durability, so a
        worker never leaks its capacity slot on a gateway outage.
        """
        consultation_id = session.consultation_id
        if not consultation_id:
            logger.warning(
                "streaming finalize has no consultation_id; skipping transcript persistence",
                session_id=session.session_id,
            )
            return

        transcript_text = session.build_transcript_text()
        if not transcript_text:
            logger.info(
                "streaming finalize produced no final transcript text; skipping persistence",
                session_id=session.session_id,
                consultation_id=consultation_id,
            )
            return

        # Build the segments alongside the text, from the SAME
        # results, so the harness evidence chain has per-utterance provenance
        # (timing, speaker, char spans). Before this the streaming path sent text
        # only and TranscriptSegment was empty in production.
        segments = session.build_transcript_segments()

        idempotency_key = self._transcript_idempotency_key(session)
        attempts = self._transcript_persist_max_attempts
        last_error: Exception | None = None
        # TASK-1184 W8 (decision b) — the finalizer's lease epoch (none for an unfenced session).
        epoch = _session_epoch(self, session.session_id)
        epoch_kwargs: dict[str, Any] = {} if epoch is None else {"session_epoch": epoch}
        for attempt in range(1, attempts + 1):
            try:
                gateway = self._get_api_client()
                result = await gateway.create_transcript(
                    **epoch_kwargs,
                    transcript_text=transcript_text,
                    consultation_id=consultation_id,
                    tenant_id=session.tenant_id,
                    transcription_source="streaming",
                    idempotency_key=idempotency_key,
                    segments=segments,
                    # TASK-1001 wave 4 (OD-14): the gateway keys the aggregate transcript on this
                    # session, so a RESUMED recording is persisted rather than deduped away.
                    metadata={"sessionId": session.session_id},
                )
                logger.info(
                    "Streaming transcript persisted",
                    session_id=session.session_id,
                    consultation_id=consultation_id,
                    context_item_id=(result or {}).get("contextItemId"),
                    attempt=attempt,
                )
                return
            except Exception as exc:
                last_error = exc
                if self._is_permanent_persist_error(exc):
                    logger.error(
                        "stt.transcript.persist_permanent_drop — permanent (4xx) "
                        "error persisting streaming transcript; dropping "
                        "(retry is futile)",
                        session_id=session.session_id,
                        consultation_id=consultation_id,
                        error=str(exc),
                    )
                    return
                logger.warning(
                    "Failed to persist streaming transcript; will retry",
                    session_id=session.session_id,
                    consultation_id=consultation_id,
                    attempt=attempt,
                    max_attempts=attempts,
                    error=str(exc),
                )
                if attempt < attempts and self._transcript_persist_backoff_s > 0:
                    await asyncio.sleep(self._transcript_persist_backoff_s * attempt)

        # Transient failure exhausted the inline retries → durable Redis outbox.
        await self._enqueue_transcript_outbox(
            session, transcript_text, segments, idempotency_key, last_error
        )

    @staticmethod
    def _transcript_idempotency_key(session: StreamSession) -> str:
        """Stable per-session-transcript idempotency key (consultation + session).

        Shared by the inline persist and the outbox re-drive so the gateway can
        dedup them once it honors the ``Idempotency-Key`` header.
        """
        return f"{session.consultation_id}:{session.session_id}"

    @staticmethod
    def _is_permanent_persist_error(exc: Exception) -> bool:
        """True for a non-retryable 4xx client error.

        The retryable 4xx back-off signals — 408 (Request Timeout), 425 (Too
        Early) and 429 (Too Many Requests) — are TRANSIENT: the internal
        transcript route is throttled, so an end-of-clinic burst / pod drain that
        finalizes many sessions at once can legitimately return 429, and dropping
        it there would silently lose the clinical system-of-record. 5xx, timeouts
        and connection errors carry no 4xx status and are transient too.
        """
        details = getattr(exc, "details", None)
        status = details.get("status_code") if isinstance(details, dict) else None
        return isinstance(status, int) and 400 <= status < 500 and status not in _RETRYABLE_4XX

    async def _enqueue_transcript_outbox(
        self,
        session: StreamSession,
        transcript_text: str,
        segments: list[dict[str, Any]],
        idempotency_key: str,
        last_error: Exception | None,
    ) -> None:
        """Durably enqueue a transient-failed transcript to the shared outbox."""
        payload = {
            "transcript_text": transcript_text,
            "consultation_id": session.consultation_id,
            "tenant_id": session.tenant_id,
            "transcription_source": "streaming",
            "idempotency_key": idempotency_key,
            "attempts": 0,
            # Segments ride along so the reaper's re-drive persists
            # the SAME provenance the inline attempt would have. The session object
            # is long gone by then; if they were not stored here, every outboxed
            # transcript would land segment-less and starve evidence grounding.
            "segments": segments,
        }
        try:
            await self._redis.hset(TRANSCRIPT_OUTBOX_KEY, idempotency_key, json.dumps(payload))
            logger.error(
                "stt.transcript.outbox_enqueued",
                session=redact_id(session.session_id),
                consultation=redact_id(session.consultation_id),
                idempotency_key=redact_id(idempotency_key),
                error_type=type(last_error).__name__ if last_error else None,
            )
        except Exception as exc:
            logger.error(
                "stt.transcript.outbox_enqueue_failed",
                session=redact_id(session.session_id),
                consultation=redact_id(session.consultation_id),
                idempotency_key=redact_id(idempotency_key),
                enqueue_error_type=type(exc).__name__,
                persist_error_type=type(last_error).__name__ if last_error else None,
            )

    async def _drain_transcript_outbox(self) -> None:
        """Re-drive durable-outbox transcripts.

        Called from the reaper loop. The outbox is at-LEAST-once: an entry
        is NEVER deleted before a confirmed 2xx, so a worker crash mid-POST
        leaves it re-drivable by any worker's later scan. A short soft lease
        (``OUTBOX_LEASE_TTL_S``) is stamped while a worker re-drives an entry so
        concurrent workers skip it (fewer duplicate POSTs); a crashed worker's
        lease simply expires and the entry is re-claimed. Duplicate deliveries
        are harmless — the idempotency key + server-side ``consultationId`` dedup
        never double-write or re-fire the harness. Fully self-guarded.
        """
        try:
            entries = await self._redis.hgetall(TRANSCRIPT_OUTBOX_KEY)
            if not isinstance(entries, dict) or not entries:
                return
            now = time.time()
            for field, raw in list(entries.items()):
                field_key = field.decode() if isinstance(field, bytes) else field
                raw_value = raw.decode() if isinstance(raw, bytes) else raw
                try:
                    payload = json.loads(raw_value)
                except (ValueError, TypeError):
                    await self._redis.hdel(TRANSCRIPT_OUTBOX_KEY, field_key)
                    logger.error(
                        "stt.transcript.outbox_corrupt_drop",
                        idempotency_key=redact_id(field_key),
                    )
                    continue
                lease_expiry = payload.get("lease_expiry", 0)
                if isinstance(lease_expiry, int | float) and lease_expiry > now:
                    continue  # another worker holds a fresh lease → skip
                await self._redrive_outbox_entry(field_key, payload, now)
        except Exception as exc:
            logger.warning(
                "stt.transcript.outbox_drain_error",
                error_type=type(exc).__name__,
            )

    async def _redrive_outbox_entry(
        self, field_key: str, payload: dict[str, Any], now: float
    ) -> None:
        """Re-drive one outbox transcript, at-least-once.

        Stamps a soft lease and persists it BEFORE the POST (so the entry
        survives a crash and concurrent workers skip it), then removes the entry
        ONLY after a confirmed 2xx. A transient failure keeps the entry (lease
        released, ``attempts`` bumped) for the next scan; a permanent (4xx) error
        or exhausted attempts drop it with a loud alert.
        """
        idempotency_key = payload.get("idempotency_key") or field_key
        consultation_id = payload.get("consultation_id")

        # Claim: stamp + persist a lease BEFORE the POST. Never a delete here.
        payload["processing_by"] = self._worker_id
        payload["lease_expiry"] = now + OUTBOX_LEASE_TTL_S
        try:
            await self._redis.hset(TRANSCRIPT_OUTBOX_KEY, field_key, json.dumps(payload))
        except Exception as exc:
            logger.warning(
                "stt.transcript.outbox_claim_failed",
                idempotency_key=redact_id(idempotency_key),
                error_type=type(exc).__name__,
            )
            return

        try:
            gateway = self._get_api_client()
            await gateway.create_transcript(
                transcript_text=payload.get("transcript_text", ""),
                consultation_id=consultation_id,
                tenant_id=payload.get("tenant_id"),
                transcription_source=payload.get("transcription_source", "streaming"),
                idempotency_key=idempotency_key,
                # Replay the stored segments. Entries enqueued
                # before this key existed simply have none (`.get` → None), which
                # degrades to text-only behaviour rather than raising.
                segments=payload.get("segments"),
            )
        except Exception as exc:
            await self._defer_or_drop_outbox_entry(
                field_key, payload, idempotency_key, consultation_id, exc
            )
            return

        # Confirmed 2xx → NOW it is safe to remove the entry (delete-after-ack).
        try:
            await self._redis.hdel(TRANSCRIPT_OUTBOX_KEY, field_key)
        except Exception as exc:
            logger.warning(
                "stt.transcript.outbox_ack_delete_failed",
                idempotency_key=redact_id(idempotency_key),
                error_type=type(exc).__name__,
            )
        logger.info(
            "stt.transcript.outbox_drained",
            consultation=redact_id(consultation_id),
            idempotency_key=redact_id(idempotency_key),
            attempts=int(payload.get("attempts", 0)),
        )

    async def _defer_or_drop_outbox_entry(
        self,
        field_key: str,
        payload: dict[str, Any],
        idempotency_key: str,
        consultation_id: Any,
        exc: Exception,
    ) -> None:
        """Handle a failed outbox redrive: drop (permanent / exhausted) or keep.

        Keeps the invariant "delete only after a confirmed 2xx": a transient
        failure retains the entry (never deletes it), so a crash cannot lose it.
        """
        if self._is_permanent_persist_error(exc):
            try:
                await self._redis.hdel(TRANSCRIPT_OUTBOX_KEY, field_key)
            except Exception as del_exc:
                logger.debug(
                    "stt.transcript.outbox_delete_failed",
                    idempotency_key=redact_id(idempotency_key),
                    error_type=type(del_exc).__name__,
                )
            logger.error(
                "stt.transcript.outbox_permanent_drop",
                consultation=redact_id(consultation_id),
                idempotency_key=redact_id(idempotency_key),
                error_type=type(exc).__name__,
            )
            return

        attempts = int(payload.get("attempts", 0)) + 1
        if attempts >= self._transcript_outbox_max_attempts:
            try:
                await self._redis.hdel(TRANSCRIPT_OUTBOX_KEY, field_key)
            except Exception as del_exc:
                logger.debug(
                    "stt.transcript.outbox_delete_failed",
                    idempotency_key=redact_id(idempotency_key),
                    error_type=type(del_exc).__name__,
                )
            logger.error(
                "stt.transcript.outbox_exhausted_drop",
                consultation=redact_id(consultation_id),
                idempotency_key=redact_id(idempotency_key),
                attempts=attempts,
                error_type=type(exc).__name__,
            )
            return

        # Transient → keep the entry (delete only after 2xx). Release the lease
        # and bump attempts so the next scan re-drives it.
        payload["attempts"] = attempts
        payload["lease_expiry"] = 0
        payload["processing_by"] = None
        try:
            await self._redis.hset(TRANSCRIPT_OUTBOX_KEY, field_key, json.dumps(payload))
            logger.warning(
                "stt.transcript.outbox_retry_deferred",
                consultation=redact_id(consultation_id),
                idempotency_key=redact_id(idempotency_key),
                attempts=attempts,
                error_type=type(exc).__name__,
            )
        except Exception as re_exc:
            logger.error(
                "stt.transcript.outbox_reenqueue_failed",
                consultation=redact_id(consultation_id),
                idempotency_key=redact_id(idempotency_key),
                error_type=type(re_exc).__name__,
            )

    async def _finalize_session(
        self,
        session: StreamSession,
        *,
        stash_summary: bool = True,
        outcome: str | None = None,
    ) -> dict[str, Any] | None:
        """Finalize a session under a per-session lock.

        ``outcome`` — TASK-1013. The terminal session status to record; ``None``
        means the normal close (``closed``, or ``recovered`` for a session this
        process rebuilt). Only the idle reaper passes one (``reaped``).

        ``stash_summary`` — TASK-985 M-23. ``False`` for the HTTP ``end_session``
        caller, which RETURNS the summary to the gateway and is therefore the
        one that emits the ledger row. Every other finalizer (the final audio
        frame, the control ``FINALIZE``, the idle reaper) has nobody to return
        it to, so it stashes it for the DELETE that is still coming.

        The four finalize entrypoints (``end_session``, the final audio frame,
        the control-FINALIZE command, and the reaper) can race; without
        serialization two of them both reach the upload + ``create_media`` block
        and duplicate the ``Media`` rows / re-upload the blob. The lock makes
        them run one at a time, and the ``CLOSED`` short-circuit inside makes the
        second entrant an idempotent no-op — including for the
        teardown summary: only the entrant that actually closed the session
        returns one, so at most one HTTP caller ever attempts ledger emission
        for a given teardown (the unique idempotency key would dedup a second
        attempt anyway, but this avoids even trying).
        """
        # Get-or-create without allocating a throwaway Lock on every call (the
        # get/create is atomic — no await between the get and the assignment).
        lock = self._finalize_locks.get(session.session_id)
        if lock is None:
            lock = asyncio.Lock()
            self._finalize_locks[session.session_id] = lock
        async with lock:
            return await self._finalize_session_locked(
                session, stash_summary=stash_summary, outcome=outcome
            )

    def _compute_session_seconds(self, session: StreamSession) -> float:
        """Wall-clock socket open->close seconds (``created_at`` -> ``closed_at``).

        Both are ``datetime.utcnow().isoformat()`` stamps (see ``session.py``),
        so a bare ``fromisoformat`` diff is exact. Never raises: an unparsable
        or missing ``closed_at`` (should not happen — ``close()`` always sets
        it before this is called) degrades to ``0.0`` rather than blocking
        teardown over a metering computation.
        """
        closed_at = session.metadata.closed_at
        if not closed_at:
            return 0.0
        try:
            delta = datetime.fromisoformat(closed_at) - datetime.fromisoformat(session.created_at)
            return max(0.0, delta.total_seconds())
        except (ValueError, TypeError):
            logger.warning(
                "streaming.teardown_summary.session_seconds_unparsable",
                session_id=session.session_id,
                created_at=session.created_at,
                closed_at=closed_at,
            )
            return 0.0

    def _build_teardown_summary(self, session: StreamSession) -> dict[str, Any]:
        """The usage-attribution summary returned on teardown.

        STT has no notion of "interrupted" — that is entirely a GATEWAY-side
        concept (which code path called ``removeSession``: an explicit close
        vs. the resume-grace window expiring). This summary is IDENTICAL
        either way; the caller decides ``attributesJson.interrupted``.

        ``engine``/``deployment``/``connection_id`` are ``None`` when no ASR model was
        ever resolved for this session (e.g. it failed before load) — never
        guessed, exactly like the batch path's ``resolve_usage_attribution``
        (which this reuses, so the two can never drift on the AZURE_SPEECH
        spelling trap or any other provider mapping).

        TASK-958 — ``connection_id`` names WHICH of the tenant's connections for that
        engine served. This SCALAR is the connection the ACTIVE ASR model authenticates
        as, so a session that switched engines reports the last one — the same reading
        as ``engine``/``deployment`` beside it. The per-span rows below do NOT inherit
        it: each span carries the pair recorded when its own engine was loaded or
        switched in (TASK-958 G3), so a session that failed over from a platform-funded
        primary to a tenant sibling bills one ``CLOUD`` row and one ``BYOK`` row on
        their own accounts, and two connections of ONE vendor are two rows even though
        they share an ASR format.

        ``segments`` is the TASK-874 per-engine breakdown: one entry per
        ``(engine, deployment, connection_id)`` triple that actually served, each with its own
        audio and wall-clock seconds, so a session that failed over to the
        platform fallback bills BOTH engines for the time each ran instead of
        billing all of it to whichever finished. It is ADDITIVE — the scalars
        above are unchanged, so an un-upgraded gateway meters exactly as before
        — and its entries sum to ``audio_seconds``/``session_seconds`` exactly.
        """
        from stt.core.metrics import record_streaming_teardown
        from stt.transcription.batch_service import resolve_usage_attribution

        overrides = self._provider_overrides.get(session.session_id)
        asr_format = self._session_asr_formats.get(session.session_id)
        connection_key, connection_id_hint = self._session_connections.get(
            session.session_id, (None, None)
        )

        def _attribute(
            fmt: Any, connection: tuple[str | None, str | None] | None = None
        ) -> tuple[str, str, str | None]:
            """Attribute ONE span (or the summary's own scalars, with no span).

            TASK-958 G3 — ``connection`` is the span's OWN recorded pair. The
            session-level stamp applies only when a span recorded none: it names
            whichever engine loaded LAST, so using it for every span billed a
            platform-funded primary leg to the tenant sibling a failover ended on,
            funding included (the entry is read under the DECLARED key).
            """
            pair = connection if connection is not None else (connection_key, connection_id_hint)
            span_key, span_id = pair
            return resolve_usage_attribution(
                fmt,
                overrides,
                connection_key=span_key,
                connection_id=span_id,
            )

        engine: str | None = None
        deployment: str | None = None
        connection_id: str | None = None
        if asr_format is not None:
            engine, deployment, connection_id = _attribute(asr_format)

        audio_seconds = session.total_duration_seconds
        session_seconds = self._compute_session_seconds(session)

        # `cumulative_processing_seconds` is the per-utterance ASR-only time this
        # session's inference worker accumulated (see `StreamingInferenceWorker`);
        # 0.0 (never having had a worker) is a safe default. It feeds the RTF
        # metric below AND — TASK-959 — the per-engine compute rows: the segments
        # are anchored to it, so they can never sum to something other than the
        # figure reported here.
        worker = self._inference_workers.get(session.session_id)
        processing_seconds = worker.cumulative_processing_seconds if worker is not None else 0.0
        # TASK-959 — the device is a per-PROCESS property (this profile's ASR
        # device), normalised once; `segment_device` then gives a cloud segment
        # `cpu` regardless, since what it occupied here is this service waiting.
        local_device = normalize_device(self._profile.asr_device)

        accumulator = self._session_usage_segments.get(session.session_id)
        if accumulator is not None:
            segments = [
                segment.to_dict()
                for segment in accumulator.close(
                    audio_seconds=audio_seconds,
                    total_audio_seconds=audio_seconds,
                    total_session_seconds=session_seconds,
                    total_processing_seconds=processing_seconds,
                    counters=self._session_usage_counters(session.session_id),
                    device=local_device,
                    resolve=_attribute,
                )
            ]
        elif engine is not None and deployment is not None:
            # No accumulator: a RECOVERED session (crash restart), which builds
            # no switch controller and so cannot change engines. One segment
            # equal to the whole session is exact, not a degradation. Built
            # through `UsageSegment` rather than by hand so this branch cannot
            # drift from the accumulator's shape as fields are added to it.
            counters = self._session_usage_counters(session.session_id)
            has_bytes = counters.byte_source is not None
            segments = [
                UsageSegment(
                    engine=engine,
                    deployment=deployment,
                    audio_seconds=audio_seconds,
                    session_seconds=session_seconds,
                    connection_id=connection_id,
                    processing_seconds=processing_seconds,
                    device=segment_device(deployment, local_device),
                    request_bytes=counters.request_bytes if has_bytes else None,
                    response_bytes=counters.response_bytes if has_bytes else None,
                    byte_source=counters.byte_source,
                ).to_dict()
            ]
        else:
            segments = []

        # The streaming audio-duration histogram + real-time
        # factor the current-state review flagged as missing (batch has
        # stt_audio_duration_seconds; streaming had neither a duration signal
        # in Prometheus nor an RTF at all). Labels bounded to
        # {pipeline, engine, status} — no tenant label.
        record_streaming_teardown(
            pipeline=session.pipeline_id,
            engine=engine or "unknown",
            status="closed",
            audio_seconds=audio_seconds,
            processing_seconds=processing_seconds,
        )

        return {
            "session_id": session.session_id,
            # TASK-935 — corrections the lexicon stage applied this session (partials + finals).
            "lexicon_correction_count": (
                worker.lexicon_correction_count if worker is not None else 0
            ),
            "tenant_id": session.tenant_id,
            "consultation_id": session.consultation_id,
            "user_id": session.metadata.user_id,
            "pipeline_id": session.pipeline_id,
            # `closed_at` is the ledger event's `occurredAt` — falls back to
            # "now" only in the defensive case `close()` somehow left it unset
            # (should not happen; never worth blocking teardown over).
            "closed_at": session.metadata.closed_at or datetime.utcnow().isoformat(),
            "audio_seconds": audio_seconds,
            "session_seconds": session_seconds,
            "engine": engine,
            "deployment": deployment,
            # TASK-958 — WHICH connection of that engine was spent. `None` when the
            # gateway stamped none; never guessed from `engine`, which a tenant's two
            # accounts of one vendor share.
            "connection_id": connection_id,
            "segments": segments,
            "language_mode": self._session_language_modes.get(session.session_id),
            "channel_count": self._session_channel_counts.get(session.session_id, 1),
        }

    async def _finalize_session_locked(
        self,
        session: StreamSession,
        *,
        stash_summary: bool = True,
        outcome: str | None = None,
    ) -> dict[str, Any] | None:
        """Finalize a session — mark finalizing, close out the live stream, upload, clean up.

        Callers must drain the inference queue *before* calling this
        method so that all utterances have been transcribed. Always invoked
        under the per-session finalize lock (see ``_finalize_session``).

        Ordering contract::

            drain (caller) -> last transcript published -> status 'closed'
                           -> MinIO uploads -> dual capture -> durable transcript
                           -> session.close -> remove_session

        ``closed`` is the TERMINAL status: the gateway's result subscription
        COMPLETES on it and drops anything published afterwards. It is therefore
        published as soon as the live caption stream is genuinely finished —
        every final is already on the stream (all four finalize entrypoints
        drain first) and any in-flight partial is cancelled immediately before
        the publish. Everything after it is server-side durability work the
        client never needed to wait for; blocking the terminal status on a slow
        MinIO round-trip is what made the SDK's stop-drain burn its full timeout.
        """
        # Once a session is closed, re-finalizing is a no-op.
        if session.status == SessionStatus.CLOSED:
            return None

        # TASK-985 M-04 — the invariant this method's own docstring asserts
        # ("callers must drain the inference queue BEFORE calling this
        # method"), enforced HERE as well as at the four callers.
        #
        # The callers all go through `_run_tail_flush`, so in practice this is
        # already satisfied on entry. It is repeated at the sink because this is
        # the method that states the contract and the one whose violation is
        # expensive: everything below — the terminal `closed` status the
        # gateway's caption subscription COMPLETES on, `build_transcript_json`,
        # the durable persist, `remove_session` — is unrecoverable once run. A
        # fifth finalize trigger added later inherits the guarantee instead of
        # having to remember it.
        #
        # An absent latch entry means NOBODY claimed a tail for this session
        # (e.g. a recovered session finalized before any trigger ran), so there
        # is nothing to wait for and no reason to block.
        tail_done = self._tail_flush_done.get(session.session_id)
        if tail_done is not None and not tail_done.is_set():
            await self._await_tail_flush(session.session_id, tail_done)

        # TASK-1184 W8 (§1a) — the finalize claim. Only the lease holder finalizes: a worker that
        # lost the session uploads nothing, persists no transcript and stashes no summary — the
        # session did not end, it moved, and its new owner finalizes it.
        if not await self._claim_finalize(session):
            await self._on_lease_lost(session.session_id, reason="finalize_claim")
            return None

        publisher = self._publishers.get(session.session_id)
        raw_audio_uri: str | None = None
        processed_audio_uri: str | None = None
        transcript_uri: str | None = None
        closed_published = False
        teardown_summary: dict[str, Any] | None = None

        try:
            if session.status == SessionStatus.ACTIVE:
                await session.finalize()

                # Publish status update
                if publisher:
                    await publisher.publish_status("finalizing")

            # ---- Terminal status, published BEFORE the durability work ----
            # A partial is an interim caption for an utterance whose final is
            # already published; cancelling it here is what makes "no transcript
            # after `closed`" an ordering GUARANTEE rather than a race.
            # ``remove_session`` cancels again (idempotent).
            self._cancel_partial(session.session_id)
            if publisher:
                try:
                    await publisher.publish_status("closed")
                    closed_published = True
                except Exception as exc:
                    # Non-fatal: the ``finally`` block re-publishes after
                    # ``session.close()``, so the client still gets a terminal
                    # status (just on the old, late timeline).
                    logger.error(
                        "Failed to publish early 'closed' status; will retry after close",
                        session_id=session.session_id,
                        error=str(exc),
                    )

            # The gateway rebuilds the consultation transcript from the segments
            # when the aggregate transcript below lands, so every final must be
            # delivered first.
            await self._close_segment_outbox(session.session_id)

            # Upload audio + transcript + metadata. TASK-1151: which audio is the
            # session's capture flags' call; transcript and metadata are not audio.
            capture = self._dual_capture.get(session.session_id) or DualCaptureConfig()
            has_processed = capture.capture_processed and len(session.processed_audio_buffer) > 0
            has_raw = capture.capture_raw and len(session.audio_buffer) > 0

            # W9 — `has_received_audio`, not the buffers: an uncaptured side keeps none.
            if session.has_received_audio:
                blob = self._get_blob_service()

                # TASK-1184 W9 (#70) — each upload builds its payload in its own scope, so
                # the payload is released before the next one is built (peak: live + one).
                if has_raw:
                    # Upload any remaining raw PCM chunk
                    await self._upload_final_raw_chunk(session, blob)
                    # Upload raw complete WAV (browser PCM, no server processing)
                    raw_audio_uri = await self._upload_complete_wav(session, blob, side="raw")

                # Upload processed complete WAV (post-preprocess) when available
                if has_processed:
                    processed_audio_uri = await self._upload_complete_wav(
                        session, blob, side="processed"
                    )

                # Upload transcript
                try:
                    transcript_bytes = session.build_transcript_json()
                    transcript_uri = await blob.upload_streaming_transcript(
                        transcript_bytes=transcript_bytes,
                        tenant_id=session.tenant_id,
                        session_id=session.session_id,
                    )
                except Exception as exc:
                    streaming_recording_upload_failed("transcript")
                    logger.error(
                        "Failed to upload transcript (non-fatal)",
                        session_id=session.session_id,
                        error=str(exc),
                    )

                # Upload metadata
                try:
                    metadata_bytes = session.build_metadata_json()
                    await blob.upload_streaming_metadata(
                        metadata_bytes=metadata_bytes,
                        tenant_id=session.tenant_id,
                        session_id=session.session_id,
                    )
                except Exception as exc:
                    streaming_recording_upload_failed("metadata")
                    logger.error(
                        "Failed to upload metadata (non-fatal)",
                        session_id=session.session_id,
                        error=str(exc),
                    )

                if raw_audio_uri or processed_audio_uri or transcript_uri:
                    logger.info(
                        "Session recordings uploaded",
                        session_id=session.session_id,
                        raw_audio_uri=raw_audio_uri,
                        processed_audio_uri=processed_audio_uri,
                        transcript_uri=transcript_uri,
                    )

                # Register dual-capture Media + AudioRecording when the
                # pipeline opted in (self-guarded; never blocks finalization).
                await self._register_dual_capture(session, raw_audio_uri, processed_audio_uri)

                # Persist the streaming
                # transcript (no jobId) so the harness auto-drafts the SOAP.
                # Unlike the uploads above this is the durable system of record:
                # it is retried inline and, on a transient failure, handed to the
                # durable Redis outbox — but finalize still closes normally so the
                # session's capacity slot is always released.
                await self._persist_streaming_transcript(session)
        except Exception as exc:
            logger.error(
                "Session finalization failed; will still attempt close",
                session_id=session.session_id,
                status=session.status.value,
                error=str(exc),
            )
        finally:
            # session.close() must always execute, regardless of errors above.
            try:
                await session.close(
                    raw_audio_uri=raw_audio_uri,
                    processed_audio_uri=processed_audio_uri,
                    transcript_uri=transcript_uri,
                )
                await _unindex_session(self, session.session_id)
                # Normally already published above (before the uploads); this is
                # the fallback for the case where the early publish itself failed.
                if publisher and not closed_published:
                    await publisher.publish_status("closed")
            except Exception as close_exc:
                logger.error(
                    "session.close() itself failed",
                    session_id=session.session_id,
                    error=str(close_exc),
                )

            # Build the teardown summary AFTER session.close
            # (so `closed_at` is stamped) but BEFORE `remove_session()` pops
            # the per-session attribution tracking dicts. Best-effort: a
            # summary-build failure must never block teardown/cleanup, so it
            # degrades to no summary (the gateway simply skips emission)
            # rather than propagating.
            try:
                teardown_summary = self._build_teardown_summary(session)
            except Exception as summary_exc:
                logger.error(
                    "streaming.teardown_summary.build_failed",
                    session_id=session.session_id,
                    error=str(summary_exc),
                )

            # TASK-985 M-23 — a summary nobody can return is a ledger row
            # nobody writes. THIS IS BILLING CORRECTNESS, not tidiness: on the
            # ordinary clean stop the control `FINALIZE` arrives first and
            # finalizes here, the return value is discarded by `_on_control`,
            # and the DELETE that follows finds no session and answers 204 —
            # so `transcribe.stream` gets NO row at all for a consultation that
            # was fully served. Stashing it lets the DELETE answer 200 with the
            # same summary.
            #
            # The gateway, not STT, stays the owner of `interrupted`: this
            # summary is IDENTICAL either way (see `_build_teardown_summary` —
            # "STT has no notion of interrupted"), and which code path called
            # `removeSession` is knowledge only the gateway has.
            if stash_summary and teardown_summary is not None:
                self._stash_teardown_summary(session.session_id, teardown_summary)
                # TASK-1184 W8 (decision c) — and in Redis, for a DELETE on any pod.
                await self._persist_teardown_stash(session.session_id)

            # Always clean up in-memory and capacity state, even if graceful
            # close failed. TASK-1013 — the session reached `session.close()`, so
            # it FINISHED: a durability step that failed above is logged as
            # non-fatal and does not make the session a failure.
            if outcome is None:
                recovered = session.session_id in _recovered_session_ids_of(self)
                outcome = "recovered" if recovered else "closed"
            await self.remove_session(session.session_id, outcome=outcome)

        return teardown_summary

    async def _cancel_session(self, session: StreamSession) -> None:
        """Cancel a session — immediate cleanup, no finalization."""
        session.status = SessionStatus.CLOSED
        session._metadata.closed_at = datetime.utcnow().isoformat()
        await session.force_persist()
        await _unindex_session(self, session.session_id)

        publisher = self._publishers.get(session.session_id)
        if publisher:
            await publisher.publish_status("cancelled")

        # TASK-1013 — a client's CANCEL ends the session on purpose; it is not a
        # service failure, so it counts toward `closed`.
        await self.remove_session(session.session_id, outcome="closed")
        logger.info("Session cancelled", session_id=session.session_id)

    # ------------------------------------------------------------------
    # Recovery on startup
    # ------------------------------------------------------------------

    async def _recover_sessions(self) -> None:
        """Scan Redis for active sessions and rebuild them.

        For each session with ``status: active``:
        1. Restore Tier-1 metadata from Redis Hash
        2. Load VAD + ASR models from the session's pipeline config
        3. Rebuild preprocessor and inference worker with live models
        4. Resume consuming from ``last_seq + 1``

        Note: VAD will start cold after recovery — it stabilizes within
        1-2 s.  Full audio replay for state warming is deferred.
        """
        recovered = 0

        # TASK-1184 W5b (OD-6) — one keyspace walk per layout that visits every primary on a
        # Cluster (`scan_keys`), then the per-session loop. A single SCAN cursor sees one node only.
        # Both session-hash layouts are walked: `stt:{<sid>}:session` (W5b) and the pre-W5b
        # `stt:session:<sid>` (W5B-LEGACY-KEYS), de-duplicated.
        # TASK-1184 W8 (§1b) — cheap first: skip what this worker must not take, and only then
        # parse a spec. The sweep runs every `orphanSweepIntervalS` on every worker. W8 A7 (#77)
        # — from the open-session index, at O(open sessions); the keyspace SCAN is the slow
        # safety net (`_recovery_candidates`).
        candidates, fleet_active = await _recovery_candidates(self)
        # TASK-1184 W8 A2 (F1) — the share is of the sessions held FLEET-WIDE: this worker's own
        # plus every other active one (live peers' and orphans alike). Counting the candidates
        # alone made a survivor's share equal to what it already held, so it never took any.
        fair_share = await _orphan_fair_share(self, _local_session_count(self) + fleet_active)

        for key_str, data, meta in candidates:
            session_id_for_cleanup: str | None = None
            acquired_capacity_slot = False
            building: str | None = None
            try:
                # TASK-1184 W3 (G-2) — this runs on every sweep, not only at start, so a session
                # this worker is ALREADY serving (or still creating) must be left alone — before
                # its spec is touched: registering it again would replace the live session's
                # bundle. Not marked for cleanup either: nothing was acquired.
                if _is_local_session(self, meta.session_id):
                    continue
                # Only recover active sessions assigned to this worker (or unassigned).
                if meta.status != SessionStatus.ACTIVE:
                    continue
                orphan = meta.worker_id != self._worker_id
                if meta.worker_id and orphan:
                    # Check if the other worker is still alive
                    other_alive = await self._redis.exists(worker_key(meta.worker_id))
                    if other_alive:
                        continue  # another worker owns this session
                if orphan and fair_share is not None and _local_session_count(self) >= fair_share:
                    # TASK-1184 W8 — a worker takes orphans only up to its fair share, so one
                    # survivor does not swallow a dead peer's whole load in one sweep.
                    logger.debug(
                        "stt.stream.orphan_left_for_peer",
                        session_id=meta.session_id,
                        held=len(self._sessions),
                        fair_share=fair_share,
                    )
                    continue

                # TASK-1184 W3 (G-3) — claim it ATOMICALLY: a Lua compare-and-set on the
                # session's owner lease, with an epoch. Two survivors sweeping the same orphan
                # used to both reach the line below; now the second finds a live lease. W8 — and
                # the claim comes before the spec is parsed: a live foreign lease costs one EVAL.
                # W8 A2 (F2) — and the session is `_creating` from before the claim until it is
                # served: the heartbeat renews only leases of sessions served or being built, so
                # a rebuild (a cold model load of 4.6-16 s) used to lose the lease it had won.
                # W8 A6 (#74) — a session whose last rebuild failed waits out its back-off
                # UNCLAIMED: a claim per sweep per pod bumped its epoch into the thousands.
                if _recovery_backing_off(data):
                    continue
                building = meta.session_id
                _begin_local_build(self, building)
                lease_epoch = await self._claim_session_lease(meta.session_id)
                if not lease_epoch:
                    continue
                session_id_for_cleanup = meta.session_id
                # The lease object this session's writers are fenced with, bound NOW.
                claimed_lease = _held_leases_of(self).get(meta.session_id)
                # W8 A2 (F5) — the hash is read again AFTER the claim: the resume position was
                # written with the last final the previous owner published, and a read from
                # before the claim can predate it.
                fresh = await self._redis.hgetall(key_str)
                if fresh:
                    data = fresh
                    meta = SessionMetadata.from_redis_dict(fresh)
                if meta.status != SessionStatus.ACTIVE:
                    await self._release_session_lease(meta.session_id)
                    continue
                # W8 A6 (#74) — silent for longer than a closed session's metadata lives.
                if _is_stale_orphan(self, meta):
                    await _end_unrecoverable(self, meta, reason="stale")
                    await self._release_session_lease(meta.session_id)
                    continue
                # W8 A5 (#71) — the self-hosted connection the session was created with: the
                # request's overrides lived only in the creator's memory.
                recovered_overrides = _persisted_self_hosted(data)
                if recovered_overrides:
                    overrides_table = getattr(self, "_provider_overrides", None)
                    if isinstance(overrides_table, dict):
                        overrides_table[meta.session_id] = dict(recovered_overrides)
                # W8 A2 (F4/F5) — resume where the previous owner's PUBLISHED finals end: the
                # audio clock, the seq guard and the utterance numbering all restart there, and
                # the consumer re-reads the audio after it. The batch-cadence fields lag the
                # finals (an index the gateway already holds) and the audio acked at dispatch.
                published = published_position(data)
                if published is not None:
                    meta.last_seq = published.seq
                    meta.total_duration_seconds = published.audio_s
                    meta.utterance_count = published.utterance_count
                    resume = published
                else:  # a hash from before the watermark: the pending entries only, as before
                    resume = AudioWatermark(
                        stream_id=meta.last_stream_id or "0-0",
                        seq=meta.last_seq,
                        audio_s=meta.total_duration_seconds,
                        utterance_count=meta.utterance_count,
                    )

                # TASK-861 — a session rebuilds from its persisted spec; a
                # corrupt one is skipped rather than guessed. TASK-1006 — so is
                # one with NO spec (opened on the removed pre-agent pipeline
                # path): there is nothing left to rebuild its engine from.
                if not (isinstance(meta.resolved_spec_json, str) and meta.resolved_spec_json):
                    logger.warning(
                        "Cannot recover session — it carries no persisted resolved spec",
                        session_id=meta.session_id,
                        error_code=ResolvedSpecRequiredError.error_code,
                    )
                    await _note_recovery_failure(self, meta, data)
                    await self._release_session_lease(meta.session_id)
                    continue
                try:
                    recovered_bundle = self._register_resolved_spec(
                        meta.session_id, json.loads(meta.resolved_spec_json)
                    )
                except Exception as spec_exc:  # noqa: BLE001 — recovery must not crash the sweep
                    logger.warning(
                        "Cannot recover session — persisted resolved spec is invalid",
                        session_id=meta.session_id,
                        error=str(spec_exc),
                    )
                    await _note_recovery_failure(self, meta, data)
                    await self._release_session_lease(meta.session_id)
                    continue

                # Claim the session
                meta.worker_id = self._worker_id

                # Acquire capacity slot
                if not await self._capacity_guard.try_acquire(meta.session_id):
                    logger.warning(
                        "Cannot recover session — at capacity",
                        session_id=meta.session_id,
                    )
                    _spec_bundles_of(self).pop(meta.session_id, None)
                    await self._release_session_lease(meta.session_id)
                    continue
                acquired_capacity_slot = True

                # TASK-891 — restore the session's language mode BEFORE the
                # ASR pipeline is rebuilt: `_load_asr_pipeline` resolves it
                # against the loaded engine, and an absent entry silently
                # falls through to the spec's mapped primary subtag (`ml` for
                # an `ml-en` pair) instead of the mode the session opened on.
                # After the ownership/status gates above, so a session this
                # worker does not claim never leaves an entry behind.
                recovered_mode = meta.language_mode or recovered_bundle.spec.decoding.language_mode
                if recovered_mode:
                    self._session_language_modes[meta.session_id] = recovered_mode
                # TASK-1004 — and WHO declared it, so the receipt rebuilt below
                # names the same declaration the session opened with.
                _language_state_of(self, _LANGUAGE_SOURCES)[meta.session_id] = (
                    _recovered_language_source(meta, recovered_bundle.spec.decoding.language_mode)
                )

                session = StreamSession(
                    metadata=meta,
                    redis=_session_redis(self, meta.session_id, lease=claimed_lease),
                )

                # Load pipeline config and models for recovered session — from
                # the bundle registered above.
                pipeline_config = await self._load_pipeline_config(
                    meta.pipeline_id, tenant_id=meta.tenant_id, session_id=meta.session_id
                )

                # One shared assembly for creation AND
                # recovery (recovery previously kept a drifted hand copy).
                # build_speaker_identifier=False: the embedding tracker
                # state is lost on crash.
                runtime = await self._assemble_session_runtime(
                    session_id=meta.session_id,
                    tenant_id=meta.tenant_id,
                    consultation_id=meta.consultation_id,
                    user_id=meta.user_id,
                    sample_rate=meta.sample_rate,
                    pipeline_config=pipeline_config,
                    build_speaker_identifier=False,
                    lease=claimed_lease,
                    provider_overrides=recovered_overrides or None,
                    # A recovered session emits stamped frames
                    # too; `meta.pipeline_id` is the pipeline whose config
                    # was just loaded above.
                    active_pipeline_id=meta.pipeline_id,
                )
                publisher = runtime.publisher
                preprocessor = runtime.preprocessor
                inference_worker = runtime.inference_worker
                vad_service = runtime.vad_service
                asr_pipeline = runtime.asr_pipeline
                # TASK-1184 W8 (#53) — the fresh preprocessor continues the session's audio clock
                # and utterance numbering; from 0 it stamped every final it published over the
                # session's first seconds and reused utterance indices the gateway already holds.
                if isinstance(preprocessor, StreamingPreprocessor):
                    preprocessor.resume_at(
                        elapsed_s=meta.total_duration_seconds,
                        utterance_count=meta.utterance_count,
                    )
                # W8 A2 (F5) — a duplex engine numbers and times its finals itself, from a fresh
                # vendor socket at 0: it continues the session's numbering and clock too.
                if meta.session_id in _duplex_sessions_of(self):
                    _resume_duplex(self, meta.session_id, meta)
                _watermarks_of(self)[meta.session_id] = resume

                session.processed_sample_rate = runtime.target_sr
                # TASK-985 CL-4 — same rule on the recovery path: what
                # LOADED, not what was declared.
                session._vad_active = runtime.vad_service is not None
                # TASK-1004 — the receipt of the engine recovery actually
                # loaded; persisted by the `force_persist` below.
                _commit_language_receipt(
                    self,
                    meta.session_id,
                    _language_state_of(self, _PENDING_LANGUAGE_RECEIPTS).pop(meta.session_id, None),
                    meta,
                )

                # TODO: Replay last ~2 s of audio from Redis Stream to
                # warm VAD state. Deferred — VAD starts cold but
                # stabilizes within 1-2 s of new audio.

                self._register_inference_runtime(session, inference_worker, publisher=publisher)

                # Wire up consumers — the audio consumer
                # group persists its own cursor in Redis, so on recovery the
                # new consumer resumes via XREADGROUP ">" and reclaims the
                # dead consumer's unacked in-flight via XAUTOCLAIM. The
                # persisted last_stream_id is now only the
                # group-create seed used if the group itself was trimmed
                # away; an existing group keeps its Redis-owned cursor.
                last_id = meta.last_stream_id or "0-0"

                consumer = IngestionConsumer(
                    redis=self._redis,
                    session_id=meta.session_id,
                    on_frame=self._make_frame_handler(session, preprocessor),
                    on_batch=self._make_batch_handler(session),
                    last_id=last_id,
                    consumer_name=self._worker_id,
                    lease=claimed_lease,
                    replay_from=resume.stream_id if published is not None else None,
                    on_dispatched=_watermark_noter(self, session),
                )
                # TASK-1184 W8 — resume control at the persisted cursor: from `0-0` a takeover
                # re-ran every command the session ever received (a second FINALIZE, a stale
                # switch).
                control_listener = ControlListener(
                    redis=self._redis,
                    session_id=meta.session_id,
                    on_control=self._make_control_handler(session, preprocessor),
                    last_id=_field_text(data, "last_control_id") or "0-0",
                    on_advance=_control_cursor_persister(self, session),
                )

                # W8 A3 (I3) — a peer took the session over during the rebuild: it is not ours to
                # serve. The cleanup below releases what was acquired, without finalizing.
                if claimed_lease is not None and claimed_lease.lost:
                    raise SessionFencedError(
                        f"session {meta.session_id} was taken over during its rebuild"
                    )
                self._sessions[meta.session_id] = session
                # TASK-1184 W3 (G-4) — a HANDED-OFF session continues its chunk numbering,
                # so this worker's snapshots never overwrite the ones uploaded before it.
                _restore_handoff_chunk_indices(self, meta.session_id, data)
                _recovered_session_ids_of(self).add(meta.session_id)
                self._open_attempt_ledger(meta.session_id, meta.tenant_id, meta.pipeline_id)
                self._apply_dual_capture(session, self._resolve_dual_capture(pipeline_config))
                self._consumers[meta.session_id] = consumer
                self._control_listeners[meta.session_id] = control_listener
                self._publishers[meta.session_id] = publisher
                self._preprocessors[meta.session_id] = preprocessor
                self._attach_segment_outbox(session)
                if published is not None:
                    await _repost_unsettled_finals(self, meta.session_id, data, published)
                self._inference_workers[meta.session_id] = inference_worker

                # Re-arm commit policy on recovery
                recovered_policy = self._make_commit_policy(pipeline_config)
                if recovered_policy is not None:
                    self._commit_policies[meta.session_id] = recovered_policy

                # TASK-1171 AC-13 / AC-14 — rebuild the switch controller, or a
                # recovered session has no auto switch, no PLATFORM_DEFAULTS_OFF
                # report and no duplex failure route. Governance: the persisted
                # effective values, else the spec's (a hash from before TASK-1171).
                # The session resumes on the primary (`meta.pipeline_id`), as the
                # runtime above does.
                recovered_fallback = recovered_bundle.fallback_runtime_key
                if meta.auto_switch_enabled is None:
                    meta.auto_switch_enabled = recovered_bundle.spec.fallback.auto_switch
                if meta.consecutive_failure_threshold is None:
                    meta.consecutive_failure_threshold = (
                        recovered_bundle.spec.fallback.switch_after_consecutive_failures
                    )
                _switch_controllers_of(self)[meta.session_id] = self._make_switch_controller(
                    session_id=meta.session_id,
                    tenant_id=meta.tenant_id,
                    primary_pipeline_id=meta.pipeline_id,
                    fallback_pipeline_id=recovered_fallback,
                    auto_switch_enabled=meta.auto_switch_enabled,
                    consecutive_failure_threshold=meta.consecutive_failure_threshold,
                    platform_defaults_off=meta.platform_defaults_off,
                    platform_defaults_off_reported=meta.platform_defaults_off_reported,
                )

                # W8 A4 (J1) — the awaits since the I3 check (the re-post) can lose the lease
                # too, and `_on_lease_lost` has then removed the session: starting its consumer
                # and listener now would leave them running for a session nobody serves.
                if claimed_lease is not None and claimed_lease.lost:
                    raise SessionFencedError(
                        f"session {meta.session_id} was taken over before its consumers started"
                    )
                await consumer.start()
                await control_listener.start()
                await session.force_persist()
                await _arm_meta_ttl(self, meta.session_id)
                await _index_open_session(self, meta.session_id)

                recovered += 1
                logger.info(
                    "Session recovered",
                    session_id=meta.session_id,
                    tenant_id=meta.tenant_id,
                    last_seq=meta.last_seq,
                    has_vad=vad_service is not None,
                    has_asr=asr_pipeline is not None,
                )
            except Exception as exc:
                logger.error(
                    "Failed to recover session",
                    key=key_str,
                    error=str(exc),
                )
                # W8 A6 (#74) — counted (bounded), unless the lease was lost: then it is the new
                # owner's session, not a failed rebuild.
                if session_id_for_cleanup and not isinstance(exc, SessionFencedError):
                    await _note_recovery_failure(self, meta, data)
                if acquired_capacity_slot:
                    sid = session_id_for_cleanup or key_str.rsplit(":", 1)[-1]
                    await self.remove_session(sid)
                elif session_id_for_cleanup:
                    # Registered a bundle, then failed before claiming a slot.
                    _spec_bundles_of(self).pop(session_id_for_cleanup, None)
                    await self._release_session_lease(session_id_for_cleanup)
            finally:
                if building is not None:
                    _end_local_build(self, building)

        if recovered:
            logger.info("Session recovery complete", recovered_sessions=recovered)

    # ------------------------------------------------------------------
    # Background reaper
    # ------------------------------------------------------------------

    async def _reaper_loop(self) -> None:
        """Periodically finalize sessions that have been idle too long.

        Reaps on ``_audio_idle_timeout_s`` (streaming_audio_idle_timeout_s,
        default 300s), not the 60s ``_session_timeout_s``, so a live consultation
        with a normal speech pause is never finalized out from under the
        clinician. A genuinely dead session (client gone) still crosses the
        audio-idle threshold and is reclaimed on a later scan.

        The same periodic loop re-drives the durable transcript outbox
        (no separate process), so transient-failed transcripts are eventually
        persisted even across worker restarts.
        """
        try:
            while self._running:
                await asyncio.sleep(self._reaper_interval_s)
                await self._reap_expired_sessions(self._audio_idle_timeout_s)
                await self._drain_transcript_outbox()
                await self._drain_segment_outbox()
        except asyncio.CancelledError:
            pass

    async def _drain_segment_outbox(self) -> None:
        """Re-drive parked segment batches (shared Redis hash, any worker)."""

        async def _post(body: dict[str, Any]) -> Any:
            return await self._get_api_client().post_stt_segments(body)

        await drain_segment_outbox(
            self._redis,
            _post,
            worker_id=self._worker_id,
            max_attempts=self._transcript_outbox_max_attempts,
        )

    async def reap_expired_sessions(self, timeout_s: int) -> int:
        """Public helper to reap sessions on-demand."""
        return await self._reap_expired_sessions(timeout_s)

    async def _reap_expired_sessions(self, timeout_s: int) -> int:
        """Finalize sessions with no activity for ``timeout_s`` seconds.

        Returns the number of reaped sessions.
        """
        now = datetime.utcnow()
        to_reap: list[str] = []
        pause_expired: set[str] = set()

        for session_id, active_session in list(self._sessions.items()):
            if active_session.status != SessionStatus.ACTIVE:
                continue
            if active_session.capture_paused:
                # A paused session is silent by design: exempt from the idle
                # reap until the pause itself outlives its limit.
                paused_at = active_session.capture_paused_at
                if paused_at is not None and (now - paused_at).total_seconds() > self._pause_max_s:
                    to_reap.append(session_id)
                    pause_expired.add(session_id)
                continue
            try:
                last = datetime.fromisoformat(active_session.last_activity)
                idle_seconds = (now - last).total_seconds()
                if idle_seconds > timeout_s:
                    to_reap.append(session_id)
            except (ValueError, TypeError):
                continue

        for session_id in to_reap:
            session = self._sessions.get(session_id)
            if session:
                expired = session_id in pause_expired
                logger.info(
                    "Reaping idle session",
                    session_id=session_id,
                    timeout_s=self._pause_max_s if expired else timeout_s,
                    reason="pause_expired" if expired else "audio_idle",
                )
                try:
                    if expired:
                        await self._finalize_pause_expired(session)
                        continue
                    # F-32 / TASK-985 M-04 — one tail flush per session across
                    # all triggers, and a bounded WAIT when another claimed it.
                    await self._run_tail_flush(session, self._preprocessors.get(session_id))
                    # TASK-985 M-23 — the reaper is the one finalizer that both
                    # emits AND stashes, in that order. It pushes back
                    # IMMEDIATELY (below) because it fires precisely when the
                    # gateway is gone: deferring to the stash TTL would lose the
                    # row outright to a pod roll inside that window. The entry
                    # is then kept, marked `pushed_back`, only so a late DELETE
                    # is answered honestly rather than re-emitting.
                    teardown_summary = await self._finalize_session(
                        session, stash_summary=False, outcome="reaped"
                    )
                    # The reaper is the FINALIZER here, which means
                    # the gateway crashed and its removal retries were exhausted:
                    # no removeSession() caller received the DELETE-teardown
                    # response, so the transcribe.stream usage would be lost.
                    # Push the built summary back to the gateway (idempotent on the
                    # session id → a late DELETE never double-bills).
                    if teardown_summary:
                        await self._push_streaming_usage_back(teardown_summary, interrupted=True)
                        self._stash_teardown_summary(session_id, teardown_summary, pushed_back=True)
                        await self._persist_teardown_stash(session_id)
                except Exception as exc:
                    logger.error(
                        "Failed to reap session gracefully; forcing removal",
                        session_id=session_id,
                        error=str(exc),
                    )
                    await self.remove_session(session_id)

        return len(to_reap)

    async def _finalize_pause_expired(self, session: StreamSession) -> None:
        """Finalize a session whose capture pause outlived ``streaming_pause_max_s``.

        ``pause_expired`` precedes the terminal ``closed`` so the client can
        tell this apart from a stop. The gateway is alive here (unlike the idle
        reap), so the summary is stashed for its DELETE rather than pushed back.
        The metric outcome stays ``reaped``: that label set is closed.
        """
        publisher = self._publishers.get(session.session_id)
        if publisher is not None:
            try:
                await publisher.publish_status("pause_expired")
            except Exception as exc:  # noqa: BLE001 — the finalize still runs
                logger.warning(
                    "stt.stream.pause_expired_publish_failed",
                    session_id=session.session_id,
                    error=str(exc),
                )
        await self._run_tail_flush(session, self._preprocessors.get(session.session_id))
        await self._finalize_session(session, outcome="reaped")

    def _stash_teardown_summary(
        self, session_id: str, summary: dict[str, Any], *, pushed_back: bool = False
    ) -> None:
        """Hold a non-HTTP finalizer's summary for the DELETE that follows.

        TASK-985 M-23. Bounded twice — by TTL (checked on the way out of
        :meth:`claim_teardown_summary`, swept by the heartbeat) and by entry
        count, evicting oldest-first. Eviction PUSHES BACK rather than dropping:
        the entry exists because a real consultation was served, so discarding
        it silently is the same ledger hole this method exists to close.

        ``pushed_back`` marks a summary whose finalizer already POSTed it (the
        idle reaper), so neither eviction nor the sweep POSTs it twice.
        """
        ttl_s = float(getattr(self, "_teardown_stash_ttl_s", _TEARDOWN_STASH_TTL_S))
        self._pending_teardown_summaries[session_id] = _StashedTeardown(
            summary=summary,
            expires_at=time.monotonic() + ttl_s,
            pushed_back=pushed_back,
        )
        while len(self._pending_teardown_summaries) > _TEARDOWN_STASH_MAX_ENTRIES:
            # dicts preserve insertion order, so the first key is the oldest.
            evicted_id = next(iter(self._pending_teardown_summaries))
            evicted = self._pending_teardown_summaries.pop(evicted_id)
            logger.warning(
                "stt.stream.teardown_stash_evicted",
                session_id=evicted_id,
                held=len(self._pending_teardown_summaries),
                cap=_TEARDOWN_STASH_MAX_ENTRIES,
            )
            if not evicted.pushed_back:
                # The gateway never came for it, so it never told us whether the
                # session was interrupted — and an abandoned teardown is exactly
                # what `interrupted` means.
                task = asyncio.create_task(
                    self._push_streaming_usage_back(evicted.summary, interrupted=True)
                )
                self._stash_pushback_tasks.add(task)
                task.add_done_callback(self._stash_pushback_tasks.discard)

    def claim_teardown_summary(self, session_id: str) -> dict[str, Any] | None:
        """Pop the stashed teardown summary for ``session_id``, if any.

        Read by ``DELETE /internal/streaming/sessions/{id}`` when the session is
        already gone: instead of answering 204 ("nothing to summarize") it
        answers 200 with the summary the finalizer that ran had no way to
        return. Claiming is destructive so two DELETEs cannot both emit; the
        ledger's idempotency key would dedup anyway, but not trying is better
        than relying on it.
        """
        entry = self._pending_teardown_summaries.pop(session_id, None)
        if entry is None:
            return None
        if time.monotonic() > entry.expires_at:
            logger.warning(
                "stt.stream.teardown_stash_expired_on_claim",
                session_id=session_id,
            )
            return None
        if entry.pushed_back:
            # Already POSTed by its finalizer. Returning it here would be a
            # second emission attempt for the same teardown; the ledger's
            # idempotency key would dedup it, but not trying is better than
            # relying on that.
            logger.info(
                "stt.stream.teardown_stash_already_pushed",
                session_id=session_id,
            )
            return None
        return entry.summary

    async def _sweep_teardown_summaries(self) -> None:
        """Push back teardown summaries no DELETE ever claimed.

        Runs on the worker heartbeat. An expired entry means the gateway never
        came for it — it crashed, or its removal retries were exhausted — which
        is the same situation the reaper's push-back already handles, so it gets
        the same treatment and the same ``interrupted=True`` verdict. The
        ledger's idempotency key is shared across both paths, so a late claim
        after a push-back is a no-op at the ledger, never a double charge.
        """
        now = time.monotonic()
        expired = [
            sid for sid, entry in self._pending_teardown_summaries.items() if now > entry.expires_at
        ]
        for session_id in expired:
            entry = self._pending_teardown_summaries.pop(session_id, None)
            if entry is None or entry.pushed_back:
                continue
            # TASK-1184 W8 (decision c) — a DELETE on ANOTHER pod may have claimed it from Redis.
            # Only a stash still there (taken now, so no pod claims it after) is pushed back; when
            # Redis cannot say, push back — the ledger's idempotency key dedups a double.
            try:
                still_unclaimed = await self._redis.getdel(teardown_stash_key(session_id))
            except Exception as exc:  # noqa: BLE001
                logger.debug(
                    "stt.stream.teardown_stash_check_failed", session_id=session_id, error=str(exc)
                )
                still_unclaimed = "unknown"
            persisted: set[str] = getattr(self, "_task1184_persisted_stashes", set())
            was_shared = session_id in persisted
            persisted.discard(session_id)
            if was_shared and not still_unclaimed:
                continue
            logger.warning(
                "stt.stream.teardown_stash_unclaimed",
                session_id=session_id,
            )
            await self._push_streaming_usage_back(entry.summary, interrupted=True)

    async def _persist_teardown_stash(self, session_id: str) -> None:
        """TASK-1184 W8 (decision c) — copy a stashed summary to ``stt:{<sid>}:teardown``.

        The DELETE that collects it may land on any pod. Same TTL as the local stash, plus a
        margin so this pod's own sweep still finds the key when its local entry expires. Never
        raises: the local stash keeps answering on this pod.
        """
        entry = self._pending_teardown_summaries.get(session_id)
        if entry is None:
            return
        ttl_s = float(getattr(self, "_teardown_stash_ttl_s", _TEARDOWN_STASH_TTL_S))
        margin_s = max(60.0, 3 * float(getattr(self, "_orphan_sweep_interval_s", 10.0)))
        payload = {
            "summary": entry.summary,
            "pushed_back": entry.pushed_back,
            "expires_at_epoch": time.time() + ttl_s,
        }
        try:
            await self._redis.set(
                teardown_stash_key(session_id),
                json.dumps(payload),
                ex=max(1, int(math.ceil(ttl_s + margin_s))),
            )
            persisted: set[str] = getattr(self, "_task1184_persisted_stashes", None) or set()
            self._task1184_persisted_stashes = persisted
            persisted.add(session_id)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "stt.stream.teardown_stash_persist_failed", session_id=session_id, error=str(exc)
            )

    async def claim_teardown_summary_shared(self, session_id: str) -> dict[str, Any] | None:
        """The DELETE's claim, on whichever pod it lands (TASK-1184 W8, decision c).

        Destructive everywhere at once: the Redis copy is taken with GETDEL, so two DELETEs on
        two pods cannot both emit; this pod's local entry is popped too. Expired or already
        pushed-back stashes answer ``None``, exactly as :meth:`claim_teardown_summary`.
        """
        local = self.claim_teardown_summary(session_id)
        try:
            raw = await self._redis.getdel(teardown_stash_key(session_id))
        except Exception as exc:  # noqa: BLE001 — Redis down: the local answer stands
            logger.debug(
                "stt.stream.teardown_stash_claim_failed", session_id=session_id, error=str(exc)
            )
            return local
        if not raw:
            # Redis answered and holds nothing: either there never was a shared copy (its write
            # failed — the local one stands) or another pod's DELETE already claimed it.
            persisted = session_id in getattr(self, "_task1184_persisted_stashes", set())
            getattr(self, "_task1184_persisted_stashes", set()).discard(session_id)
            return None if persisted else local
        getattr(self, "_task1184_persisted_stashes", set()).discard(session_id)
        if local is not None:
            return local
        try:
            stored = json.loads(raw.decode() if isinstance(raw, bytes) else raw)
        except (TypeError, ValueError):
            return None
        if stored.get("pushed_back") or time.time() > float(stored.get("expires_at_epoch", 0)):
            return None
        summary = stored.get("summary")
        return summary if isinstance(summary, dict) else None

    async def _push_streaming_usage_back(
        self, summary: dict[str, Any], *, interrupted: bool = True
    ) -> None:
        """POST a finalizer-built teardown summary to the gateway.

        Best-effort by design: the gateway may still be down (it just crashed),
        so a failure here is logged and dropped — a metering side effect must
        never fail the reaper, and the raw ledger back-rate remains the backstop.
        ``interrupted`` defaults to ``True`` because every caller of this method
        is a path where the gateway did NOT come to collect: a reaped session
        was abandoned, and an unclaimed stash was abandoned by the gateway. A
        short-lived client is fine: these run on a multi-second-or-worse cadence,
        so per-call construction cost is irrelevant.
        """
        settings = get_settings()
        base_url = getattr(settings, "api_gateway_url", "")
        secret = getattr(settings, "api_gateway_key", None)
        api_key = secret.get_secret_value() if secret is not None else ""
        if not base_url or not api_key:
            return
        client = APIGatewayClient(
            base_url, api_key, timeout=getattr(settings, "api_gateway_timeout", 30)
        )
        try:
            await client.record_streaming_usage(summary, interrupted=interrupted)
        except Exception as exc:  # noqa: BLE001 — best-effort metering side effect
            logger.warning(
                "stt.stream.usage_pushback_failed",
                session_id=summary.get("session_id"),
                error=str(exc),
            )
        finally:
            await client.close()

    # ------------------------------------------------------------------
    # Audio snapshot loop
    # ------------------------------------------------------------------

    async def _snapshot_loop(self) -> None:
        """Periodically upload raw PCM chunks for active sessions."""
        try:
            while self._running:
                await asyncio.sleep(self._snapshot_interval_s)
                for session_id, session in list(self._sessions.items()):
                    if session.status != SessionStatus.ACTIVE:
                        continue
                    source = self._snapshot_source(session)
                    if source is None:
                        continue
                    if source == "processed":
                        p_offset = self._processed_chunk_offsets.get(session_id, 0)
                        if p_offset >= len(session.processed_audio_buffer):
                            continue
                    else:
                        offset = self._chunk_offsets.get(session_id, 0)
                        if offset >= len(session.audio_buffer):
                            continue
                    last = self._last_snapshot_at.get(session_id, 0.0)
                    if (time.monotonic() - last) < self._snapshot_interval_s:
                        continue
                    await self._upload_snapshot(session)
        except asyncio.CancelledError:
            pass

    def _snapshot_source(self, session: StreamSession) -> str | None:
        """Which buffer a snapshot may upload, or ``None`` when capture allows neither.

        TASK-1151: processed is preferred, so that uploaded audio matches what was
        actually transcribed, but only when the session captures it.
        """
        capture = self._dual_capture.get(session.session_id) or DualCaptureConfig()
        if capture.capture_processed and len(session.processed_audio_buffer) > 0:
            return "processed"
        return "raw" if capture.capture_raw else None

    async def _upload_snapshot(self, session: StreamSession) -> None:
        """Upload the next PCM chunk of new audio since last snapshot.

        Uploads nothing when the session's capture flags allow neither buffer.
        """
        source = self._snapshot_source(session)
        if source is None:
            return
        try:
            if source == "processed":
                p_offset = self._processed_chunk_offsets.get(session.session_id, 0)
                chunk_data = _pcm_tail(session.processed_audio_buffer, p_offset)
                if not chunk_data:
                    return
                # TASK-1184 W9 (#70) — the raw side up to here is covered by this snapshot,
                # so finalize's raw chunk is only the remainder, not the whole session.
                raw_end = len(session.audio_buffer)
                chunk_idx = self._processed_chunk_indices.get(session.session_id, 0)
                blob = self._get_blob_service()
                await blob.upload_streaming_processed_chunk(
                    chunk_bytes=chunk_data,
                    tenant_id=session.tenant_id,
                    session_id=session.session_id,
                    chunk_index=chunk_idx,
                )
                # W9 — by what was uploaded: audio appended during the await is the next chunk's.
                self._processed_chunk_offsets[session.session_id] = p_offset + len(chunk_data)
                self._processed_chunk_indices[session.session_id] = chunk_idx + 1
                self._chunk_offsets[session.session_id] = raw_end
            else:
                offset = self._chunk_offsets.get(session.session_id, 0)
                chunk_data = _pcm_tail(session.audio_buffer, offset)
                if not chunk_data:
                    return
                chunk_idx = self._chunk_indices.get(session.session_id, 0)
                blob = self._get_blob_service()
                await blob.upload_streaming_raw_chunk(
                    chunk_bytes=chunk_data,
                    tenant_id=session.tenant_id,
                    session_id=session.session_id,
                    chunk_index=chunk_idx,
                )
                self._chunk_offsets[session.session_id] = offset + len(chunk_data)
                self._chunk_indices[session.session_id] = chunk_idx + 1
            self._last_snapshot_at[session.session_id] = time.monotonic()
            await _persist_chunk_indices(self, session.session_id)
            logger.info(
                "Audio chunk uploaded",
                session_id=session.session_id,
                chunk_index=chunk_idx,
                chunk_bytes=len(chunk_data),
            )
        except Exception as exc:
            streaming_recording_upload_failed("chunk")
            logger.warning(
                "Audio chunk upload failed (non-fatal)",
                session_id=session.session_id,
                error=str(exc),
            )

    # ------------------------------------------------------------------
    # Worker heartbeat
    # ------------------------------------------------------------------

    async def _register_worker(self) -> None:
        """Register this worker in Redis with a TTL."""
        key = worker_key(self._worker_id)
        value = {
            "pid": str(os.getpid()),
            "started_at": datetime.utcnow().isoformat(),
            "max_streams": str(self._profile.max_concurrent_streams),
        }
        # TASK-1184 W8 (C-W8-4) — the address the gateway calls this worker on.
        addr = worker_address(self)
        if addr:
            value["addr"] = addr
        await self._redis.hset(key, mapping=value)
        await self._redis.expire(key, self._heartbeat_ttl_s)
        logger.info("Worker registered", worker_id=self._worker_id, key=key)

    async def _unregister_worker(self) -> None:
        """Remove this worker's heartbeat key from Redis."""
        await retire_worker_admission(self)
        key = worker_key(self._worker_id)
        await self._redis.delete(key)
        logger.info("Worker unregistered", worker_id=self._worker_id)

    async def _heartbeat_loop(self) -> None:
        """Beat on a fixed cadence: renew the leases, extend the worker key, re-assert admission.

        TASK-1184 W8 (§1b) — nothing else runs here. The sweeps moved to
        :meth:`_maintenance_loop`: awaited on this loop they delayed the worker key's EXPIRE past
        its TTL under load, and peers took over sessions whose creator was alive (#61).
        """
        last_tick = time.monotonic()
        try:
            while self._running:
                await asyncio.sleep(self._heartbeat_interval_s)
                now = time.monotonic()
                HEARTBEAT_OVERRUN_SECONDS.observe(
                    max(0.0, now - last_tick - float(self._heartbeat_interval_s))
                )
                last_tick = now
                await self._heartbeat_tick()
        except asyncio.CancelledError:
            pass

    async def _heartbeat_tick(self) -> None:
        """One beat: lease renewals FIRST, then the worker key, then admission. Never raises.

        Each step is time-boxed at half the interval, so one slow step cannot starve the next.
        """
        budget = max(0.05, float(self._heartbeat_interval_s) / 2)
        await _bounded("lease_renew", self._renew_session_leases(), budget)
        await _bounded("worker_beat", self._beat_worker_key(), budget)
        await _bounded(
            "admission_beat", heartbeat_session_admission(self, started_at=time.time()), budget
        )

    async def _beat_worker_key(self) -> None:
        """The worker hash (+ ``addr``) and its EXPIRE, in one pipeline."""
        key = worker_key(self._worker_id)
        session_ids = list(self._sessions.keys())
        mapping = {
            "sessions": ",".join(session_ids),
            "active_sessions": str(len(session_ids)),
            "last_heartbeat": datetime.utcnow().isoformat(),
        }
        addr = worker_address(self)
        if addr:
            mapping["addr"] = addr
        await beat_worker_key(self._redis, key, mapping, self._heartbeat_ttl_s)

    async def _maintenance_loop(self) -> None:
        """TASK-1184 W8 (§1b) — the sweeps, every ``orphanSweepIntervalS``, off the heartbeat."""
        try:
            while self._running:
                await asyncio.sleep(float(getattr(self, "_orphan_sweep_interval_s", 10.0)))
                await self._maintenance_tick()
        except asyncio.CancelledError:
            pass

    async def _maintenance_tick(self) -> None:
        """Capacity reconcile, teardown-summary sweep, orphan sweep. One failure skips one step."""
        for step, run in (
            ("capacity_reconcile", self._reconcile_capacity_guard),
            # TASK-985 M-23 — teardown summaries the gateway never claimed.
            ("teardown_sweep", self._sweep_teardown_summaries),
            # TASK-1184 W3 (G-2) — sessions whose worker is gone.
            ("orphan_sweep", self._sweep_orphaned_sessions),
        ):
            try:
                await run()
            except Exception as exc:  # noqa: BLE001 — the next step still runs
                logger.warning(
                    "stt.stream.maintenance_step_failed",
                    step=step,
                    worker_id=self._worker_id,
                    error=str(exc),
                )

    # ------------------------------------------------------------------
    # TASK-1184 W3/W8 — orphan sweep and the per-session owner lease (§5.5, §1a)
    # ------------------------------------------------------------------

    async def _sweep_orphaned_sessions(self) -> None:
        """Take over ACTIVE sessions whose worker's heartbeat is gone. Never raises.

        The same rebuild as start-up recovery; a draining worker takes nothing new on.
        """
        if getattr(self, "_draining", False) or not getattr(self, "_running", False):
            return
        try:
            await self._recover_sessions()
        except Exception as exc:  # noqa: BLE001 — a sweep must never break the loop
            logger.warning(
                "stt.stream.orphan_sweep_failed", worker_id=self._worker_id, error=str(exc)
            )

    def _lease_ttl_ms(self) -> int:
        # The worker heartbeat TTL: a lease lapses exactly when its holder would be presumed dead.
        return int(_lease_ttl_s(self) * 1000)

    async def _claim_session_lease(self, session_id: str) -> int | None:
        """The epoch of a won claim, or ``None`` when another worker holds the session.

        A Redis failure claims nothing: a sweep never rebuilds a session it could not fence.
        """
        try:
            lease = await _claim_lease(self, session_id)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "stt.stream.session_lease_claim_failed", session_id=session_id, error=str(exc)
            )
            return None
        if lease is None:
            return None
        logger.info(
            "stt.stream.session_claimed",
            session_id=session_id,
            worker_id=self._worker_id,
            epoch=lease.epoch,
        )
        return lease.epoch

    async def _renew_session_leases(self) -> None:
        """Renew every held lease in ONE pipeline of single-slot scripts.

        A renewal that comes back moves the lease's local deadline on (from when it was SENT); a
        refused one means another worker holds the session now, and the lease is marked lost —
        which stops the session here without finalizing it (:meth:`_on_lease_lost`). A Redis
        error renews nothing: the deadlines run on, and the consumers stop dispatching at them.
        """
        held = _held_leases_of(self)
        leases = []
        for session_id, lease in list(held.items()):
            if session_id not in self._sessions and session_id not in getattr(
                self, "_creating", ()
            ):
                held.pop(session_id, None)
                continue
            leases.append(lease)
        if not leases:
            return
        try:
            sent_at, results = await renew_session_leases(self._redis, leases)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "stt.stream.session_lease_renew_failed", worker_id=self._worker_id, error=str(exc)
            )
            return
        for lease, result in zip(leases, results, strict=False):
            if isinstance(result, Exception):
                logger.debug(
                    "stt.stream.session_lease_renew_failed",
                    session_id=lease.session_id,
                    error=str(result),
                )
                continue
            if int(result) == 1:
                lease.renewed(sent_at)
                continue
            logger.warning(
                "stt.stream.session_lease_lost",
                session_id=lease.session_id,
                worker_id=self._worker_id,
                epoch=lease.epoch,
            )
            lease.mark_lost()

    async def _on_lease_lost(self, session_id: str, *, reason: str = "lease_lost") -> None:
        """TASK-1184 W8 (§1a) — another worker holds this session: stop serving it, here, now.

        Ingest stops without acknowledging what it did not dispatch (the new owner's first pass
        takes it), control stops, inference is cancelled, and the session is removed LOCALLY:
        nothing is persisted, finalized, uploaded or summarized — the session did not end, it
        moved. Never raises.
        """
        lease = _held_leases_of(self).pop(session_id, None)
        if lease is not None:
            lease.lost = True
        session = self._sessions.get(session_id)
        if session is None:
            return
        logger.warning(
            "stt.stream.session_fenced",
            session_id=session_id,
            worker_id=self._worker_id,
            epoch=lease.epoch if lease is not None else None,
            reason=reason,
        )
        # In memory only: every other finalizer now sees a closed session and stands down.
        session.status = SessionStatus.CLOSED
        try:
            await self.remove_session(session_id, outcome=None)
        except Exception as exc:  # noqa: BLE001
            logger.error(
                "stt.stream.session_fence_cleanup_failed", session_id=session_id, error=str(exc)
            )

    async def _claim_finalize(self, session: StreamSession) -> bool:
        """TASK-1184 W8 (§1a) — ``FINALIZING`` is written only while the lease is ours.

        It gates everything a finalize does that another owner must not also do: the uploads,
        the transcript outbox and the teardown stash. An unfenced session (no lease) finalizes as
        before; a Redis error falls back to the local validity deadline.
        """
        session_id = session.session_id
        lease = _held_leases_of(self).get(session_id)
        if lease is None:
            return True
        if lease.lost:
            return False
        try:
            await _session_redis(self, session_id).hset(
                session_meta_key(session_id), "status", SessionStatus.FINALIZING.value
            )
        except SessionFencedError:
            return False
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "stt.stream.finalize_claim_unknown", session_id=session_id, error=str(exc)
            )
            return lease.valid()
        return True

    async def session_owner(self, session_id: str) -> str | None:
        """The worker holding ``session_id``'s lease, or ``None`` (none, or Redis cannot say)."""
        try:
            return await read_lease_holder(self._redis, session_id)
        except Exception as exc:  # noqa: BLE001
            logger.debug("stt.stream.session_owner_unknown", session_id=session_id, error=str(exc))
            return None

    async def _release_session_lease(self, session_id: str) -> None:
        lease = _held_leases_of(self).pop(session_id, None)
        if lease is None:
            return
        # W8 A3 (I2) — released here: a late fenced write or GET check must not re-hold it at
        # the same epoch (it would block a peer's claim for a TTL and misroute calls).
        lease.lost = True
        try:
            await release_session_lease(self._redis, session_id, self._worker_id, lease.epoch)
        except Exception as exc:  # noqa: BLE001 — the lease lapses on its TTL anyway
            logger.debug(
                "stt.stream.session_lease_release_failed", session_id=session_id, error=str(exc)
            )

    async def _reconcile_capacity_guard(self) -> None:
        """Self-heal leaked capacity slots that are not present in session maps.

        TASK-985 N-1 — a session in CREATION holds a slot and is deliberately
        not yet in ``self._sessions``; it is not a leak, and releasing it
        silently exceeds the cap. ``_creating`` is registered before the
        capacity admission completes, so the reconciler never sees a gap —
        preferred over a time-based grace window, which would have to be longer
        than the slowest cold load to be correct and would mask a real leak for
        that long.
        """
        guard_ids = set(self._capacity_guard.active_session_ids)
        tracked_ids = set(self._sessions.keys())
        # getattr guard, same posture as `_draining`: pre-existing fixtures
        # build managers that predate this set.
        leaked_ids = guard_ids - tracked_ids - set(getattr(self, "_creating", ()))
        if not leaked_ids:
            return

        for leaked_session_id in leaked_ids:
            await self._capacity_guard.release(leaked_session_id)

        logger.warning(
            "Reconciled leaked capacity slots",
            leaked_count=len(leaked_ids),
            leaked_session_ids=sorted(leaked_ids),
        )

    # ------------------------------------------------------------------
    # Diagnostics
    # ------------------------------------------------------------------

    def to_dict(self) -> dict[str, Any]:
        """Snapshot for health/status endpoints."""
        return {
            "worker_id": self._worker_id,
            "draining": self._draining,
            "active_sessions": self.active_session_count,
            "capacity": self._capacity_guard.to_dict(),
            "profile": {
                "platform": self._profile.platform.value,
                "device_name": self._profile.device_name,
                "max_concurrent_streams": self._profile.max_concurrent_streams,
                "asr_device": self._profile.asr_device,
                "asr_max_batch_size": self._profile.asr_max_batch_size,
                "embedding_device": self._profile.embedding_device,
            },
            "sessions": self.list_sessions(),
        }
