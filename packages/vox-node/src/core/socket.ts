/**
 * The WebSocket lane of the workflow run stream (TASK-931, over TASK-930 §4).
 *
 * The SSE lane in `core/sse.ts` is the default and the only one that RESUMES. This one
 * exists for the environments where SSE does not arrive: a proxy that buffers
 * `text/event-stream` turns a live run into a stream that looks stalled and then
 * completes all at once, and no amount of `Last-Event-ID` fixes that.
 *
 * ## Zero dependencies, which decides the runtime floor
 *
 * `@arcaai/vox-node` ships no runtime dependencies, so the socket is `globalThis.WebSocket`
 * — the platform global, present in **Node 22+**, Bun, Deno and edge runtimes. On a runtime
 * without it this throws {@link SocketUnavailableError} naming that floor, rather than
 * importing a polyfill the integrator did not ask for. A silent fallback to SSE would be
 * worse than either: it would hide the proxy problem the caller switched transports to solve.
 *
 * ## Frames
 *
 * `workflow-ws.gateway.ts` sends `JSON.stringify({ event, id?, data })` — the SSE frame
 * fields, as one JSON object, with `data` already parsed into the envelope. So a consumer
 * written against the SSE lane needs no second parser, only this decode.
 */

import { HopeAPIError, SocketUnavailableError, parseRetryAfterMs } from './errors';

/**
 * TASK-1184 W8 F8 (OD-W7-46) — RFC 6455 "try again later". The gateway closes the run-socket
 * handshake with it, reason `{"code":"TICKET_STORE_UNAVAILABLE","retryAfterSeconds":n}`, when the
 * ticket store cannot redeem the ticket: retryable, unlike the generic 4401.
 */
export const WS_TRY_AGAIN_LATER_CLOSE_CODE = 1013;

/**
 * The retry budget for "try again later" — the browser `SttWebSocketClient` defaults
 * (`DEFAULT_STT_RECONNECT_POLICY`: 5 attempts, 1 s base, 15 s cap), inlined because this package has
 * no runtime dependencies.
 */
export const TICKET_STORE_RETRY_POLICY = { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 15_000 } as const;

/** Largest delay `setTimeout` accepts. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** The socket closed 1013: the gateway asked to try again later. `retryAfterMs` is its hint, or `null`. */
export class SocketTryAgainLaterError extends Error {
  readonly retryAfterMs: number | null;

  constructor(retryAfterMs: number | null) {
    super('The workflow run socket was refused for now (try again later): the stream ticket store is unavailable.');
    this.name = 'SocketTryAgainLaterError';
    this.retryAfterMs = retryAfterMs;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** The retry hint of a 1013 close reason (`retryAfterSeconds`, else `retryAfterMs`), in ms, or `null`. */
export function retryAfterMsFromCloseReason(reason: unknown): number | null {
  if (typeof reason !== 'string' || reason === '') return null;
  try {
    const parsed = JSON.parse(reason) as { retryAfterMs?: unknown; retryAfterSeconds?: unknown };
    const seconds = parsed?.retryAfterSeconds;
    const ms = typeof seconds === 'number' ? seconds * 1000 : typeof parsed?.retryAfterMs === 'number' ? parsed.retryAfterMs : undefined;
    return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.min(ms, MAX_TIMER_DELAY_MS) : null;
  } catch {
    return null;
  }
}

/**
 * Whether an error is a retryable "try again later" — a 1013 close, or a 503 ticket mint — and its
 * hint in ms (`null` when none was named). `undefined` = not retryable (4401, 401, anything else).
 */
export function tryAgainLaterHint(error: unknown): { hintMs: number | null } | undefined {
  if (error instanceof SocketTryAgainLaterError) return { hintMs: error.retryAfterMs };
  if (error instanceof HopeAPIError && error.status === 503) {
    const ms = parseRetryAfterMs(error.headers?.get('retry-after'));
    return { hintMs: ms === undefined ? null : Math.min(ms, MAX_TIMER_DELAY_MS) };
  }
  return undefined;
}

/**
 * The wait before retry `attempt` (1-based), the browser STT client's rule: a server hint REPLACES
 * the backoff and is a FLOOR, the jitter above it (half the hint, at least one base delay); without
 * one, exponential backoff with jitter.
 */
export function tryAgainLaterDelayMs(attempt: number, hintMs: number | null): number {
  const { baseDelayMs, maxDelayMs } = TICKET_STORE_RETRY_POLICY;
  if (hintMs !== null) return Math.round(hintMs + Math.random() * Math.max(hintMs * 0.5, baseDelayMs));
  const exponential = Math.min(baseDelayMs * Math.pow(2, attempt - 1), maxDelayMs);
  return Math.round(exponential + Math.random() * exponential * 0.5);
}

/** One decoded frame from the run socket — the gateway's `{ event, id?, data }` envelope. */
export interface SocketFrame {
  /** The envelope's `type`, mirrored by the gateway into the frame's `event` field. */
  event?: string;
  /** The opaque resume cursor, mirroring the SSE `id:` line. Absent on the snapshot frame. */
  id?: string;
  /** The run event envelope itself. */
  data: unknown;
}

/** The `POST …/runs/{runId}/stream-ticket` response (TASK-930 §4, amendment A-1). */
export interface WorkflowRunStreamTicket {
  /** Single-use, ~30s, scoped to ONE run. Never a JWT — a query string is not a place for one. */
  ticket: string;
  /** Absolute expiry, epoch milliseconds. */
  expiresAt: number;
  /** Always `workflow_run:<runId>`; the gateway compares it by strict equality. */
  scope: string;
  /** Gateway-relative socket URL, `ticket` already interpolated. Resolve it with {@link resolveSocketUrl}. */
  url: string;
}

/**
 * Minimal structural view of the platform `WebSocket` — only what this module uses.
 * Structural rather than `lib.dom`'s `WebSocket`, because this package targets runtimes
 * whose lib set does not include the DOM.
 */
interface SocketLike {
  addEventListener(type: string, listener: (event: never) => void): void;
  close(code?: number): void;
}

interface SocketConstructor {
  new (url: string): SocketLike;
}

/** Strip trailing slashes and a trailing `/api/v1` — the socket route is NOT under the API prefix. */
function normalizeBase(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\/+$/, '');
  if (base.toLowerCase().endsWith('/api/v1')) base = base.slice(0, -'/api/v1'.length);
  return base;
}

/**
 * Turn the ticket response's `url` into an absolute `ws(s)://` URL.
 *
 * The gateway returns it gateway-relative (`/ws/workflows?slug=…&runId=…&ticket=…`), so the
 * origin comes from the client's own `baseUrl` — the one place that already knows which HOPE
 * this client talks to. An ABSOLUTE `url` is honoured as given (a deployment may terminate
 * sockets somewhere else), with only its scheme upgraded, because overriding a host the
 * gateway named would defeat the reason it named one.
 */
export function resolveSocketUrl(baseUrl: string, ticketUrl: string, lastEventId?: string): string {
  const url = new URL(ticketUrl, `${normalizeBase(baseUrl)}/`);
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  if (lastEventId !== undefined) url.searchParams.set('lastEventId', lastEventId);
  return url.toString();
}

/** Options for {@link readSocketFrames}. */
export interface ReadSocketFramesOptions {
  signal?: AbortSignal;
}

/**
 * Open `url` and yield each frame until the server closes.
 *
 * Ends on `close`; REJECTS on `error` or an abort. That asymmetry is the point: a socket that
 * errors has not told you the run finished, and a generator that returned quietly there would
 * let `waitForRun` report a status it never received. The socket is closed on every exit path,
 * including a consumer that stops iterating early (`break`), which is what `finally` in a
 * generator is for.
 */
export async function* readSocketFrames(url: string, options: ReadSocketFramesOptions = {}): AsyncGenerator<SocketFrame, void, void> {
  const Socket = (globalThis as { WebSocket?: SocketConstructor }).WebSocket;
  if (typeof Socket !== 'function') {
    throw new SocketUnavailableError();
  }
  options.signal?.throwIfAborted();

  const socket = new Socket(url);
  const queue: SocketFrame[] = [];
  let done = false;
  let failure: Error | undefined;
  let wake: (() => void) | undefined;

  const notify = (): void => {
    wake?.();
    wake = undefined;
  };

  socket.addEventListener('message', ((event: { data: unknown }) => {
    const raw = typeof event.data === 'string' ? event.data : undefined;
    if (raw === undefined) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // One unreadable frame must not destroy a stream whose remaining frames are fine —
      // and the run is unaffected by our inability to read one event. Same rule as SSE.
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    queue.push(parsed as SocketFrame);
    notify();
  }) as (event: never) => void);

  socket.addEventListener('close', ((event: { code?: unknown; reason?: unknown } | undefined) => {
    // TASK-1184 W8 F8 — 1013 is "try again later", not the end of the stream: surface it so the
    // caller can re-mint and reopen. Every other close ends the stream as before.
    if (event?.code === WS_TRY_AGAIN_LATER_CLOSE_CODE) failure ??= new SocketTryAgainLaterError(retryAfterMsFromCloseReason(event.reason));
    done = true;
    notify();
  }) as (event: never) => void);

  socket.addEventListener('error', (() => {
    failure ??= new Error('The workflow run socket failed before the run reached a terminal state.');
    done = true;
    notify();
  }) as (event: never) => void);

  const onAbort = (): void => {
    failure ??= new Error('The workflow run socket was aborted by the caller.');
    done = true;
    notify();
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    for (;;) {
      while (queue.length > 0) yield queue.shift()!;
      if (done) break;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
    // Frames queued alongside the close event are still the run's answer; drain before failing.
    while (queue.length > 0) yield queue.shift()!;
    if (failure) throw failure;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
    socket.close();
  }
}
