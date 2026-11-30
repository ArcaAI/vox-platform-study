/**
 * TASK-1184 (OD-16, AC-5 WS half) — an over-capacity refusal on the socket is close 1013 with a
 * JSON reason and a retry hint, the WS twin of L-W4's HTTP 429 `STT_CAPACITY_EXCEEDED`.
 *
 * L-W4's `SttCapacityExceededException` is not merged into this lane, so the gateway recognises
 * the refusal by its CONTRACT (`code: 'STT_CAPACITY_EXCEEDED'`, `scope`, `retryAfterSeconds` on
 * the exception's response body) rather than by class — the double below has exactly that shape.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_GATEWAY_DEFAULTS } from '@arcaai/applications';
import { SttWsGateway, WS_CLOSE_CODES, sttCapacityRefusal } from '../stt-ws.gateway';

/** The shape of L-W4's `SttCapacityExceededException` (an HttpException with a typed body). */
const capacityError = (retryAfterSeconds: number, scope = 'fleet') => {
  const body = { statusCode: 429, code: 'STT_CAPACITY_EXCEEDED', scope, used: 5, limit: 5, retryAfterSeconds };
  return Object.assign(new Error('Live transcription is at capacity.'), { getResponse: () => body, getStatus: () => 429, retryAfterSeconds, scope });
};

describe('TASK-1184 — STT over capacity on the socket → close 1013', () => {
  it('recognises the typed refusal and converts the hint to ms', () => {
    expect(sttCapacityRefusal(capacityError(12, 'tenant'))).toEqual({ scope: 'tenant', retryAfterSeconds: 12 });
    expect(sttCapacityRefusal({ code: 'STT_CAPACITY_EXCEEDED', scope: 'worker', retryAfterSeconds: 3 })).toEqual({
      scope: 'worker',
      retryAfterSeconds: 3,
    });
    expect(sttCapacityRefusal(new Error('boom'))).toBeNull();
    expect(sttCapacityRefusal({ code: 'OTHER' })).toBeNull();
  });

  describe('on a live socket', () => {
    let gateway: SttWsGateway;
    let socket: {
      send: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
      on: ReturnType<typeof vi.fn>;
      readyState: number;
      OPEN: number;
      bufferedAmount: number;
    };

    beforeEach(async () => {
      for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
      gateway = new SttWsGateway(
        { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as never,
        {
          writeAudioFrame: vi.fn().mockResolvedValue(undefined),
          writeControlCommand: vi.fn().mockRejectedValue(capacityError(7)),
          subscribeToResults: vi.fn(() => new Subject().asObservable()),
          unsubscribeFromResults: vi.fn(),
        } as never,
        {
          consumeTicket: vi.fn(async () => ({ userId: 'u', tenantId: 't', scope: 'stt_session:s', exp: Date.now() + 1e4, impersonatedBy: null })),
        } as never,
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
          hasSetting: (k: string) => k in STT_GATEWAY_DEFAULTS,
          getValueWithDefault: (k: string, f: unknown) => (STT_GATEWAY_DEFAULTS as Record<string, unknown>)[k] ?? f,
        } as never,
      );
      socket = { send: vi.fn(), close: vi.fn(), on: vi.fn(), readyState: 1, OPEN: 1, bufferedAmount: 0 };
      await gateway.handleConnection(socket as never, { url: '/ws/stt/stream?sessionId=s&ticket=t' } as never);
    });

    afterEach(() => vi.restoreAllMocks());

    it('a capacity refusal from a control command closes 1013 with the L-W4 body {code, scope, retryAfterSeconds}', async () => {
      await gateway.handleMessage(socket as never, JSON.stringify({ type: 'resume-capture' }));
      expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
      expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toEqual({ code: 'STT_CAPACITY_EXCEEDED', scope: 'fleet', retryAfterSeconds: 7 });
      expect(String(socket.close.mock.calls[0]![1]).length).toBeLessThanOrEqual(123);
    });
  });
});
