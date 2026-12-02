/**
 * TASK-1184 W10a (lab E-6, F-E6-1) — no false durable ack across a Sentinel switch.
 *
 * E-6 partition: the isolated primary kept accepting XADDs for ~5.6 s, then refused them
 * (`NOREPLICAS`). Every affected session was shed 1013 at that refusal and resumed AFTER the switch.
 * Their frames from the partition window had resolved on the OLD primary (so the session's
 * tracker counted them as written), were never confirmed, and were lost with that primary. The
 * writer's reconnect at the switch made the next wait come back `reconnected`, but that path only
 * forgot the unconfirmed writes of sessions ATTACHED to a socket at that moment: a shed session
 * waiting in its grace window kept them. On the resume its replay of those seqs was SKIPPED as
 * "already written", and the next met wait on the NEW primary acked them: 2,658 acked frames lost.
 *
 * The rule pinned here: a writer reconnect makes every write this pod resolved before it
 * unproven, for every session the pod holds (attached or in its grace window), so the client's
 * replay is written again before any ack covers it.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STT_AUDIO_ACK_INTERVAL_MS_KEY,
  STT_AUDIO_DURABILITY_LEVEL_KEY,
  STT_GATEWAY_DEFAULTS,
  sttGatewayAudioResumeUnwrittenSeqsTotal,
} from '@arcaai/applications';
import { SttWsGateway, WS_CLOSE_CODES } from '../stt-ws.gateway';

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

describe('SttWsGateway — TASK-1184 W10a F-E6-1: a writer reconnect never leaves an unproven write skipped on replay', () => {
  let gateway: SttWsGateway;
  let writes: Array<{ sid: string; seq: number; deferred: Deferred<void> }>;
  let waits: Array<{ deferred: Deferred<Outcome> }>;
  let bridgeService: Record<string, ReturnType<typeof vi.fn>>;

  const ACK_MS = STT_GATEWAY_DEFAULTS[STT_AUDIO_ACK_INTERVAL_MS_KEY];
  const REPLICA = { [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'replica' };

  const build = () => {
    writes = [];
    waits = [];
    const results = new Subject<Record<string, unknown>>();
    bridgeService = {
      writeAudioFrame: vi.fn(
        (sid: string, seq: number) =>
          new Promise<void>((resolve, reject) => {
            writes.push({ sid, seq, deferred: { resolve, reject } });
          }),
      ),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => results.asObservable()),
      unsubscribeFromResults: vi.fn(),
      isAudioBacklogSaturated: vi.fn(() => false),
      refreshAudioStreamTtl: vi.fn().mockResolvedValue(undefined),
      waitForAudioDurability: vi.fn(
        () =>
          new Promise<Outcome>((resolve, reject) => {
            waits.push({ deferred: { resolve, reject } });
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
      settingsWith(REPLICA) as never,
    );
  };

  let ticket = 0;
  const connect = async (sessionId: string): Promise<MockSocket> => {
    const socket = createMockSocket();
    await gateway.handleConnection(socket as never, { url: `/ws/stt/stream?sessionId=${sessionId}&ticket=t-${sessionId}:${++ticket}` } as never);
    await flush();
    return socket;
  };
  const sendPcm = (socket: MockSocket) => gateway.handleMessage(socket as never, Buffer.alloc(640, 1) as never, true);
  const sendJson = (socket: MockSocket, msg: Record<string, unknown>) => gateway.handleMessage(socket as never, JSON.stringify(msg));
  const written = (sid: string) => bridgeService.writeAudioFrame.mock.calls.filter((c) => c[0] === sid).map((c) => c[1] as number);
  const resolveAll = async (sid: string) => {
    for (const w of writes.filter((x) => x.sid === sid)) w.deferred.resolve();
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

  it('partition: frames resolved on the old primary, a NOREPLICAS shed, then the switch — the resumed replay is written again, never skipped', async () => {
    build();
    const a = await connect('sess-a');
    const b = await connect('sess-b');

    // Partition window: A's frames 1..3 resolve on the isolated primary, never confirmed.
    await sendPcm(a);
    await sendPcm(a);
    await sendPcm(a);
    for (const w of writes.filter((x) => x.sid === 'sess-a')) w.deferred.resolve();
    await flush();
    // min-replicas-max-lag passes: frame 4 is refused (NOREPLICAS) → A is shed and waits in grace.
    await sendPcm(a);
    writes.find((w) => w.sid === 'sess-a' && w.seq === 4)!.deferred.reject(new Error('NOREPLICAS Not enough good replicas to write.'));
    await flush();
    expect(JSON.parse(String(a.close.mock.calls[0]![1]))).toMatchObject({ code: 'AUDIO_WRITE_FAILED' });
    gateway.handleDisconnect(a as never);

    // The switch: the writer reconnects; the next wait (B is the only attached candidate) says so.
    await sendPcm(b);
    await resolveAll('sess-b');
    await tick();
    await settleWait(0, { met: false, reason: 'reconnected' });

    // A resumes after the switch and replays everything above its ack (0).
    const a2 = await connect('sess-a');
    await sendJson(a2, { type: 'resume', sessionId: 'sess-a', lastSeq: 0, audioFromSeq: 1 });
    for (let i = 0; i < 4; i++) await sendPcm(a2);

    // 1..3 lived only on the old primary: they MUST reach the new one again.
    expect(written('sess-a')).toEqual([1, 2, 3, 4, 1, 2, 3, 4]);

    // And nothing is acked until a met wait covers the REWRITTEN frames.
    await tick();
    expect(acks(a2).filter((f) => (f.seq as number) > 0)).toEqual([]);
  });

  it('VM stop: a session shed for backpressure (in its grace window) forgets writes that settle around the reconnect', async () => {
    build();
    const a = await connect('sess-a');
    const b = await connect('sess-b');
    // 1..2 resolve on the old primary; the client is then shed (backlog) and drops.
    await sendPcm(a);
    await sendPcm(a);
    await resolveAll('sess-a');
    bridgeService.isAudioBacklogSaturated.mockReturnValueOnce(true);
    await sendPcm(a);
    expect(JSON.parse(String(a.close.mock.calls[0]![1]))).toMatchObject({ code: 'AUDIO_BACKPRESSURE' });
    gateway.handleDisconnect(a as never);

    await sendPcm(b);
    await resolveAll('sess-b');
    await tick();
    await settleWait(0, { met: false, reason: 'reconnected' });

    const a2 = await connect('sess-a');
    expect(frames(a2).find((f) => f.type === 'ready')).toMatchObject({ audioAckSeq: 0 });
    await sendJson(a2, { type: 'resume', sessionId: 'sess-a', lastSeq: 0, audioFromSeq: 1 });
    await sendPcm(a2);
    await sendPcm(a2);
    expect(written('sess-a')).toEqual([1, 2, 1, 2]);
  });

  it('an attached session is shed on `reconnected` even when its only unproven writes sit above a hole', async () => {
    build();
    const a = await connect('sess-a');
    // A numbered frame 2 arrives with no frame 1 before it: it resolves ABOVE the hole (written ahead).
    await sendJson(a, { type: 'audio', seq: 2, data: Buffer.alloc(640, 1).toString('base64') });
    await resolveAll('sess-a');
    const b = await connect('sess-b');
    await sendPcm(b);
    await resolveAll('sess-b');
    await tick();
    await settleWait(0, { met: false, reason: 'reconnected' });

    expect(a.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
    gateway.handleDisconnect(a as never);
    const a2 = await connect('sess-a');
    await sendJson(a2, { type: 'resume', sessionId: 'sess-a', lastSeq: 0, audioFromSeq: 1 });
    await sendPcm(a2);
    await sendPcm(a2);
    // 2 resolved on the old connection: written again, not skipped as "written ahead".
    expect(written('sess-a')).toEqual([2, 1, 2]);
  });

  // F-E6-4 — the gateway's half: an ack that passes seqs on the client's word alone is counted.
  it('F-E6-4: a resume whose audioFromSeq skips seqs never written here counts them (the ack covers them unwritten)', async () => {
    build();
    const before = (await sttGatewayAudioResumeUnwrittenSeqsTotal.get()).values.reduce((n, v) => n + v.value, 0);
    const a = await connect('sess-a');
    await sendPcm(a);
    await resolveAll('sess-a');
    gateway.handleDisconnect(a as never);
    const a2 = await connect('sess-a');
    // The client says it holds nothing below 4: seqs 2 and 3 were never written on this pod.
    await sendJson(a2, { type: 'resume', sessionId: 'sess-a', lastSeq: 0, audioFromSeq: 4 });
    const after = (await sttGatewayAudioResumeUnwrittenSeqsTotal.get()).values.reduce((n, v) => n + v.value, 0);
    expect(after - before).toBe(2);
  });
});
