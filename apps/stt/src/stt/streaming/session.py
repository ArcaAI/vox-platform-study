"""StreamSession — Redis-backed streaming session with two-tier persistence.

**Tier 1 (Redis Hash)** — durable metadata persisted every N seconds via
:meth:`persist_if_needed`. Survives process restarts.

**Tier 2 (in-memory)** — ephemeral state (RNNoise, VAD, ring buffer,
current utterance) that is rebuilt on recovery by replaying the last ~2 s
of audio from the Redis Stream.

This module only contains the session *data object* and its persistence
logic.  Session *lifecycle* orchestration (create, recovery, reaping) is
in :mod:`stt.streaming.session_manager`.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from datetime import datetime
from typing import Any

import structlog

from stt.core.config.settings import get_settings
from stt.core.metrics import StreamClock
from stt.streaming.redis_streams import (
    audio_stream_key,
    control_stream_key,
    result_stream_key,
    session_meta_key,
)
from stt.streaming.schemas import (
    SegmentResult,
    SessionMetadata,
    SessionStatus,
)

logger = structlog.get_logger(__name__)

_OVERFLOW_THROTTLE_S = 30.0

# F-28: defensive caps on the append-only `StreamSession.results` buffer.
# Finals accumulate for the lifetime of the session with no eviction (they
# back the durable transcript), so a pathological/runaway session could grow
# it unbounded. WARN once past this many finals (still fully served);
# refuse to append past the hard cap (protects process memory) — durable
# transcript correctness is preserved up to the cap.
_RESULTS_WARN_THRESHOLD = 10_000
_RESULTS_HARD_CAP = 50_000


class StreamSession:
    """State for a single real-time streaming session.

    Holds both Tier-1 (Redis-persisted) and Tier-2 (in-memory) state.
    The ``redis`` parameter is an ``redis.asyncio.Redis`` instance used
    for persistence.

    Parameters
    ----------
    metadata:
        Tier-1 metadata (restored from Redis on recovery, or freshly
        created for a new session).
    redis:
        Async Redis client for Tier-1 persistence.
    persist_interval_s:
        Minimum seconds between Tier-1 writes (default from settings).
    """

    def __init__(
        self,
        metadata: SessionMetadata,
        redis: Any,  # redis.asyncio.Redis — Any to avoid import at module level
        persist_interval_s: float | None = None,
        result_stream_expire_s: int | None = None,
        session_metadata_expire_s: int | None = None,
    ) -> None:
        self._metadata = metadata
        self._redis = redis

        # Resolve defaults from settings once at construction time so that
        # methods like ``close()`` never need to call ``get_settings()``
        # (which can fail in unit tests if env vars are not perfectly set).
        try:
            _settings = get_settings()
            _default_persist = _settings.streaming_session_persist_interval_s
            _default_stream_ttl = _settings.streaming_result_stream_expire_s
            _default_meta_ttl = _settings.streaming_session_metadata_expire_s
            _default_max_audio = _settings.streaming_max_audio_buffer_bytes
        except Exception:
            _default_persist = 5.0
            _default_stream_ttl = 3600
            _default_meta_ttl = 86400
            _default_max_audio = 500_000_000

        self._persist_interval_s = (
            persist_interval_s if persist_interval_s is not None else _default_persist
        )
        self._result_stream_expire_s = (
            result_stream_expire_s if result_stream_expire_s is not None else _default_stream_ttl
        )
        self._session_metadata_expire_s = (
            session_metadata_expire_s
            if session_metadata_expire_s is not None
            else _default_meta_ttl
        )
        self._max_audio_buffer_bytes: int = _default_max_audio
        self._audio_buffer_warned: bool = False
        self._last_persisted_at: float = 0.0

        # ---- Tier-2: in-memory ephemeral state ----
        # These are *not* persisted. They are rebuilt on recovery by
        # replaying the tail of the audio stream.
        # TASK-946 (D9) — a WRITE-ONLY diagnostic window: the last ~30 s of received
        # PCM, reported as `ring_buffer_bytes` in `get_stats()` and read by NOTHING
        # else. No decode path touches it — utterances are cut from
        # `current_utterance` by the preprocessor and the durable copy is
        # `audio_buffer` — so its overflow is the buffer doing its job, not audio being
        # lost. One trial report read the INFO "Ring buffer overflow, trimming oldest
        # frames" as "96 % of the audio was dropped"; the three log calls below are
        # DEBUG for that reason.
        self.ring_buffer: bytearray = bytearray()
        self.current_utterance: bytearray = bytearray()
        self.utterance_start_time: float = 0.0
        self.silence_counter_ms: int = 0
        self.results: list[SegmentResult] = []
        self._results_warned: bool = False
        self._results_cap_logged: bool = False
        self.pending_segments: asyncio.Queue[Any] = asyncio.Queue()

        # Full-session audio accumulator (append-only, never trimmed)
        self.audio_buffer: bytearray = bytearray()

        # Processed audio buffer (post-preprocess: normalize + resample + optional denoise) for MinIO upload
        #
        # TASK-985 M-65 — capped on the SAME bound as `audio_buffer`, which it
        # had never been: `audio_buffer` is capped and `ring_buffer` is capped
        # at 30 s, but `_on_frame` extended this one unconditionally. At 16 kHz
        # mono s16 the pair runs ~230 MB per session-hour, and the capacity
        # guard admits 20 streams.
        #
        # A cap, NOT "drop the prefix already uploaded": `complete.wav` is
        # encoded from the WHOLE buffer at finalize, and that WAV is a clinical
        # artifact and PHI. Bounding memory without changing how the artifact is
        # assembled is its own ticket (multipart completion over the snapshot
        # chunks, with byte-identity against the current path as the acceptance
        # test).
        self.processed_audio_buffer: bytearray = bytearray()
        self._processed_buffer_warned: bool = False

        # TASK-1184 W9 (#70) — a whole-session buffer is kept only for a side that will be
        # uploaded; `SessionManager._apply_dual_capture` sets these from the capture flags
        # before any audio is consumed. True by default, so a session nobody configured
        # loses no recording audio. Nothing else reads the buffers: decode cuts from
        # `current_utterance`, and a takeover replays the Redis audio stream. The counts are
        # what a buffer WOULD hold, so the finalize gate and `metadata.json` do not change.
        self.retain_raw_audio: bool = True
        self.retain_processed_audio: bool = True
        self._raw_bytes_received: int = 0
        self._processed_bytes_received: int = 0
        self.processed_sample_rate: int | None = None
        self._denoise_active: bool = False  # Deprecated: use len(processed_audio_buffer) > 0
        self._vad_active: bool = False

        # TASK-985 M-29 — audio frames that arrived after the session left
        # ACTIVE and were therefore discarded by `_on_frame`'s first line.
        # `stt:control` and `stt:audio` are two Redis streams with NO mutual
        # ordering, so a control FINALIZE can be processed while the ingestion
        # consumer still has unread audio entries. Counting the discards is what
        # turns "the last words are missing sometimes" into a number; the fix
        # itself is the in-band terminal frame, which is the gateway's half.
        self.frames_dropped_after_finalize: int = 0
        self._dropped_after_finalize_warned: bool = False

        # TASK-985 M-66 — frames refused by `record_frame`'s seq guard (a
        # redelivery of audio already counted) and frames the platform never
        # saw (a gap in the gateway's monotonic seq). Counted rather than
        # silently absorbed, because the first is money and the second is
        # coverage, and both used to be invisible.
        self.frames_redelivered: int = 0
        self.frames_missing: int = 0
        self._redelivery_warned: bool = False

        # Capture pause (Tier-2). While ``capture_paused`` every audio frame is
        # dropped WITHOUT advancing the audio clock, so the next utterance's
        # session-relative times continue where capture stopped. Not persisted:
        # a recovered session comes back capturing, and the gateway drops paused
        # audio on its own side as well.
        # TASK-1176 W-36 — the audio clock against wall time
        # (`stt_streaming_stream_clock_lag_seconds`); `capture_paused` is a property whose
        # transitions re-anchor it. A recovered session is a new object, so it anchors
        # afresh on its first frame.
        self.stream_clock = StreamClock()
        self._capture_paused = False
        self.capture_paused_at: datetime | None = None
        self.frames_dropped_while_paused: int = 0

        # Called with every accepted FINAL (the session manager's segment outbox).
        self.final_listener: Callable[[SegmentResult], None] | None = None

        # Ring buffer overflow throttle state
        self._overflow_window_start: float = 0.0
        self._overflow_acc_bytes: int = 0
        self._overflow_acc_events: int = 0

    # ------------------------------------------------------------------
    # Tier-1 accessors (delegate to metadata)
    # ------------------------------------------------------------------

    @property
    def capture_paused(self) -> bool:
        return self._capture_paused

    @capture_paused.setter
    def capture_paused(self, value: bool) -> None:
        # TASK-1176 W-36 — a pause stops the audio clock and a resume restarts it, while
        # wall time runs on (the gateway drops paused audio itself, so no frame may mark
        # the boundary). Both transitions re-anchor, so the pause is never read as lag.
        if value != self._capture_paused:
            self.stream_clock.reanchor()
        self._capture_paused = value

    @property
    def session_id(self) -> str:
        return self._metadata.session_id

    @property
    def tenant_id(self) -> str:
        return self._metadata.tenant_id

    @property
    def pipeline_id(self) -> str:
        return self._metadata.pipeline_id

    @property
    def consultation_id(self) -> str | None:
        return self._metadata.consultation_id

    @property
    def status(self) -> SessionStatus:
        return self._metadata.status

    @status.setter
    def status(self, value: SessionStatus) -> None:
        self._metadata.status = value

    @property
    def created_at(self) -> str:
        return self._metadata.created_at

    @property
    def last_activity(self) -> str:
        return self._metadata.last_activity

    @property
    def total_samples_received(self) -> int:
        return self._metadata.total_samples_received

    @property
    def total_duration_seconds(self) -> float:
        return self._metadata.total_duration_seconds

    @property
    def utterance_count(self) -> int:
        return self._metadata.utterance_count

    @utterance_count.setter
    def utterance_count(self, value: int) -> None:
        self._metadata.utterance_count = value

    @property
    def last_seq(self) -> int:
        return self._metadata.last_seq

    @property
    def sample_rate(self) -> int:
        return self._metadata.sample_rate

    @property
    def metadata(self) -> SessionMetadata:
        """Direct access to the underlying Tier-1 metadata."""
        return self._metadata

    # ------------------------------------------------------------------
    # Frame processing
    # ------------------------------------------------------------------

    def record_frame(self, seq: int, data: bytes, sample_rate: int) -> bool:
        """Record receipt of an audio frame (Tier-2 bookkeeping).

        Returns ``True`` when the frame is NEW audio and ``False`` when it is a duplicate the
        caller must not process any further (TASK-1184 OD-14: a client replays every frame above
        its last ``audio_ack`` after a reconnect, so a duplicate is routine, not exceptional).

        Updates sequence tracking, sample counts, duration, and
        last-activity timestamp. Does **not** trigger Redis persistence —
        call :meth:`persist_if_needed` separately.

        TASK-985 M-66 — a frame whose ``seq`` is not greater than the highest
        already counted is REFUSED, and that is a billing rule, not a
        defensive one.

        ``total_duration_seconds`` is the invoice: it becomes the
        ``AUDIO_SECOND`` component of the ``transcribe.stream`` ledger row. The
        ingestion consumer XACKs entries AFTER dispatching them, so a worker
        that dies in between leaves them in the PEL, and recovery's first-pass
        ``XAUTOCLAIM(min_idle 0, force=True)`` redelivers them — which added
        their duration a second time. Billing on delivery count is billing on a
        transport artifact.

        Distinctness is decidable here with no new state and no coordination:
        the gateway assigns a monotonic ``seq`` once per frame and it rides on
        the stream entry, so ``seq <= last_seq`` means audio the platform
        already accepted and already billed.
        """
        if seq <= self._metadata.last_seq:
            # No samples, no duration, no buffer append — the bytes are already
            # in `audio_buffer` from the first delivery.
            self.frames_redelivered += 1
            if not self._redelivery_warned:
                self._redelivery_warned = True
                logger.warning(
                    "stt.stream.audio_frame_redelivered",
                    session_id=self.session_id,
                    seq=seq,
                    last_seq=self._metadata.last_seq,
                )
            return False

        # A GAP means entries the platform never saw (trimmed, or dropped
        # before XADD). Recorded so coverage is DERIVABLE at teardown rather
        # than inferred from a duration that looks plausible either way.
        gap = seq - self._metadata.last_seq - 1
        if gap > 0 and self._metadata.last_seq >= 0:
            self.frames_missing += gap
            # TASK-1176 W-36 — audio the platform never saw: the audio clock jumps, so
            # the stream-clock lag re-anchors rather than read the hole as late audio.
            self.stream_clock.reanchor()

        self._metadata.last_seq = seq
        num_samples = len(data) // 2  # pcm_s16le: 2 bytes per sample
        self._metadata.total_samples_received += num_samples
        self._metadata.total_duration_seconds += num_samples / sample_rate
        self._metadata.last_activity = datetime.utcnow().isoformat()
        self._metadata.sample_rate = sample_rate

        # Append to full-session accumulator (cap enforced)
        if self.audio_bytes_received + len(data) <= self._max_audio_buffer_bytes:
            if self.retain_raw_audio:
                self.audio_buffer.extend(data)
            else:
                self._raw_bytes_received += len(data)
        elif self.retain_raw_audio and not self._audio_buffer_warned:
            self._audio_buffer_warned = True
            logger.warning(
                "Audio buffer cap reached — new frames will be dropped",
                session_id=self.session_id,
                buffer_bytes=len(self.audio_buffer),
                cap_bytes=self._max_audio_buffer_bytes,
            )

        # Append to ring buffer (cap at ~30 s of 16 kHz mono 16-bit = ~960 KB)
        max_ring_bytes = sample_rate * 2 * 30  # 30 seconds by design
        self.ring_buffer.extend(data)
        if len(self.ring_buffer) > max_ring_bytes:
            overflow = len(self.ring_buffer) - max_ring_bytes
            del self.ring_buffer[:overflow]

            now = time.monotonic()
            if self._overflow_acc_events == 0:
                logger.debug(
                    "Ring buffer overflow, trimming oldest frames",
                    session_id=self.session_id,
                    overflow_bytes=overflow,
                    throttle_window_s=_OVERFLOW_THROTTLE_S,
                )
                self._overflow_window_start = now
                self._overflow_acc_bytes = overflow
                self._overflow_acc_events = 1
            elif (now - self._overflow_window_start) >= _OVERFLOW_THROTTLE_S:
                logger.debug(
                    "Ring buffer overflow (throttled summary)",
                    session_id=self.session_id,
                    window_events=self._overflow_acc_events,
                    window_bytes=self._overflow_acc_bytes,
                    throttle_window_s=_OVERFLOW_THROTTLE_S,
                )
                self._overflow_window_start = now
                self._overflow_acc_bytes = overflow
                self._overflow_acc_events = 1
            else:
                self._overflow_acc_bytes += overflow
                self._overflow_acc_events += 1
        return True

    def drop_paused_frame(self, seq: int) -> None:
        """Discard a frame received while capture is paused.

        No samples, no duration, no buffers: the audio clock stays where the
        pause left it. ``last_seq`` still advances, so the resumed stream is not
        counted as a gap of audio the platform never saw, and a redelivery of a
        dropped frame stays refused.
        """
        self.frames_dropped_while_paused += 1
        if seq > self._metadata.last_seq:
            self._metadata.last_seq = seq

    def touch_activity(self) -> None:
        """Stamp ``last_activity`` now (the idle reaper's clock)."""
        self._metadata.last_activity = datetime.utcnow().isoformat()

    def append_processed_audio(self, pcm: bytes) -> None:
        """Append post-preprocess PCM, enforcing the same cap as ``audio_buffer``.

        TASK-985 M-65 — the ONE way to grow ``processed_audio_buffer``, so the
        cap cannot be bypassed by a new call site the way the old direct
        ``.extend()`` calls bypassed it by existing. Warns exactly once, like
        its raw-audio sibling.
        """
        if not pcm:
            return
        if self.processed_bytes_received + len(pcm) <= self._max_audio_buffer_bytes:
            if self.retain_processed_audio:
                self.processed_audio_buffer.extend(pcm)
            else:
                self._processed_bytes_received += len(pcm)
            return
        if self.retain_processed_audio and not self._processed_buffer_warned:
            self._processed_buffer_warned = True
            logger.warning(
                "Processed audio buffer cap reached — new processed frames will be dropped",
                session_id=self.session_id,
                buffer_bytes=len(self.processed_audio_buffer),
                cap_bytes=self._max_audio_buffer_bytes,
            )

    def set_audio_retention(self, *, raw: bool, processed: bool) -> None:
        """Keep a whole-session buffer only for the sides that will be uploaded (W9 #70).

        A side turned off releases what it already buffered. Its byte count carries on, so
        :attr:`audio_bytes_received` reads the same as if the audio had been kept.
        """
        if not raw and self.retain_raw_audio:
            self._raw_bytes_received = len(self.audio_buffer)
            self.audio_buffer = bytearray()
        if not processed and self.retain_processed_audio:
            self._processed_bytes_received = len(self.processed_audio_buffer)
            self.processed_audio_buffer = bytearray()
        self.retain_raw_audio = raw
        self.retain_processed_audio = processed

    @property
    def audio_bytes_received(self) -> int:
        """Raw PCM bytes accepted under the cap, buffered or not."""
        return len(self.audio_buffer) if self.retain_raw_audio else self._raw_bytes_received

    @property
    def processed_bytes_received(self) -> int:
        """Processed PCM bytes accepted under the cap, buffered or not."""
        if self.retain_processed_audio:
            return len(self.processed_audio_buffer)
        return self._processed_bytes_received

    @property
    def has_received_audio(self) -> bool:
        """Whether this session heard any audio (the finalize upload gate)."""
        return self.audio_bytes_received > 0 or self.processed_bytes_received > 0

    def _flush_overflow_summary_if_pending(self) -> None:
        """Emit a final overflow summary if throttled stats are pending."""
        if self._overflow_acc_events == 0:
            return

        logger.debug(
            "Ring buffer overflow (final summary)",
            session_id=self.session_id,
            window_events=self._overflow_acc_events,
            window_bytes=self._overflow_acc_bytes,
            throttle_window_s=_OVERFLOW_THROTTLE_S,
        )
        self._overflow_window_start = 0.0
        self._overflow_acc_bytes = 0
        self._overflow_acc_events = 0

    def add_result(self, result: SegmentResult) -> None:
        """Append a completed transcription segment (finals only).

        Defensive caps (F-28): warns once past ``_RESULTS_WARN_THRESHOLD``
        finals (a pathological/runaway session), then refuses further
        appends past ``_RESULTS_HARD_CAP`` with an ERROR log to protect
        process memory. Durable-transcript correctness is preserved up to
        the cap.
        """
        if not result.is_final:
            return

        if len(self.results) >= _RESULTS_HARD_CAP:
            if not self._results_cap_logged:
                self._results_cap_logged = True
                logger.error(
                    "Results buffer hard cap reached — refusing further finals",
                    session_id=self.session_id,
                    results_count=len(self.results),
                    cap=_RESULTS_HARD_CAP,
                )
            return

        self.results.append(result)
        if self.final_listener is not None:
            try:
                self.final_listener(result)
            except Exception as exc:  # noqa: BLE001 — a listener never costs a final
                logger.warning(
                    "stt.stream.final_listener_failed",
                    session_id=self.session_id,
                    error_type=type(exc).__name__,
                )

        if len(self.results) > _RESULTS_WARN_THRESHOLD and not self._results_warned:
            self._results_warned = True
            logger.warning(
                "Results buffer exceeded warn threshold — pathological session?",
                session_id=self.session_id,
                results_count=len(self.results),
                warn_threshold=_RESULTS_WARN_THRESHOLD,
            )

    # ------------------------------------------------------------------
    # Audio encoding
    # ------------------------------------------------------------------

    def encode_wav(
        self,
        audio_data: bytes | bytearray | None = None,
        sample_rate: int | None = None,
    ) -> bytes:
        """Encode PCM s16le samples as a WAV file.

        Parameters
        ----------
        audio_data:
            Raw PCM bytes to encode. Defaults to ``self.audio_buffer``.
        sample_rate:
            Sample rate for the WAV header. Defaults to ``self.sample_rate``.

        Returns:
            WAV file bytes (empty WAV if buffer is empty).
        """
        import io
        import wave

        source = audio_data if audio_data is not None else self.audio_buffer
        sr = sample_rate if sample_rate is not None else self.sample_rate
        buf = io.BytesIO()
        # TASK-1184 W9 — read the buffer through a view: the WAV is the one copy. The view
        # is released before returning (this is synchronous), so the buffer can grow again.
        with memoryview(source) as pcm, wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)  # 16-bit
            wf.setframerate(sr)
            wf.writeframes(pcm)
        return buf.getvalue()

    def encode_ogg_opus(
        self,
        audio_data: bytes | None = None,
        sample_rate: int | None = None,
    ) -> bytes:
        """Encode PCM s16le samples as Ogg/Opus (the consultation recording format).

        CPU-bound (seconds per recorded hour): call it off the event loop.
        Raises when the buffer is empty or libsndfile cannot encode the rate;
        the caller falls back to the WAV it already uploaded.
        """
        import io

        import numpy as np
        import soundfile as sf

        pcm = audio_data if audio_data is not None else bytes(self.audio_buffer)
        sr = sample_rate if sample_rate is not None else self.sample_rate
        samples = np.frombuffer(pcm[: len(pcm) - (len(pcm) % 2)], dtype=np.int16)
        if samples.size == 0:
            raise ValueError("no audio to encode")
        buf = io.BytesIO()
        sf.write(buf, samples, sr, format="OGG", subtype="OPUS")
        return buf.getvalue()

    def build_transcript_text(self) -> str:
        """Build the plain-text transcript from accumulated final segments.

        This is the text persisted as the streaming
        ``TRANSCRIPT`` context item (the harness re-loads it server-side to
        auto-draft the SOAP). Only final segments are included; interim
        (partial) hypotheses are skipped.

        Returns:
            Space-joined transcript text (empty string when no final segments).
        """
        return " ".join(
            r.text.strip() for r in self.results if r.is_final and r.text and r.text.strip()
        )

    def build_transcript_segments(self) -> list[dict[str, Any]]:
        """Build consumer-shaped transcript segments for the gateway.

        The evidence-grounding pillar (harness ``segment_citations`` → clinician
        click-to-source) needs per-utterance rows with timing, speaker and CHAR
        SPANS into the persisted transcript. Streaming previously sent none at all,
        so ``TranscriptSegment`` was empty in production and every grounded claim
        resolved to no source.

        Shape matches ``TranscriptSegmentInput`` on the NestJS side exactly:
        camelCase, milliseconds as ints, ``speaker`` (not ``speaker_id``).

        The char offsets are computed here rather than left to the consumer's text
        search because THIS method owns the same filter/strip/join rule as
        :meth:`build_transcript_text` — so the spans are exact by construction and
        stay correct even when an utterance repeats verbatim. Keep the two in
        lockstep: the invariant ``text[charStart:charEnd] == segment["text"]`` is
        asserted in ``tests/unit/streaming/test_session_manager_segments.py``.
        """
        segments: list[dict[str, Any]] = []
        cursor = 0
        for r in self.results:
            if not (r.is_final and r.text and r.text.strip()):
                continue
            text = r.text.strip()
            if segments:
                cursor += 1  # the single space `build_transcript_text` joins with
            char_start = cursor
            cursor += len(text)
            segments.append(
                {
                    "idx": len(segments),
                    "t0Ms": int(round(r.start_time * 1000)),
                    "t1Ms": int(round(r.end_time * 1000)),
                    "speaker": r.speaker_id or None,
                    "text": text,
                    "charStart": char_start,
                    "charEnd": cursor,
                }
            )
        return segments

    def build_transcript_json(self) -> bytes:
        """Build a JSON transcript from accumulated results.

        Returns:
            UTF-8 encoded JSON bytes with session metadata and segments.
        """
        import json

        segments = []
        for r in self.results:
            seg: dict[str, Any] = {
                "text": r.text,
                "start_time": round(r.start_time, 4),
                "end_time": round(r.end_time, 4),
                "is_final": r.is_final,
            }
            if r.english_text:
                seg["english_text"] = r.english_text
            if r.speaker_id:
                seg["speaker_id"] = r.speaker_id
                seg["speaker_confidence"] = round(r.speaker_confidence, 4)
            if r.word_timestamps:
                seg["word_timestamps"] = r.word_timestamps
            segments.append(seg)

        transcript = {
            "session_id": self.session_id,
            "tenant_id": self.tenant_id,
            "consultation_id": self.consultation_id,
            "total_duration_seconds": round(self.total_duration_seconds, 4),
            "segment_count": len(segments),
            "segments": segments,
        }
        return json.dumps(transcript, ensure_ascii=False).encode("utf-8")

    def build_metadata_json(self) -> bytes:
        """Build a JSON metadata document for the session.

        Returns:
            UTF-8 encoded JSON bytes with session metadata and pipeline config.
        """
        import json

        metadata: dict[str, Any] = {
            "session_id": self.session_id,
            "tenant_id": self.tenant_id,
            "pipeline_id": self.pipeline_id,
            "consultation_id": self.consultation_id,
            "sample_rate": self.sample_rate,
            "total_duration_seconds": round(self.total_duration_seconds, 4),
            "total_samples_received": self.total_samples_received,
            "utterance_count": self.utterance_count,
            "created_at": self.created_at,
            "last_activity": self.last_activity,
            # W9 — the audio received, as before, whether or not raw audio was buffered.
            "audio_buffer_bytes": self.audio_bytes_received,
        }
        return json.dumps(metadata, ensure_ascii=False).encode("utf-8")

    # ------------------------------------------------------------------
    # Tier-1 persistence
    # ------------------------------------------------------------------

    async def persist_if_needed(self) -> bool:
        """Persist Tier-1 state to Redis if the interval has elapsed.

        Returns ``True`` if a write was performed, ``False`` otherwise.
        """
        now = time.monotonic()
        if now - self._last_persisted_at < self._persist_interval_s:
            return False
        await self._persist()
        self._last_persisted_at = now
        return True

    async def force_persist(self) -> None:
        """Immediately write Tier-1 state to Redis (ignoring interval)."""
        await self._persist()
        self._last_persisted_at = time.monotonic()

    async def _persist(self) -> None:
        """Write the current metadata to the Redis Hash."""
        key = session_meta_key(self.session_id)
        mapping = self._metadata.to_redis_dict()
        await self._redis.hset(key, mapping=mapping)
        logger.debug("Session persisted", session_id=self.session_id, key=key)

    # ------------------------------------------------------------------
    # Finalization
    # ------------------------------------------------------------------

    async def finalize(self) -> None:
        """Mark the session as finalizing, persist, and set stream TTLs.

        After calling this method, the caller should:
        1. Wait for ``pending_segments`` to drain.
        2. Upload audio / transcript to MinIO.
        3. Call :meth:`close` when everything is done.
        """
        self.status = SessionStatus.FINALIZING
        await self.force_persist()
        logger.info("Session finalizing", session_id=self.session_id)

    async def close(
        self,
        raw_audio_uri: str | None = None,
        processed_audio_uri: str | None = None,
        transcript_uri: str | None = None,
    ) -> None:
        """Close the session — update Redis metadata and set key TTLs.

        Parameters
        ----------
        raw_audio_uri:
            MinIO URI for the raw audio recording.
        processed_audio_uri:
            MinIO URI for the processed audio recording.
        transcript_uri:
            MinIO URI for the final transcript JSON.
        """
        self._flush_overflow_summary_if_pending()

        self.status = SessionStatus.CLOSED
        self._metadata.closed_at = datetime.utcnow().isoformat()
        self._metadata.raw_audio_uri = raw_audio_uri
        self._metadata.processed_audio_uri = processed_audio_uri
        self._metadata.transcript_uri = transcript_uri
        await self.force_persist()

        # Set TTL on stream keys (1 hour default). TASK-1184 W2g (#76): the AUDIO stream keeps the
        # gateway's short TTL (W2f, ~170 s): it is archived at finalize and never read after close,
        # so it is only bounded here when it has no TTL at all (NX), never raised to the result TTL.
        stream_ttl = self._result_stream_expire_s
        await self._redis.expire(audio_stream_key(self.session_id), stream_ttl, nx=True)
        for key in (
            result_stream_key(self.session_id),
            control_stream_key(self.session_id),
        ):
            await self._redis.expire(key, stream_ttl)

        # Session metadata key — longer TTL (24 hours default)
        meta_ttl = self._session_metadata_expire_s
        await self._redis.expire(session_meta_key(self.session_id), meta_ttl)

        logger.info(
            "Session closed",
            session_id=self.session_id,
            stream_ttl_s=stream_ttl,
            metadata_ttl_s=meta_ttl,
        )

    # ------------------------------------------------------------------
    # Diagnostics
    # ------------------------------------------------------------------

    def to_dict(self) -> dict[str, Any]:
        """Snapshot for health/status endpoints."""
        return {
            "session_id": self.session_id,
            "tenant_id": self.tenant_id,
            "pipeline_id": self.pipeline_id,
            "consultation_id": self.consultation_id,
            "status": self.status.value,
            "created_at": self.created_at,
            "last_activity": self.last_activity,
            "total_samples_received": self.total_samples_received,
            "total_duration_seconds": round(self.total_duration_seconds, 2),
            "utterance_count": self.utterance_count,
            "last_seq": self.last_seq,
            "sample_rate": self.sample_rate,
            "results_count": len(self.results),
            "ring_buffer_bytes": len(self.ring_buffer),
            "audio_buffer_bytes": len(self.audio_buffer),
            "pending_segments": self.pending_segments.qsize(),
        }
