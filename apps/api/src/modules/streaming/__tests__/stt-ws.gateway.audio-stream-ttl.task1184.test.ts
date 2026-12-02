/**
 * TASK-1184 W2f (OD-W7-20, caveat #60) — every session this pod holds keeps a TTL on its Redis
 * audio stream, refreshed on the keepalive tick and first set on the first forwarded frame, so a
 * stream STT lost (abnormal end, STT restart) expires instead of holding ~1 MB of Redis forever.
 *
 * TTL = resume grace + `sttStreaming.resumeMaxReplayAgeMs` + the session-state margin (two
 * keepalive ticks + 60 s, `stateTtlMs`): a live or resuming session never loses audio.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STT_AUDIO_DURABILITY_LEVEL_KEY,
  STT_GATEWAY_DEFAULTS,
  STT_RESUME_GRACE_MS_KEY,
  STT_RESUME_MAX_REPLAY_AGE_MS_KEY,
  STT_WS_PING_INTERVAL_MS_KEY,
  sttGatewayAudioStreamTtlRefreshFailuresTotal,
} from '@arcaai/applications';
import { SttWsGateway } from '../stt-ws.gateway';
import { FakeSessionStateStore } from './support/fake-session-state-store';

interface MockSocket {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  ping: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  readyState: number;
  OPEN: number;
  bufferedAmount: number;
}

const createMockSocket = (): MockSocket => {
  const socket: MockSocket = {
    send: vi.fn(),
    close: vi.fn(() => {
      socket.readyState = 3;
    }),
    on: vi.fn(),
    ping: vi.fn(),
    terminate: vi.fn(),
    readyState: 1,
    OPEN: 1,
    bufferedAmount: 0,
  };
  return socket;
};

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const PING_MS = STT_GATEWAY_DEFAULTS[STT_WS_PING_INTERVAL_MS_KEY];
const expectedTtl = (graceMs: number) => graceMs + STT_GATEWAY_DEFAULTS[STT_RESUME_MAX_REPLAY_AGE_MS_KEY] + 2 * PING_MS + 60_000;

describe('SttWsGateway — TASK-1184 W2f audio stream TTL', () => {
  let settingsValues: Record<string, unknown>;

  const pod = (store: FakeSessionStateStore = new FakeSessionStateStore()) => {
    const bridge = {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => new Subject<Record<string, unknown>>().asObservable()),
      unsubscribeFromResults: vi.fn(),
      isAudioBacklogSaturated: vi.fn(() => false),
      refreshAudioStreamTtl: vi.fn().mockResolvedValue(undefined),
    };
    const settings = {
      hasSetting: vi.fn((key: string) => key in settingsValues),
      getValueWithDefault: vi.fn(<T>(key: string, fallback: T) => (key in settingsValues ? (settingsValues[key] as T) : fallback)),
    };
    const gateway = new SttWsGateway(
      { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as never,
      bridge as never,
      {
        consumeTicket: vi.fn(async (ticket: string) => ({
          userId: 'user-1',
          tenantId: 'tenant-1',
          scope: `stt_session:${ticket.split(':')[0]}`,
          exp: Date.now() + 30_000,
          impersonatedBy: null,
        })),
      } as never,
      {
        lookupBinding: vi.fn(async () => ({ tenantId: 'tenant-1', userId: 'user-1' })),
        lookupSessionMeta: vi.fn().mockResolvedValue(null),
        lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
        bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
        markAudioForwarded: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      } as never,
      { enqueue: vi.fn() } as never,
      { publishLocalCount: vi.fn().mockResolvedValue(undefined), publishLocalTenantCounts: vi.fn().mockResolvedValue(undefined) } as never,
      undefined,
      settings as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store as never,
    );
    gateway.onModuleInit();
    return { gateway, bridge };
  };

  let ticketCounter = 0;
  const connect = async (gateway: SttWsGateway, sessionId = 'sess-x') => {
    const socket = createMockSocket();
    await gateway.handleConnection(socket as never, { url: `/ws/stt/stream?sessionId=${sessionId}&ticket=${sessionId}:${++ticketCounter}` } as never);
    await flush();
    return socket;
  };
  const ttlCallsFor = (bridge: ReturnType<typeof pod>['bridge'], sessionId: string) =>
    bridge.refreshAudioStreamTtl.mock.calls.filter((c: unknown[]) => c[0] === sessionId);

  beforeEach(() => {
    vi.useFakeTimers();
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
    settingsValues = { ...STT_GATEWAY_DEFAULTS, [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('AC-F1 / AC-F2 — refreshed on the keepalive tick with grace + max replay age + margin', () => {
    it('each tick PEXPIREs every held session’s audio stream with the derived TTL', async () => {
      const { gateway, bridge } = pod();
      await connect(gateway, 'sess-a');
      await connect(gateway, 'sess-b');
      bridge.refreshAudioStreamTtl.mockClear();

      await vi.advanceTimersByTimeAsync(PING_MS);
      expect(bridge.refreshAudioStreamTtl.mock.calls).toEqual([
        ['sess-a', expectedTtl(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY])],
        ['sess-b', expectedTtl(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY])],
      ]);

      await vi.advanceTimersByTimeAsync(PING_MS);
      expect(ttlCallsFor(bridge, 'sess-a')).toHaveLength(2);
    });

    it('the TTL follows the governed resume grace (no literal threshold)', async () => {
      settingsValues[STT_RESUME_GRACE_MS_KEY] = 30_000;
      const { gateway, bridge } = pod();
      await connect(gateway, 'sess-a');
      await vi.advanceTimersByTimeAsync(PING_MS);
      expect(ttlCallsFor(bridge, 'sess-a').at(-1)).toEqual(['sess-a', expectedTtl(30_000)]);
    });

    it('the TTL outlives the resume grace and the replay age by at least two keepalive ticks', () => {
      const grace = STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY];
      const replay = STT_GATEWAY_DEFAULTS[STT_RESUME_MAX_REPLAY_AGE_MS_KEY];
      expect(expectedTtl(grace) - grace - replay).toBeGreaterThanOrEqual(2 * PING_MS);
    });
  });

  describe('AC-F3 — held sessions stay alive, finalized ones are left to expire', () => {
    it('a session in its resume grace window (socket gone) keeps its stream alive', async () => {
      const { gateway, bridge } = pod();
      const socket = await connect(gateway, 'sess-a');
      gateway.handleDisconnect(socket as never);
      await flush();
      bridge.refreshAudioStreamTtl.mockClear();

      await vi.advanceTimersByTimeAsync(PING_MS);
      expect(ttlCallsFor(bridge, 'sess-a')).toHaveLength(1);
    });

    it('a session the client closed is no longer refreshed', async () => {
      const { gateway, bridge } = pod();
      const socket = await connect(gateway, 'sess-a');
      await gateway.handleMessage(socket as never, JSON.stringify({ type: 'close' }));
      await flush();
      bridge.refreshAudioStreamTtl.mockClear();

      await vi.advanceTimersByTimeAsync(PING_MS * 2);
      expect(ttlCallsFor(bridge, 'sess-a')).toHaveLength(0);
    });
  });

  describe('AC-F4 — best effort', () => {
    it('a rejected PEXPIRE disturbs neither the session nor the next tick', async () => {
      const { gateway, bridge } = pod();
      bridge.refreshAudioStreamTtl.mockRejectedValue(new Error('READONLY'));
      const socket = await connect(gateway, 'sess-a');
      await gateway.handleMessage(socket as never, Buffer.alloc(640) as never, true);
      await vi.advanceTimersByTimeAsync(PING_MS);
      await vi.advanceTimersByTimeAsync(PING_MS);

      expect(ttlCallsFor(bridge, 'sess-a').length).toBeGreaterThanOrEqual(2);
      expect(socket.close).not.toHaveBeenCalled();
      expect(socket.terminate).not.toHaveBeenCalled();
      const errors = socket.send.mock.calls.map((c: unknown[]) => JSON.parse(String(c[0])) as Record<string, unknown>).filter((f) => f.type === 'error');
      expect(errors).toEqual([]);
    });

    it('a bridge that throws synchronously is contained too', async () => {
      const { gateway, bridge } = pod();
      bridge.refreshAudioStreamTtl.mockImplementation(() => {
        throw new Error('not a function');
      });
      const socket = await connect(gateway, 'sess-a');
      await gateway.handleMessage(socket as never, Buffer.alloc(640) as never, true);
      await vi.advanceTimersByTimeAsync(PING_MS);
      await vi.advanceTimersByTimeAsync(PING_MS);
      expect(ttlCallsFor(bridge, 'sess-a').length).toBeGreaterThanOrEqual(2);
      expect(socket.close).not.toHaveBeenCalled();
    });
  });

  describe('AC-F5 — the first TTL is set on the first forwarded frame', () => {
    it('the first frame’s XADD is followed by one PEXPIRE, before any tick; later frames add none', async () => {
      const { gateway, bridge } = pod();
      const socket = await connect(gateway, 'sess-a');
      expect(ttlCallsFor(bridge, 'sess-a')).toHaveLength(0);

      await gateway.handleMessage(socket as never, Buffer.alloc(640) as never, true);
      await flush();
      expect(bridge.writeAudioFrame).toHaveBeenCalledTimes(1);
      expect(ttlCallsFor(bridge, 'sess-a')).toEqual([['sess-a', expectedTtl(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY])]]);

      await gateway.handleMessage(socket as never, Buffer.alloc(640) as never, true);
      await gateway.handleMessage(socket as never, Buffer.alloc(640) as never, true);
      await flush();
      expect(bridge.writeAudioFrame).toHaveBeenCalledTimes(3);
      expect(ttlCallsFor(bridge, 'sess-a')).toHaveLength(1);
    });

    it('a failed first XADD does not arm the TTL (the next successful frame does)', async () => {
      const { gateway, bridge } = pod();
      bridge.writeAudioFrame.mockRejectedValueOnce(new Error('LOADING'));
      const socket = await connect(gateway, 'sess-a');
      await gateway.handleMessage(socket as never, Buffer.alloc(640) as never, true);
      await flush();
      expect(ttlCallsFor(bridge, 'sess-a')).toHaveLength(0);
    });
  });
  describe('TASK-1184 W10a (lab E-6 F-E6-5) — a held session never loses its stream to a missed refresh', () => {
    const failures = async () => (await sttGatewayAudioStreamTtlRefreshFailuresTotal.get()).values.reduce((n, v) => n + v.value, 0);

    it('a failed refresh is counted and retried at once, not left to the next keepalive tick', async () => {
      const { gateway, bridge } = pod();
      await connect(gateway, 'sess-a');
      const before = await failures();
      bridge.refreshAudioStreamTtl.mockClear();
      bridge.refreshAudioStreamTtl.mockRejectedValueOnce(new Error('Command timed out'));

      await vi.advanceTimersByTimeAsync(PING_MS);
      await flush();
      expect(ttlCallsFor(bridge, 'sess-a')).toHaveLength(2);
      expect((await failures()) - before).toBe(1);
    });

    it('a session that streamed, rebound on this pod after a drop, re-arms its TTL at once', async () => {
      const { gateway, bridge } = pod();
      const socket = await connect(gateway, 'sess-a');
      await gateway.handleMessage(socket as never, Buffer.alloc(640) as never, true);
      await flush();
      gateway.handleDisconnect(socket as never);
      await flush();
      bridge.refreshAudioStreamTtl.mockClear();

      await connect(gateway, 'sess-a');
      expect(ttlCallsFor(bridge, 'sess-a')).toEqual([['sess-a', expectedTtl(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY])]]);
    });

    it('a session continued on another pod (takeover) re-arms its TTL there at once, before any frame or tick', async () => {
      const store = new FakeSessionStateStore();
      const a = pod(store);
      const b = pod(store);
      const onA = await connect(a.gateway, 'sess-a');
      await a.gateway.handleMessage(onA as never, Buffer.alloc(640) as never, true);
      await flush();
      await vi.advanceTimersByTimeAsync(STT_GATEWAY_DEFAULTS['sttStreaming.audioAckIntervalMs']);
      a.gateway.handleDisconnect(onA as never);
      await flush();

      await connect(b.gateway, 'sess-a');
      expect(ttlCallsFor(b.bridge, 'sess-a')).toEqual([['sess-a', expectedTtl(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY])]]);
    });
  });
});
