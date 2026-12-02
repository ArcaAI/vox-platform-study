/**
 * @arcaai/vox — retrying a ticket-authenticated socket the gateway asked to "try again later"
 * (TASK-1184 W8 F8, OD-W7-46).
 *
 * During a ticket-store (Valkey) outage the gateway no longer answers a ticket redemption with an
 * auth failure: the TTS socket (`/ws/tts/stream`) and the workflow-run socket (`/ws/workflows`) close
 * **1013** with the reason `{"code":"TICKET_STORE_UNAVAILABLE","retryAfterSeconds":n}`, and the ticket
 * MINT (`POST …stream-ticket`) answers **503 + `Retry-After`** while the store cannot store one. Both
 * are retryable; **4401 / 401 stay terminal**.
 *
 * Semantics match `SttWebSocketClient`'s 1012 / 1013 handling: the server hint REPLACES the client
 * backoff and is a FLOOR, the jitter goes above it (half the hint, at least one base delay); with no
 * hint, exponential backoff with jitter. The budget is the STT client's default policy
 * (`DEFAULT_STT_RECONNECT_POLICY`: 5 attempts, 1 s base, 15 s cap). Every retry mints a FRESH ticket —
 * after a 1013 the old one was not consumed, but minting fresh is always safe.
 */

import { DEFAULT_STT_RECONNECT_POLICY, MAX_TIMER_DELAY_MS } from '@arcaai/types';

/** RFC 6455 "try again later" — the gateway's retryable handshake refusal. */
export const WS_TRY_AGAIN_LATER_CLOSE_CODE = 1013;

/** Retries one connect may spend on "try again later" before it gives up (the STT client's default). */
export const TICKET_STORE_RETRY_MAX_ATTEMPTS = DEFAULT_STT_RECONNECT_POLICY.maxAttempts;

/** The retry hint of a 1013 close reason (`retryAfterSeconds`, else `retryAfterMs`), in ms, or `null`. */
export function retryAfterMsFromCloseReason(reason: string | undefined): number | null {
  if (!reason) return null;
  try {
    const parsed = JSON.parse(reason) as { retryAfterMs?: unknown; retryAfterSeconds?: unknown };
    const seconds = parsed?.retryAfterSeconds;
    const ms = typeof seconds === 'number' ? seconds * 1000 : typeof parsed?.retryAfterMs === 'number' ? parsed.retryAfterMs : undefined;
    return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? Math.min(ms, MAX_TIMER_DELAY_MS) : null;
  } catch {
    return null;
  }
}

/** A `Retry-After` header value (delta-seconds or an HTTP-date), in ms, or `null`. */
function parseRetryAfterHeader(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Math.min(Number(trimmed) * 1000, MAX_TIMER_DELAY_MS);
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.min(Math.max(0, date - Date.now()), MAX_TIMER_DELAY_MS) : null;
}

/**
 * Whether a failed ticket mint is the retryable 503, and its hint. `undefined` = not retryable (a 401,
 * a 403, a network error the caller already reports); `{ hintMs }` = a 503, `hintMs` from
 * `Retry-After` (`null` when the response named none).
 */
export function retryHintOfMintError(error: unknown): { hintMs: number | null } | undefined {
  const context = (error as { context?: { status?: unknown; retryAfter?: unknown } } | null)?.context;
  if (context?.status !== 503) return undefined;
  return { hintMs: parseRetryAfterHeader(context.retryAfter) };
}

/** The wait before retry `attempt` (1-based): the server hint as a floor plus jitter, else exponential backoff. */
export function ticketStoreRetryDelayMs(attempt: number, hintMs: number | null): number {
  const { baseDelayMs, maxDelayMs } = DEFAULT_STT_RECONNECT_POLICY;
  if (hintMs !== null) return Math.round(hintMs + Math.random() * Math.max(hintMs * 0.5, baseDelayMs));
  const exponential = Math.min(baseDelayMs * Math.pow(2, attempt - 1), maxDelayMs);
  return Math.round(exponential + Math.random() * exponential * 0.5);
}
