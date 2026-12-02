/**
 * `RealtimeSttSocket` — the Node client for HOPE's `/ws/stt/stream` protocol
 * (TASK-933, owner decision OD-2: the realtime socket lives in
 * `@arcaai/vox-node`).
 *
 * ## This is a socket client, not an audio pipeline
 *
 * `@arcaai/vox-node` has no audio PIPELINE and never will — no capture, no VAD,
 * no denoise, no model. That is the browser rule ("the browser never runs a
 * model") stated for the server: inference belongs to the tenant's published
 * ASR Agent, resolved by the gateway. What this class does is speak the wire
 * protocol: frame PCM16 up, decode transcripts down, and survive a drop.
 *
 * You bring PCM16 LE mono frames from wherever you already have them.
 *
 * ## Zero dependencies, which decides the runtime floor
 *
 * The socket is `globalThis.WebSocket` and nothing else — present in Node 22+,
 * Bun, Deno and edge runtimes. On a runtime without it this throws
 * {@link SocketUnavailableError} naming that floor rather than importing a
 * polyfill the integrator did not ask for. Same posture as `core/socket.ts`.
 *
 * ## Authentication: a ticket in the URL, never a credential
 *
 * The WS handshake carries `?sessionId=&ticket=`. The ticket is minted BY the
 * session routes (`createStreamSession` / `refreshTicket`), scoped
 * `stt_session:<sessionId>`, and SINGLE-USE — consumed at the first open. A
 * service-account token or a JWT never appears in this URL: a query string is
 * logged by every proxy on the path, which is the whole reason the ticket
 * exists.
 *
 * Because the ticket is single-use, EVERY reconnect needs a fresh one. This
 * class refreshes LAZILY — at the moment it needs a ticket, not on a background
 * timer — because a timer would mint tickets for a live socket that has already
 * consumed the only one it will ever use. Expiry is still honoured: a ticket
 * inside {@link RealtimeSttSocketOptions.refreshSkewMs} of `ticketExpiresAt` is
 * replaced before it is used.
 */

import {
  DEFAULT_STT_ACK_STALL_TIMEOUT_MS,
  DEFAULT_STT_IDLE_PING_INTERVAL_MS,
  DEFAULT_STT_CONNECT_TIMEOUT_MS,
  DEFAULT_STT_RECONNECT_POLICY,
  MAX_TIMER_DELAY_MS,
  REPLAY_WINDOW_BYTES,
  STT_ACK_STALL_CLOSE_CODE,
  STT_ACK_STALL_CLOSE_REASON,
  STT_CONNECT_TIMEOUT_CLOSE_CODE,
  STT_CONNECT_TIMEOUT_CLOSE_REASON,
  STT_RECONNECT_POLICY_BOUNDS,
  clampSttReconnectPolicy,
  type SttReconnectPolicyShape,
} from '@arcaai/types';
import { SocketUnavailableError } from './errors';
import { CAPTURE_TAKEN_OVER_CLOSE_CODE, CAPTURE_TAKEN_OVER_CLOSE_REASON } from '../types/consultation-lifecycle';
import { SPEAKER_ROLES, SPEAKER_ROLE_METADATA_KEY, isSpeakerRole } from '../types/stt';
import type {
  SttAudioAckMessage,
  SttClockFrame,
  SttErrorMessage,
  SttGapMessage,
  SttReadyMessage,
  SttResumeFailedMessage,
  SttResumedMessage,
  SttStatusMessage,
  SttTranscriptResult,
} from '../types/stt';

/**
 * TASK-951 — hard ceiling on ONE {@link RealtimeSttSocket.setMetadata} object, in bytes of
 * JSON. Restated here rather than imported because this package has zero runtime dependencies;
 * the gateway enforces the same number and answers `METADATA_TOO_LARGE` to anything over it.
 */
export const MAX_STT_METADATA_BYTES = 2048;

/**
 * TASK-1184 W2 — the largest PCM frame this socket puts on the wire, in bytes. The gateway refuses
 * any inbound frame above 64 KiB (close 1009); a larger `sendPcm16` frame is split into pieces of
 * at most this size (1 s of 16 kHz PCM16), each numbered and acknowledged on its own.
 */
export const MAX_AUDIO_FRAME_BYTES = 32 * 1024;

/**
 * TASK-1184 (OD-13) — sent but unacknowledged audio held for replay after a reconnect: 120 s of
 * 16 kHz mono PCM16 (OD-W7-63, 2026-11-29 — lab E-6 r12: a lagging replica slows acks ~25 s and the
 * failover stops them ~30 s more; 60 s since OD-W7-39, 30 s before that — lab E-18 §12: a frozen
 * session can take ~45 s to reach a live gateway). Past it the oldest frame
 * is forgotten (acks keep the ring far smaller).
 */
export const DEFAULT_REPLAY_RING_MAX_BYTES = 3_840_000;

/** How long a resume waits for the gateway's `ready` before proceeding anyway (an older gateway). */
export const RESUME_READY_GRACE_MS = 1_000;

/** The ticket-bearing subset of a stream session this class needs. */
export interface RealtimeSttSocketSession {
  sessionId: string;
  /** Single-use, consumed at the first WS open. */
  ticket: string;
  /** Epoch milliseconds. */
  ticketExpiresAt: number;
  /** Gateway-relative WS path. Defaults to `/ws/stt/stream`. */
  wsUrl?: string;
  /**
   * TASK-1184 W8 E1 — the reconnect policy the gateway served on stream-session create, resolved for
   * the tenant. `ackStallTimeoutMs` (W8 E1) and `connectTimeoutMs` (W8 E2) bound each connection;
   * `maxAttempts`, `baseDelayMs`, `maxDelayMs` and `resumeGraceMs` (W8 E7) bound the automatic
   * resume. Every field is clamped to the shared bounds, and each is absent from a gateway that
   * predates it.
   */
  reconnectPolicy?: Partial<SttReconnectPolicyShape>;
}

/** Why the socket closed. */
export interface RealtimeSttCloseEvent {
  /** WebSocket close code, when the runtime reported one. */
  code?: number;
  /** `true` when {@link RealtimeSttSocket.close} caused it. */
  requested: boolean;
  /** `true` when an automatic resume is about to be attempted. */
  resuming: boolean;
  /**
   * TASK-1105: `true` when the gateway closed this socket with 4409 `CAPTURE_TAKEN_OVER` because another session
   * took the capture over. Never auto-resumed: resuming would steal the capture back. Stop streaming.
   */
  takenOver: boolean;
}

/** The event map. Every payload is the decoded server frame, verbatim. */
export interface RealtimeSttSocketEvents {
  transcript: SttTranscriptResult;
  status: SttStatusMessage;
  /**
   * A server `error` frame, a resume the server REFUSED
   * ({@link SttResumeFailedMessage} — a real transcript gap, not a retryable
   * hiccup), or a local failure that ended a reconnect attempt.
   */
  error: SttErrorMessage | SttResumeFailedMessage | Error;
  resumed: SttResumedMessage;
  /**
   * The gateway is ready to carry results on THIS connection (TASK-985 M-22).
   * Gate your first `sendPcm16` on it when you care that the earliest partials
   * of a consultation are not produced before anything is listening.
   */
  ready: SttReadyMessage;
  /**
   * The gateway DISCARDED results (TASK-985 M-43). A real hole in the
   * transcript, not a retryable hiccup — the audio was transcribed and the text
   * was then dropped, so no resume brings it back.
   */
  gap: SttGapMessage;
  close: RealtimeSttCloseEvent;
}

export type RealtimeSttEventName = keyof RealtimeSttSocketEvents;

/** Construction options. */
export interface RealtimeSttSocketOptions {
  /** The gateway origin, e.g. `http://localhost:8868`. A trailing `/api/v1` is stripped — the socket route is not under the API prefix. */
  baseUrl: string;
  session: RealtimeSttSocketSession;
  /**
   * Mint a fresh single-use ticket. Wired for you by
   * {@link SttResource.socket}; supply your own only when you are constructing
   * this class directly.
   *
   * WITHOUT it the socket can be opened exactly once and never resumed — the
   * ticket it was handed is consumed at that open, so there is nothing left to
   * reconnect with.
   */
  refreshTicket?: (sessionId: string) => Promise<{ ticket: string; ticketExpiresAt: number }>;
  /**
   * Sent as `?tenantId=` on the handshake. OPTIONAL and not an access control:
   * the gateway resolves tenancy from the TICKET. It exists for clients whose
   * own guard reads a tenant claim off the URL.
   */
  tenantId?: string;
  /**
   * Reconnect and re-handshake automatically after a close this client did not
   * ask for. Default `true` when {@link refreshTicket} is wired, and ignored
   * (there is nothing to reconnect with) when it is not.
   */
  autoResume?: boolean;
  /**
   * Attempts made by one automatic resume before it gives up and emits `error`. When unset, the
   * served `session.reconnectPolicy.maxAttempts` (TASK-1184 W8 E7), else the platform default (5).
   */
  maxResumeAttempts?: number;
  /**
   * Delay before each automatic resume attempt, in ms, multiplied by the attempt number (linear).
   * When unset (TASK-1184 W8 E7), the backoff is the served policy's — `baseDelayMs × 2^(n-1)`,
   * capped at `maxDelayMs` — else the platform default (1 s doubling to 15 s). Either way up to 50 %
   * jitter is added (TASK-1184) so a draining pod's sockets do not all return at once, and a
   * 1012 / 1013 close's `retryAfterSeconds` is a floor on the first delay, with the jitter above it.
   * No attempt starts after the served `resumeGraceMs` from the drop: the session is finalized then.
   */
  resumeDelayMs?: number;
  /** TASK-1184 (OD-13) — bytes of unacknowledged audio held for replay. Default {@link DEFAULT_REPLAY_RING_MAX_BYTES}. */
  replayRingMaxBytes?: number;
  /**
   * TASK-1184 W8 E1 (OD-W7-34) — the ack-stall liveness timeout, in ms. While the gateway acks audio
   * and a sent frame is unacknowledged, a socket that delivers NO inbound frame for this long is
   * closed locally ({@link STT_ACK_STALL_CLOSE_CODE} 4504 `ACK_STALL`, reported on the `close` event)
   * and auto-resumed, replaying the unacked frames. The tenant-governed value the gateway serves on
   * `session.reconnectPolicy.ackStallTimeoutMs` wins over this option; with neither, 10 000.
   * Clamped to 2 000 .. 60 000.
   */
  ackStallTimeoutMs?: number;
  /**
   * TASK-1184 W8 E2 (OD-W7-37) — the connect/handshake timeout, in ms. Every connect attempt (the
   * first connect and every resume) that has not delivered the gateway's `ready` within this long of
   * creating its socket is abandoned: closed locally ({@link STT_CONNECT_TIMEOUT_CLOSE_CODE} 4408
   * `CONNECT_TIMEOUT`), its late events ignored, and counted as a failed attempt of the resume loop.
   * A first connect that has not opened by then rejects, as a refused one does. The tenant-governed
   * value the gateway serves on `session.reconnectPolicy.connectTimeoutMs` wins over this option;
   * with neither, 5 000. Clamped to 1 000 .. 30 000.
   */
  connectTimeoutMs?: number;
  /**
   * TASK-1184 OD-W7-60 (F-E6-11) — the idle ping interval, in ms. A ready socket that has received
   * no inbound frame for this long sends `{"type":"ping"}` and arms the ack-stall window
   * (`ackStallTimeoutMs`); any inbound frame (the gateway's `pong`) disarms it, and on expiry the
   * socket is closed locally (4504 `ACK_STALL`) and auto-resumed. Applies with or without unacked
   * audio and while capture is paused, so an idle client notices a lost gateway before its session
   * expires. The value served on `session.reconnectPolicy.idlePingIntervalMs` wins over this
   * option; with neither, 15 000. Clamped to 5 000 .. 60 000.
   */
  idlePingIntervalMs?: number;
  /** A ticket within this many ms of expiry is replaced before use. Default `10_000`. */
  refreshSkewMs?: number;
  /** Injectable clock, for tests. */
  now?: () => number;
  /**
   * TASK-1100 (OD-6) — send the capture-clock `clock` frame for you. `true` = a frame immediately
   * before the first audio frame of every connection (the first connect and each resume), which is
   * where the gateway wants it: it places the mark at the session's current audio offset, so a frame
   * sent at connect time with audio starting later would skew the alignment. `{ intervalMs }` also
   * repeats it on that cadence while connected (the contract suggests 10 000). The value is
   * `options.now()` (epoch ms) — pass a `now` that reads the ONE capture clock shared by every mic
   * of the group. Off by default: an ungrouped session's wire stays byte-identical. Prefer calling
   * {@link RealtimeSttSocket.sendClock} yourself when you hold a more exact capture timestamp.
   */
  captureClock?: boolean | { intervalMs?: number };
  /** Injectable sleep, for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Minimal structural view of the platform `WebSocket` — only what this module uses. */
interface SocketLike {
  addEventListener(type: string, listener: (event: never) => void): void;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

interface SocketConstructor {
  new (url: string): SocketLike;
}

/**
 * TASK-1184 F-E6-13 — the `error` event `code` of a resume refused because this side dropped audio
 * the gateway never acknowledged (replay ring overflow, or a ring cleared by `resume_failed`).
 */
const AUDIO_REPLAY_LOST_CODE = 'AUDIO_REPLAY_LOST';

/** Thrown out of `resume()` once the refusal above has been emitted; never retried. */
class AudioReplayLostError extends Error {}

const DEFAULT_WS_PATH = '/ws/stt/stream';
const DEFAULT_REFRESH_SKEW_MS = 10_000;
/**
 * How long {@link RealtimeSttSocket.finalize} and
 * {@link RealtimeSttSocket.waitForClosed} wait for the server's terminal frame
 * before proceeding anyway (TASK-985 M-05). Generous, because the tail decode
 * of a long utterance runs on a shared model lock — and bounded, because a
 * teardown that can hang is a teardown a caller cannot use.
 */
const DEFAULT_FINALIZE_TIMEOUT_MS = 5_000;
/** TASK-1184 W8 F3 — the longest served `ready.finalizeTimeoutMs` honoured: a teardown stays bounded. */
const MAX_FINALIZE_TIMEOUT_MS = 600_000;

/** Strip trailing slashes and a trailing `/api/v1`, then swap the scheme for its socket form. */
function socketOrigin(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\/+$/, '');
  if (base.toLowerCase().endsWith('/api/v1')) base = base.slice(0, -'/api/v1'.length);
  const url = new URL(base);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  return `${url.protocol}//${url.host}`;
}

/**
 * TASK-1184 (OD-16) — the retry hint of a 1012 / 1013 close reason, in ms, or `null` when it names
 * none. Reads `retryAfterSeconds` (`{code, scope?, retryAfterSeconds}`, L-W4's 429 body), else the
 * older `retryAfterMs`. `0` is a hint too: "come back now, with jitter".
 */
function retryAfterFromCloseReason(reason: unknown): number | null {
  if (typeof reason !== 'string' || reason.length === 0) return null;
  try {
    const parsed = JSON.parse(reason) as { retryAfterMs?: unknown; retryAfterSeconds?: unknown };
    // The 1013 reason is `{code, scope?, retryAfterSeconds}` (L-W4's 429 body); `retryAfterMs` is
    // the pre-release spelling of this lane, still read.
    const seconds = parsed?.retryAfterSeconds;
    const ms = typeof seconds === 'number' ? seconds * 1000 : typeof parsed?.retryAfterMs === 'number' ? parsed.retryAfterMs : undefined;
    return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 2_147_483_647) : null;
  } catch {
    return null;
  }
}

/** TASK-1184 W8 E1 / E2 — served policy → option → default, clamped to the shared bounds. */
function resolvePolicyTimeoutMs(
  options: RealtimeSttSocketOptions,
  field: 'ackStallTimeoutMs' | 'connectTimeoutMs' | 'idlePingIntervalMs',
  fallback: number,
): number {
  const { min, max } = STT_RECONNECT_POLICY_BOUNDS[field];
  for (const value of [options.session.reconnectPolicy?.[field], options[field]]) {
    if (typeof value === 'number' && Number.isFinite(value)) return Math.min(max, Math.max(min, Math.round(value)));
  }
  return fallback;
}

/** TASK-1184 W8 E7 — one automatic resume's budget: attempts, the backoff before attempt `n`, the window. */
interface ResumeBudget {
  attempts: number;
  /** The jitter-free wait before attempt `n` (1-based). */
  backoffMs: (attempt: number) => number;
  /** The least jitter a server retry hint gets above it. */
  baseDelayMs: number;
  /** No attempt starts this long after the drop (the gateway's resume grace window). */
  graceMs: number;
}

/**
 * TASK-1184 W8 E7 — served policy (clamped, as vox clamps it) → platform code defaults; an explicit
 * `maxResumeAttempts` / `resumeDelayMs` option wins over both. With no served `resumeGraceMs` the
 * budget is bounded by its attempts alone.
 */
function resolveResumeBudget(options: RealtimeSttSocketOptions): ResumeBudget {
  const fallback: SttReconnectPolicyShape = { ...DEFAULT_STT_RECONNECT_POLICY, resumeGraceMs: MAX_TIMER_DELAY_MS };
  const policy = clampSttReconnectPolicy({ ...fallback, ...options.session.reconnectPolicy }, fallback);
  const linearMs = options.resumeDelayMs;
  return {
    attempts: options.maxResumeAttempts ?? policy.maxAttempts,
    backoffMs:
      linearMs !== undefined ? (attempt) => linearMs * attempt : (attempt) => Math.min(policy.baseDelayMs * 2 ** (attempt - 1), policy.maxDelayMs),
    baseDelayMs: linearMs ?? policy.baseDelayMs,
    graceMs: policy.resumeGraceMs,
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A live `/ws/stt/stream` connection for ONE streaming session.
 *
 * ```ts
 * const session = await hope.stt.createStreamSession({ consultationId });
 * const socket = hope.stt.socket(session);
 * socket.on('transcript', (t) => { if (t.isFinal) append(t.text); });
 * await socket.connect();
 * for await (const frame of pcm16Frames) socket.sendPcm16(frame);
 * await socket.finalize();  // ends the SESSION and waits for the tail
 * socket.close();           // ends the SOCKET — the gateway never does it for you
 * ```
 */
export class RealtimeSttSocket {
  /** The session this socket streams for. */
  readonly sessionId: string;

  private readonly options: RealtimeSttSocketOptions;
  private readonly origin: string;
  private readonly path: string;
  private readonly listeners = new Map<RealtimeSttEventName, Set<(payload: never) => void>>();

  private socket: SocketLike | null = null;

  /** The socket `close()` asked to shut down, kept until the transport reports it. */

  private closingSocket: SocketLike | null = null;
  private ticket: string;
  private ticketExpiresAt: number;
  /** A ticket is consumed at the handshake — the next connect MUST mint another. */
  private ticketConsumed = false;
  private requestedClose = false;
  private resuming = false;
  private observedSeq = 0;

  // TASK-1184 W2 — zero-loss audio. Binary frames are numbered 1, 2, … in send order, exactly as
  // the gateway counts them; the ones it has not acknowledged are held for replay.
  private audioSeq = 0;
  private unacked: Array<{ seq: number; payload: Uint8Array; bytes: number }> = [];
  private unackedBytes = 0;
  private audioAck = 0;
  /**
   * TASK-1184 F-E6-13 — the highest audio seq this side dropped WITHOUT an ack (ring overflow, or a
   * ring cleared by `resume_failed`). While it is above `audioAck`, a numbered resume would let the
   * gateway's next cumulative ack cover frames that were never stored, so the resume is refused.
   */
  private audioLostThroughSeq = 0;
  /** A resume was refused for the loss above: the session cannot continue on this client. */
  private audioReplayLost = false;
  /** The gateway acknowledges audio (its `ready` carried `audioAckSeq`); hold nothing otherwise. */
  private audioAckSupported = false;
  /** Capture paused: the gateway discards audio uncounted, so this side neither counts nor sends it. */
  private captureSuspended = false;
  /** TASK-1184 (OD-16) — a 1012 / 1013 close's retry hint (ms): the floor of the next resume delay. `null` = none. */
  private retryHintMs: number | null = null;
  /**
   * TASK-1184 W2d (E-4 §6.1) — true from a resume's socket `open` until its `{type:'resume'}` is
   * sent. Binary frames carry no seq, so a frame on the wire before the handshake is numbered blind
   * by the gateway: frames sent in that window are HELD (and stay in the replay ring) and go out
   * after the handshake, in seq order. `heldForHandshake` keeps them for a gateway that does not
   * ack (its `ready` clears the ring).
   */
  private handshakePending = false;
  /** TASK-1184 W8 E4 — the hold above is a first connect's wait for `ready` (no resume handshake follows). */
  private connectHold = false;
  private heldForHandshake: Array<{ seq: number; payload: Uint8Array }> = [];
  /** The current connection's `ready`, or a waiter for it (rejected when the attempt is abandoned). */
  private readyFrame: SttReadyMessage | null = null;
  private readyWaiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  /** TASK-1100: a clock frame is owed before the next audio frame (set on every attach when `captureClock` is on). */
  private clockPending = false;
  private clockTimer: ReturnType<typeof setInterval> | undefined;
  /** TASK-1184 W8 E1 — the resolved ack-stall timeout, and its window while armed. */
  private readonly ackStallTimeoutMs: number;
  private ackStallTimer: ReturnType<typeof setTimeout> | undefined;
  /** TASK-1184 OD-W7-60 — the resolved idle ping interval, its timer, and whether a ping awaits any reply. */
  private readonly idlePingIntervalMs: number;
  private idlePingTimer: ReturnType<typeof setTimeout> | undefined;
  private idlePingAwaiting = false;
  /** A `finalize()` is in flight: a quiet gateway finishing the tail is not a dead one. */
  private finalizing = false;
  /** TASK-1184 W8 F3 — the in-flight finalize gives up when an automatic resume does. */
  private finalizeGiveUp: (() => void) | null = null;
  /** TASK-1184 W8 F3 — the last `ready.finalizeTimeoutMs` the gateway served (kept across sockets). */
  private servedFinalizeTimeoutMs: number | undefined;
  /** TASK-1184 W8 E2 — the resolved connect/handshake timeout, and the deadline of the attempt in flight. */
  private readonly connectTimeoutMs: number;
  private connectTimer: ReturnType<typeof setTimeout> | undefined;
  /** Sockets abandoned at the connect deadline: every late event of theirs is ignored. */
  private readonly abandonedSockets = new WeakSet<SocketLike>();
  /**
   * Resume attempts spent since the gateway last said `ready`. An attempt whose socket is abandoned
   * after `resume()` already returned (an older-gateway grace path) still counts, so a gateway that
   * opens and never says `ready` cannot reset the budget.
   */
  private resumeAttemptsUsed = 0;
  /** TASK-1184 W8 E7 — when the drop that began the current resume episode happened (cleared on `ready`). */
  private resumeEpisodeStartedAt: number | undefined;
  /**
   * TASK-1184 W8 E2 (OD-W7-38) — a paced resume replay is in flight: the ring is sent in windows of
   * at most {@link REPLAY_WINDOW_BYTES}, the next one after an ack covering `replaySentSeq`. New
   * audio is held in the ring (not sent) until the replay has drained.
   */
  private replayPacing = false;
  private replaySentSeq = 0;

  constructor(options: RealtimeSttSocketOptions) {
    this.options = options;
    this.sessionId = options.session.sessionId;
    this.ticket = options.session.ticket;
    this.ticketExpiresAt = options.session.ticketExpiresAt;
    this.origin = socketOrigin(options.baseUrl);
    this.path = options.session.wsUrl?.trim() || DEFAULT_WS_PATH;
    this.ackStallTimeoutMs = resolvePolicyTimeoutMs(options, 'ackStallTimeoutMs', DEFAULT_STT_ACK_STALL_TIMEOUT_MS);
    this.connectTimeoutMs = resolvePolicyTimeoutMs(options, 'connectTimeoutMs', DEFAULT_STT_CONNECT_TIMEOUT_MS);
    this.idlePingIntervalMs = resolvePolicyTimeoutMs(options, 'idlePingIntervalMs', DEFAULT_STT_IDLE_PING_INTERVAL_MS);
  }

  /** Highest transcript `seq` this socket has actually observed — what a resume asks to continue from. */
  get lastSeq(): number {
    return this.observedSeq;
  }

  /** TASK-1184 — audio frames sent and not yet acknowledged (held for replay). */
  get unackedAudioFrames(): number {
    return this.unacked.length;
  }

  /** TASK-1184 — the highest audio seq the gateway reported durable. */
  get lastAudioAckSeq(): number {
    return this.audioAck;
  }

  /** `true` between a successful {@link connect} and the socket closing. */
  get connected(): boolean {
    return this.socket !== null;
  }

  /** Subscribe. Returns an unsubscribe function, so a caller need not keep the listener around to remove it. */
  on<E extends RealtimeSttEventName>(event: E, listener: (payload: RealtimeSttSocketEvents[E]) => void): () => void {
    const set = this.listeners.get(event) ?? new Set();
    set.add(listener as (payload: never) => void);
    this.listeners.set(event, set);
    return () => this.off(event, listener);
  }

  /** Unsubscribe a listener registered with {@link on}. */
  off<E extends RealtimeSttEventName>(event: E, listener: (payload: RealtimeSttSocketEvents[E]) => void): void {
    this.listeners.get(event)?.delete(listener as (payload: never) => void);
  }

  /**
   * Open the socket. Resolves once the handshake completes; rejects with
   * {@link SocketUnavailableError} on a runtime with no `WebSocket`, or with
   * whatever the ticket refresh threw.
   */
  async connect(): Promise<void> {
    this.requestedClose = false;
    await this.open();
    this.holdUntilReady();
  }

  /**
   * TASK-1184 W8 E4 (lab E-18 §12.7) — a first connect resolves on `open`, but the gateway attaches
   * its message handler only after its async handshake and then says `ready`: a binary frame that
   * arrives earlier is discarded UNCOUNTED, so every later frame is numbered one lower there than
   * here, the client's last frame is never acked and an idle socket trips the ack-stall close. Audio
   * sent before `ready` is therefore held (it stays in the replay ring) and goes out in seq order on
   * `ready`, or after {@link RESUME_READY_GRACE_MS} on an older gateway that never says it.
   */
  private holdUntilReady(): void {
    const socket = this.socket;
    if (!socket || this.readyFrame) return;
    this.handshakePending = true;
    this.connectHold = true;
    const sleep = this.options.sleep ?? defaultSleep;
    void sleep(RESUME_READY_GRACE_MS).then(() => {
      if (this.connectHold && this.socket === socket) this.releaseConnectHold();
    });
  }

  /** Send the audio held since `open`, in seq order, and stop holding. */
  private releaseConnectHold(): void {
    this.connectHold = false;
    this.handshakePending = false;
    const held = this.heldForHandshake;
    this.heldForHandshake = [];
    const socket = this.socket;
    if (!socket) return;
    this.joinHeldToRing(held);
    for (const frame of held) socket.send(frame.payload);
  }

  /**
   * Whether the gateway acks audio is known only from `ready`: held frames it will ack join the ring.
   * TASK-1184 W10a (E-6 F-E6-4) — also on a RESUME: frames numbered before the first `ready` (acks
   * not yet known) live only in `heldForHandshake`; a socket refused before `ready` hands them to
   * the resume, whose `audioFromSeq` must start at them and whose replay must carry them.
   */
  private joinHeldToRing(held: ReadonlyArray<{ seq: number; payload: Uint8Array }>): void {
    if (!this.audioAckSupported) return;
    const inRing = new Set(this.unacked.map((frame) => frame.seq));
    const join = held.filter((frame) => frame.seq > this.audioAck && !inRing.has(frame.seq));
    if (join.length === 0) return;
    this.unacked = [...join.map((frame) => ({ seq: frame.seq, payload: frame.payload, bytes: frame.payload.byteLength })), ...this.unacked].sort(
      (x, y) => x.seq - y.seq,
    );
    for (const frame of join) this.unackedBytes += frame.payload.byteLength;
    if (this.ackStallTimer === undefined) this.restartAckStallTimer();
  }

  /**
   * Send one PCM16 LE MONO frame, as a BINARY WebSocket frame.
   *
   * The gateway routes on the frame's binary flag — binary is audio, text is
   * control — so this needs no envelope and pays no base64 tax. Throws when the
   * socket is not open, rather than dropping audio into a closed connection,
   * which is unrecoverable and silent.
   */
  sendPcm16(frame: ArrayBuffer | ArrayBufferView): void {
    const socket = this.requireSocket();
    // TASK-1184 — the gateway drops audio while capture is paused WITHOUT counting it, so it is not
    // counted (or sent) here either: the two seqs must stay in step for a replay to land right.
    if (this.captureSuspended) return;
    // W2d — no clock frame before the handshake: it would mark an offset the held audio has not reached.
    // W8 E2 — nor during a paced replay: the mark would land ahead of the queued audio.
    if (this.clockPending && !this.handshakePending && !this.replayPacing) this.sendClock();
    const bytes = ArrayBuffer.isView(frame) ? new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength) : new Uint8Array(frame);
    if (bytes.byteLength <= MAX_AUDIO_FRAME_BYTES) {
      this.sendNumbered(socket, bytes, frame);
      return;
    }
    // Above the gateway's frame bound: split on a sample boundary (an even byte count).
    for (let offset = 0; offset < bytes.byteLength; offset += MAX_AUDIO_FRAME_BYTES) {
      const piece = bytes.subarray(offset, Math.min(offset + MAX_AUDIO_FRAME_BYTES, bytes.byteLength));
      this.sendNumbered(socket, piece, piece);
    }
  }

  /** Number one frame, hold an owned copy for replay when the gateway acks, and send it. */
  private sendNumbered(socket: SocketLike, bytes: Uint8Array, wire: ArrayBuffer | ArrayBufferView): void {
    const seq = ++this.audioSeq;
    if (this.audioAckSupported) {
      const owned = bytes.slice();
      this.unacked.push({ seq, payload: owned, bytes: owned.byteLength });
      this.unackedBytes += owned.byteLength;
      const max = this.options.replayRingMaxBytes ?? DEFAULT_REPLAY_RING_MAX_BYTES;
      // W8 E2 — during a paced replay only frames already on the wire may be forgotten: dropping an
      // unsent one would shift the gateway's count of every frame after it.
      while (this.unackedBytes > max && this.unacked.length > 1 && (!this.replayPacing || this.unacked[0]!.seq <= this.replaySentSeq)) {
        const evicted = this.unacked.shift()!;
        this.unackedBytes -= evicted.bytes;
        this.markAudioLost(evicted.seq);
      }
      // TASK-1184 W8 E1 — unacked audio exists: start the ack-stall window if it is not running. A
      // send proves nothing about the gateway, so it never RESTARTS a running window.
      if (this.ackStallTimer === undefined) this.restartAckStallTimer();
    }
    if (this.handshakePending) {
      // W2d — held until the resume handshake is out; bounded like the replay ring.
      this.heldForHandshake.push({ seq, payload: bytes.slice() });
      const max = this.options.replayRingMaxBytes ?? DEFAULT_REPLAY_RING_MAX_BYTES;
      let held = this.heldForHandshake.reduce((n, f) => n + f.payload.byteLength, 0);
      while (held > max && this.heldForHandshake.length > 1) {
        const dropped = this.heldForHandshake.shift()!;
        held -= dropped.payload.byteLength;
        // F-E6-13 — with acks the frame is still in the ring (its eviction is counted there); before
        // the first `ready` this hold is its only copy.
        if (!this.audioAckSupported) this.markAudioLost(dropped.seq);
      }
      return;
    }
    // W8 E2 — queued behind the paced replay (it is in the ring), sent in seq order when its window comes.
    if (this.replayPacing) return;
    socket.send(wire);
  }

  /** Forget every held frame at or below `seq`. */
  private applyAudioAck(seq: number): void {
    if (seq > this.audioAck) this.audioAck = seq;
    while (this.unacked.length > 0 && this.unacked[0]!.seq <= seq) this.unackedBytes -= this.unacked.shift()!.bytes;
    if (this.unacked.length === 0) this.clearAckStallTimer();
    // W8 E2 — the ack covers the window in flight: release the next one.
    if (this.replayPacing && seq >= this.replaySentSeq) this.sendReplayWindow();
  }

  /**
   * TASK-1184 W8 E2 (OD-W7-38) — send the next window of the replay: the unsent frames of the ring,
   * oldest first, up to {@link REPLAY_WINDOW_BYTES} (always at least one frame). When nothing unsent
   * is left the replay has drained and normal sending resumes.
   */
  private sendReplayWindow(): void {
    const socket = this.socket;
    if (!socket) {
      this.replayPacing = false;
      return;
    }
    let bytes = 0;
    let index = this.unacked.findIndex((frame) => frame.seq > this.replaySentSeq);
    while (index >= 0 && index < this.unacked.length) {
      const frame = this.unacked[index]!;
      if (bytes > 0 && bytes + frame.bytes > REPLAY_WINDOW_BYTES) break;
      socket.send(frame.payload);
      bytes += frame.bytes;
      this.replaySentSeq = frame.seq;
      index++;
    }
    this.replayPacing = index >= 0 && index < this.unacked.length;
  }

  /**
   * Send whatever the paced replay still holds, at once. A control frame that the gateway places on
   * its count of the audio (pause, stop, close, metadata, clock) must follow the audio counted before
   * it, so it never jumps the queue.
   */
  private flushPacedReplay(): void {
    const socket = this.socket;
    if (!this.replayPacing || !socket) return;
    for (const frame of this.unacked) if (frame.seq > this.replaySentSeq) socket.send(frame.payload);
    this.replaySentSeq = this.unacked.at(-1)?.seq ?? this.replaySentSeq;
    this.replayPacing = false;
  }

  private clearReplayRing(): void {
    this.unacked = [];
    this.unackedBytes = 0;
  }

  /** F-E6-13 — `seq` was dropped from this side before the gateway acknowledged it. */
  private markAudioLost(seq: number): void {
    if (seq > this.audioLostThroughSeq) this.audioLostThroughSeq = seq;
  }

  /**
   * F-E6-13 — the resume would skip audio this side dropped and the gateway never acknowledged: its
   * next cumulative ack would then cover frames that were never stored. Refuse it: send no `resume`,
   * close the socket, report the range as an `error` event, and stop resuming.
   */
  private refuseLossyResume(socket: SocketLike): never {
    const fromSeq = this.audioAck + 1;
    const toSeq = this.audioLostThroughSeq;
    this.audioReplayLost = true;
    this.handshakePending = false;
    this.heldForHandshake = [];
    this.clearReplayRing();
    const message = `RealtimeSttSocket (session ${this.sessionId}) cannot resume: audio frames ${fromSeq}–${toSeq} were dropped before the gateway acknowledged them, so a resume would mark them stored. The session cannot continue without that loss; open a new one.`;
    this.emit('error', { type: 'error', code: AUDIO_REPLAY_LOST_CODE, message });
    try {
      socket.close(1000, AUDIO_REPLAY_LOST_CODE);
    } catch {
      // A socket that cannot even be closed is still abandoned.
    }
    this.connectionLost(1000, AUDIO_REPLAY_LOST_CODE);
    throw new AudioReplayLostError(message);
  }

  /**
   * TASK-1100 (OD-6) — tell the gateway "the audio I send NEXT was captured at `captureMs`"
   * (epoch ms, UTC). The gateway places a clock mark at the session's current audio offset, which is
   * how the members of a capture group line up on ONE capture clock. Send it immediately before the
   * first audio frame and after each resume, optionally every 10 s — or let the socket do that with
   * the `captureClock` option. A value further than the platform's `stt.clock.maxSkewMs` from the
   * gateway clock is ignored with the non-fatal `CLOCK_INVALID` error event; the gateway then uses
   * its own marks. Ordering only, never authentication.
   *
   * @param captureMs defaults to `options.now()`.
   * @throws RangeError when `captureMs` is not a finite number.
   */
  sendClock(captureMs: number = (this.options.now ?? Date.now)()): void {
    if (typeof captureMs !== 'number' || !Number.isFinite(captureMs)) {
      throw new RangeError('sendClock: captureMs must be a finite number of epoch milliseconds.');
    }
    const socket = this.requireSocket();
    this.flushPacedReplay();
    const frame: SttClockFrame = { type: 'clock', captureMs };
    socket.send(JSON.stringify(frame));
    this.clockPending = false;
  }

  /**
   * TASK-951 — declare the metadata in force from HERE ON, in this session's audio.
   *
   * Call it whenever what you are capturing changes — the live microphone switches, a participant
   * takes over — and HOPE returns the result time-synced: every transcript carries
   * {@link SttTranscriptResult.metadata}, the object that was in force over ITS OWN audio
   * (sticky: audio sent without a new declaration inherits the last), and
   * {@link SttTranscriptResult.metadataSpans}, its exact bounds within the segment.
   *
   * ```ts
   * socket.setMetadata({ mic_id: 'mic-1' }); // before the first frame
   * // …stream…
   * socket.setMetadata({ mic_id: 'mic-2' }); // the other microphone is live now
   * // …transcripts carry `metadata.mic_id` = whichever was live over their audio…
   * ```
   *
   * There is no timestamp to pass, and that is deliberate: you cannot know how much of your
   * audio the platform has ingested, and a wall clock would not survive buffering or a resume.
   * The offset is the server's own count of the audio you have sent, which is the same quantity
   * the ASR derives segment times from.
   *
   * Call it BEFORE the first `sendPcm16` to label a session from its first sample. Re-stating
   * the value already in force is free — the server coalesces it — so a periodic re-send over a
   * lossy link costs nothing.
   *
   * TASK-1100 (PB-1): `speaker_role`, when present, must be a {@link SpeakerRole}
   * (`CLINICIAN | PATIENT | ATTENDANT | OTHER`); `speaker_label` is free display text. A nurse is
   * `ATTENDANT`.
   *
   * @throws TypeError when `speaker_role` is present and not a `SpeakerRole` — nothing is sent.
   * @throws RangeError when the object exceeds 2048 bytes of JSON. Thrown HERE rather than
   * answered by the server, so the caller sees it at the call site instead of on an async error
   * event two frames later.
   */
  setMetadata(value: Record<string, unknown>): void {
    if (SPEAKER_ROLE_METADATA_KEY in value && !isSpeakerRole(value[SPEAKER_ROLE_METADATA_KEY])) {
      throw new TypeError(`Stream metadata \`${SPEAKER_ROLE_METADATA_KEY}\` must be one of ${SPEAKER_ROLES.join(', ')}.`);
    }
    const bytes = new TextEncoder().encode(JSON.stringify(value)).length;
    if (bytes > MAX_STT_METADATA_BYTES) {
      throw new RangeError(`Stream metadata is ${bytes} bytes; the maximum is ${MAX_STT_METADATA_BYTES}.`);
    }
    const socket = this.requireSocket();
    this.flushPacedReplay();
    socket.send(JSON.stringify({ type: 'metadata', metadata: value }));
  }

  /**
   * Send a capture-control frame on the open session — `{ type: 'pause' }` stops capture after the
   * last bytes already sent are transcribed; `{ type: 'resume-capture' }` continues on the same
   * session and recording timeline.
   */
  sendControl(frame: Record<string, unknown>): void {
    const socket = this.requireSocket();
    this.flushPacedReplay();
    socket.send(JSON.stringify(frame));
    // TASK-1184 — stop/start counting audio in step with the gateway's own pause window.
    if (frame.type === 'pause') this.captureSuspended = true;
    else if (frame.type === 'resume-capture') this.captureSuspended = false;
    // TASK-1100 (review B) — the audio clock froze during the pause, so with the capture-clock
    // auto-send on, the first audio after a resume carries a FRESH clock frame (never the pre-pause
    // mark extrapolated across the pause).
    if (frame.type === 'resume-capture' && this.options.captureClock !== undefined && this.options.captureClock !== false) {
      this.clockPending = true;
    }
  }

  /**
   * Finalize the current utterance — and, despite the name, END THE SESSION.
   *
   * Sends the `{type:'stop'}` wire frame. The gateway forwards it to the
   * tenant's ASR service as a `finalize` control command, which flushes the
   * tail of the utterance: you see `status: finalizing`, then the last
   * transcripts, then `status: closed`. The session CANNOT be resumed
   * afterward, so this is the last thing you send on a session, not a
   * mid-stream punctuation mark.
   *
   * **It does NOT close this socket, and the gateway does not close it for
   * you.** This method's doc used to say it did (TASK-985 M-05); it never has.
   * Call {@link close} once this resolves — `close` is what sends
   * `{type:'close'}`, and without it the gateway sees an ordinary transport
   * close, waits out its grace window, and files the session as INTERRUPTED
   * even though you stopped it deliberately.
   *
   * Resolves on the terminal `status` frame (`closed` / `cancelled`), so the
   * caller knows WHEN the tail has been delivered instead of guessing. It
   * resolves — never rejects — on `timeoutMs`, because a server that has gone
   * quiet is a reason to proceed with teardown, not to strand it.
   *
   * TASK-1184 W8 F3 — `timeoutMs` defaults to the bound the gateway serves on
   * `ready.finalizeTimeoutMs` (derived from the platform's governed finalize
   * drain bound), and to 5 s only on a gateway that serves none: a fixed short
   * wait returned while the tail final was still on its way (lab E-19). A drop
   * during the wait does not end it: the automatic resume re-sends `stop` on
   * the new socket and the wait continues there; it ends early only when the
   * socket closes for good (or the resume gives up).
   *
   * ```ts
   * await socket.finalize();   // tail delivered
   * socket.close();            // { type: 'close' } — the clean, immediate end
   * await socket.waitForClosed();
   * ```
   */
  finalize(timeoutMs: number = this.servedFinalizeTimeoutMs ?? DEFAULT_FINALIZE_TIMEOUT_MS): Promise<void> {
    const socket = this.requireSocket();
    this.flushPacedReplay();
    socket.send(JSON.stringify({ type: 'stop' }));
    // TASK-1184 W8 E1 — the session is ending on purpose: no ack-stall close while the tail drains.
    this.finalizing = true;
    this.clearAckStallTimer();
    this.clearIdlePing();
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        this.finalizing = false;
        this.finalizeGiveUp = null;
        clearTimeout(timer);
        unsubStatus();
        unsubClose();
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      const unsubStatus = this.on('status', (status) => {
        if (status.status === 'closed' || status.status === 'cancelled') finish();
      });
      // A server that closes the transport instead of answering has also
      // finished; waiting out the timeout after that would be pure latency.
      // TASK-1184 W8 F3 — unless the socket is about to resume: the tail (and
      // `closed`) then arrive on the resumed socket, after `resume()` re-sends `stop`.
      const unsubClose = this.on('close', (event) => {
        if (!event.resuming) finish();
      });
      this.finalizeGiveUp = finish;
    });
  }

  /**
   * Resolve once the transport has actually torn down — the `close` event.
   *
   * Use it after {@link finalize} + {@link close} when teardown has to be
   * COMPLETE before the next thing happens (releasing a device, ending a
   * process), rather than merely requested. Resolves on `timeoutMs` with a
   * synthesised event rather than rejecting: a socket that will not report its
   * own close must not wedge a caller's shutdown path.
   */
  waitForClosed(timeoutMs = DEFAULT_FINALIZE_TIMEOUT_MS): Promise<RealtimeSttCloseEvent> {
    if (!this.socket) return Promise.resolve({ requested: this.requestedClose, resuming: false, takenOver: false });
    return new Promise<RealtimeSttCloseEvent>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        unsub();
        resolve({ requested: this.requestedClose, resuming: false, takenOver: false });
      }, timeoutMs);
      const unsub = this.on('close', (event) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(event);
      });
    });
  }

  /**
   * @deprecated Use {@link finalize} instead. Despite this method's old name and
   * its old doc comment ("the SESSION stays open — this is not a close"), it
   * ENDS THE SESSION — the wire frame it sends (`{type:'stop'}`) is forwarded to
   * the tenant's ASR service as a `finalize` control command, which flushes the
   * tail of the utterance and then closes the session. That doc comment was
   * wrong and cost two integrators the rest of a consultation when they called
   * this expecting the session to stay open. `stop()` is kept only as an alias
   * for source compatibility; it delegates to {@link finalize} and sends the
   * exact same wire frame.
   */
  stop(): Promise<void> {
    return this.finalize();
  }

  /**
   * End the session and close the socket.
   *
   * Sets the "the caller asked for this" flag first, so the close that follows
   * never triggers an automatic resume. The gateway finalizes upstream
   * immediately on `{type:'close'}` — there is no grace window.
   */
  close(): void {
    this.requestedClose = true;
    this.clearAckStallTimer();
    this.clearIdlePing();
    // The connect deadline stays armed: a close() before `open` must still let the open fail.
    const socket = this.socket;
    if (!socket) return;
    this.flushPacedReplay();
    try {
      socket.send(JSON.stringify({ type: 'close' }));
    } catch {
      // Already gone — closing is still the right next step.
    }
    socket.close(1000);
    // TASK-985 — do NOT null `this.socket` here. The transport's own `close`
    // listener does it, and it guards on `this.socket !== socket` so a
    // SUPERSEDED socket (one replaced by a resume) cannot emit. Clearing the
    // reference before the transport reports made that guard swallow the very
    // close we asked for, so `close()` meant the `close` event never fired and
    // `waitForClosed()` — whose documented use is exactly `close(); await
    // waitForClosed()` — could only ever resolve via its 5 s timeout, with a
    // synthesised event carrying no close code. Hand the socket to
    // `closingSocket` instead, which keeps the superseded-socket protection.
    this.closingSocket = socket;
  }

  /**
   * Reconnect on a FRESH ticket and send the resume handshake.
   *
   * `lastSeq` defaults to the highest transcript seq this socket observed. The
   * server replays everything above it and nothing at or below it; if the gap
   * has fallen out of its bounded buffer it answers `resume_failed`, which
   * arrives on the `error` event because a lost transcript span is a real
   * outcome, not a retryable hiccup.
   */
  async resume(lastSeq: number = this.observedSeq): Promise<void> {
    this.requestedClose = false;
    // W2d — from the moment the new socket opens until the handshake below is sent, audio is held.
    this.handshakePending = true;
    await this.open();
    // TASK-1184 — the gateway attaches its message handler only once the handshake checks pass and
    // then says `ready`; a frame sent before that is lost. Wait for it (bounded, so an older gateway
    // that never says `ready` still resumes), which also applies `ready.audioAckSeq` to the ring.
    await this.waitForReady();
    const socket = this.requireSocket();
    // W10a (F-E6-4) — the head held since a first connect that never saw `ready` is part of the replay.
    this.joinHeldToRing(this.heldForHandshake);
    // F-E6-13 — checked after `ready`, whose `audioAckSeq` may show the dropped frames durable after all.
    if (this.audioAckSupported && this.audioLostThroughSeq > this.audioAck) this.refuseLossyResume(socket);
    const audioFromSeq = this.audioAckSupported ? (this.unacked[0]?.seq ?? this.audioSeq + 1) : undefined;
    socket.send(JSON.stringify({ type: 'resume', sessionId: this.sessionId, lastSeq, ...(audioFromSeq !== undefined ? { audioFromSeq } : {}) }));
    // The held frames go out after the handshake and before any new audio, as one ordered replay.
    // With acks, the ring already holds every frame captured during the handshake; without them,
    // only those frames are re-sent (nothing older was ever kept).
    const held = this.heldForHandshake;
    this.heldForHandshake = [];
    this.handshakePending = false;
    if (this.audioAckSupported) {
      // TASK-1184 W8 E2 (OD-W7-38) — paced: one window now, the next on the ack covering it. A ring
      // under one window goes out whole, as before.
      this.replaySentSeq = 0;
      this.replayPacing = true;
      this.sendReplayWindow();
    } else {
      for (const frame of held) socket.send(frame.payload);
    }
    // TASK-1184 W8 F3 — a finalize was in flight when the previous socket dropped, and its `stop`
    // may never have reached the gateway: send it again, after the replayed audio it must follow.
    // The gateway's stop is idempotent (its end-of-stream is written once per session).
    if (this.finalizing) {
      this.flushPacedReplay();
      socket.send(JSON.stringify({ type: 'stop' }));
    }
  }

  private waitForReady(): Promise<void> {
    if (this.readyFrame) return Promise.resolve();
    const sleep = this.options.sleep ?? defaultSleep;
    let waiter: { resolve: () => void; reject: (error: Error) => void } | undefined;
    const ready = new Promise<void>((resolve, reject) => {
      waiter = { resolve, reject };
      this.readyWaiters.push(waiter);
    });
    // W8 E2 — once the race is over the waiter is gone: a later connect deadline must not mistake a
    // finished wait for a resume attempt still in flight.
    return Promise.race([ready, sleep(RESUME_READY_GRACE_MS)]).finally(() => {
      const index = waiter ? this.readyWaiters.indexOf(waiter) : -1;
      if (index >= 0) this.readyWaiters.splice(index, 1);
    });
  }

  // ---------------------------------------------------------------------------

  private requireSocket(): SocketLike {
    if (!this.socket) {
      throw new Error(`RealtimeSttSocket (session ${this.sessionId}) is not connected — call connect() (or resume()) before sending.`);
    }
    return this.socket;
  }

  private emit<E extends RealtimeSttEventName>(event: E, payload: RealtimeSttSocketEvents[E]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      (listener as (value: RealtimeSttSocketEvents[E]) => void)(payload);
    }
  }

  /** Replace the ticket when the one in hand is spent or about to expire. */
  private async ensureTicket(): Promise<void> {
    const now = (this.options.now ?? Date.now)();
    const skew = this.options.refreshSkewMs ?? DEFAULT_REFRESH_SKEW_MS;
    const stale = this.ticketConsumed || this.ticketExpiresAt - skew <= now;
    if (!stale) return;

    const refresh = this.options.refreshTicket;
    if (!refresh) {
      if (this.ticketConsumed) {
        throw new Error(
          `RealtimeSttSocket (session ${this.sessionId}) cannot reconnect: its stream ticket was consumed by the first handshake and no ` +
            '`refreshTicket` was wired. Construct it through `hope.stt.socket(session)`, which wires one.',
        );
      }
      return;
    }

    const next = await refresh(this.sessionId);
    this.ticket = next.ticket;
    this.ticketExpiresAt = next.ticketExpiresAt;
    this.ticketConsumed = false;
  }

  private buildUrl(): string {
    const url = new URL(this.path, `${this.origin}/`);
    url.searchParams.set('sessionId', this.sessionId);
    url.searchParams.set('ticket', this.ticket);
    if (this.options.tenantId) url.searchParams.set('tenantId', this.options.tenantId);
    return url.toString();
  }

  private async open(): Promise<void> {
    const Socket = (globalThis as { WebSocket?: SocketConstructor }).WebSocket;
    if (typeof Socket !== 'function') {
      throw new SocketUnavailableError(
        'The realtime STT socket (`hope.stt.socket`)',
        'Upgrade the runtime — `/ws/stt/stream` is a socket protocol and has no SSE alternative. For pre-recorded audio, submit a BATCH transcription instead (`hope.agents.transcribe`).',
      );
    }

    await this.ensureTicket();

    const socket = new Socket(this.buildUrl());
    this.ticketConsumed = true;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      // TASK-1184 W8 E2 (OD-W7-37) — the attempt's deadline, from creating the socket to `ready`.
      // Before `open` it fails the open, exactly like a refused upgrade; after it, the live socket is
      // abandoned (see `handleConnectTimeout`).
      this.clearConnectTimer();
      const timer = setTimeout(() => {
        if (this.connectTimer === timer) this.connectTimer = undefined;
        if (settled) {
          this.handleConnectTimeout(socket);
          return;
        }
        settled = true;
        this.abandonSocket(socket);
        reject(this.connectTimeoutError());
      }, this.connectTimeoutMs);
      (timer as { unref?: () => void }).unref?.();
      this.connectTimer = timer;
      const failOpen = (error: Error) => {
        if (settled) return;
        settled = true;
        this.clearConnectTimer();
        reject(error);
      };
      socket.addEventListener('open', (() => {
        if (settled) return;
        settled = true;
        this.socket = socket;
        this.attach(socket);
        resolve();
      }) as (event: never) => void);
      socket.addEventListener('error', (() => {
        failOpen(new Error(`RealtimeSttSocket (session ${this.sessionId}) failed to open. The stream ticket is single-use and short-lived.`));
      }) as (event: never) => void);
      socket.addEventListener('close', ((event: { code?: number }) => {
        failOpen(new Error(`RealtimeSttSocket (session ${this.sessionId}) was closed during the handshake (code ${event?.code ?? 'unknown'}).`));
      }) as (event: never) => void);
    });
  }

  private connectTimeoutError(): Error {
    return new Error(
      `RealtimeSttSocket (session ${this.sessionId}) did not become ready within ${this.connectTimeoutMs} ms; the connection attempt was abandoned.`,
    );
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== undefined) clearTimeout(this.connectTimer);
    this.connectTimer = undefined;
  }

  /** Close a socket locally without waiting for a handshake it will never finish, and ignore it from now on. */
  private abandonSocket(socket: SocketLike): void {
    this.abandonedSockets.add(socket);
    try {
      socket.close(STT_CONNECT_TIMEOUT_CLOSE_CODE, STT_CONNECT_TIMEOUT_CLOSE_REASON);
    } catch {
      // A socket that cannot even be closed is still abandoned.
    }
  }

  /**
   * TASK-1184 W8 E2 — the socket opened but no `ready` came within the deadline. Inside a resume
   * attempt (`resume()` still waiting for `ready`), the attempt fails and the loop backs off; once
   * `resume()` has returned (or on a first connect), it is a lost connection like any other, and the
   * resume budget it draws on is the one already spent since the last `ready`.
   */
  private handleConnectTimeout(socket: SocketLike): void {
    if (this.socket !== socket || this.readyFrame) return;
    this.abandonSocket(socket);
    const waiters = this.readyWaiters.splice(0);
    if (waiters.length > 0) {
      this.socket = null;
      this.stopClockTimer();
      this.clearAckStallTimer();
      this.clearIdlePing();
      this.replayPacing = false;
      const error = this.connectTimeoutError();
      for (const waiter of waiters) waiter.reject(error);
      return;
    }
    this.connectionLost(STT_CONNECT_TIMEOUT_CLOSE_CODE, STT_CONNECT_TIMEOUT_CLOSE_REASON);
  }

  private attach(socket: SocketLike): void {
    this.stopClockTimer();
    this.clearIdlePing();
    this.readyFrame = null;
    const captureClock = this.options.captureClock;
    this.clockPending = captureClock !== undefined && captureClock !== false;
    const intervalMs = typeof captureClock === 'object' ? captureClock.intervalMs : undefined;
    if (intervalMs !== undefined && intervalMs > 0) {
      this.clockTimer = setInterval(() => {
        if (this.socket !== socket) return;
        // W8 E2 — mid-replay the mark would land ahead of the queued audio: owe it to the next frame.
        if (this.replayPacing) this.clockPending = true;
        else this.sendClock();
      }, intervalMs);
      (this.clockTimer as { unref?: () => void }).unref?.();
    }
    socket.addEventListener('message', ((event: { data: unknown }) => {
      // TASK-1184 W8 E2 — a socket abandoned at the connect deadline is gone: nothing it says counts.
      if (this.abandonedSockets.has(socket)) return;
      // TASK-1184 W8 E1 — ANY inbound frame on the live socket proves it alive: restart the window.
      // OD-W7-60 — and answers an outstanding idle ping (whatever the frame is).
      const answeredPing = this.socket === socket && this.idlePingAwaiting;
      if (this.socket === socket) {
        this.idlePingAwaiting = false;
        this.restartAckStallTimer();
      }
      this.handleMessage(event.data, answeredPing);
      // OD-W7-60 — the silence that earns the next ping runs from this frame (`ready` included).
      if (this.socket === socket) this.restartIdlePingTimer();
    }) as (event: never) => void);
    socket.addEventListener('error', (() => {
      if (this.abandonedSockets.has(socket)) return;
      // A transport-level error on a live socket. The `close` that follows is
      // what decides whether we resume, so this only reports.
      this.emit('error', new Error(`RealtimeSttSocket (session ${this.sessionId}) reported a transport error.`));
    }) as (event: never) => void);
    socket.addEventListener('close', ((event: { code?: number; reason?: unknown }) => {
      // Accept the live socket, or the one `close()` just asked to shut down.
      // Anything else is a superseded socket and must stay silent.
      if (this.socket !== socket && this.closingSocket !== socket) return;
      this.connectionLost(event?.code, event?.reason);
    }) as (event: never) => void);
  }

  /** The live socket is gone — closed by the transport, or abandoned on an ack stall. The ONE path both take. */
  private connectionLost(code: number | undefined, reason: unknown): void {
    this.socket = null;
    // W8 E4 — a resume takes over what a first connect still held (ring, or `heldForHandshake`).
    this.connectHold = false;
    this.closingSocket = null;
    this.stopClockTimer();
    this.clearAckStallTimer();
    this.clearIdlePing();
    this.clearConnectTimer();
    this.replayPacing = false;
    // 4409 is ALSO the ordinary supersede / resumed-elsewhere close: only the takeover reason is a takeover.
    const takenOver = code === CAPTURE_TAKEN_OVER_CLOSE_CODE && String(reason ?? '') === CAPTURE_TAKEN_OVER_CLOSE_REASON;
    const resuming = !takenOver && this.shouldAutoResume();
    // TASK-1184 (OD-16) — 1012 (drain) and 1013 (try again later) are ordinary resumable closes,
    // and both name how long to wait first (`retryAfterSeconds`).
    this.retryHintMs = code === 1012 || code === 1013 ? retryAfterFromCloseReason(reason) : null;
    this.emit('close', { code, requested: this.requestedClose, resuming, takenOver });
    if (resuming) void this.autoResume();
  }

  // TASK-1184 W8 E1 (OD-W7-34) — ack-stall liveness. Lab E-18: a gateway VM powered off behind a
  // live proxy produced no close, no error and no resume, and the acked audio expired.

  /**
   * Armed only on a live socket outside a requested close or a finalize, and only while it waits for
   * an answer: unacked audio on an acking gateway, or (OD-W7-60) an outstanding idle ping.
   */
  private ackStallApplies(): boolean {
    if (this.socket === null || this.requestedClose || this.finalizing) return false;
    return this.idlePingAwaiting || (this.audioAckSupported && this.unacked.length > 0);
  }

  /** (Re)start the window from now when it applies; otherwise leave it disarmed. */
  private restartAckStallTimer(): void {
    this.clearAckStallTimer();
    if (!this.ackStallApplies()) return;
    const socket = this.socket!;
    this.ackStallTimer = setTimeout(() => {
      this.ackStallTimer = undefined;
      this.handleAckStall(socket);
    }, this.ackStallTimeoutMs);
    (this.ackStallTimer as { unref?: () => void }).unref?.();
  }

  private clearAckStallTimer(): void {
    if (this.ackStallTimer !== undefined) clearTimeout(this.ackStallTimer);
    this.ackStallTimer = undefined;
  }

  /**
   * Nothing arrived for the whole window while audio was unacked: the socket is dead though nothing
   * closed it. Close it locally WITHOUT waiting for a close handshake a dead upstream never answers
   * (its own late `close` is then ignored as a superseded socket's), and resume: the unacked frames
   * stay in the ring and the resume replays them.
   */
  private handleAckStall(socket: SocketLike): void {
    if (this.socket !== socket || !this.ackStallApplies()) return;
    try {
      socket.close(STT_ACK_STALL_CLOSE_CODE, STT_ACK_STALL_CLOSE_REASON);
    } catch {
      // A socket that cannot even be closed is still abandoned.
    }
    this.connectionLost(STT_ACK_STALL_CLOSE_CODE, STT_ACK_STALL_CLOSE_REASON);
  }

  // TASK-1184 OD-W7-60 (F-E6-11) — idle ping. Lab E-6 r7: an idle client of a pod lost with its node
  // heard of it only at the ingress idle timeout (~180 s), after its stored session (160 s) expired.

  /** (Re)start the silence window from now, on a ready live socket outside a requested close or a finalize. */
  private restartIdlePingTimer(): void {
    this.clearIdlePingTimer();
    if (this.socket === null || this.readyFrame === null || this.requestedClose || this.finalizing) return;
    const socket = this.socket;
    this.idlePingTimer = setTimeout(() => {
      this.idlePingTimer = undefined;
      this.sendIdlePing(socket);
    }, this.idlePingIntervalMs);
    (this.idlePingTimer as { unref?: () => void }).unref?.();
  }

  /** Nothing arrived for the interval: ping, and give the gateway the ack-stall window to answer. */
  private sendIdlePing(socket: SocketLike): void {
    if (this.socket !== socket || this.readyFrame === null || this.requestedClose || this.finalizing) return;
    // Armed BEFORE the send, so a reply however fast finds the ping outstanding. A running window
    // (unacked audio) is kept, never extended: a send proves nothing about the gateway.
    this.idlePingAwaiting = true;
    if (this.ackStallTimer === undefined) this.restartAckStallTimer();
    try {
      socket.send(JSON.stringify({ type: 'ping' }));
    } catch {
      // A socket that cannot even send is what the armed window detects.
    }
  }

  private clearIdlePingTimer(): void {
    if (this.idlePingTimer !== undefined) clearTimeout(this.idlePingTimer);
    this.idlePingTimer = undefined;
  }

  private clearIdlePing(): void {
    this.clearIdlePingTimer();
    this.idlePingAwaiting = false;
  }

  private stopClockTimer(): void {
    if (this.clockTimer !== undefined) clearInterval(this.clockTimer);
    this.clockTimer = undefined;
  }

  private shouldAutoResume(): boolean {
    if (this.requestedClose || this.resuming || this.audioReplayLost) return false;
    if (!this.options.refreshTicket) return false;
    return this.options.autoResume !== false;
  }

  private async autoResume(): Promise<void> {
    this.resuming = true;
    const { attempts, backoffMs, baseDelayMs, graceMs } = resolveResumeBudget(this.options);
    const sleep = this.options.sleep ?? defaultSleep;
    const now = this.options.now ?? Date.now;
    // W8 E7 — the episode (and its grace window) runs from the first drop since the last `ready`.
    this.resumeEpisodeStartedAt ??= now();
    const episodeStartedAt = this.resumeEpisodeStartedAt;

    try {
      // W8 E2 — the budget is the one spent since the last `ready` (see `resumeAttemptsUsed`).
      if (this.resumeAttemptsUsed >= attempts) {
        this.emit('error', new Error(`RealtimeSttSocket (session ${this.sessionId}) could not be resumed after ${attempts} attempts.`));
        return;
      }
      for (let attempt = this.resumeAttemptsUsed + 1; attempt <= attempts; attempt++) {
        if (this.requestedClose) return;
        this.resumeAttemptsUsed = attempt;
        try {
          // TASK-1184 (OD-16) — a server hint replaces the backoff and is a FLOOR, with the jitter
          // ABOVE it (half the hint, at least one base delay): a full fleet or a draining pod must
          // not get every client back at the same instant. Consumed by this one attempt.
          const hint = this.retryHintMs;
          this.retryHintMs = null;
          const backoff = backoffMs(attempt);
          const wait =
            hint !== null
              ? Math.round(hint + Math.random() * Math.max(hint * 0.5, baseDelayMs))
              : Math.round(backoff + Math.random() * backoff * 0.5);
          // W8 E7 (BUG-066 parity with vox) — an attempt that would START at or after the gateway's
          // resume window can only be refused: the session is finalized by then. End the episode now.
          if (now() - episodeStartedAt + wait >= graceMs) {
            this.emit(
              'error',
              new Error(`RealtimeSttSocket (session ${this.sessionId}) could not be resumed: the next attempt would start after the resume window.`),
            );
            return;
          }
          await sleep(wait);
          if (this.requestedClose) return;
          await this.resume();
          return;
        } catch (error) {
          // F-E6-13 — a refused lossy resume is terminal and already reported.
          if (error instanceof AudioReplayLostError) return;
          if (attempt === attempts) {
            this.emit(
              'error',
              error instanceof Error
                ? error
                : new Error(`RealtimeSttSocket (session ${this.sessionId}) could not be resumed after ${attempts} attempts.`),
            );
          }
        }
      }
    } finally {
      this.resuming = false;
      // TASK-1184 W8 F3 — the resume gave up (or was abandoned): a finalize waiting on it is over.
      if (!this.socket) this.finalizeGiveUp?.();
    }
  }

  private handleMessage(data: unknown, answeredPing = false): void {
    if (typeof data !== 'string') return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      // One unreadable frame must not kill a stream whose remaining frames are
      // fine — the same rule `core/socket.ts` and the SSE lane both follow.
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    const message = parsed as { type?: unknown; seq?: unknown };

    switch (message.type) {
      case 'transcript':
      case 'segment':
      case 'gloss': {
        const transcript = parsed as SttTranscriptResult;
        if (typeof transcript.seq === 'number') {
          // TASK-1184 — the gateway re-sends a result with its ORIGINAL seq and relies on the
          // client to drop it (`tagAndBuffer`). Only `transcript` messages carry the gateway's seq.
          if (message.type === 'transcript' && transcript.seq <= this.observedSeq) return;
          if (transcript.seq > this.observedSeq) this.observedSeq = transcript.seq;
        }
        this.emit('transcript', transcript);
        return;
      }
      case 'status':
        this.emit('status', parsed as SttStatusMessage);
        return;
      case 'error': {
        const error = parsed as SttErrorMessage;
        // OD-W7-60 — a gateway that predates the ping answers it UNKNOWN_TYPE: a reply, not an error.
        if (answeredPing && error.code === 'UNKNOWN_TYPE') return;
        // TASK-1184 — the gateway un-paused itself (its STT refused the pause): count audio again.
        if (error.code === 'PAUSE_UNSUPPORTED') this.captureSuspended = false;
        this.emit('error', error);
        return;
      }
      case 'resumed':
        this.emit('resumed', parsed as SttResumedMessage);
        return;
      case 'resume_failed': {
        const failed = parsed as SttResumeFailedMessage;
        // TASK-1184 — the session is gone (only a buffer overflow leaves it alive): nothing to replay into.
        if (failed.reason !== 'buffer_overflow') {
          // F-E6-13 — everything counted so far is now acked or gone: a later resume must not skip it.
          if (this.audioSeq > this.audioAck) this.markAudioLost(this.audioSeq);
          this.clearReplayRing();
        }
        this.emit('error', failed);
        return;
      }
      case 'ready': {
        const ready = parsed as SttReadyMessage;
        this.readyFrame = ready;
        // TASK-1184 W8 F3 — the platform's finalize bound, the default wait of `finalize()`.
        const served = ready.finalizeTimeoutMs;
        if (typeof served === 'number' && Number.isFinite(served) && served > 0) {
          this.servedFinalizeTimeoutMs = Math.min(Math.round(served), MAX_FINALIZE_TIMEOUT_MS);
        }
        // W8 E2 — the attempt made it: disarm its deadline and give the next drop a full budget.
        this.clearConnectTimer();
        this.resumeAttemptsUsed = 0;
        this.resumeEpisodeStartedAt = undefined;
        if (typeof ready.audioAckSeq === 'number' && Number.isFinite(ready.audioAckSeq)) {
          this.audioAckSupported = true;
          this.applyAudioAck(ready.audioAckSeq);
        } else {
          this.audioAckSupported = false;
          this.clearReplayRing();
        }
        // W8 E4 — a first connect's held audio goes out now, before anything a `ready` listener sends.
        if (this.connectHold) this.releaseConnectHold();
        for (const waiter of this.readyWaiters.splice(0)) waiter.resolve();
        this.emit('ready', ready);
        return;
      }
      case 'audio_ack': {
        const ack = parsed as SttAudioAckMessage;
        if (typeof ack.seq === 'number' && Number.isFinite(ack.seq)) this.applyAudioAck(ack.seq);
        return;
      }
      case 'gap':
        // Deliberately NOT routed to `error`: a gap is a settled outcome the
        // caller must record, not a failure they can retry (TASK-985 M-43).
        this.emit('gap', parsed as SttGapMessage);
        return;
      default:
        // A not-yet-modelled server frame. Silently ignored rather than
        // surfaced as an error: the wire contract is additive by design.
        return;
    }
  }
}
