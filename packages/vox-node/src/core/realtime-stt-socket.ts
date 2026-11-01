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

import { SocketUnavailableError } from './errors';
import { CAPTURE_TAKEN_OVER_CLOSE_CODE, CAPTURE_TAKEN_OVER_CLOSE_REASON } from '../types/consultation-lifecycle';
import { SPEAKER_ROLES, SPEAKER_ROLE_METADATA_KEY, isSpeakerRole } from '../types/stt';
import type {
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

/** The ticket-bearing subset of a stream session this class needs. */
export interface RealtimeSttSocketSession {
  sessionId: string;
  /** Single-use, consumed at the first WS open. */
  ticket: string;
  /** Epoch milliseconds. */
  ticketExpiresAt: number;
  /** Gateway-relative WS path. Defaults to `/ws/stt/stream`. */
  wsUrl?: string;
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
  /** Attempts made by one automatic resume before it gives up and emits `error`. Default `3`. */
  maxResumeAttempts?: number;
  /** Delay before each automatic resume attempt, in ms. Default `500`, multiplied by the attempt number. */
  resumeDelayMs?: number;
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

const DEFAULT_WS_PATH = '/ws/stt/stream';
const DEFAULT_REFRESH_SKEW_MS = 10_000;
const DEFAULT_RESUME_ATTEMPTS = 3;
const DEFAULT_RESUME_DELAY_MS = 500;
/**
 * How long {@link RealtimeSttSocket.finalize} and
 * {@link RealtimeSttSocket.waitForClosed} wait for the server's terminal frame
 * before proceeding anyway (TASK-985 M-05). Generous, because the tail decode
 * of a long utterance runs on a shared model lock — and bounded, because a
 * teardown that can hang is a teardown a caller cannot use.
 */
const DEFAULT_FINALIZE_TIMEOUT_MS = 5_000;

/** Strip trailing slashes and a trailing `/api/v1`, then swap the scheme for its socket form. */
function socketOrigin(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\/+$/, '');
  if (base.toLowerCase().endsWith('/api/v1')) base = base.slice(0, -'/api/v1'.length);
  const url = new URL(base);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  return `${url.protocol}//${url.host}`;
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
  /** TASK-1100: a clock frame is owed before the next audio frame (set on every attach when `captureClock` is on). */
  private clockPending = false;
  private clockTimer: ReturnType<typeof setInterval> | undefined;

  constructor(options: RealtimeSttSocketOptions) {
    this.options = options;
    this.sessionId = options.session.sessionId;
    this.ticket = options.session.ticket;
    this.ticketExpiresAt = options.session.ticketExpiresAt;
    this.origin = socketOrigin(options.baseUrl);
    this.path = options.session.wsUrl?.trim() || DEFAULT_WS_PATH;
  }

  /** Highest transcript `seq` this socket has actually observed — what a resume asks to continue from. */
  get lastSeq(): number {
    return this.observedSeq;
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
    if (this.clockPending) this.sendClock();
    socket.send(frame);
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
    this.requireSocket().send(JSON.stringify({ type: 'metadata', metadata: value }));
  }

  /**
   * Send a capture-control frame on the open session — `{ type: 'pause' }` stops capture after the
   * last bytes already sent are transcribed; `{ type: 'resume-capture' }` continues on the same
   * session and recording timeline.
   */
  sendControl(frame: Record<string, unknown>): void {
    this.requireSocket().send(JSON.stringify(frame));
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
   * ```ts
   * await socket.finalize();   // tail delivered
   * socket.close();            // { type: 'close' } — the clean, immediate end
   * await socket.waitForClosed();
   * ```
   */
  finalize(timeoutMs = DEFAULT_FINALIZE_TIMEOUT_MS): Promise<void> {
    this.requireSocket().send(JSON.stringify({ type: 'stop' }));
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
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
      const unsubClose = this.on('close', () => finish());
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
    const socket = this.socket;
    if (!socket) return;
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
    await this.open();
    this.requireSocket().send(JSON.stringify({ type: 'resume', sessionId: this.sessionId, lastSeq }));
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
      socket.addEventListener('open', (() => {
        if (settled) return;
        settled = true;
        this.socket = socket;
        this.attach(socket);
        resolve();
      }) as (event: never) => void);
      socket.addEventListener('error', (() => {
        if (settled) return;
        settled = true;
        reject(new Error(`RealtimeSttSocket (session ${this.sessionId}) failed to open. The stream ticket is single-use and short-lived.`));
      }) as (event: never) => void);
      socket.addEventListener('close', ((event: { code?: number }) => {
        if (settled) return;
        settled = true;
        reject(new Error(`RealtimeSttSocket (session ${this.sessionId}) was closed during the handshake (code ${event?.code ?? 'unknown'}).`));
      }) as (event: never) => void);
    });
  }

  private attach(socket: SocketLike): void {
    this.stopClockTimer();
    const captureClock = this.options.captureClock;
    this.clockPending = captureClock !== undefined && captureClock !== false;
    const intervalMs = typeof captureClock === 'object' ? captureClock.intervalMs : undefined;
    if (intervalMs !== undefined && intervalMs > 0) {
      this.clockTimer = setInterval(() => {
        if (this.socket === socket) this.sendClock();
      }, intervalMs);
      (this.clockTimer as { unref?: () => void }).unref?.();
    }
    socket.addEventListener('message', ((event: { data: unknown }) => this.handleMessage(event.data)) as (event: never) => void);
    socket.addEventListener('error', (() => {
      // A transport-level error on a live socket. The `close` that follows is
      // what decides whether we resume, so this only reports.
      this.emit('error', new Error(`RealtimeSttSocket (session ${this.sessionId}) reported a transport error.`));
    }) as (event: never) => void);
    socket.addEventListener('close', ((event: { code?: number; reason?: unknown }) => {
      // Accept the live socket, or the one `close()` just asked to shut down.
      // Anything else is a superseded socket and must stay silent.
      if (this.socket !== socket && this.closingSocket !== socket) return;
      this.socket = null;
      this.closingSocket = null;
      this.stopClockTimer();
      // 4409 is ALSO the ordinary supersede / resumed-elsewhere close: only the takeover reason is a takeover.
      const takenOver = event?.code === CAPTURE_TAKEN_OVER_CLOSE_CODE && String(event?.reason ?? '') === CAPTURE_TAKEN_OVER_CLOSE_REASON;
      const resuming = !takenOver && this.shouldAutoResume();
      this.emit('close', { code: event?.code, requested: this.requestedClose, resuming, takenOver });
      if (resuming) void this.autoResume();
    }) as (event: never) => void);
  }

  private stopClockTimer(): void {
    if (this.clockTimer !== undefined) clearInterval(this.clockTimer);
    this.clockTimer = undefined;
  }

  private shouldAutoResume(): boolean {
    if (this.requestedClose || this.resuming) return false;
    if (!this.options.refreshTicket) return false;
    return this.options.autoResume !== false;
  }

  private async autoResume(): Promise<void> {
    this.resuming = true;
    const attempts = this.options.maxResumeAttempts ?? DEFAULT_RESUME_ATTEMPTS;
    const delay = this.options.resumeDelayMs ?? DEFAULT_RESUME_DELAY_MS;
    const sleep = this.options.sleep ?? defaultSleep;

    try {
      for (let attempt = 1; attempt <= attempts; attempt++) {
        if (this.requestedClose) return;
        try {
          await sleep(delay * attempt);
          if (this.requestedClose) return;
          await this.resume();
          return;
        } catch (error) {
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
    }
  }

  private handleMessage(data: unknown): void {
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
        if (typeof transcript.seq === 'number' && transcript.seq > this.observedSeq) this.observedSeq = transcript.seq;
        this.emit('transcript', transcript);
        return;
      }
      case 'status':
        this.emit('status', parsed as SttStatusMessage);
        return;
      case 'error':
        this.emit('error', parsed as SttErrorMessage);
        return;
      case 'resumed':
        this.emit('resumed', parsed as SttResumedMessage);
        return;
      case 'resume_failed':
        this.emit('error', parsed as SttResumeFailedMessage);
        return;
      case 'ready':
        this.emit('ready', parsed as SttReadyMessage);
        return;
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
