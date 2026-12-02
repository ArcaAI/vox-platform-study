/**
 * TASK-1184 W2b (§5.3 gap, OD-10) — `audio_ack` waits for `WAITAOF`.
 *
 * W2 acked a frame once its XADD resolved; under `appendfsync everysec` a node power loss can still
 * lose it. With `sttStreaming.audioDurabilityLevel` = `local` / `replica`, the ack ticker issues ONE
 * durability wait per interval for the whole pod (`bridge.waitForAudioDurability`) and advances each
 * session's ack only to the seq that was XADD-resolved when the wait was ISSUED, and only when it
 * comes back met. An unmet wait sends no ack; the next interval tries again and the client keeps
 * the audio in its replay ring. The wait never holds up the writes: frames keep flowing meanwhile.
 * `none` is W2 unchanged. The code default is `local` since W2d (E-3's pick for Profile S).
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STT_AUDIO_ACK_INTERVAL_MS_KEY,
  STT_AUDIO_DURABILITY_LEVEL_KEY,
  STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY,
  STT_GATEWAY_DEFAULTS,
  sttGatewayAudioAckDurabilityUnmetTotal,
  sttGatewayAudioAckDurabilityWaitSeconds,
} from '@arcaai/applications';
import { SttWsGateway, WS_CLOSE_CODES } from '../stt-ws.gateway';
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
type Outcome = { met: true } | { met: false; reason: string; metSessionIds?: ReadonlySet<string> };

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

describe('SttWsGateway — TASK-1184 W2b audio ack after WAITAOF', () => {
  let gateway: SttWsGateway;
  let writes: Array<{ seq: number; deferred: Deferred<void> }>;
  let waits: Array<{ args: unknown[]; deferred: Deferred<Outcome> }>;
  let bridgeService: Record<string, ReturnType<typeof vi.fn>>;
  let store: FakeSessionStateStore | undefined;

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

  beforeEach(() => {
    vi.useFakeTimers();
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
  });

  afterEach(async () => {
    for (const w of waits) w.deferred.resolve({ met: false, reason: 'short' });
    await gateway.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('`none`: no durability wait at all, a resolved XADD is the ack (W2 unchanged)', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' });
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    expect(bridgeService.waitForAudioDurability).not.toHaveBeenCalled();
    expect(acks(socket)).toEqual([{ type: 'audio_ack', seq: 1 }]);
  });

  // TASK-1184 OD-W7-62 — `replica` passes the all-online marker; the bridge resolves N per primary.
  it('`replica`: no ack on XADD alone; one WAITAOF 1 <all online> <timeout> per interval; the ack follows the met wait', async () => {
    build(REPLICA);
    const socket = await connect();
    await sendPcm(socket);
    await sendPcm(socket);
    await resolveWrites(1, 2);
    await tick();

    expect(acks(socket)).toEqual([]);
    expect(bridgeService.waitForAudioDurability).toHaveBeenCalledTimes(1);
    expect(waits[0]!.args).toEqual([{ numLocal: 1, numReplicas: 'all-online' }, STT_GATEWAY_DEFAULTS[STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY]]);

    await settleWait(0, { met: true });
    expect(acks(socket)).toEqual([{ type: 'audio_ack', seq: 2 }]);
  });

  it('the code default (no row) is `local`: WAITAOF 1 0, no ack on XADD alone (E-3)', async () => {
    build();
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    expect(acks(socket)).toEqual([]);
    expect(waits[0]!.args).toEqual([{ numLocal: 1, numReplicas: 0 }, STT_GATEWAY_DEFAULTS[STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY]]);
  });

  it('`local` asks WAITAOF 1 0 and honours a governed timeout', async () => {
    build({ [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'local', [STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY]: 750 });
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    expect(waits[0]!.args).toEqual([{ numLocal: 1, numReplicas: 0 }, 750]);
  });

  it('never acks past the seq that was XADD-resolved when the wait was ISSUED', async () => {
    build(REPLICA);
    const socket = await connect();
    await sendPcm(socket);
    await sendPcm(socket);
    await resolveWrites(1, 2);
    await tick(); // wait #0 issued at written seq 2
    await sendPcm(socket);
    await resolveWrites(3); // resolved while #0 is in flight: not covered by it
    await settleWait(0, { met: true });
    expect(acks(socket)).toEqual([{ type: 'audio_ack', seq: 2 }]);

    await tick(); // wait #1 covers 3
    await settleWait(1, { met: true });
    expect(acks(socket).at(-1)).toEqual({ type: 'audio_ack', seq: 3 });
  });

  it('a short or failed wait sends no ack; the next interval retries and a met one acks', async () => {
    build(REPLICA);
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    await settleWait(0, { met: false, reason: 'short' });
    expect(acks(socket)).toEqual([]);

    await tick();
    waits[1]!.deferred.reject(new Error('connection lost'));
    await flush();
    expect(acks(socket)).toEqual([]);

    await tick();
    await settleWait(2, { met: true });
    expect(acks(socket)).toEqual([{ type: 'audio_ack', seq: 1 }]);
  });

  // TASK-1184 lab E-13 r6 F-E13-11 — Cluster: a shard that cannot confirm (its only replica lost)
  // no longer holds back sessions whose audio lives on shards that did confirm.
  it('a partly met wait acks only the sessions it names; the rest wait for a later interval', async () => {
    build(REPLICA);
    const a = await connect('sess-a');
    const b = await connect('sess-b');
    await sendPcm(a);
    await sendPcm(b);
    await resolveWrites(1);
    await tick();
    await settleWait(0, { met: false, reason: 'error', metSessionIds: new Set(['sess-a']) });
    expect(acks(a)).toEqual([{ type: 'audio_ack', seq: 1 }]);
    expect(acks(b)).toEqual([]);
    expect(b.close).not.toHaveBeenCalled();

    await tick();
    await settleWait(1, { met: true });
    expect(acks(b)).toEqual([{ type: 'audio_ack', seq: 1 }]);
  });

  it('a wait that throws synchronously is unmet, and never wedges the next interval', async () => {
    build(REPLICA);
    bridgeService.waitForAudioDurability.mockImplementationOnce(() => {
      throw new TypeError('boom');
    });
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    expect(acks(socket)).toEqual([]);
    await tick();
    expect(bridgeService.waitForAudioDurability).toHaveBeenCalledTimes(2);
    await settleWait(0, { met: true });
    expect(acks(socket)).toEqual([{ type: 'audio_ack', seq: 1 }]);
  });

  it('one wait at a time: a tick while a wait is in flight issues no second wait', async () => {
    build(REPLICA);
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    await tick();
    await tick();
    expect(bridgeService.waitForAudioDurability).toHaveBeenCalledTimes(1);
  });

  it('issues no wait when nothing unconfirmed was written', async () => {
    build(REPLICA);
    const socket = await connect();
    await sendPcm(socket);
    await tick(); // the XADD has not resolved: nothing to confirm yet
    expect(bridgeService.waitForAudioDurability).not.toHaveBeenCalled();
  });

  it('the wait never stalls the writes: frames keep reaching Redis while it is in flight', async () => {
    build(REPLICA);
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    await sendPcm(socket);
    await sendPcm(socket);
    expect(bridgeService.writeAudioFrame.mock.calls.map((c) => c[1])).toEqual([1, 2, 3]);
  });

  it('`ready` on a reconnect reports the CONFIRMED seq, not the written one', async () => {
    build(REPLICA);
    const socket = await connect();
    await sendPcm(socket);
    await sendPcm(socket);
    await resolveWrites(1, 2);
    gateway.handleDisconnect(socket as never);
    const again = await connect();
    expect(frames(again).find((f) => f.type === 'ready')).toMatchObject({ audioAckSeq: 0 });
  });

  it('a writer reconnect sheds sessions with unconfirmed audio (1013) and the replay is written again', async () => {
    build(REPLICA);
    const socket = await connect();
    await sendPcm(socket);
    await sendPcm(socket);
    await resolveWrites(1, 2);
    await tick();
    await settleWait(0, { met: false, reason: 'reconnected' });

    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
    expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toMatchObject({ code: 'AUDIO_WRITE_FAILED' });
    gateway.handleDisconnect(socket as never);

    const again = await connect();
    await sendJson(again, { type: 'resume', sessionId: 'sess-dur', lastSeq: 0, audioFromSeq: 1 });
    await sendPcm(again);
    await sendPcm(again);
    // 1 and 2 were written on the old connection and never confirmed: written AGAIN, not skipped.
    expect(bridgeService.writeAudioFrame.mock.calls.map((c) => c[1])).toEqual([1, 2, 1, 2]);
  });

  it('a level change back to `none` acks everything written on the next tick', async () => {
    const rows: Record<string, unknown> = { ...REPLICA };
    build(rows);
    const settings = (gateway as unknown as { appSettings: ReturnType<typeof settingsWith> }).appSettings;
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    settings.getValueWithDefault.mockImplementation(<T>(key: string, fallback: T) =>
      key === STT_AUDIO_DURABILITY_LEVEL_KEY
        ? ('none' as T)
        : key in STT_GATEWAY_DEFAULTS
          ? (STT_GATEWAY_DEFAULTS[key as keyof typeof STT_GATEWAY_DEFAULTS] as T)
          : fallback,
    );
    await tick();
    expect(acks(socket)).toEqual([{ type: 'audio_ack', seq: 1 }]);
  });

  it('records the wait duration and every unmet wait by reason', async () => {
    build(REPLICA);
    const before = await metricValue(sttGatewayAudioAckDurabilityUnmetTotal, { reason: 'short' });
    const metBefore = await metricValue(
      sttGatewayAudioAckDurabilityWaitSeconds,
      { outcome: 'met' },
      'stt_gateway_audio_ack_durability_wait_seconds_count',
    );
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    await tick();
    await settleWait(0, { met: false, reason: 'short' });
    await tick();
    await settleWait(1, { met: true });

    expect(await metricValue(sttGatewayAudioAckDurabilityUnmetTotal, { reason: 'short' })).toBe(before + 1);
    expect(
      await metricValue(sttGatewayAudioAckDurabilityWaitSeconds, { outcome: 'met' }, 'stt_gateway_audio_ack_durability_wait_seconds_count'),
    ).toBe(metBefore + 1);
  });

  it('the SIGTERM drain runs one last wait before the final acks', async () => {
    build(REPLICA, true);
    const socket = await connect();
    await sendPcm(socket);
    await resolveWrites(1);
    const drained = gateway.onModuleDestroy();
    await flush();
    expect(bridgeService.waitForAudioDurability).toHaveBeenCalledTimes(1);
    await settleWait(0, { met: true });
    await drained;
    expect(acks(socket).at(-1)).toEqual({ type: 'audio_ack', seq: 1 });
    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.SERVICE_RESTART, expect.any(String));
  });
});
