"""Redis Streams integration for streaming audio ingestion and result publishing.

Three async components communicate via Redis Streams:

* **IngestionConsumer** — reads ``stt:audio:{session_id}`` with blocking
  ``XREAD`` and dispatches frames to the session manager.
* **ResultPublisher** — writes ``SegmentResult`` entries to
  ``stt:result:{session_id}`` via ``XADD``.
* **ControlListener** — reads ``stt:control:{session_id}`` for
  finalize / pause / cancel commands.

All I/O uses ``redis.asyncio`` for non-blocking operation.
"""

from __future__ import annotations

import asyncio
import uuid
from collections import deque
from collections.abc import Callable, Coroutine, Mapping
from typing import Any

import structlog
from hope_otel.trace_propagation import (
    carrier_from_redis_fields,
    extract_trace_context,
    inject_trace_carrier,
)
from opentelemetry import context as context_api
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import ReadOnlyError
from redis.exceptions import TimeoutError as RedisTimeoutError

from stt.core.config.settings import get_settings
from stt.streaming.log_safe import text_log_fields
from stt.streaming.schemas import (
    AudioFrame,
    SegmentResult,
    SessionControl,
)

logger = structlog.get_logger(__name__)


# ---------------------------------------------------------------------------
# Consumer-group constants
# ---------------------------------------------------------------------------

#: Consumer-group name on every per-session ``stt:audio:{sid}`` stream. Because
#: the stream is per-session, one constant group name is unambiguous — a single
#: group with normally one live consumer (the owning worker). A recovering
#: worker joins the SAME group under a new consumer name and reclaims the dead
#: consumer's in-flight (unacked) entries via ``XAUTOCLAIM``.
AUDIO_CONSUMER_GROUP = "stt-ingest"

#: TASK-1184 W8 — there is no PERIODIC ``XAUTOCLAIM`` any more. It stole a live but slow
#: consumer's in-flight frames after 30 s idle, so two workers decoded one session. Ownership is
#: the fenced lease now (``worker_lease``): only the lease holder consumes, and a new holder takes
#: the previous one's pending entries on its FIRST pass (min-idle 0), in order.

#: Longest wait between GET checks while the local lease deadline has passed but the lease is
#: still ours (the heartbeat is late, not lost).
_LEASE_RECHECK_S = 0.25


def _err_has(exc: Exception, token: str) -> bool:
    """True when a Redis error string carries ``token`` (e.g. BUSYGROUP/NOGROUP)."""
    return token in str(exc).upper()


# ---------------------------------------------------------------------------
# Key helpers
# ---------------------------------------------------------------------------


# TASK-1184 W5b (OD-6, Q-3) — every key of a session carries the session id as its Redis Cluster
# hash tag (``stt:{<sid>}:<kind>``): one slot per session, sessions spread over all slots. The
# gateway's ``stt-stream-keys.ts`` builds the same names; ``tests/contracts/redis-wire-keys.fixture
# .json`` pins both. W5B-LEGACY-KEYS: a session that was live across the deploy keeps its pre-W5b
# names (``stt:<kind>:<sid>``) until it ends — recovery finds its hash under the legacy name and
# registers it here. Delete the registry one release after W5b has been deployed for longer than
# ``streaming_session_metadata_expire_s``.

#: Sessions this process serves under the pre-W5b names (W5B-LEGACY-KEYS).
_LEGACY_KEY_SESSIONS: set[str] = set()

#: The SCAN patterns of every session hash, W5b first: the hash tag, then the legacy name.
SESSION_META_SCAN_PATTERNS: tuple[str, str] = ("stt:{*}:session", "stt:session:*")


def use_legacy_session_keys(session_id: str) -> None:
    """Serve ``session_id`` under the pre-W5b key names (W5B-LEGACY-KEYS)."""
    _LEGACY_KEY_SESSIONS.add(session_id)


def forget_session_keys(session_id: str) -> None:
    """The session ended: drop its legacy registration (no-op for a W5b session)."""
    _LEGACY_KEY_SESSIONS.discard(session_id)


def _session_key(kind: str, session_id: str) -> str:
    if session_id in _LEGACY_KEY_SESSIONS:
        return f"stt:{kind}:{session_id}"
    return f"stt:{{{session_id}}}:{kind}"


def parse_session_meta_key(key: str) -> tuple[str, bool] | None:
    """``(session_id, is_legacy)`` for a session hash key in either layout, else ``None``."""
    if key.startswith("stt:{") and key.endswith("}:session"):
        session_id = key[len("stt:{") : -len("}:session")]
        return (session_id, False) if session_id and "}" not in session_id else None
    if key.startswith("stt:session:"):
        session_id = key[len("stt:session:") :]
        return (session_id, True) if session_id and ":" not in session_id else None
    return None


def audio_stream_key(session_id: str) -> str:
    """Redis key for the audio input stream."""
    return _session_key("audio", session_id)


def result_stream_key(session_id: str) -> str:
    """Redis key for the result output stream."""
    return _session_key("result", session_id)


def control_stream_key(session_id: str) -> str:
    """Redis key for the session control stream."""
    return _session_key("control", session_id)


def session_meta_key(session_id: str) -> str:
    """Redis key for the session metadata hash."""
    return _session_key("session", session_id)


def teardown_stash_key(session_id: str) -> str:
    """TASK-1184 W8 (decision c) — the unclaimed teardown summary, readable by any pod.

    Always the W5b hash-tag form: a stash is written at teardown, after W5b, by STT alone.
    """
    return f"stt:{{{session_id}}}:teardown"


def worker_key(worker_id: str) -> str:
    """Redis key for the worker heartbeat."""
    return f"stt:worker:{worker_id}"


# ---------------------------------------------------------------------------
# IngestionConsumer
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# TASK-1184 W8 A2 (F4/F5) — the published watermark
# ---------------------------------------------------------------------------

#: Hash fields of the resume position, written ONLY with the final they describe (one script).
PUB_STREAM_ID = "pub_stream_id"
PUB_SEQ = "pub_seq"
PUB_AUDIO_S = "pub_audio_s"
PUB_UTTERANCE_COUNT = "pub_utterance_count"

#: Frames remembered between two finals (minutes of audio at 20-80 ms a frame).
_WATERMARK_FRAMES = 20_000


def _stream_id_key(entry_id: str) -> tuple[int, int]:
    ms, _sep, seq = entry_id.partition("-")
    try:
        return int(ms), int(seq or 0)
    except ValueError:
        return 0, 0


def stream_id_min(a: str, b: str) -> str:
    """The earlier of two stream entry ids."""
    return a if _stream_id_key(a) <= _stream_id_key(b) else b


class AudioWatermark:
    """How far a session's audio is decoded AND published: the takeover resume point.

    The ingestion consumer acknowledges a frame when it DISPATCHES it, long before the utterance
    it belongs to is decoded. A worker taking the session over therefore cannot rely on the
    consumer group's pending list: it re-reads the audio stream after this watermark instead.

    ``note`` records each dispatched frame (the session clock at its end, its seq, its entry id).
    ``advance`` is called for every published final: the watermark becomes the last frame that
    ends at or before the final's end (all audio up to there is in a published final — finals are
    published in order), never moving backwards. Its fields go into the session hash in the SAME
    script as the final's XADD.
    """

    def __init__(self, *, stream_id: str, seq: int, audio_s: float, utterance_count: int) -> None:
        self.stream_id = stream_id or "0-0"
        self.seq = int(seq)
        self.audio_s = float(audio_s)
        self.utterance_count = max(0, int(utterance_count))
        self._frames: deque[tuple[float, int, str]] = deque(maxlen=_WATERMARK_FRAMES)

    def note(self, end_s: float, seq: int, entry_id: str) -> None:
        self._frames.append((float(end_s), int(seq), entry_id))

    def advance(self, end_s: float, *, utterance_count: int | None) -> dict[str, str]:
        while self._frames and self._frames[0][0] <= end_s + 1e-6:
            frame_end, seq, entry_id = self._frames.popleft()
            if frame_end >= self.audio_s:
                self.audio_s, self.seq, self.stream_id = frame_end, seq, entry_id
        if utterance_count is not None:
            self.utterance_count = max(self.utterance_count, int(utterance_count))
        return self.fields()

    def fields(self) -> dict[str, str]:
        return {
            PUB_STREAM_ID: self.stream_id,
            PUB_SEQ: str(self.seq),
            PUB_AUDIO_S: str(round(self.audio_s, 4)),
            PUB_UTTERANCE_COUNT: str(self.utterance_count),
        }


def published_position(data: Any) -> AudioWatermark | None:
    """The watermark persisted in a session hash, or ``None`` (a hash from before W8 A2)."""

    def _get(name: str) -> str | None:
        raw = data.get(name)
        if raw is None and isinstance(data, dict):
            raw = data.get(name.encode())
        if isinstance(raw, bytes):
            raw = raw.decode()
        return raw if isinstance(raw, str) and raw != "" else None

    stream_id, seq, audio_s = _get(PUB_STREAM_ID), _get(PUB_SEQ), _get(PUB_AUDIO_S)
    if stream_id is None or seq is None or audio_s is None:
        return None
    try:
        return AudioWatermark(
            stream_id=stream_id,
            seq=int(seq),
            audio_s=float(audio_s),
            utterance_count=int(_get(PUB_UTTERANCE_COUNT) or "0"),
        )
    except ValueError:
        return None


class IngestionConsumer:
    """Asyncio task that reads audio frames from a per-session Redis Stream.

    Reads ``stt:audio:{session_id}`` through a Redis
    **consumer group** (``XREADGROUP`` + ``XACK``), so delivery is
    at-least-once and a worker crash never strands in-flight audio: on
    recovery a new consumer reclaims the dead consumer's pending (unacked)
    entries via ``XAUTOCLAIM``. The stream is per-session, so a single
    constant group (:data:`AUDIO_CONSUMER_GROUP`) with one live consumer is
    the natural single-owner mechanism.

    Parameters
    ----------
    redis:
        ``redis.asyncio.Redis`` client instance.
    session_id:
        The session to consume audio for.
    on_frame:
        Async callback invoked for each decoded ``AudioFrame``.
    on_batch:
        Optional async callback invoked once per processed batch with the
        last processed stream entry ID (used to persist the
        resume position and trim the consumed audio stream). Errors raised by
        the callback are logged and never stop the consumer.
    last_id:
        Stream entry ID the consumer group is CREATED at when it does not yet
        exist (default ``"0-0"`` = deliver from the start). Once the group
        exists, Redis owns the cursor — this is only the create-time seed, so
        a recovered session whose group was lost recreates at its persisted
        position. Ignored (BUSYGROUP) when the group already exists.
    block_ms:
        ``XREADGROUP BLOCK`` timeout in milliseconds (0 = indefinite).
    group_name:
        Consumer-group name (default :data:`AUDIO_CONSUMER_GROUP`).
    consumer_name:
        Unique consumer name within the group (default: generated). The
        session manager passes the worker id so a different worker recovering
        the session reclaims the dead worker's pending via ``XAUTOCLAIM``.
    lease:
        TASK-1184 W8 — the session's :class:`~stt.streaming.worker_lease.SessionLease`.
        Past its local validity deadline nothing fetched is dispatched (the BLOCK is clamped
        to the deadline, then a GET check decides); a lost lease stops the consumer without
        acknowledging anything it did not dispatch, so the new owner's first pass takes it.
        ``None`` = unfenced (no lease could be claimed).
    replay_from:
        TASK-1184 W8 A2 (F4) — a takeover's resume point (:class:`AudioWatermark`). The first
        pass re-reads the stream AFTER this entry, up to what the group already delivered, and
        dispatches it again: those frames were acknowledged at dispatch by the previous owner, but
        their finals were never published. ``None`` = no replay (a fresh session, or a hash from
        before the watermark existed).
    on_dispatched:
        Called with ``(entry_id, frame)`` after each frame is dispatched (the watermark's ``note``).
    """

    def __init__(
        self,
        redis: Any,
        session_id: str,
        on_frame: Callable[[AudioFrame], Coroutine[Any, Any, None]],
        last_id: str = "0-0",
        block_ms: int = 5000,
        on_batch: Callable[[str], Coroutine[Any, Any, None]] | None = None,
        group_name: str = AUDIO_CONSUMER_GROUP,
        consumer_name: str | None = None,
        lease: Any | None = None,
        replay_from: str | None = None,
        on_dispatched: Callable[[str, AudioFrame], None] | None = None,
    ) -> None:
        self._redis = redis
        self._session_id = session_id
        self._on_frame = on_frame
        self._on_batch = on_batch
        self._last_id = last_id
        self._block_ms = block_ms
        self._running = False
        self._task: asyncio.Task[None] | None = None
        self._group_name = group_name
        self._consumer_name = consumer_name or f"consumer-{uuid.uuid4().hex[:8]}"
        # Group-create seed: "0" means "deliver every entry"; a persisted
        # resume cursor (non-"0-0") recreates the group at that point.
        self._group_start_id = last_id if last_id and last_id != "0-0" else "0"
        self._lease = lease
        self._replay_from = replay_from
        self._on_dispatched = on_dispatched
        #: The last entry the replay dispatched: the pending pass only acknowledges up to it.
        self._replayed_through: str | None = None
        # TASK-1184 W3 (G-4) — a drain hand-off: stop at the first utterance boundary.
        self._boundary: Callable[[], bool] | None = None
        self._on_boundary_stop: Callable[[str], Coroutine[Any, Any, None]] | None = None
        self._group_ready = False
        #: W3C trace context the API Gateway stamped on this session's audio
        #: Captured ONCE — see :attr:`trace_context`.
        self._trace_context: Any | None = None

    @property
    def is_running(self) -> bool:
        return self._running

    @property
    def trace_context(self) -> Any | None:
        """The gateway's trace context for this session, or ``None``.

        Captured from the FIRST audio frame that carries a ``traceparent`` and
        then frozen for the life of the consumer. A streaming session is one
        logical operation spanning minutes and tens of frames a second; its
        parent does not change mid-stream, so re-deriving it per frame would
        put propagator work on the clinical audio path to produce the same
        answer. Frozen also means a late frame with a different parent (a
        reconnect racing an XAUTOCLAIM hand-off) cannot re-key a live session's
        telemetry halfway through.

        ``None`` whenever tracing is off anywhere upstream — the gateway then
        writes no ``traceparent`` and this stays the previous behaviour.
        """
        return self._trace_context

    async def start(self) -> None:
        """Start the consumer as a background asyncio task."""
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._run(), name=f"ingestion-{self._session_id}")
        logger.info("IngestionConsumer started", session_id=self._session_id)

    def stop_at_boundary(
        self,
        is_boundary: Callable[[], bool],
        on_stopped: Callable[[str], Coroutine[Any, Any, None]],
    ) -> None:
        """TASK-1184 W3 (G-4) — stop consuming at the first point ``is_boundary()`` holds.

        Checked between batches (so an idle stream stops within one BLOCK) and after every frame.
        At a stop, only the frames already processed are acknowledged: the rest of the batch stays
        PENDING under this consumer, and the worker that takes the session over claims it on its
        first pass (``XAUTOCLAIM``). ``on_stopped(last_id)`` runs as its own task, so it may stop
        this consumer (and remove the session) without awaiting itself.
        """
        self._boundary = is_boundary
        self._on_boundary_stop = on_stopped

    def _boundary_reached(self) -> bool:
        if self._boundary is None:
            return False
        try:
            return bool(self._boundary())
        except Exception as exc:  # noqa: BLE001 — a broken check must not end the stream
            logger.warning(
                "Boundary check failed (ignored)", session_id=self._session_id, error=str(exc)
            )
            return False

    def _stop_at_boundary(self) -> None:
        self._running = False
        callback = self._on_boundary_stop
        self._boundary = None
        self._on_boundary_stop = None
        if callback is not None:
            asyncio.get_running_loop().create_task(
                callback(self._last_id), name=f"handoff-{self._session_id}"
            )
        logger.info(
            "IngestionConsumer stopped at an utterance boundary (hand-off)",
            session_id=self._session_id,
            last_id=self._last_id,
        )

    async def stop(self) -> None:
        """Gracefully stop the consumer."""
        self._running = False
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
        logger.info("IngestionConsumer stopped", session_id=self._session_id)

    async def _ensure_group(self, stream_key: str) -> None:
        """Create the consumer group (idempotent). Swallows BUSYGROUP."""
        try:
            await self._redis.xgroup_create(
                stream_key,
                self._group_name,
                id=self._group_start_id,
                mkstream=True,
            )
            logger.info(
                "Audio consumer group created",
                session_id=self._session_id,
                group=self._group_name,
                start_id=self._group_start_id,
            )
        except Exception as exc:
            if _err_has(exc, "BUSYGROUP"):
                pass  # already exists — Redis owns the cursor
            else:
                logger.warning(
                    "XGROUP CREATE failed (continuing)",
                    session_id=self._session_id,
                    group=self._group_name,
                    error=str(exc),
                )
        self._group_ready = True

    def _capture_trace_context(self, fields: Any) -> None:
        """Latch the gateway's trace context off the first frame that carries one.

        Deliberately cheap on the steady state: once ``_trace_context`` is set
        this returns on the first line, so the per-frame cost after frame 1 is
        one attribute read. Never raises — an unparseable carrier leaves the
        session untraced rather than dropping clinical audio.
        """
        if self._trace_context is not None:
            return
        carrier = carrier_from_redis_fields(fields)
        if not carrier:
            return
        ctx = extract_trace_context(carrier)
        if ctx is None:
            logger.debug(
                "Ignoring unparseable traceparent on audio frame",
                session_id=self._session_id,
            )
            return
        self._trace_context = ctx
        logger.debug("Captured gateway trace context for session", session_id=self._session_id)

    async def _dispatch_frame(self, entry_id: str, fields: Any) -> None:
        """Decode + forward one frame. A bad frame is skipped (logged), never fatal."""
        try:
            self._capture_trace_context(fields)
            frame = AudioFrame.from_redis_dict(fields)
            if self._trace_context is None:
                await self._on_frame(frame)
            else:
                # Attach/detach is two contextvar operations; it runs only once
                # a context exists (i.e. only when tracing is actually on).
                token = context_api.attach(self._trace_context)
                try:
                    await self._on_frame(frame)
                finally:
                    context_api.detach(token)
            if self._on_dispatched is not None:
                self._on_dispatched(entry_id, frame)
        except Exception as exc:
            logger.warning(
                "Failed to process audio frame, skipping",
                session_id=self._session_id,
                entry_id=entry_id,
                error=str(exc),
            )

    async def _ack(self, stream_key: str, ack_ids: list[str]) -> None:
        """XACK processed entries (non-fatal — a redelivery is preferable to a crash)."""
        if not ack_ids:
            return
        try:
            await self._redis.xack(stream_key, self._group_name, *ack_ids)
        except Exception as exc:
            logger.warning(
                "XACK failed (non-fatal)",
                session_id=self._session_id,
                error=str(exc),
            )

    # ------------------------------------------------------------------
    # TASK-1184 W8 — the lease gate
    # ------------------------------------------------------------------

    def _may_dispatch(self) -> bool:
        return self._lease is None or bool(self._lease.valid())

    def _lease_lost(self) -> bool:
        return self._lease is not None and bool(self._lease.lost)

    def _block_for_read(self) -> int:
        """The XREADGROUP BLOCK, clamped so a read never returns after the lease deadline."""
        if self._lease is None:
            return self._block_ms
        remaining_ms = max(1, int(self._lease.remaining_s() * 1000))
        return remaining_ms if self._block_ms <= 0 else min(self._block_ms, remaining_ms)

    async def _recheck_lease(self) -> bool:
        """Past the local deadline: the GET check. ``False`` = the lease is lost (stop).

        Still ours but not long enough to dispatch (the heartbeat is late) → wait a moment and
        let the caller look again; nothing is read meanwhile, so nothing is taken from the
        stream that a new owner would have to find.
        """
        lease = self._lease
        if lease is None:
            return True
        try:
            if await lease.confirm(self._redis):
                return True
        except Exception as exc:  # noqa: BLE001 — unknown is not lost; look again shortly
            logger.debug(
                "stt.stream.lease_recheck_failed", session_id=self._session_id, error=str(exc)
            )
        if lease.lost:
            return False
        await asyncio.sleep(min(_LEASE_RECHECK_S, max(0.01, self._block_ms / 1000.0)))
        return True

    async def _reclaim_pending(self, stream_key: str) -> None:
        """The FIRST pass: take every pending entry of the group (min-idle 0), in order.

        That is this consumer's own unacked entries from before a restart, and the previous
        owner's after a takeover: the lease makes this worker the only consumer, so nothing a
        live owner is still processing can be here. Never repeated (TASK-1184 W8) and never
        fatal.
        """
        try:
            result = await self._redis.xautoclaim(
                stream_key,
                self._group_name,
                self._consumer_name,
                min_idle_time=0,
                start_id="0-0",
                count=100,
            )
        except Exception as exc:
            if _err_has(exc, "NOGROUP"):
                await self._ensure_group(stream_key)
            else:
                logger.debug(
                    "XAUTOCLAIM failed (non-fatal)",
                    session_id=self._session_id,
                    error=str(exc),
                )
            return

        # redis-py >= 4.2 returns [cursor, [(id, fields), ...], [deleted_ids]].
        claimed = result[1] if isinstance(result, (list, tuple)) and len(result) >= 2 else []
        if not claimed:
            return
        ack_ids: list[str] = []
        replayed = self._replayed_through
        for entry_id, fields in claimed:
            eid = entry_id.decode() if isinstance(entry_id, bytes) else entry_id
            if not self._may_dispatch():
                break
            if replayed is not None and stream_id_min(eid, replayed) == eid:
                ack_ids.append(eid)  # W8 A2 — the replay already dispatched it, in order
                continue
            if fields:  # None/empty ⇒ tombstone surfaced by autoclaim; just ack it
                await self._dispatch_frame(eid, fields)
                if self._lease_lost():
                    break
                self._last_id = eid
            ack_ids.append(eid)
        await self._ack(stream_key, ack_ids)
        logger.info(
            "Reclaimed pending audio via XAUTOCLAIM",
            session_id=self._session_id,
            group=self._group_name,
            consumer=self._consumer_name,
            claimed=len(ack_ids),
        )

    async def _delivered_through(self, stream_key: str) -> str:
        """The group's last-delivered id: where the replay stops (``+`` when Redis cannot say)."""
        try:
            for group in await self._redis.xinfo_groups(stream_key):
                name = group.get("name")
                name = name.decode() if isinstance(name, bytes) else name
                if name == self._group_name:
                    last = group.get("last-delivered-id")
                    return last.decode() if isinstance(last, bytes) else str(last)
        except Exception as exc:  # noqa: BLE001 — replay to the end; the seq guard dedups
            logger.debug(
                "stt.stream.replay_bound_unknown", session_id=self._session_id, error=str(exc)
            )
        return "+"

    async def _replay(self, stream_key: str) -> bool:
        """TASK-1184 W8 A2 (F4) — re-dispatch what the previous owner acknowledged but never
        published: every entry after ``replay_from`` up to what the group delivered, in order.

        Nothing is acknowledged here (those entries are acknowledged already, or pending and
        acknowledged by the pending pass). ``False`` = the lease was lost meanwhile (stop).
        """
        start = self._replay_from
        if not start:
            return True
        upper = await self._delivered_through(stream_key)
        replayed = 0
        cursor = f"({start}"
        while self._running:
            try:
                entries = await self._redis.xrange(stream_key, min=cursor, max=upper, count=100)
            except Exception as exc:  # noqa: BLE001 — never fatal: the live stream continues
                logger.warning(
                    "stt.stream.replay_failed", session_id=self._session_id, error=str(exc)
                )
                break
            for entry_id, fields in entries or []:
                eid = entry_id.decode() if isinstance(entry_id, bytes) else entry_id
                while not self._may_dispatch():
                    if not await self._recheck_lease():
                        return False
                await self._dispatch_frame(eid, fields)
                if self._lease_lost():
                    return False
                self._last_id = eid
                self._replayed_through = eid
                replayed += 1
                cursor = f"({eid}"
            if not entries or len(entries) < 100:
                break
        if replayed:
            logger.info(
                "stt.stream.audio_replayed",
                session_id=self._session_id,
                replay_from=start,
                replayed=replayed,
            )
        return True

    async def _run(self) -> None:
        """Main read loop — consumer-group semantics (XREADGROUP + XACK)."""
        stream_key = audio_stream_key(self._session_id)
        await self._ensure_group(stream_key)
        first_pass = True
        try:
            while self._running:
                # TASK-1184 W3 (G-4) — an idle stream reaches its boundary between batches.
                if self._boundary_reached():
                    self._stop_at_boundary()
                    break
                # TASK-1184 W8 — past the lease deadline nothing is read or dispatched.
                if not self._may_dispatch():
                    if not await self._recheck_lease():
                        break
                    continue
                if first_pass:
                    # W8 A2 (F4) — a takeover first re-decodes what was acknowledged but never
                    # published (after the watermark), then takes the pending entries.
                    if not await self._replay(stream_key):
                        break
                    # Our own unacked pending, or the previous owner's: so a worker crash
                    # never strands clinical audio. Once only.
                    await self._reclaim_pending(stream_key)
                    first_pass = False
                    if self._lease_lost():
                        break

                try:
                    entries = await self._redis.xreadgroup(
                        self._group_name,
                        self._consumer_name,
                        {stream_key: ">"},
                        count=100,
                        block=self._block_for_read(),
                    )
                except RedisTimeoutError:
                    # A redis-py socket_timeout shorter than BLOCK surfaces here
                    # every time the block elapses on a SILENT stream (a speech
                    # pause, or the quiet tail while the session finalizes). No
                    # entry was delivered, so it is BENIGN — treat it exactly like
                    # an empty read and re-issue immediately. The consumer-group
                    # ">" cursor is server-side and intact, so a later frame
                    # (including the terminal one) is still delivered; nothing is
                    # lost. Deliberately NOT the fatal-error path below: no error
                    # spam, no 1s backoff. (The committed client sets no
                    # socket_timeout; this keeps the reader correct under any that
                    # an operator/env injects — see _runtime.initialize_streaming.)
                    continue
                except Exception as exc:
                    if _err_has(exc, "NOGROUP"):
                        # Stream/group was trimmed away — recreate and retry.
                        await self._ensure_group(stream_key)
                        continue
                    logger.error(
                        "XREADGROUP failed, retrying",
                        session_id=self._session_id,
                        error=str(exc),
                    )
                    await asyncio.sleep(1)
                    continue

                if not entries:
                    continue  # timeout, no new entries

                # entries format: [[stream_name, [(entry_id, fields), ...]]]
                processed_any = False
                stop_batch = False
                at_boundary = False
                ack_ids: list[str] = []
                for _stream_name, messages in entries:
                    for entry_id, fields in messages:
                        eid = entry_id.decode() if isinstance(entry_id, bytes) else entry_id
                        # TASK-1184 W8 — past the deadline the rest of the batch stays PENDING
                        # (unacked): the next owner's first pass takes it, in order.
                        if not self._may_dispatch():
                            stop_batch = True
                            break
                        await self._dispatch_frame(eid, fields)
                        if self._lease_lost():
                            # Its writes were fenced: not acked, the new owner redoes it.
                            stop_batch = True
                            break
                        # Advance + ack unconditionally: a permanently bad frame
                        # is skipped (logged) but still acked so it never poisons
                        # the group's pending list.
                        self._last_id = eid
                        ack_ids.append(eid)
                        processed_any = True
                        # TASK-1184 W3 (G-4) — stop mid-batch at a boundary; the rest stays pending.
                        if self._boundary_reached():
                            at_boundary = True
                            break
                    if at_boundary or stop_batch:
                        break

                await self._ack(stream_key, ack_ids)

                # Report the batch position for resume
                # tracking and audio stream trimming. Never fatal.
                if processed_any and self._on_batch is not None and not self._lease_lost():
                    try:
                        await self._on_batch(self._last_id)
                    except Exception as exc:
                        logger.warning(
                            "on_batch callback failed (non-fatal)",
                            session_id=self._session_id,
                            last_id=self._last_id,
                            error=str(exc),
                        )
                if at_boundary:
                    self._stop_at_boundary()
                    break
                if self._lease_lost():
                    break
        except asyncio.CancelledError:
            logger.debug("IngestionConsumer cancelled", session_id=self._session_id)
        finally:
            self._running = False


# ---------------------------------------------------------------------------
# ResultPublisher
# ---------------------------------------------------------------------------

#: TASK-1184 W8 F2 — the wait between attempts at a final the store did not take: (first, cap),
#: doubling. Not tuning: it only paces reconnects to a Redis that is down or loading its AOF.
_RESULT_RETRY_BACKOFF_S: tuple[float, float] = (0.1, 2.0)

#: TASK-1184 W8 F2 — finals remembered for the AOF-tail check. A kill -9 under ``appendfsync
#: everysec`` loses a SUFFIX of about a second of writes; 16 finals is about a minute of speech.
_RECENT_FINALS = 16


def _is_transient_store_error(exc: BaseException) -> bool:
    """A write the store may take on the next attempt: the connection is gone (reset, refused,
    timed out), Redis is replaying its AOF (``LOADING`` is a ``BusyLoadingError``, a
    ``ConnectionError``), or a just-demoted primary refuses writes. A refused fenced write
    (:class:`~stt.streaming.worker_lease.SessionFencedError`) and every other error are not."""
    return isinstance(exc, RedisConnectionError | RedisTimeoutError | ReadOnlyError | OSError)


class _WrittenFinal:
    """A final on the result stream, kept to re-send it if the store loses it (see
    :meth:`ResultPublisher._restore_lost_finals`). ``fields`` and ``marks`` are the ones first
    written, so a re-send is byte-identical and moves the watermark to the same place."""

    __slots__ = ("entry_id", "fields", "marks")

    def __init__(
        self, entry_id: str, fields: dict[str, str], marks: Mapping[str, str] | None
    ) -> None:
        self.entry_id = entry_id
        self.fields = fields
        self.marks = marks


async def _xadd_with_marks(
    redis: Any,
    key: str,
    fields: Mapping[str, Any],
    *,
    maxlen: int,
    hash_key: str,
    marks: Mapping[str, str],
) -> Any:
    """The final's XADD and its watermark HSET together: one fenced script on a session client
    (``FencedSessionRedis.xadd_with_marks``), else two plain writes."""
    if getattr(type(redis), "xadd_with_marks", None) is not None:
        return await redis.xadd_with_marks(
            key, fields, maxlen=maxlen, hash_key=hash_key, marks=marks, guard_field=PUB_AUDIO_S
        )
    entry_id = await redis.xadd(key, dict(fields), maxlen=maxlen, approximate=True)
    await redis.hset(hash_key, mapping=dict(marks))
    return entry_id


class ResultPublisher:
    """Publishes transcription results to ``stt:result:{session_id}``.

    Every ``XADD`` carries an approximate ``MAXLEN`` so the
    result stream stays bounded DURING an active session (previously it grew
    unbounded until the post-close ``EXPIRE``). The bound is high enough that
    a keeping-up reader never misses a result; overflowed finals remain in the
    durable transcript (the clinical system of record) rather than only in the
    ephemeral stream.

    Parameters
    ----------
    redis:
        ``redis.asyncio.Redis`` client instance.
    session_id:
        Target session.
    maxlen:
        Approximate ``MAXLEN`` for the result stream. ``None`` resolves from
        ``settings.streaming_result_stream_maxlen``.
    """

    def __init__(
        self,
        redis: Any,
        session_id: str,
        maxlen: int | None = None,
        watermark: Callable[[SegmentResult], Mapping[str, str] | None] | None = None,
    ) -> None:
        self._redis = redis
        self._session_id = session_id
        self._maxlen = maxlen
        #: TASK-1184 W8 A2 (F5) — the resume position a final carries into the session hash,
        #: written in the same script as its XADD (see :class:`AudioWatermark`).
        self._watermark = watermark
        # TASK-1048 — reasons already reported on this session (see publish_degraded_once).
        self._degraded_reasons: set[str] = set()
        # TASK-1184 W8 (#53) — the tail guard: the end of the last `segment` final published, and
        # whether the session's tail flush has started (see `begin_tail`).
        self._last_final_end: float | None = None
        self._tail_started = False
        # TASK-1184 W8 F2 — a final is written at least once, in order (see `publish`).
        self._recent_finals: deque[_WrittenFinal] = deque(maxlen=_RECENT_FINALS)
        self._final_lock = asyncio.Lock()
        #: A final is being retried: partials stay off the stream until it lands.
        self._holding_final = False

    def begin_tail(self) -> None:
        """The session's tail flush starts: from now on only the open utterance may be finalized.

        A ``segment`` final whose start lies before the end of the last final already published is
        dropped (``stt.stream.tail_final_overlap_dropped``): the client already holds that audio.
        """
        self._tail_started = True

    def _overlaps_tail(self, result: SegmentResult) -> bool:
        if not (self._tail_started and result.is_final and result.result_type == "segment"):
            return False
        return self._last_final_end is not None and result.start_time < self._last_final_end - 1e-6

    def _resolve_maxlen(self) -> int:
        if self._maxlen is not None:
            return self._maxlen
        return get_settings().streaming_result_stream_maxlen

    @staticmethod
    def _with_trace(fields: dict[str, str]) -> dict[str, str]:
        """Stamp the CURRENT trace context onto an outbound result entry.

        The result stream is the return leg: the API Gateway reads it and
        relays to the browser, so without this the gateway's work on a
        transcript is an orphan trace even when the inbound leg was continued.

        Volume here is per-utterance/partial (single-digit per second), not
        per audio frame, so injecting per entry is affordable AND correct — the
        producing span genuinely differs between utterances.

        No-op when tracing is off: :func:`inject_trace_carrier` returns ``{}``
        and the entry is byte-identical to the previous behaviour.
        """
        carrier = inject_trace_carrier()
        if not carrier:
            return fields
        fields.update(carrier)
        return fields

    async def publish(self, result: SegmentResult) -> str | None:
        """Write a ``SegmentResult`` to the result stream.

        Returns the Redis Stream entry ID (``None`` when nothing was written).

        TASK-1184 W8 F2 — a ``segment`` final is written AT LEAST ONCE and IN ORDER. E-19 lost 24
        finals to a Valkey ``kill -9``: each one's XADD failed while Redis was down or loading, the
        caller logged and dropped it, and the next final moved the watermark past it, so nobody
        ever re-decoded it. Now:

        * a transient failure holds the final and retries it (backing off) until it lands. A lost
          lease ends the retry with :class:`SessionFencedError`: the new owner re-decodes the
          utterance from the watermark, which only a written final advances;
        * before each final, the finals written just before it are checked on the stream, and
          any the store lost with its un-fsynced AOF tail are re-sent first, with their marks;
        * while a final is held, partials are not written (they would overtake it).

        A re-send of a final that did survive is byte-identical; the gateway gives it its first
        ``seq`` (the re-emission guard), so the client sees it once.
        """
        if not result.text or not result.text.strip():
            return None
        if self._overlaps_tail(result):
            logger.warning(
                "stt.stream.tail_final_overlap_dropped",
                session_id=self._session_id,
                start_time=result.start_time,
                end_time=result.end_time,
                last_final_end=self._last_final_end,
            )
            return None
        key = result_stream_key(self._session_id)
        is_segment_final = result.is_final and result.result_type == "segment"
        if not result.is_final and self._holding_final:
            logger.debug("stt.stream.partial_held_behind_final", session_id=self._session_id)
            return None
        # Computed ONCE: `advance` moves the in-memory watermark, and a retry must carry the
        # marks of this final, not of a later call.
        marks = (
            self._watermark(result) if self._watermark is not None and is_segment_final else None
        )
        fields = self._with_trace(result.to_redis_dict())
        if is_segment_final:
            async with self._final_lock:
                entry_id_str = await self._write_final(key, fields, marks)
            self._last_final_end = max(self._last_final_end or 0.0, result.end_time)
        else:
            entry_id_str = await self._write(key, fields, marks)
        logger.debug(
            "Result published",
            session_id=self._session_id,
            entry_id=entry_id_str,
            **text_log_fields("text", result.text),
        )
        return entry_id_str

    async def _write(
        self, key: str, fields: dict[str, str], marks: Mapping[str, str] | None
    ) -> str:
        if marks:
            entry_id = await _xadd_with_marks(
                self._redis,
                key,
                fields,
                maxlen=self._resolve_maxlen(),
                hash_key=session_meta_key(self._session_id),
                marks=marks,
            )
        else:
            entry_id = await self._redis.xadd(
                key, fields, maxlen=self._resolve_maxlen(), approximate=True
            )
        return entry_id.decode() if isinstance(entry_id, bytes) else str(entry_id)

    async def _write_final(
        self, key: str, fields: dict[str, str], marks: Mapping[str, str] | None
    ) -> str:
        """Write one final, retrying a transient failure until it lands (caller holds the lock)."""
        first, cap = _RESULT_RETRY_BACKOFF_S
        attempts = 0
        try:
            while True:
                try:
                    await self._restore_lost_finals(key)
                    entry_id = await self._write(key, fields, marks)
                    break
                except Exception as exc:
                    if not _is_transient_store_error(exc):
                        raise
                    attempts += 1
                    self._holding_final = True
                    if attempts == 1 or attempts % 10 == 0:
                        logger.warning(
                            "stt.stream.final_publish_retrying",
                            session_id=self._session_id,
                            attempts=attempts,
                            error_type=type(exc).__name__,
                        )
                    await asyncio.sleep(min(cap, first * (2 ** min(attempts - 1, 16))))
        finally:
            self._holding_final = False
        if attempts:
            logger.info(
                "stt.stream.final_published_after_retry",
                session_id=self._session_id,
                attempts=attempts,
            )
        self._recent_finals.append(_WrittenFinal(entry_id, fields, marks))
        return entry_id

    async def _restore_lost_finals(self, key: str) -> None:
        """Re-send, in order, the recent finals the store no longer holds.

        A Redis restart that replays a partial AOF loses a SUFFIX of the writes, so the newest
        final still on the stream proves every earlier one is there too: the walk stops at the
        first one found. Nothing lost costs one ``XRANGE`` of one entry.
        """
        missing: list[_WrittenFinal] = []
        for written in reversed(self._recent_finals):
            if await self._redis.xrange(key, min=written.entry_id, max=written.entry_id, count=1):
                break
            missing.append(written)
        if not missing:
            return
        logger.warning(
            "stt.stream.lost_finals_resent",
            session_id=self._session_id,
            count=len(missing),
        )
        for written in reversed(missing):
            written.entry_id = await self._write(key, written.fields, written.marks)

    async def publish_error(self, error_message: str, *, code: str | None = None) -> str:
        """Publish an error entry to the result stream.

        ``code`` (TASK-1169, e.g. ``PLATFORM_DEFAULTS_OFF``) is added only when given;
        the gateway bridge relays it as the frame's code.
        """
        key = result_stream_key(self._session_id)
        fields = {"type": "error", "message": error_message}
        if code is not None:
            fields["code"] = code
        entry_id = await self._redis.xadd(
            key,
            self._with_trace(fields),
            maxlen=self._resolve_maxlen(),
            approximate=True,
        )
        entry_id_str = entry_id.decode() if isinstance(entry_id, bytes) else entry_id
        return entry_id_str

    async def publish_status(self, status: str, *, audio_offset_ms: int | None = None) -> str:
        """Publish a status update (e.g. 'finalizing', 'closed') to the result stream.

        ``audio_offset_ms`` (capture ``paused`` / ``capturing``) is the session's
        audio clock at that moment, in session-relative milliseconds; omitted
        from the entry when not given, so every other status is unchanged.
        """
        key = result_stream_key(self._session_id)
        fields = {"type": "status", "status": status}
        if audio_offset_ms is not None:
            fields["audioOffsetMs"] = str(int(audio_offset_ms))
        # TASK-1184 W8 F2 — a final lost with the AOF tail goes out before the status: after a
        # terminal status the gateway stops reading.
        async with self._final_lock:
            await self._restore_lost_finals(key)
        entry_id = await self._redis.xadd(
            key,
            self._with_trace(fields),
            maxlen=self._resolve_maxlen(),
            approximate=True,
        )
        entry_id_str = entry_id.decode() if isinstance(entry_id, bytes) else entry_id
        return entry_id_str

    async def publish_degraded(
        self,
        *,
        reason: str,
        utterance_index: int | None = None,
    ) -> str:
        """TASK-946 — publish a ``status: degraded`` result carrying a machine-readable
        ``reason``.

        Reuses the ``status`` result type, exactly as :meth:`publish_provider_switched`
        does, so the gateway forwards it as the existing ``status`` frame with ZERO
        protocol change — the bridge already projects ``reason`` and ``utterance_index``
        onto the client-facing status message. Clients that do not know the value see a
        status they can ignore, which is the point of not inventing a frame type.

        Carries NO text: the result stream is PHI-bearing and this is a control signal.
        The first (and so far only) caller is the script tripwire in
        :class:`~stt.streaming.inference.StreamingInferenceWorker`, which sends it once
        per session with ``reason="script_mismatch"``.
        """
        fields: dict[str, str] = {
            "type": "status",
            "status": "degraded",
            "reason": reason,
        }
        if utterance_index is not None:
            fields["utterance_index"] = str(utterance_index)
        entry_id = await self._redis.xadd(
            result_stream_key(self._session_id),
            self._with_trace(fields),
            maxlen=self._resolve_maxlen(),
            approximate=True,
        )
        return entry_id.decode() if isinstance(entry_id, bytes) else entry_id

    async def publish_degraded_once(self, reason: str, utterance_index: int | None = None) -> bool:
        """TASK-1048 — publish ``status: degraded`` for *reason* at most once per session.

        An optional stage that cannot run switches itself off and says so; it never fails
        the session. This wrapper is the single place that guarantees both halves: a reason
        is de-duplicated per session, and a Redis failure is logged, never raised.
        Returns ``True`` when a frame was actually published.
        """
        if reason in self._degraded_reasons:
            return False
        self._degraded_reasons.add(reason)
        try:
            await self.publish_degraded(reason=reason, utterance_index=utterance_index)
        except Exception as exc:  # noqa: BLE001 — a status frame never fails the session
            logger.warning(
                "stt.stream.degraded_publish_failed",
                session_id=self._session_id,
                reason=reason,
                error=str(exc),
            )
            return False
        return True

    async def publish_denoise_degraded(self, *, engine: str, reason: str, detail: str = "") -> str:
        """Publish a ``denoise_degraded`` status result (TASK-1030, OD-2).

        The session's selected denoise engine could not run, so it transcribes
        WITHOUT denoise. Rides the existing ``status`` result type — the gateway
        relays it as a ``status`` WS frame with zero protocol change — so the
        client can see that its audio is not being denoised and why.
        """
        fields: dict[str, str] = {
            "type": "status",
            "status": "denoise_degraded",
            "engine": engine,
            "reason": reason,
            "detail": detail,
        }
        key = result_stream_key(self._session_id)
        entry_id = await self._redis.xadd(
            key,
            self._with_trace(fields),
            maxlen=self._resolve_maxlen(),
            approximate=True,
        )
        return entry_id.decode() if isinstance(entry_id, bytes) else entry_id

    async def publish_provider_switched(
        self,
        *,
        from_pipeline: str,
        to_pipeline: str,
        reason: str,
        active: str = "fallback",
        utterance_index: int | None = None,
        language_resolution: str | None = None,
    ) -> str:
        """Publish a ``provider_switched`` status result.

        Reuses the ``status`` result type so the API gateway forwards it as the
        existing ``status`` WS frame with ZERO protocol changes; the client
        distinguishes it by ``status == 'provider_switched'``. Carries the
        from/to pipeline ids, the trigger reason (``auto``|``user``), and the
        utterance ordinal at which the swap happened so the UI can correlate.

        ``active`` names the now-live engine (``'primary'`` or
        ``'fallback'``); ``is_fallback`` is the boolean convenience flag. Both
        are carried so clients can tell which engine is live in BOTH directions
        of a switch (the switch is now bidirectional for user requests). The
        gateway maps ``is_fallback`` → the client ``isFallback`` field.

        TASK-1004 — ``language_resolution`` is the JSON-encoded
        ``LanguageResolution`` receipt of the engine that just took over (the
        language parameters it actually applied), omitted when there is none.
        """
        fields: dict[str, str] = {
            "type": "status",
            "status": "provider_switched",
            "from_pipeline": from_pipeline,
            "to_pipeline": to_pipeline,
            "reason": reason,
            "active": active,
            "is_fallback": "1" if active == "fallback" else "0",
        }
        if utterance_index is not None:
            fields["utterance_index"] = str(utterance_index)
        if language_resolution:
            fields["language_resolution"] = language_resolution
        key = result_stream_key(self._session_id)
        entry_id = await self._redis.xadd(
            key,
            self._with_trace(fields),
            maxlen=self._resolve_maxlen(),
            approximate=True,
        )
        return entry_id.decode() if isinstance(entry_id, bytes) else entry_id


# ---------------------------------------------------------------------------
# ControlListener
# ---------------------------------------------------------------------------


class ControlListener:
    """Asyncio task that listens for session control commands.

    Reads from ``stt:control:{session_id}`` and invokes the appropriate
    callback when a control command is received.

    Parameters
    ----------
    redis:
        ``redis.asyncio.Redis`` client instance.
    session_id:
        The session to listen for control commands.
    on_control:
        Async callback invoked for each decoded ``SessionControl``.
    last_id:
        Redis Stream entry ID to resume from (default ``"0-0"``).
    block_ms:
        ``XREAD BLOCK`` timeout in milliseconds.
    on_advance:
        TASK-1184 W8 — called with each entry id once it is handled, so the session persists
        ``last_control_id`` and a worker taking it over resumes there instead of replaying every
        command from ``0-0``. Never fatal.
    """

    def __init__(
        self,
        redis: Any,
        session_id: str,
        on_control: Callable[[SessionControl], Coroutine[Any, Any, None]],
        last_id: str = "0-0",
        block_ms: int = 5000,
        on_advance: Callable[[str], Coroutine[Any, Any, None]] | None = None,
    ) -> None:
        self._redis = redis
        self._session_id = session_id
        self._on_control = on_control
        self._on_advance = on_advance
        self._last_id = last_id or "0-0"
        self._block_ms = block_ms
        self._running = False
        self._task: asyncio.Task[None] | None = None

    @property
    def is_running(self) -> bool:
        return self._running

    async def start(self) -> None:
        """Start the listener as a background asyncio task."""
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._run(), name=f"control-{self._session_id}")
        logger.info("ControlListener started", session_id=self._session_id)

    async def stop(self) -> None:
        """Gracefully stop the listener."""
        self._running = False
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
        logger.info("ControlListener stopped", session_id=self._session_id)

    async def _handle_entry(self, entry_id: Any, fields: Any) -> None:
        """Decode one control entry and invoke the callback under its trace context.

        Unlike the audio stream, the control stream is low volume (a handful of
        entries per session), and each command is a DISTINCT caller action —
        a user-requested engine switch is not the same operation as the
        finalize that ends the session. So the context is extracted per entry
        rather than latched, and the callback runs under it so the work the
        command triggers joins the caller's trace.

        Extraction failure is not fatal: the command is still executed, just
        untraced.
        """
        control = SessionControl.from_redis_dict(fields)
        logger.info(
            "Control command received",
            session_id=self._session_id,
            action=control.action.value,
        )
        ctx = extract_trace_context(carrier_from_redis_fields(fields))
        if ctx is None:
            await self._on_control(control)
            return
        token = context_api.attach(ctx)
        try:
            await self._on_control(control)
        finally:
            context_api.detach(token)

    async def _run(self) -> None:
        """Main read loop for control commands."""
        stream_key = control_stream_key(self._session_id)
        try:
            while self._running:
                try:
                    entries = await self._redis.xread(
                        {stream_key: self._last_id},
                        count=10,
                        block=self._block_ms,
                    )
                except RedisTimeoutError:
                    # Benign: a socket_timeout shorter than BLOCK elapsed on a
                    # quiet control stream. Re-issue with the same last_id — a
                    # finalize/cancel that arrives later is still read (XREAD
                    # returns everything after last_id). Not an error, no backoff;
                    # otherwise the 1s backoff + error spam would delay the very
                    # finalize command that ends the session. See the twin catch
                    # in IngestionConsumer._run.
                    continue
                except Exception as exc:
                    logger.error(
                        "Control XREAD failed, retrying",
                        session_id=self._session_id,
                        error=str(exc),
                    )
                    await asyncio.sleep(1)
                    continue

                if not entries:
                    continue

                for _stream_name, messages in entries:
                    for entry_id, fields in messages:
                        try:
                            await self._handle_entry(entry_id, fields)
                        except Exception as exc:
                            logger.warning(
                                "Failed to process control command, skipping",
                                session_id=self._session_id,
                                entry_id=entry_id,
                                error=str(exc),
                            )
                        finally:
                            # Always advance to avoid poisoning the stream.
                            self._last_id = (
                                entry_id.decode() if isinstance(entry_id, bytes) else entry_id
                            )
                        if self._on_advance is not None:
                            try:
                                await self._on_advance(self._last_id)
                            except Exception as exc:  # noqa: BLE001 — a cursor is not a command
                                logger.debug(
                                    "Control cursor persist failed (non-fatal)",
                                    session_id=self._session_id,
                                    error=str(exc),
                                )
        except asyncio.CancelledError:
            logger.debug("ControlListener cancelled", session_id=self._session_id)
        finally:
            self._running = False


# ---------------------------------------------------------------------------
# Audio Stream helpers (XADD with MAXLEN trimming)
# ---------------------------------------------------------------------------


async def xadd_audio_frame(
    redis: Any,
    session_id: str,
    frame: AudioFrame,
    maxlen: int | None = None,
) -> str:
    """Write an audio frame to the session's audio stream with trimming.

    Uses ``XADD ... MAXLEN ~ {maxlen}`` to keep the stream bounded.
    The ``~`` (approximate) flag lets Redis optimise by trimming in
    blocks rather than entry-by-entry.

    The default (``settings.streaming_audio_stream_maxlen``)
    is the SINGLE source of truth for the audio-stream bound and is kept equal
    to the TS gateway bridge's ``XADD MAXLEN`` (the sole production writer of
    ``stt:audio``); this helper's only caller is the test suite.

    Parameters
    ----------
    redis:
        ``redis.asyncio.Redis`` client instance.
    session_id:
        Target session.
    frame:
        The audio frame to write.
    maxlen:
        Approximate max entries to retain (default from settings).

    Returns
    -------
    str:
        The Redis Stream entry ID.
    """
    if maxlen is None:
        maxlen = get_settings().streaming_audio_stream_maxlen
    key = audio_stream_key(session_id)
    entry_id = await redis.xadd(
        key,
        frame.to_redis_dict(),
        maxlen=maxlen,
        approximate=True,
    )
    return entry_id.decode() if isinstance(entry_id, bytes) else entry_id
