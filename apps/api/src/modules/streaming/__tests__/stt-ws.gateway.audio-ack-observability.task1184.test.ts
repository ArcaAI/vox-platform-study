/**
 * TASK-1184 W8 E3 — gateway observability for audio acks and the audio writer. Metrics are
 * observed per ack tick from tracker state and a fake clock; the lag WARN is rate-limited per
 * session; no metric carries a session or tenant label. No behaviour change.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STT_AUDIO_ACK_INTERVAL_MS_KEY,
  STT_AUDIO_DURABILITY_LEVEL_KEY,
  STT_GATEWAY_DEFAULTS,
  sttGatewayAudioAckLagSeconds,
  sttGatewayAudioAckSentTotal,
  sttGatewayAudioAckTickDurationSeconds,
  sttGatewayAudioInFlightBytes,
  sttGatewayAudioUnackedFrames,
  sttGatewayAudioWritesInFlight,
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

const settingsWith = (rows: Record<string, unknown> = {}) => {
  const resolved: Record<string, unknown> = { ...STT_GATEWAY_DEFAULTS, ...rows };
  return {
    hasSetting: vi.fn((key: string) => key in resolved),
    getValueWithDefault: vi.fn(<T>(key: string, fallback: T) => (key in resolved ? (resolved[key] as T) : fallback)),
  };
};

interface Deferred<T> {
  resolve: (value: T) => void;
  reject: (err: Error) => void;
}
type Outcome = { met: true } | { met: false; reason: string };

const frames = (socket: MockSocket): Array<Record<string, unknown>> =>
  socket.send.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as Record<string, unknown>);
const acks = (socket: MockSocket) => frames(socket).filter((f) => f.type === 'audio_ack');
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

type MetricLike = { get(): Promise<{ values: Array<{ value: number; labels: object; metricName?: string }> }> };
async function metricValue(metric: MetricLike, labels: Record<string, string>, metricName?: string): Promise<number> {
  const { values } = await metric.get();
  return values
    .filter((v) => metricName === undefined || v.metricName === metricName)
    .filter((v) => Object.entries(labels).every(([k, want]) => (v.labels as Record<string, unknown>)[k] === want))
    .reduce((sum, v) => sum + v.value, 0);
}

const ALL = [
  sttGatewayAudioAckLagSeconds,
  sttGatewayAudioUnackedFrames,
  sttGatewayAudioWritesInFlight,
  sttGatewayAudioInFlightBytes,
  sttGatewayAudioAckTickDurationSeconds,
  sttGatewayAudioAckSentTotal,
];

describe('SttWsGateway — TASK-1184 W8 E3 audio ack observability', () => {
  let gateway: SttWsGateway;
  let writes: Array<{ seq: number; deferred: Deferred<void> }>;
  let waits: Array<{ args: unknown[]; deferred: Deferred<Outcome> }>;
  let bridgeService: Record<string, ReturnType<typeof vi.fn>>;
  let store: FakeSessionStateStore | undefined;
  let warn: ReturnType<typeof vi.spyOn>;

  const ACK_MS = STT_GATEWAY_DEFAULTS[STT_AUDIO_ACK_INTERVAL_MS_KEY];

  const build = (rows: Record<string, unknown> = {}, withStore = false) => {
    writes = [];
    waits = [];
    store = withStore ? new FakeSessionStateStore() : undefined;
    const results = new Subject<Record<string, unknown>>();
    bridgeService = {
      writeAudioFrame: vi.fn(
        (_sid: string, seq: number) =>
          new Promise<void>((resolve, reject) => {
            writes.push({ seq, deferred: { resolve, reject } });
          }),
      ),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => results.asObservable()),
      unsubscribeFromResults: vi.fn(),
      isAudioBacklogSaturated: vi.fn(() => false),
      waitForAudioDurability: vi.fn(
        (...args: unknown[]) =>
          new Promise<Outcome>((resolve, reject) => {
            waits.push({ args, deferred: { resolve, reject } });
          }),
      ),
    };
    gateway = new SttWsGateway(
      { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as never,
      bridgeService as never,
      {
        consumeTicket: vi.fn(async (ticket: string) => ({
          userId: 'user-1',
          tenantId: 'tenant-1',
          scope: `stt_session:${ticket.replace(/^t-/, '').split(':')[0]}`,
          exp: Date.now() + 30_000,
          impersonatedBy: null,
        })),
      } as never,
      {
        lookupBinding: vi.fn().mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-1' }),
        lookupSessionMeta: vi.fn().mockResolvedValue(null),
        lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
        bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
        markAudioForwarded: vi.fn().mockResolvedValue(undefined),
        clear: vi.fn().mockResolvedValue(undefined),
      } as never,
      { enqueue: vi.fn() } as never,
      { publishLocalCount: vi.fn().mockResolvedValue(undefined), publishLocalTenantCounts: vi.fn().mockResolvedValue(undefined) } as never,
      undefined,
      settingsWith(rows) as never,
      // The session store is the constructor's 17th argument (as in the W3 resume suite).
      ...((withStore ? [undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, store] : []) as never[]),
    );
  };
  const REPLICA = { [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'replica' };

  let ticket = 0;
  const connect = async (sessionId = 'sess-dur'): Promise<MockSocket> => {
    const socket = createMockSocket();
    await gateway.handleConnection(socket as never, { url: `/ws/stt/stream?sessionId=${sessionId}&ticket=t-${sessionId}:${++ticket}` } as never);
    await flush();
    return socket;
  };
  const sendPcm = (socket: MockSocket) => gateway.handleMessage(socket as never, Buffer.alloc(640, 1) as never, true);
  const sendJson = (socket: MockSocket, msg: Record<string, unknown>) => gateway.handleMessage(socket as never, JSON.stringify(msg));
  const resolveWrites = async (...seqs: number[]) => {
    for (const w of writes.filter((x) => seqs.includes(x.seq))) w.deferred.resolve();
    await flush();
  };
  const tick = () => vi.advanceTimersByTimeAsync(ACK_MS);
  const settleWait = async (index: number, outcome: Outcome) => {
    waits[index]!.deferred.resolve(outcome);
    await flush();
  };

  const lagWarns = () => warn.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((o) => o && o.message === 'Audio ack lag is high — the client has not been acked for this session');

  beforeEach(() => {
    vi.useFakeTimers();
    for (const m of ALL) m.reset();
    for (const level of ['log', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(async () => {
    for (const w of waits) w.deferred.resolve({ met: false, reason: 'short' });
    await gateway.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('observes ack lag (oldest unacked frame age) and unacked frame count per session per tick', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect();
    await sendPcm(socket);
    await sendPcm(socket);
    await tick(); // writes unresolved: both frames unacked, oldest forwarded ACK_MS ago
    expect(await metricValue(sttGatewayAudioAckLagSeconds, {}, 'stt_gateway_audio_ack_lag_seconds_count')).toBe(1);
    expect(await metricValue(sttGatewayAudioAckLagSeconds, {}, 'stt_gateway_audio_ack_lag_seconds_sum')).toBeCloseTo(ACK_MS / 1000, 2);
    expect(await metricValue(sttGatewayAudioUnackedFrames, {}, 'stt_gateway_audio_unacked_frames_sum')).toBe(2);
  });

  it('a fully acked session observes lag 0 and 0 unacked', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    await tick();
    // Level none: the resolved write is acked at once, so both ticks see nothing unacked.
    expect(await metricValue(sttGatewayAudioAckLagSeconds, {}, 'stt_gateway_audio_ack_lag_seconds_count')).toBe(2);
    expect(await metricValue(sttGatewayAudioAckLagSeconds, {}, 'stt_gateway_audio_ack_lag_seconds_sum')).toBe(0);
    expect(await metricValue(sttGatewayAudioUnackedFrames, {}, 'stt_gateway_audio_unacked_frames_sum')).toBe(0);
  });

  it('writes-in-flight and in-flight-bytes gauges follow the writes', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect();
    await sendPcm(socket);
    await sendPcm(socket);
    expect(await metricValue(sttGatewayAudioWritesInFlight, {})).toBe(2);
    expect(await metricValue(sttGatewayAudioInFlightBytes, {})).toBe(1280);
    await resolveWrites(1);
    expect(await metricValue(sttGatewayAudioWritesInFlight, {})).toBe(1);
    expect(await metricValue(sttGatewayAudioInFlightBytes, {})).toBe(640);
  });

  it('observes the duration of each ticker pass', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect();
    await sendPcm(socket);
    await tick();
    await tick();
    expect(await metricValue(sttGatewayAudioAckTickDurationSeconds, {}, 'stt_gateway_audio_ack_tick_duration_seconds_count')).toBe(2);
  });

  it('counts acks sent by kind: ready on connect, tick for an audio_ack frame', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect();
    expect(await metricValue(sttGatewayAudioAckSentTotal, { kind: 'ready' })).toBe(1);
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    expect(await metricValue(sttGatewayAudioAckSentTotal, { kind: 'tick' })).toBe(1);
    await tick(); // nothing new: no frame, no count
    expect(await metricValue(sttGatewayAudioAckSentTotal, { kind: 'tick' })).toBe(1);
  });

  it('WARNs when one session lag exceeds 5 s, once per session per 30 s, with no PHI', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect('sess-lag');
    await sendPcm(socket);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(lagWarns()).toHaveLength(0); // under 5 s
    await vi.advanceTimersByTimeAsync(10_000); // lag ~14 s, many ticks
    expect(lagWarns()).toHaveLength(1);
    const line = lagWarns()[0]!;
    expect(line).toMatchObject({ sessionId: 'sess-lag', unackedFrames: 1, inFlightBytes: 640, durabilityLevel: 'none' });
    expect(line.lagSeconds as number).toBeGreaterThan(5);
    expect(Object.keys(line).filter((k) => ['text', 'transcript', 'body', 'content', 'tenantId'].includes(k))).toEqual([]);
    await vi.advanceTimersByTimeAsync(20_000); // still inside the 30 s window since the first WARN
    expect(lagWarns()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000); // 44 s after the first one
    expect(lagWarns()).toHaveLength(2);
  });

  it('no WARN for a session whose lag stays under 5 s', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(lagWarns()).toHaveLength(0);
  });

  it('no metric carries a session or tenant label', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect('sess-labels');
    await sendPcm(socket);
    await tick();
    for (const metric of ALL) {
      const { values } = await metric.get();
      for (const v of values) {
        const keys = Object.keys(v.labels as object);
        expect(keys.filter((k) => /session|tenant/i.test(k))).toEqual([]);
      }
    }
  });
});
