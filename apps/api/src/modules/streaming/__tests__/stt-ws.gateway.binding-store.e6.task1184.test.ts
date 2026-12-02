/**
 * TASK-1184 W8 E6 — a session-binding store outage at the STT handshake is a retryable 1013, never
 * the generic 4401 auth close.
 *
 * The owner binding (`stream-session-tenant:<id>`) is read after the ticket is consumed. Its read
 * used to be fail-soft, so a Valkey restart turned "could not read" into "no binding" and a live
 * session's reconnect was refused as an auth failure. `lookupBinding` now throws
 * `CacheStoreUnavailableError` for an outage, and the gateway closes 1013 `SESSION_STORE_UNAVAILABLE`
 * with the governed retry hint. A real miss, a mismatch, and any other lookup error stay 4401.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheStoreUnavailableError, STT_AUDIO_SHED_RETRY_AFTER_MS_KEY, STT_GATEWAY_DEFAULTS } from '@arcaai/applications';
import { SttWsGateway, WS_CLOSE_CODES, WS_GENERIC_AUTH_REASON } from '../stt-ws.gateway';

function buildGateway(lookupBinding: ReturnType<typeof vi.fn>, overrides: Record<string, unknown> = {}) {
  const settings = { ...(STT_GATEWAY_DEFAULTS as Record<string, unknown>), ...overrides };
  return new SttWsGateway(
    { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as never,
    {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => new Subject().asObservable()),
      unsubscribeFromResults: vi.fn(),
    } as never,
    {
      isStoreAvailable: vi.fn(() => true),
      consumeTicket: vi.fn(async () => ({ userId: 'u', tenantId: 't', scope: 'stt_session:s', exp: Date.now() + 30_000, impersonatedBy: null })),
    } as never,
    {
      lookupBinding,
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

describe('TASK-1184 W8 E6 — session-binding store unavailable at the STT handshake → close 1013', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('closes 1013 SESSION_STORE_UNAVAILABLE with the governed retry hint, never 4401', async () => {
    const gateway = buildGateway(vi.fn().mockRejectedValue(new CacheStoreUnavailableError('not_connected')));
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
    const reason = String(socket.close.mock.calls[0]![1]);
    expect(JSON.parse(reason)).toEqual({ code: 'SESSION_STORE_UNAVAILABLE', retryAfterSeconds: 1 });
    expect(reason.length).toBeLessThanOrEqual(123);
  });

  it('a LOADING / failed-command outage is the same 1013, its hint from the governed shed budget', async () => {
    const gateway = buildGateway(vi.fn().mockRejectedValue(new CacheStoreUnavailableError('command_failed')), {
      [STT_AUDIO_SHED_RETRY_AFTER_MS_KEY]: 2_500,
    });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toEqual({ code: 'SESSION_STORE_UNAVAILABLE', retryAfterSeconds: 3 });
  });

  it('TASK-1184 W8 F7 — a TIMED-OUT read (dead link, lab E-8) is the same 1013, never 4401', async () => {
    const gateway = buildGateway(vi.fn().mockRejectedValue(new CacheStoreUnavailableError('command_timeout')));
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
    expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toMatchObject({ code: 'SESSION_STORE_UNAVAILABLE' });
  });

  it('with the store UP, a missing binding is still the generic 4401', async () => {
    const gateway = buildGateway(vi.fn().mockResolvedValue(null));
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.AUTH_FAILED, WS_GENERIC_AUTH_REASON);
  });

  it('a lookup error that is NOT a store outage stays fail-closed 4401 (not widened)', async () => {
    const gateway = buildGateway(vi.fn().mockRejectedValue(new Error('boom')));
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.AUTH_FAILED, WS_GENERIC_AUTH_REASON);
  });
});
