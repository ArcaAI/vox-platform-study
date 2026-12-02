/**
 * TASK-1184 W3 — AC-1 against a REAL Redis: a session opened on gateway A resumes on gateway B.
 *
 * Two `SttWsGateway` instances, each with its OWN `StreamingAudioBridgeService` and its own
 * connections, share one Redis through the real `SttSessionStateStore` — the two-pod topology,
 * minus Kubernetes. STT is played by the test: it XADDs results to `stt:{<sid>}:result` and reads
 * what the gateways wrote to `stt:{<sid>}:audio` (the W5b tagged layout, pinned by
 * `tests/contracts/redis-wire-keys.fixture.json`; no legacy `stt:session:<sid>` hash exists, so the
 * gateway resolves the tagged layout).
 *
 * Then: seq-continuous results (no duplicate, no missing final), the audio seq carried across pods
 * (B numbers new frames above A's), and A — whose grace window expires after B took over — never
 * finalizes the session (fencing).
 *
 * INTEGRATION: excluded from the unit run. Needs the test Redis (port 6380, `.env.test`). Touches
 * only its own random session id's keys and deletes them afterwards; needs no database.
 */
import { Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  STT_AUDIO_DURABILITY_LEVEL_KEY,
  STT_GATEWAY_DEFAULTS,
  StreamingAudioBridgeService,
  SttSessionStateStore,
  standaloneRedisSpec,
  sttSessionRingKey,
  sttSessionStateKey,
} from '@arcaai/applications';

/**
 * A short, test-owned resume grace (the platform default is 60 s since TASK-1184 W2e): the last step
 * waits it out in real time to prove gateway A never finalizes a session gateway B now owns.
 */
const TEST_RESUME_GRACE_MS = 3_000;
import { SttWsGateway } from '../../stt-ws.gateway';

const SID = `w23-test-${randomUUID()}`;
/** TASK-1184 W5b wire keys (`sttStreamKeys(SID)`, tagged layout). */
const RESULT_KEY = `stt:{${SID}}:result`;
const AUDIO_KEY = `stt:{${SID}}:audio`;
const spec = () =>
  standaloneRedisSpec({
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number(process.env.REDIS_PORT ?? 6380),
    password: process.env.REDIS_PASS || undefined,
  });
const configService = { isRedisConfigured: () => true, getRedisConnectionSpec: spec } as never;

interface Sock {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  ping: ReturnType<typeof vi.fn>;
  readyState: number;
  OPEN: number;
  bufferedAmount: number;
}
const socket = (): Sock => ({ send: vi.fn(), close: vi.fn(), on: vi.fn(), ping: vi.fn(), readyState: 1, OPEN: 1, bufferedAmount: 0 });
const frames = (s: Sock) => s.send.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>);
const transcripts = (s: Sock) => frames(s).filter((f) => f.type === 'transcript');
const until = async (cond: () => boolean, ms = 8_000) => {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
};

let redis: Redis;
let removeSession: ReturnType<typeof vi.fn>;
const bridges: StreamingAudioBridgeService[] = [];
const stores: SttSessionStateStore[] = [];

const pod = async (): Promise<SttWsGateway> => {
  const bridge = new StreamingAudioBridgeService(configService);
  await bridge.connect();
  bridges.push(bridge);
  const storeClient = new Redis({
    ...{ host: process.env.REDIS_HOST ?? 'localhost', port: Number(process.env.REDIS_PORT ?? 6380), password: process.env.REDIS_PASS || undefined },
  });
  const store = SttSessionStateStore.withClient(storeClient);
  stores.push(store);
  return new SttWsGateway(
    { getSessionStatus: vi.fn(), removeSession } as never,
    bridge,
    {
      consumeTicket: vi.fn(async () => ({
        userId: 'u-1',
        tenantId: 't-1',
        scope: `stt_session:${SID}`,
        exp: Date.now() + 30_000,
        impersonatedBy: null,
      })),
    } as never,
    {
      lookupBinding: vi.fn(async () => ({ tenantId: 't-1', userId: 'u-1' })),
      lookupSessionMeta: vi.fn().mockResolvedValue(null),
      lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
      bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
      markAudioForwarded: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
    } as never,
    { enqueue: vi.fn() } as never,
    undefined,
    undefined,
    // Level `none`: this test is about resume and fencing, not durability; `none` keeps the ack off the WAITAOF path (the code default is `local`).
    {
      hasSetting: (k: string) => k in STT_GATEWAY_DEFAULTS || k === STT_AUDIO_DURABILITY_LEVEL_KEY,
      getValueWithDefault: (k: string, f: unknown) =>
        k === STT_AUDIO_DURABILITY_LEVEL_KEY
          ? 'none'
          : k === 'sttStreaming.resumeGraceMs'
            ? TEST_RESUME_GRACE_MS
            : ((STT_GATEWAY_DEFAULTS as Record<string, unknown>)[k] ?? f),
    } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    store,
  );
};

/** STT publishes one final, in the wire shape `redis_streams.py` writes. */
const sttFinal = (utterance: number, text: string) =>
  redis.xadd(
    RESULT_KEY,
    '*',
    'type',
    'transcript',
    'text',
    text,
    'is_final',
    '1',
    'start_time',
    String(utterance),
    'end_time',
    String(utterance + 1),
    'utterance_index',
    String(utterance),
  );

beforeAll(async () => {
  for (const level of ['log', 'warn', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
  redis = new Redis({
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number(process.env.REDIS_PORT ?? 6380),
    password: process.env.REDIS_PASS || undefined,
  });
  removeSession = vi.fn().mockResolvedValue(undefined);
});

afterAll(async () => {
  for (const b of bridges) await b.disconnect();
  for (const s of stores) await s.onModuleDestroy().catch(() => {});
  await redis.del(RESULT_KEY, AUDIO_KEY, sttSessionStateKey(SID), sttSessionRingKey(SID));
  await redis.quit();
});

describe('AC-1 — open on gateway A, resume on gateway B (real Redis)', () => {
  it('results stay seq-continuous, audio numbering carries over, and A never finalizes', async () => {
    const a = await pod();
    const b = await pod();
    const url = { url: `/ws/stt/stream?sessionId=${SID}&ticket=t` } as never;

    // --- pod A: three finals, three audio frames ---------------------------------------------
    const onA = socket();
    await a.handleConnection(onA as never, url);
    await sttFinal(0, 'one');
    await sttFinal(1, 'two');
    await sttFinal(2, 'three');
    await until(() => transcripts(onA).length === 3);
    for (let i = 0; i < 3; i++) await a.handleMessage(onA as never, Buffer.alloc(640, i + 1) as never, true);
    await until(() => frames(onA).some((f) => f.type === 'audio_ack' && f.seq === 3));
    // Let the ring writes land and the reader XACK (it waits on them).
    await new Promise((r) => setTimeout(r, 300));

    // The client saw seq 1 and 2; the socket dies with 3 in flight.
    a.handleDisconnect(onA as never);

    // --- pod B -------------------------------------------------------------------------------
    const onB = socket();
    await b.handleConnection(onB as never, url);
    expect(frames(onB).find((f) => f.type === 'ready')).toMatchObject({ fromSeq: 4, audioAckSeq: 3 });
    await b.handleMessage(onB as never, JSON.stringify({ type: 'resume', sessionId: SID, lastSeq: 2, audioFromSeq: 4 }));
    await sttFinal(3, 'four');
    await until(() => transcripts(onB).length === 2);
    await b.handleMessage(onB as never, Buffer.alloc(640, 9) as never, true);
    await until(() => frames(onB).some((f) => f.type === 'audio_ack' && f.seq === 4));

    const seenByClient = [...transcripts(onA).slice(0, 2), ...transcripts(onB)].map((t) => [t.seq, t.text]);
    expect(seenByClient).toEqual([
      [1, 'one'],
      [2, 'two'],
      [3, 'three'],
      [4, 'four'],
    ]);

    const audio = (await redis.xrange(AUDIO_KEY, '-', '+')) as Array<[string, string[]]>;
    const seqs = audio.map(([, fields]) => Number(fields[fields.indexOf('seq') + 1]));
    expect(seqs).toEqual([1, 2, 3, 4]);

    // --- A's grace window expires: B owns the session, so A must not finalize it -------------
    await new Promise((r) => setTimeout(r, TEST_RESUME_GRACE_MS + 500));
    expect(removeSession).not.toHaveBeenCalled();
    expect(await redis.hget(sttSessionStateKey(SID), 'epoch')).toBe('2');

    await b.onModuleDestroy();
    await a.onModuleDestroy();
  }, 40_000);
});
