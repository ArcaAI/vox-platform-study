/**
 * TASK-1184 W8 F8 (OD-W7-46) — `redeemStreamTicket`, the one redemption every ticket consumer
 * outside the STT socket uses (TTS socket, workflow-run socket, the ticket guard on SSE/HTTP).
 *
 * `consumeTicket` is fail-soft: with the store down it answers `null`, which used to read as "invalid
 * ticket" (4401 / 401) and made clients give up during a Valkey outage. The helper tells the two apart:
 *   - store down BEFORE the consume → `store_unavailable`, and the ticket is NOT consumed (it survives);
 *   - a `null` consume and the store down AFTER it (a timed-out GET marks the link dead, F7) →
 *     `store_unavailable`;
 *   - store up and a `null` consume → `invalid` (the generic auth failure — no enumeration oracle).
 * The retry hint is the governed `sttStreaming.audioShedRetryAfterMs` budget the STT gateway's 1013
 * uses, in whole seconds rounded up, else 1 s.
 */
import { STT_AUDIO_SHED_RETRY_AFTER_MS_KEY } from '@arcaai/applications';
import { describe, expect, it, vi } from 'vitest';
import { redeemStreamTicket, STREAM_TICKET_STORE_RETRY_AFTER_FALLBACK_SECONDS, StreamTicketService } from '../stream-ticket.service';

const stored = { userId: 'u', tenantId: 't', scope: 'tts_session:s', exp: Date.now() + 30_000, impersonatedBy: null };

function cacheWith(connected: () => boolean, raw: string | null = null) {
  return {
    get: vi.fn(async () => raw),
    del: vi.fn(async () => undefined),
    isConnected: vi.fn(connected),
  } as never;
}

function settingsWith(values: Record<string, unknown>) {
  return {
    hasSetting: (k: string) => k in values,
    getValueWithDefault: (k: string, f: unknown) => (k in values ? values[k] : f),
  } as never;
}

describe('TASK-1184 W8 F8 — redeemStreamTicket', () => {
  it('store down before the consume: store_unavailable, and the ticket is NOT consumed', async () => {
    const consumeTicket = vi.fn(async () => null);
    const result = await redeemStreamTicket({ consumeTicket, isStoreAvailable: () => false }, 'tkt');

    expect(result).toEqual({ status: 'store_unavailable', retryAfterSeconds: STREAM_TICKET_STORE_RETRY_AFTER_FALLBACK_SECONDS });
    expect(consumeTicket).not.toHaveBeenCalled();
  });

  it('store lost DURING the consume (null, then disconnected): store_unavailable', async () => {
    const isStoreAvailable = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const result = await redeemStreamTicket({ consumeTicket: vi.fn(async () => null), isStoreAvailable }, 'tkt');

    expect(result.status).toBe('store_unavailable');
  });

  it('store up and an unknown ticket: invalid (the generic auth failure)', async () => {
    const result = await redeemStreamTicket({ consumeTicket: vi.fn(async () => null), isStoreAvailable: () => true }, 'tkt');

    expect(result).toEqual({ status: 'invalid' });
  });

  it('a valid ticket is redeemed', async () => {
    const result = await redeemStreamTicket({ consumeTicket: vi.fn(async () => stored), isStoreAvailable: () => true }, 'tkt');

    expect(result).toEqual({ status: 'redeemed', ticket: stored });
  });

  it('an empty ticket is invalid without touching the store', async () => {
    const consumeTicket = vi.fn();
    const isStoreAvailable = vi.fn(() => false);
    expect(await redeemStreamTicket({ consumeTicket, isStoreAvailable }, '')).toEqual({ status: 'invalid' });
    expect(consumeTicket).not.toHaveBeenCalled();
  });

  it('a ticket service without the probe keeps the old behaviour (null → invalid)', async () => {
    expect(await redeemStreamTicket({ consumeTicket: vi.fn(async () => null) }, 'tkt')).toEqual({ status: 'invalid' });
  });

  it('the real service: a disconnected cache is store_unavailable and nothing is read or deleted', async () => {
    const cache = cacheWith(() => false) as unknown as { get: ReturnType<typeof vi.fn>; del: ReturnType<typeof vi.fn> };
    const service = new StreamTicketService(cache as never);

    expect((await redeemStreamTicket(service, 'tkt')).status).toBe('store_unavailable');
    expect(cache.get).not.toHaveBeenCalled();
    expect(cache.del).not.toHaveBeenCalled();
  });

  describe('storeRetryAfterSeconds', () => {
    it('reads the governed shed budget (ms → whole seconds, rounded up)', () => {
      const service = new StreamTicketService(
        cacheWith(() => true),
        settingsWith({ [STT_AUDIO_SHED_RETRY_AFTER_MS_KEY]: 2_500 }),
      );
      expect(service.storeRetryAfterSeconds()).toBe(3);
    });

    it('no settings service, no row, or a bad value → 1 s', () => {
      expect(new StreamTicketService(cacheWith(() => true)).storeRetryAfterSeconds()).toBe(1);
      expect(
        new StreamTicketService(
          cacheWith(() => true),
          settingsWith({}),
        ).storeRetryAfterSeconds(),
      ).toBe(1);
      expect(
        new StreamTicketService(
          cacheWith(() => true),
          settingsWith({ [STT_AUDIO_SHED_RETRY_AFTER_MS_KEY]: -5 }),
        ).storeRetryAfterSeconds(),
      ).toBe(1);
    });

    it('a settings read that throws → 1 s', () => {
      const throwing = {
        hasSetting: () => true,
        getValueWithDefault: () => {
          throw new Error('boom');
        },
      } as never;
      expect(
        new StreamTicketService(
          cacheWith(() => true),
          throwing,
        ).storeRetryAfterSeconds(),
      ).toBe(1);
    });

    it('the redemption carries the governed hint', async () => {
      const service = new StreamTicketService(
        cacheWith(() => false),
        settingsWith({ [STT_AUDIO_SHED_RETRY_AFTER_MS_KEY]: 4_000 }),
      );
      expect(await redeemStreamTicket(service, 'tkt')).toEqual({ status: 'store_unavailable', retryAfterSeconds: 4 });
    });
  });
});
