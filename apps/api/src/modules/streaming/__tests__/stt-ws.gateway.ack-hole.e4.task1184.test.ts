/**
 * TASK-1184 W2d (E-4 §6.1 part 2) — the gateway never acks past a hole, whatever the client does.
 *
 * E-4 (Redis `kill -9`, 50 sessions, durability `local`) lost ~100 ACKED frames per session:
 *   1. shed during the outage, then the writer reconnected with unconfirmed audio
 *      (`forgetUnconfirmed`) and shed again;
 *   2. resume 1 replayed from the ack, and was shed again part-way through;
 *   3. on resume 2 the SDK sent a few frames BEFORE `{type:'resume', audioFromSeq}`. Binary frames
 *      carry no seq, so the gateway numbered them from its own counter (ahead of the hole), the ack
 *      tracker jumped `writtenSeq` over the hole, `WAITAOF` acked it, and the replay of the hole was
 *      skipped as "already written".
 *
 * Every frame's payload here carries the CLIENT's seq, so a frame written under the wrong number is
 * caught as surely as one never written. The invariant asserted: every seq at or below the highest
 * ack has a resolved write whose payload is that seq.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_AUDIO_ACK_INTERVAL_MS_KEY, STT_AUDIO_DURABILITY_LEVEL_KEY, STT_GATEWAY_DEFAULTS } from '@arcaai/applications';
import { SttWsGateway } from '../stt-ws.gateway';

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

type Outcome = { met: true } | { met: false; reason: string };
interface Write {
  seq: number;
  payloadSeq: number;
  state: 'pending' | 'ok' | 'failed';
  resolve: () => void;
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const pcm = (clientSeq: number) => {
  const buf = Buffer.alloc(640);
  buf.writeUInt32LE(clientSeq, 0);
  return buf;
};
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('SttWsGateway — TASK-1184 W2d: no ack past a hole (E-4)', () => {
  let gateway: SttWsGateway;
  let writes: Write[];
  let waits: Array<(o: Outcome) => void>;
  let saturated: boolean;
  const sockets: MockSocket[] = [];
  const ACK_MS = STT_GATEWAY_DEFAULTS[STT_AUDIO_ACK_INTERVAL_MS_KEY];
  const SID = 'sess-e4';

  const build = () => {
    writes = [];
    waits = [];
    saturated = false;
    const results = new Subject<Record<string, unknown>>();
    const resolved: Record<string, unknown> = { ...STT_GATEWAY_DEFAULTS, [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'local' };
    gateway = new SttWsGateway(
      { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as never,
      {
        writeAudioFrame: vi.fn((_sid: string, seq: number, data: Buffer) => {
          return new Promise<void>((resolve) => {
            const w: Write = {
              seq,
              payloadSeq: data.length >= 4 ? data.readUInt32LE(0) : -1,
              state: 'pending',
              resolve: () => {
                w.state = 'ok';
                resolve();
              },
            };
            writes.push(w);
          });
        }),
        writeControlCommand: vi.fn().mockResolvedValue(undefined),
        subscribeToResults: vi.fn(() => results.asObservable()),
        unsubscribeFromResults: vi.fn(),
        isAudioBacklogSaturated: vi.fn(() => saturated),
        waitForAudioDurability: vi.fn(() => new Promise<Outcome>((resolve) => waits.push(resolve))),
      } as never,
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
      {
        hasSetting: vi.fn((key: string) => key in resolved),
        getValueWithDefault: vi.fn(<T>(key: string, fallback: T) => (key in resolved ? (resolved[key] as T) : fallback)),
      } as never,
    );
  };

  let ticket = 0;
  const connect = async (): Promise<MockSocket> => {
    const socket = createMockSocket();
    sockets.push(socket);
    await gateway.handleConnection(socket as never, { url: `/ws/stt/stream?sessionId=${SID}&ticket=t-${SID}:${++ticket}` } as never);
    await flush();
    return socket;
  };
  const send = async (socket: MockSocket, ...clientSeqs: number[]) => {
    for (const seq of clientSeqs) await gateway.handleMessage(socket as never, pcm(seq) as never, true);
  };
  const resume = (socket: MockSocket, audioFromSeq: number) =>
    gateway.handleMessage(socket as never, JSON.stringify({ type: 'resume', sessionId: SID, lastSeq: 0, audioFromSeq }));
  const resolveAll = async () => {
    for (const w of writes.filter((x) => x.state === 'pending')) w.resolve();
    await flush();
  };
  /** One ack interval with the pod's durability wait answered `outcome`. */
  const tick = async (outcome: Outcome = { met: true }) => {
    await vi.advanceTimersByTimeAsync(ACK_MS);
    const pending = waits.splice(0);
    for (const answer of pending) answer(outcome);
    await flush();
  };
  const maxAck = () =>
    Math.max(
      0,
      ...sockets.flatMap((s) =>
        s.send.mock.calls
          .map((c: unknown[]) => JSON.parse(String(c[0])) as { type: string; seq?: number })
          .filter((f) => f.type === 'audio_ack')
          .map((f) => f.seq!),
      ),
    );
  /** Acked seqs with no resolved write carrying that seq's own audio. */
  const ackedMissing = () => {
    const good = new Set(writes.filter((w) => w.state === 'ok' && w.payloadSeq === w.seq).map((w) => w.seq));
    return range(1, maxAck()).filter((seq) => !good.has(seq));
  };
  const drop = (socket: MockSocket) => gateway.handleDisconnect(socket as never);

  beforeEach(() => {
    vi.useFakeTimers();
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
    sockets.length = 0;
    build();
  });

  afterEach(async () => {
    for (const answer of waits) answer({ met: false, reason: 'short' });
    await gateway.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Steps 1–2 of E-4: acked 10, writer reconnect forgets 11..15, resume 1 replays and is shed at 16. */
  const throughResumeOne = async () => {
    const s1 = await connect();
    await send(s1, ...range(1, 10));
    await resolveAll();
    await tick(); // WAITAOF met: ack 10
    expect(maxAck()).toBe(10);
    await send(s1, ...range(11, 15));
    await resolveAll();
    await tick({ met: false, reason: 'reconnected' }); // forgetUnconfirmed + shed 1013
    await send(s1, 16, 17); // still in the shed socket's buffer: discarded
    drop(s1);

    const s2 = await connect();
    await resume(s2, 11);
    await send(s2, ...range(11, 15));
    await resolveAll();
    saturated = true; // shed again part-way through the replay (AUDIO_BACKPRESSURE)
    await send(s2, ...range(16, 25)); // the client keeps capturing; the shed socket discards them
    saturated = false;
    drop(s2);
  };

  it('E-4: frames sent before the resume handshake, numbered ahead of the hole, never let the ack skip the replay', async () => {
    await throughResumeOne();

    const s3 = await connect();
    await send(s3, 26, 27); // the race: sent between socket open and the handshake
    await resolveAll(); // E-4: their XADDs resolved (2 ms) before the replay arrived
    await resume(s3, 16);
    await send(s3, ...range(16, 30)); // the ring from the oldest unacked, then new audio
    await resolveAll();
    await tick();
    await tick();

    expect(maxAck()).toBe(30);
    expect(ackedMissing()).toEqual([]);
    // The replay of the gap reached Redis.
    const gapWritten = range(16, 25).filter((seq) => writes.some((w) => w.state === 'ok' && w.seq === seq && w.payloadSeq === seq));
    expect(gapWritten).toEqual(range(16, 25));
  });

  it('frames captured while the socket was down put the client ahead of the gateway count: early frames are never written under the wrong seq', async () => {
    const s1 = await connect();
    await send(s1, ...range(1, 10));
    await resolveAll();
    await tick();
    drop(s1);
    // 11..14 captured offline: the gateway never saw them, its counter is still at 10.

    const s2 = await connect();
    await send(s2, 15, 16); // early frames, before the handshake
    await resolveAll();
    await resume(s2, 11);
    await send(s2, ...range(11, 18));
    await resolveAll();
    await tick();
    await tick();

    expect(maxAck()).toBe(18);
    expect(ackedMissing()).toEqual([]);
  });

  it('a reconnect that streams past the in-flight cap without ever resuming is shed (1013), nothing numbered blind', async () => {
    const s1 = await connect();
    await send(s1, 1, 2);
    await resolveAll();
    drop(s1);

    const s2 = await connect();
    const cap = STT_GATEWAY_DEFAULTS['sttStreaming.audioInFlightMaxBytes'];
    const frames = Math.ceil(cap / 640) + 1;
    await send(s2, ...range(3, 2 + frames));
    expect(writes.map((w) => w.seq)).toEqual([1, 2]);
    expect(s2.close).toHaveBeenCalledWith(1013, expect.stringContaining('AUDIO_BACKPRESSURE'));
  });

  it('a legacy resume without audioFromSeq still gets the frames it sent first, numbered on as before', async () => {
    const s1 = await connect();
    await send(s1, ...range(1, 3));
    await resolveAll();
    await tick();
    drop(s1);

    const s2 = await connect();
    await send(s2, 4);
    await gateway.handleMessage(s2 as never, JSON.stringify({ type: 'resume', sessionId: SID, lastSeq: 0 }));
    await send(s2, 5);
    await resolveAll();
    await tick();
    expect(writes.map((w) => w.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(ackedMissing()).toEqual([]);
  });
});
