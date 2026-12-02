/**
 * TASK-1184 W8 F8 (OD-W7-46) — a ticket-store outage at the TTS handshake is a retryable 1013, not
 * the generic 4401. Mirrors `stt-ws.gateway.ticket-store.task1184.test.ts`: the store is checked
 * BEFORE the consume (the ticket survives) and again after a `null` consume (a timed-out GET marks the
 * link dead); with the store up an unknown ticket stays the generic 4401 (no enumeration oracle).
 */
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TTS_WS_CLOSE_CODES, TTS_WS_GENERIC_AUTH_REASON, TtsWsGateway } from '../tts-ws.gateway';

const newSocket = () => ({ send: vi.fn(), close: vi.fn(), on: vi.fn(), readyState: 1, OPEN: 1, bufferedAmount: 0 });
const req = { url: '/ws/tts/stream?sessionId=s&ticket=t', headers: {} } as never;

function buildGateway(ticketService: Record<string, unknown>): TtsWsGateway {
  const gateway = new TtsWsGateway(ticketService as never, { getConfigValue: vi.fn(() => 'http://tts:8865') } as never);
  gateway.createUpstreamSocket = vi.fn(() => newSocket() as never);
  return gateway;
}

describe('TASK-1184 W8 F8 — ticket store unavailable at the TTS handshake → close 1013', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('store down: closes 1013 TICKET_STORE_UNAVAILABLE with the retry hint and does NOT consume the ticket', async () => {
    const consumeTicket = vi.fn(async () => null);
    const gateway = buildGateway({ consumeTicket, isStoreAvailable: () => false, storeRetryAfterSeconds: () => 2 });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(consumeTicket).not.toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledWith(TTS_WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
    const reason = String(socket.close.mock.calls[0]![1]);
    expect(JSON.parse(reason)).toEqual({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 2 });
    expect(reason.length).toBeLessThanOrEqual(123);
  });

  it('the store dies DURING the consume (null, then disconnected): 1013, never 4401', async () => {
    const isStoreAvailable = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const gateway = buildGateway({ consumeTicket: vi.fn(async () => null), isStoreAvailable });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledWith(TTS_WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
    expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toEqual({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 1 });
  });

  it('store UP and an unknown ticket: still the generic 4401 (no enumeration oracle)', async () => {
    const gateway = buildGateway({ consumeTicket: vi.fn(async () => null), isStoreAvailable: () => true });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledWith(TTS_WS_CLOSE_CODES.AUTH_FAILED, TTS_WS_GENERIC_AUTH_REASON);
  });
});
