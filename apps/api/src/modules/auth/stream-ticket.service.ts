/**
 * StreamTicketService
 *
 * Issues and consumes single-use, short-TTL tickets that let SDK clients
 * authenticate Server-Sent-Events endpoints without leaking long-lived JWTs
 * into the URL query string (HIPAA-relevant; query strings show up in CDN
 * access logs, browser history, and Highlight.io network recordings).
 *
 * Locked contract:
 *   - Redis key shape: `stream-ticket:<ticket>` → `{ userId, tenantId, scope, exp }`
 *   - TTL: 30 seconds
 *   - Single-use: `consumeTicket()` does GET + DEL
 *   - `consumeTicket()` returns `null` for unknown / expired / corrupt records
 *   - `issueTicket()` never returns a ticket it did not store (TASK-1184 W2e, OD-W7-19): the cache
 *     `setex` is fail-soft, so the write is read back and a miss is a retryable 503
 *
 * The "atomic" GET+DEL is currently a 2-call sequence. The race window is in
 * the microsecond range and is not exploitable for 30-second tickets, but
 * a follow-up can swap in `IRedisCacheService.getdel(...)`
 * once that method exists on the cache interface.
 */
import { Inject, Injectable, Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import {
  IAppSettingsService,
  IRedisCacheService,
  STT_AUDIO_SHED_RETRY_AFTER_MS_KEY,
  STT_GATEWAY_DEFAULTS,
  isRunReader,
  type RunReader,
} from '@arcaai/applications';

export const STREAM_TICKET_KEY_PREFIX = 'stream-ticket:';
export const STREAM_TICKET_TTL_SECONDS = 30;
const STREAM_TICKET_BYTES = 32; // 256 bits → 43 base64url chars

/**
 * TASK-1184 W8 F8 (OD-W7-46) — protocol floor of the ticket-store retry hint, in seconds: what a
 * redemption answers when the governed budget cannot be read. Not a tuning knob — the governed
 * value is `sttStreaming.audioShedRetryAfterMs` (see {@link StreamTicketService.storeRetryAfterSeconds}).
 */
export const STREAM_TICKET_STORE_RETRY_AFTER_FALLBACK_SECONDS = 1;

/** TASK-1184 W8 F8 — the machine code of a ticket-store outage (WS 1013 reason `code`). */
export const TICKET_STORE_UNAVAILABLE_CODE = 'TICKET_STORE_UNAVAILABLE';

export interface IssueTicketInput {
  userId: string;
  tenantId?: string | null;
  scope: string;
  /**
   * When the ticket is issued during an active
   * impersonation, the admin's id is carried forward so the eventual
   * ticket-authenticated request (e.g. SSE/WS) can restore the
   * `impersonatedBy` claim on `req.user` and produce the appropriate
   * audit row via `ImpersonationAuditInterceptor`.
   *
   * Optional and backward-compatible: existing call-sites omit it and
   * receive non-impersonated tickets as before.
   */
  impersonatedBy?: string | null;
  /**
   * TASK-1038 OD-35 — on a RUN ticket (`workflow_run:` / `agent_run:`), the run reader the mint
   * proved (`RunPrincipalAccessService.resolveReader`). Restored on CLS `runReader` at redemption,
   * because the restored `user` is only the bound human — for an API key, not the principal the
   * run is bound to. Omitted on every other ticket kind.
   */
  runReader?: RunReader;
}

export interface IssuedTicket {
  ticket: string;
  expiresAt: number; // epoch milliseconds
  scope: string;
}

export interface StoredTicket {
  userId: string;
  tenantId: string | null;
  scope: string;
  exp: number; // epoch milliseconds
  /** Mirrors `IssueTicketInput.impersonatedBy`. Null when the request was not impersonated. */
  impersonatedBy: string | null;
  /** Mirrors `IssueTicketInput.runReader`. ABSENT (not null) on a ticket minted without one. */
  runReader?: RunReader;
}

@Injectable()
export class StreamTicketService {
  private readonly logger = new Logger(StreamTicketService.name);

  constructor(
    @Inject(IRedisCacheService) private readonly cache: IRedisCacheService,
    // TASK-1184 W8 F8 — the governed retry hint of a store outage. Optional and TRAILING so every
    // positional construction keeps compiling; absent ⇒ the code default.
    @Optional() @Inject(IAppSettingsService) private readonly appSettings?: IAppSettingsService,
  ) {}

  async issueTicket(input: IssueTicketInput): Promise<IssuedTicket> {
    const ticket = randomBytes(STREAM_TICKET_BYTES).toString('base64url');
    const expiresAt = Date.now() + STREAM_TICKET_TTL_SECONDS * 1000;
    const payload: StoredTicket = {
      userId: input.userId,
      tenantId: input.tenantId ?? null,
      scope: input.scope,
      exp: expiresAt,
      impersonatedBy: input.impersonatedBy ?? null,
      ...(input.runReader ? { runReader: input.runReader } : {}),
    };

    const key = this.key(ticket);
    const value = JSON.stringify(payload);
    await this.cache.setex(key, STREAM_TICKET_TTL_SECONDS, value);

    // TASK-1184 W2e (OD-W7-19, F-ab) — `setex` returns silently when the client is disconnected or
    // the write fails, and a ticket that was never stored is rejected 4401 at the handshake. Read it
    // back: anything but the value just written is a retryable 503 (the exception interceptor adds
    // `Retry-After`), never a phantom ticket.
    const stored = await this.cache.get(key);
    if (stored !== value) {
      this.logger.warn({
        message: 'Stream ticket not stored — ticket store unavailable, refusing the mint',
        scope: input.scope,
        storeConnected: this.isStoreAvailable(),
      });
      throw new ServiceUnavailableException('Stream ticket store is unavailable; retry shortly.');
    }

    return { ticket, expiresAt, scope: input.scope };
  }

  /**
   * TASK-1184 W2e (OD-W7-19) — whether the ticket store is reachable right now. A consumer that
   * would read a `null` from `consumeTicket` as "invalid ticket" checks this first, so a store
   * outage surfaces as retryable rather than as an authentication failure.
   */
  isStoreAvailable(): boolean {
    return this.cache.isConnected();
  }

  /**
   * TASK-1184 W10b (F-E6-3, lab E-6 §6.3) — one readiness probe of THIS service's cache connection.
   * The ticket store has its own connection (each `RedisCacheModule.register()` import builds one), so
   * the readiness monitor's PING on its own connection says nothing about this one. `false` while
   * disconnected (nothing is sent) or when the PING fails; never throws.
   */
  async pingStore(): Promise<boolean> {
    if (!this.cache.isConnected()) return false;
    if (!this.cache.ping) return true;
    try {
      return await this.cache.ping();
    } catch {
      return false;
    }
  }

  /**
   * TASK-1184 W8 F8 (OD-W7-46) — how long a client should wait before retrying a redemption the
   * store could not serve, in whole seconds (≥ 1). The SAME governed budget the STT gateway's 1013
   * carries (`sttStreaming.audioShedRetryAfterMs`, ms → seconds rounded up), so every ticket socket
   * and the ticket guard back clients off alike; unreadable → the protocol floor.
   */
  storeRetryAfterSeconds(): number {
    let ms: unknown = STT_GATEWAY_DEFAULTS[STT_AUDIO_SHED_RETRY_AFTER_MS_KEY];
    try {
      if (this.appSettings?.hasSetting(STT_AUDIO_SHED_RETRY_AFTER_MS_KEY)) {
        ms = this.appSettings.getValueWithDefault<number>(STT_AUDIO_SHED_RETRY_AFTER_MS_KEY, ms as number);
      }
    } catch {
      return STREAM_TICKET_STORE_RETRY_AFTER_FALLBACK_SECONDS;
    }
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return STREAM_TICKET_STORE_RETRY_AFTER_FALLBACK_SECONDS;
    return Math.max(STREAM_TICKET_STORE_RETRY_AFTER_FALLBACK_SECONDS, Math.ceil(ms / 1000));
  }

  async consumeTicket(ticket: string): Promise<StoredTicket | null> {
    if (!ticket) return null;
    const key = this.key(ticket);

    const raw = await this.cache.get(key);
    if (raw === null) return null;

    // Best-effort delete to enforce single-use semantics. We delete even for
    // bad/expired records so corrupt keys don't accumulate.
    let parsed: StoredTicket | null = null;
    try {
      const candidate = JSON.parse(raw) as Partial<StoredTicket>;
      if (typeof candidate.userId === 'string' && typeof candidate.scope === 'string' && typeof candidate.exp === 'number') {
        parsed = {
          userId: candidate.userId,
          tenantId: typeof candidate.tenantId === 'string' ? candidate.tenantId : null,
          scope: candidate.scope,
          exp: candidate.exp,
          // Backward-compatible: tickets minted before impersonation support lack this
          // field; default to null so non-impersonated requests still work.
          impersonatedBy: typeof candidate.impersonatedBy === 'string' ? candidate.impersonatedBy : null,
          // A malformed reader is DROPPED, never trusted: the read then falls back to the restored user.
          ...(isRunReader(candidate.runReader) ? { runReader: candidate.runReader } : {}),
        };
      }
    } catch (error) {
      this.logger.warn({
        message: 'Discarding corrupt stream ticket',
        ticketKey: key,
        reason: error instanceof Error ? error.message : String(error),
      });
    }

    await this.cache.del(key);

    if (!parsed) return null;
    if (parsed.exp <= Date.now()) return null;
    return parsed;
  }

  private key(ticket: string): string {
    return `${STREAM_TICKET_KEY_PREFIX}${ticket}`;
  }
}

/** TASK-1184 W8 F8 — the outcome of {@link redeemStreamTicket}. */
export type StreamTicketRedemption =
  | { status: 'redeemed'; ticket: StoredTicket }
  /** Unknown, spent, expired or corrupt — the caller's generic auth failure (4401 / 401). */
  | { status: 'invalid' }
  /** The store could not answer — retryable (WS 1013 / HTTP 503 + Retry-After). */
  | { status: 'store_unavailable'; retryAfterSeconds: number };

/**
 * What {@link redeemStreamTicket} needs of the ticket service. The probe and the hint are optional
 * so a ticket service (or test double) without them keeps the old behaviour: `null` → `invalid`.
 */
export type StreamTicketRedeemer = Pick<StreamTicketService, 'consumeTicket'> &
  Partial<Pick<StreamTicketService, 'isStoreAvailable' | 'storeRetryAfterSeconds'>>;

/**
 * TASK-1184 W8 F8 (OD-W7-46) — redeem a stream ticket, telling a store outage apart from a bad ticket.
 *
 * `consumeTicket` is fail-soft (a disconnected or timed-out cache reads `null`), so on its own a
 * Valkey outage looks exactly like an invalid ticket and clients give up. The STT socket's two checks,
 * in one place for every other ticket consumer:
 *   1. store down BEFORE the consume → `store_unavailable`, and the ticket is never read, so it survives;
 *   2. a `null` consume with the store down AFTER it (a timed-out GET marks the link dead, F7) →
 *      `store_unavailable` (the GET never ran server-side, so the ticket survives there too).
 * With the store up a `null` is `invalid`: the caller's generic rejection, no enumeration oracle.
 */
export async function redeemStreamTicket(service: StreamTicketRedeemer, ticket: string): Promise<StreamTicketRedemption> {
  if (!ticket) return { status: 'invalid' };
  const unavailable = (): StreamTicketRedemption => ({
    status: 'store_unavailable',
    retryAfterSeconds: service.storeRetryAfterSeconds?.() ?? STREAM_TICKET_STORE_RETRY_AFTER_FALLBACK_SECONDS,
  });
  if (service.isStoreAvailable?.() === false) return unavailable();
  const stored = await service.consumeTicket(ticket);
  if (stored) return { status: 'redeemed', ticket: stored };
  if (service.isStoreAvailable?.() === false) return unavailable();
  return { status: 'invalid' };
}
