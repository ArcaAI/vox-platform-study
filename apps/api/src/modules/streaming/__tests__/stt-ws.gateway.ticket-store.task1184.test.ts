/**
 * TASK-1184 W2e (OD-W7-19, F-ab, AC-A3) — a ticket-store outage at the handshake is a retryable
 * 1013, not an auth failure.
 *
 * `consumeTicket` is fail-soft: with the cache client disconnected it returns `null`, which the
 * gateway used to close 4401 "invalid stream ticket" — so after a Redis restart a resuming client
 * was told its credential was bad and gave up inside the grace window. With the store down the
 * gateway now closes 1013 `TICKET_STORE_UNAVAILABLE` BEFORE consuming, so the ticket survives and
 * the client retries. With the store up, a missing ticket is still the generic 4401.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_AUDIO_SHED_RETRY_AFTER_MS_KEY, STT_GATEWAY_DEFAULTS } from '@arcaai/applications';
import { SttWsGateway, WS_CLOSE_CODES, WS_GENERIC_AUTH_REASON } from '../stt-ws.gateway';

function buildGateway(ticketService: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  const settings = { ...(STT_GATEWAY_DEFAULTS as Record<string, unknown>), ...overrides };
  return new SttWsGateway(
    { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as never,
    {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => new Subject().asObservable()),
      unsubscribeFromResults: vi.fn(),
    } as never,
    ticketService as never,
    {
      lookupBinding: vi.fn(async () => ({ tenantId: 't', userId: 'u' })),
      lookupSessionMeta: vi.fn().mockResolvedValue(null),
      lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
      clear: vi.fn().mockResolvedValue(undefined),
    } as never,
    { enqueue: vi.fn() } as never,
    undefined,
    undefined,
    {
      hasSetting: (k: string) => k in settings,
      getValueWithDefault: (k: string, f: unknown) => settings[k] ?? f,
    } as never,
  );
}

const newSocket = () => ({ send: vi.fn(), close: vi.fn(), on: vi.fn(), readyState: 1, OPEN: 1, bufferedAmount: 0 });
const req = { url: '/ws/stt/stream?sessionId=s&ticket=t' } as never;

describe('TASK-1184 W2e — ticket store unavailable at the STT handshake → close 1013', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('closes 1013 TICKET_STORE_UNAVAILABLE with the governed retry hint and does NOT consume the ticket', async () => {
    const consumeTicket = vi.fn(async () => null);
    const gateway = buildGateway({ consumeTicket, isStoreAvailable: vi.fn(() => false) });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(consumeTicket).not.toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
    const reason = String(socket.close.mock.calls[0]![1]);
    expect(JSON.parse(reason)).toEqual({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 1 });
    expect(reason.length).toBeLessThanOrEqual(123);
  });

  it('derives retryAfterSeconds from the governed shed budget (ms → whole seconds, rounded up)', async () => {
    const gateway = buildGateway({ consumeTicket: vi.fn(), isStoreAvailable: () => false }, { [STT_AUDIO_SHED_RETRY_AFTER_MS_KEY]: 2_500 });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toEqual({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 3 });
  });

  it('with the store UP, a missing ticket is still the generic 4401 (no enumeration oracle)', async () => {
    const gateway = buildGateway({ consumeTicket: vi.fn(async () => null), isStoreAvailable: () => true });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.AUTH_FAILED, WS_GENERIC_AUTH_REASON);
  });

  it('TASK-1184 W8 F7 — the store dies DURING the consume (timed-out GET, lab E-8): 1013, never 4401', async () => {
    // Up at the pre-check; the GET then times out, answers null and the cache marks itself disconnected.
    const isStoreAvailable = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const gateway = buildGateway({ consumeTicket: vi.fn(async () => null), isStoreAvailable });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
    expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toEqual({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 1 });
  });

  it('a ticket service without isStoreAvailable keeps the old behaviour (4401 on a null consume)', async () => {
    const gateway = buildGateway({ consumeTicket: vi.fn(async () => null) });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.AUTH_FAILED, WS_GENERIC_AUTH_REASON);
  });
});
