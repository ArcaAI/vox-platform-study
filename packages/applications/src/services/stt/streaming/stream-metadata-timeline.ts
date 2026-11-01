/**
 * TASK-951 R2 (clarified 2026-09-11) — the per-AUDIO-SPAN metadata timeline.
 *
 * ## Why a timeline and not a session field
 *
 * Lane E gave a stream session ONE `context`, read once at attach and echoed on every
 * transcript. That answers "which microphone is this session", which is enough when a session
 * IS a microphone. The owner's clarification is a different question:
 *
 * > *"the ALaaS can send 1 or 2 or more than 2 mic ids when recordings […] hope platform must
 * > return exactly the metadata contains mic ids time-synced with the generated transcript."*
 *
 * The set of live microphones CHANGES DURING a session. A session-level field cannot express
 * that: whatever value it holds when an utterance is transcribed would be stamped on segments
 * whose audio was captured under a different set. So the client's metadata is recorded as a
 * TIMELINE — a list of half-open spans on the session's own audio clock — and each transcript
 * carries the spans that overlap ITS window, clipped to it.
 *
 * ## The clock
 *
 * Spans are expressed in SESSION-RELATIVE SECONDS OF AUDIO, the same unit a segment's
 * `startTime`/`endTime` are in. That is what makes the two comparable at all, and it is not a
 * coincidence: `apps/stt` derives a segment's times from the SAMPLES IT HAS PROCESSED
 * (`preprocessor.py`: `end_time = state.total_samples_fed / self._target_sr`, and an
 * utterance's start from `state.total_samples_fed` at the confirmed onset), never from a wall
 * clock. The gateway's side of the same clock is `bytesForwarded / (sampleRate * 2)` for PCM16
 * LE mono. Two counters over the same audio, so they agree without anyone transmitting a
 * timestamp.
 *
 * A wall-clock design would have been wrong here even though it looks simpler: audio is
 * buffered, batched and (on a resume) replayed, so the instant a `metadata` frame ARRIVES is
 * not the instant of the audio it describes.
 *
 * ## Purity
 *
 * No Nest, no Redis, no clock of its own. Every function takes the spans and the offset it
 * should act at and returns a new value, which is what lets the exhaustive unit test pin the
 * awkward cases (coalescing, a same-offset replacement, an open final span, a window that
 * predates the first mark) without standing up a gateway.
 */

import { isSpeakerRole, MIC_ID_PATTERN, type CaptureMember, type ClockMark, type SpeakerRole } from '@arcaai/types';

/**
 * One stretch of the session's audio during which a single metadata object was in force.
 *
 * Half-open: `[from, to)`. `to === null` means "still in force" — the last span is always open
 * until another `metadata` frame closes it, because a client says what IS true, never for how
 * long.
 */
export interface MetadataSpan {
  /** Session-relative audio seconds at which this value took effect. */
  from: number;
  /** Session-relative audio seconds at which it stopped, or `null` while it is still in force. */
  to: number | null;
  /** The client's object, VERBATIM. Never re-keyed, never normalized. */
  value: Record<string, unknown>;
}

/**
 * A span as it appears on a transcript: clipped to that segment's window, so both ends are
 * real numbers a consumer can place on the segment without knowing anything about the session.
 */
export interface ClippedMetadataSpan {
  from: number;
  to: number;
  value: Record<string, unknown>;
}

/**
 * What the gateway persists so a cross-instance reconnect (or a restarted pod) rebuilds the
 * timeline instead of silently starting a second one at zero.
 *
 * `audioSec` rides WITH the spans on purpose: the spans are meaningless without the clock they
 * were measured on, and an in-memory byte counter does not survive the process. It is the
 * offset as of the LAST recorded mark, so a rebuilt session's clock resumes there rather than
 * at zero — it can lag by however much audio flowed after that mark, which understates the
 * gap and never invents coverage.
 */
export interface StreamMetadataMarks {
  spans: MetadataSpan[];
  audioSec: number;
  /**
   * TASK-1100 (AC-6) — the session's audio-to-wall-clock map, oldest first, `audioSec`
   * non-decreasing. Present only once a mark was placed, so an ungrouped session that never sent a
   * `clock` frame persists exactly the record it persisted before.
   */
  clock?: ClockMark[];
  /**
   * TASK-1100 — the session's capture-group membership, frozen beside the marks so the transcript
   * record (which reads only this key) can stamp an ingested segment with its group, mic and role.
   * Present only for a grouped session.
   */
  capture?: CaptureMember;
  /**
   * TASK-1100 (review B) — the role an UNGROUPED session declared at create (a grouped one carries it
   * on {@link StreamMetadataMarks.capture}). Written by the gateway at the handshake so the transcript
   * record applies the declared role over the diarizer for ungrouped sessions too (AC-5, PB-3).
   */
  speakerRole?: SpeakerRole;
}

/** Hard ceiling on ONE metadata object, in bytes of `JSON.stringify` output (UTF-8). */
export const MAX_STREAM_METADATA_BYTES = 2048;

const encoder = new TextEncoder();

/**
 * Byte length of a value's JSON form.
 *
 * Bytes, not `.length`: a mic label may be non-ASCII, and a character count would admit an
 * object several times the intended Redis and per-utterance wire cost. Measured on
 * `JSON.stringify` output rather than the raw frame so whitespace in the client's framing is
 * not charged against its budget — the same rule, and the same expression, as lane E's
 * session-`context` bound.
 */
export function metadataByteLength(value: unknown): number {
  return encoder.encode(JSON.stringify(value) ?? '').length;
}

/** True when a parsed frame field is a plain JSON object (the only thing metadata may be). */
export function isMetadataObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Key-sorted JSON, used ONLY to decide whether two consecutive values are the same.
 *
 * Key order is an accident of how a client built its object; `{a,b}` and `{b,a}` describe the
 * same set of live microphones and must not open a new span between them. This is deliberately
 * not used for the size bound — there a client is charged for the bytes it actually sent.
 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

/**
 * Record that `value` is in force from `atSeconds` onward.
 *
 * Three behaviours the unit test pins, each of which is a real client sequence:
 *
 *  - **Coalesce.** A repeat of the value already in force changes nothing. A broker that
 *    re-states its mic set every few seconds (a perfectly reasonable thing to do over a lossy
 *    link) must not grow an unbounded list of adjacent identical spans, and a transcript must
 *    not come back carrying six spans that all say the same thing.
 *  - **Replace at the same offset.** Two frames before any audio flows both land at 0.0. The
 *    second REPLACES the first rather than opening a zero-length span — the first was never in
 *    force over any audio, so reporting it would be reporting a fiction.
 *  - **Never rewind.** `atSeconds` is clamped to the open span's `from`. The clock is derived
 *    from bytes forwarded and only ever increases; clamping means a caller that hands in a
 *    stale offset (a rebuilt timeline whose persisted `audioSec` lagged) produces a degenerate
 *    order rather than a span that ends before it starts.
 *
 * Returns THE SAME ARRAY INSTANCE when it coalesced, a new one otherwise. That identity IS the
 * "did anything change?" answer, and the gateway reads it as one — so a re-stated value writes
 * nothing to Redis, rather than the caller re-deriving the comparison and eventually
 * disagreeing with this function about what counts as a change.
 */
export function setMetadataAt(spans: readonly MetadataSpan[], atSeconds: number, value: Record<string, unknown>): MetadataSpan[] {
  const at = Number.isFinite(atSeconds) && atSeconds > 0 ? atSeconds : 0;
  const last = spans.length > 0 ? spans[spans.length - 1] : undefined;

  if (last && stableJson(last.value) === stableJson(value)) {
    return spans as MetadataSpan[];
  }

  if (!last) {
    return [{ from: at, to: null, value }];
  }

  const boundary = Math.max(at, last.from);
  if (boundary === last.from) {
    // Nothing has been in force over any audio yet — overwrite rather than record a
    // zero-length span no segment could ever overlap.
    return [...spans.slice(0, -1), { from: last.from, to: null, value }];
  }

  return [...spans.slice(0, -1), { ...last, to: boundary }, { from: boundary, to: null, value }];
}

/**
 * The spans overlapping `[startTime, endTime]`, clipped to it, in time order.
 *
 * `openEnd` is the session's current audio offset, handed in by the caller at EMIT time (never
 * captured when the subscription was created — the whole point is that it moves). It only ever
 * matters for the still-open final span, and it is combined as `max(openEnd, endTime)` rather
 * than used directly: a still-open span is in force "until further notice", so it covers the
 * whole of any window that reaches into it. Clipping it to a byte counter that momentarily
 * lags the ASR's sample counter — which happens whenever the service carries buffered audio —
 * would end a span short of the segment it describes, or drop it entirely and hand back an
 * empty array for a segment that plainly had metadata.
 *
 * A window that starts before the first mark simply gets no coverage for that stretch. Nothing
 * WAS in force then, and inventing a value for it would be worse than the gap.
 */
export function clipSpansToWindow(spans: readonly MetadataSpan[], startTime: number, endTime: number, openEnd: number): ClippedMetadataSpan[] {
  if (spans.length === 0) return [];

  const windowStart = Number.isFinite(startTime) ? startTime : 0;
  const windowEnd = Number.isFinite(endTime) ? endTime : windowStart;
  if (windowEnd < windowStart) return [];

  const openBoundary = Math.max(Number.isFinite(openEnd) ? openEnd : 0, windowEnd);
  const clipped: ClippedMetadataSpan[] = [];

  for (const span of spans) {
    const spanEnd = span.to ?? openBoundary;
    const from = Math.max(span.from, windowStart);
    const to = Math.min(spanEnd, windowEnd);
    // `>=` on a ZERO-WIDTH window (a partial whose start and end coincide) would drop every
    // span, so an instantaneous window still reports what was in force at that instant.
    if (to < from) continue;
    if (to === from && windowEnd > windowStart) continue;
    clipped.push({ from, to, value: span.value });
  }

  return clipped;
}

/**
 * The ONE metadata object a segment is reported under — the v1 wire shape (`transcript.metadata`
 * was the client's blob, flat), kept because that is what an integrator's speaker-labelling code
 * already reads (`metadata.mic_id`).
 *
 * Chosen from the segment's CLIPPED spans: the value in force over the LARGEST share of its audio;
 * a tie goes to the EARLIER span (what was in force when the segment started). A zero-width window
 * has one instantaneous span and that is the answer. `undefined` when there are no spans — the
 * caller omits the field, exactly as it omits `metadataSpans`.
 *
 * The full boundaries stay available beside it as `metadataSpans`, so a consumer that wants to
 * split a segment that straddled a microphone switch can; this picks the label for one that does
 * not want to.
 */
export function metadataInForce(clipped: readonly ClippedMetadataSpan[]): Record<string, unknown> | undefined {
  let best: ClippedMetadataSpan | undefined;
  let bestShare = -1;
  for (const span of clipped) {
    const share = span.to - span.from;
    // Strict `>`: an equal share never displaces the span that came first.
    if (share > bestShare) {
      best = span;
      bestShare = share;
    }
  }
  return best?.value;
}

/**
 * Rebuild a timeline from whatever came back out of Redis.
 *
 * TOTAL by design: a record this cannot read yields an EMPTY timeline, never a throw. The
 * echo is an attribution aid; a corrupt or half-written marks record must cost a client its
 * mic labels, never its live transcription — the same posture the sampleRate and session-echo
 * reads already take at the same seam. Entries are kept only while they stay monotonic, so a
 * record that was rewritten out of order truncates rather than producing spans that overlap.
 */
export function parseMetadataMarks(raw: unknown): StreamMetadataMarks {
  const empty: StreamMetadataMarks = { spans: [], audioSec: 0 };
  if (!isMetadataObject(raw)) return empty;

  const rawSpans = Array.isArray(raw.spans) ? raw.spans : [];
  const spans: MetadataSpan[] = [];
  let cursor = 0;

  for (const entry of rawSpans) {
    if (!isMetadataObject(entry)) break;
    const { from, to, value } = entry as { from?: unknown; to?: unknown; value?: unknown };
    if (typeof from !== 'number' || !Number.isFinite(from) || from < cursor) break;
    if (!isMetadataObject(value)) break;
    const closedAt = typeof to === 'number' && Number.isFinite(to) && to >= from ? to : null;
    spans.push({ from, to: closedAt, value });
    cursor = closedAt ?? from;
    // Only the LAST span may be open; an open span mid-list means the record is inconsistent.
    if (closedAt === null) break;
  }

  const audioSec = typeof raw.audioSec === 'number' && Number.isFinite(raw.audioSec) && raw.audioSec > 0 ? raw.audioSec : 0;
  // TASK-1100 — the clock marks and the capture identity, read on the same TOTAL terms: a mark that
  // is malformed or rewinds truncates the clock there; a malformed capture reads as "ungrouped".
  const clock = parseClockMarks(raw.clock);
  const capture = parseCaptureMember(raw.capture);
  const clockCursor = clock.length > 0 ? clock[clock.length - 1].audioSec : 0;
  return {
    spans,
    audioSec: Math.max(audioSec, cursor, clockCursor),
    ...(clock.length > 0 ? { clock } : {}),
    ...(capture ? { capture } : {}),
    // TASK-1100 (review B) — same TOTAL terms: an unknown role reads as "none declared".
    ...(!capture && isSpeakerRole(raw.speakerRole) ? { speakerRole: raw.speakerRole } : {}),
  };
}

function parseClockMarks(raw: unknown): ClockMark[] {
  if (!Array.isArray(raw)) return [];
  const marks: ClockMark[] = [];
  let cursor = 0;
  for (const entry of raw) {
    if (!isMetadataObject(entry)) break;
    const { audioSec, wallMs, source } = entry as { audioSec?: unknown; wallMs?: unknown; source?: unknown };
    if (typeof audioSec !== 'number' || !Number.isFinite(audioSec) || audioSec < cursor) break;
    if (typeof wallMs !== 'number' || !Number.isFinite(wallMs)) break;
    if (source !== 'client' && source !== 'gateway') break;
    marks.push({ audioSec, wallMs, source });
    cursor = audioSec;
  }
  return marks.slice(-MAX_CLOCK_MARKS);
}

function parseCaptureMember(raw: unknown): CaptureMember | undefined {
  if (!isMetadataObject(raw)) return undefined;
  const { captureGroupId, micId, speakerRole } = raw as { captureGroupId?: unknown; micId?: unknown; speakerRole?: unknown };
  if (typeof captureGroupId !== 'string' || captureGroupId.length === 0) return undefined;
  if (typeof micId !== 'string' || !MIC_ID_PATTERN.test(micId)) return undefined;
  return { captureGroupId, micId, ...(isSpeakerRole(speakerRole) ? { speakerRole } : {}) };
}

// =============================================================================
// TASK-1100 (AC-6, OD-6) — clock marks: the session's audio clock mapped to wall time
// =============================================================================
//
// The audio clock above (bytes forwarded = samples the ASR fed) is exact WITHIN a session but says
// nothing about WHEN that audio was captured, so it cannot interleave two microphones: each session
// starts its clock at its own first byte and freezes it while paused. A clock mark pins one audio
// offset to a wall instant. Two sources:
//
//  - `client` — the capture agent's `{type:'clock', captureMs}` frame: "the audio I send next was
//    captured at `captureMs`". It travels IN BAND on the audio socket, so the offset it lands at is
//    exact whatever the network did, and every mic of a group shares the agent's one clock. This is
//    what meets US-22-AC2 (≤ 50 ms).
//  - `gateway` — the fallback, the gateway's own receipt time of a grouped session's first byte and
//    of the first byte after each resume. It carries each socket's network delay, so it orders mics
//    only as well as their jitter allows.
//
// A mark orders the transcript; it never authorises anything (README R-3).

/**
 * Bound on a session's clock marks. A client sends one before its first audio, one per resume and
 * optionally one per 10 s — a few hundred over a long consultation. Over the bound the OLDEST are
 * dropped: they map audio whose segments were ingested long ago.
 */
export const MAX_CLOCK_MARKS = 1024;

/** True when a client capture clock sits within `maxSkewMs` of the gateway's own clock (inclusive). */
export function isClockWithinSkew(captureMs: number, nowMs: number, maxSkewMs: number): boolean {
  return Number.isFinite(captureMs) && Number.isFinite(nowMs) && Math.abs(captureMs - nowMs) <= maxSkewMs;
}

/**
 * Add `mark` to a session's clock marks.
 *
 *  - **Never rewind.** `audioSec` is clamped to the last mark's offset (the audio clock only grows;
 *    a rebuilt session whose persisted offset lagged must not place a mark before the ones it holds).
 *  - **Same offset.** A gateway mark never displaces a client mark there (the client clock is the one
 *    every mic shares); any other mark at the same offset replaces the last one.
 *  - **Bounded** at {@link MAX_CLOCK_MARKS}, oldest dropped.
 *
 * Returns THE SAME ARRAY when nothing changed (a non-finite mark, a gateway mark under a client
 * one), so the caller writes nothing to Redis — the same identity contract as {@link setMetadataAt}.
 */
export function placeClockMark(marks: readonly ClockMark[], mark: ClockMark): ClockMark[] {
  if (!Number.isFinite(mark.audioSec) || !Number.isFinite(mark.wallMs)) return marks as ClockMark[];
  const last = marks.length > 0 ? marks[marks.length - 1] : undefined;
  const audioSec = Math.max(mark.audioSec > 0 ? mark.audioSec : 0, last?.audioSec ?? 0);
  const placed: ClockMark = { audioSec, wallMs: mark.wallMs, source: mark.source };
  if (last && last.audioSec === audioSec) {
    if (placed.source === 'gateway' && last.source === 'client') return marks as ClockMark[];
    return [...marks.slice(0, -1), placed];
  }
  const next = [...marks, placed];
  return next.length > MAX_CLOCK_MARKS ? next.slice(next.length - MAX_CLOCK_MARKS) : next;
}

/**
 * TASK-1100 (review B) — drop every mark at or after `audioSec`: what a capture RESUME does with the
 * marks placed since the pause at that offset. The audio clock freezes while paused, so a mark taken
 * then sits at the frozen offset and would date the post-resume audio at the paused instant (and,
 * as a client mark, would also swallow the gateway's resume mark at the same offset). Returns THE
 * SAME ARRAY when nothing is dropped (or `audioSec` is not finite), like {@link placeClockMark}.
 */
export function dropClockMarksFrom(marks: readonly ClockMark[], audioSec: number): ClockMark[] {
  if (!Number.isFinite(audioSec)) return marks as ClockMark[];
  const keep = marks.findIndex((mark) => mark.audioSec >= audioSec);
  return keep === -1 ? (marks as ClockMark[]) : marks.slice(0, keep);
}

/** The newest mark at or before `audioSec` (binary search; marks are offset-ordered). */
function markAtOrBefore(marks: readonly ClockMark[], audioSec: number): ClockMark | undefined {
  let lo = 0;
  let hi = marks.length - 1;
  let found: ClockMark | undefined;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid].audioSec <= audioSec) {
      found = marks[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Wall-clock epoch ms of the audio at session offset `audioSec`, extrapolated from the nearest mark
 * at or before it; `undefined` before the first mark (nothing is invented for that stretch).
 */
export function wallTimeOf(marks: readonly ClockMark[], audioSec: number): number | undefined {
  if (!Number.isFinite(audioSec)) return undefined;
  const mark = markAtOrBefore(marks, audioSec);
  return mark ? Math.round(mark.wallMs + (audioSec - mark.audioSec) * 1000) : undefined;
}

/**
 * The wall-clock window of a segment `[startSec, endSec]`. BOTH bounds come from the mark at or
 * before its START, so a mark that happens to fall inside the segment cannot stretch or shrink it.
 */
export function wallWindowOf(marks: readonly ClockMark[], startSec: number, endSec: number): { wallStartMs: number; wallEndMs: number } | undefined {
  if (!Number.isFinite(startSec)) return undefined;
  const mark = markAtOrBefore(marks, startSec);
  if (!mark) return undefined;
  const end = Number.isFinite(endSec) && endSec >= startSec ? endSec : startSec;
  return {
    wallStartMs: Math.round(mark.wallMs + (startSec - mark.audioSec) * 1000),
    wallEndMs: Math.round(mark.wallMs + (end - mark.audioSec) * 1000),
  };
}

/**
 * Redis key prefix of a session's persisted {@link StreamMetadataMarks}. The gateway writes it
 * (`bindMetadataMarks`); the transcript record reads it to attribute ingested segments.
 */
export const STREAM_SESSION_MARKS_KEY_PREFIX = 'stream-session-marks:';

/**
 * TASK-1100 follow-up — Redis key prefix of the gateway's "this session forwarded audio" marker,
 * written once at the first audio frame and never cleared at teardown (it expires). A stop reads it
 * to tell a session that finalized with NO audio (no final transcript will ever come) from one whose
 * final is still on its way.
 */
export const STREAM_SESSION_AUDIO_KEY_PREFIX = 'stream-session-audio:';

/**
 * The `speaker_label` the client declared for the microphone in force over the larger share of
 * `[startSec, endSec]` (session-relative audio seconds), or `undefined` when nothing was declared
 * then, or the declaration carries no label. Never invents one.
 */
export function declaredSpeakerLabel(spans: readonly MetadataSpan[], startSec: number, endSec: number): string | undefined {
  const label = metadataInForce(clipSpansToWindow(spans, startSec, endSec, endSec))?.speaker_label;
  return typeof label === 'string' && label.trim() ? label.trim() : undefined;
}
