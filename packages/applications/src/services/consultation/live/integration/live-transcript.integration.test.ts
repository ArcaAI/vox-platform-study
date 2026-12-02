/**
 * TASK-1143 AC-15, OD-7 — the live transcript over a real Redis: a stored segment reaches a connected
 * reader, nothing on the wire carries its text, a partial reaches nobody, and a stop ends the stream.
 * The database side is a stand-in: Redis pub/sub is what a mock cannot prove.
 *
 * Uses only channels and keys named after a random consultation, and removes them afterwards.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { ClsService } from 'nestjs-cls';
import type { Subscription } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConsultationLiveTranscriptFrame, ConsultationTranscriptSegment } from '@arcaai/types';
import { RedisSubscriberService } from '../../../stt/realtime/redisSubscriber.service';
import { ConsultationLifecycleEventPublisher } from '../../lifecycle/lifecycle-event.publisher';
import { ConsultationLiveTranscriptService } from '../consultation-live-transcript.service';
import { standaloneRedisSpec } from '../../../baseServices/redis/connection/redis-connection-spec';

const tenantId = `it-${randomUUID()}`;
const consultationId = `it-${randomUUID()}`;
const sttSessionId = `it-${randomUUID()}`;
const SECRET = 'patient has crushing chest pain';

const state = { status: 'RECORDING', processing: 'IDLE', head: 0, stored: [] as ConsultationTranscriptSegment[] };
const store = (idx: number, text: string) => {
  state.stored.push({ id: `seg-${idx}`, idx, encounterSeq: 1, offsetMs: idx * 1000, durationMs: 900, speaker: 'doctor', text });
  state.head = idx;
};

let redis: Redis;
let wire: Redis;
let subscriber: RedisSubscriberService;
let service: ConsultationLiveTranscriptService;
let subscription: Subscription | undefined;
const onTheWire: string[] = [];
const frames: ConsultationLiveTranscriptFrame[] = [];
let completed = false;

const segments = () => frames.flatMap((frame) => (frame.type === 'segment' ? [frame] : []));

async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
}

const stored = () =>
  service.onSegmentsStored({
    consultationId,
    tenantId,
    timestamp: new Date().toISOString(),
    status: 'RECORDING',
    processing: 'IDLE',
    processingReason: null,
    closedReason: null,
    encounterSeq: 1,
    version: 1,
  });

beforeAll(async () => {
  const options = { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT), password: process.env.REDIS_PASS };
  redis = new Redis(options);
  wire = new Redis(options);
  await wire.psubscribe(`*${consultationId}*`, `*${sttSessionId}*`);
  wire.on('pmessage', (_pattern, _channel, raw) => onTheWire.push(raw));

  subscriber = new RedisSubscriberService({ isRedisConfigured: () => true, getRedisConnectionSpec: () => standaloneRedisSpec(options) } as never);
  await subscriber.onModuleInit();

  const cls = new ClsService(new AsyncLocalStorage() as never);
  const consultations = {
    findByIdOrNull: async (id: string) => ({ id, tenantId, status: state.status, processing: state.processing, segmentSeqHead: state.head }),
  };
  const history = {
    readSegmentRange: async (_tenant: string, _id: string, from: number, to: number) =>
      state.stored.filter((item) => item.idx >= from && item.idx <= to),
  };
  const cache = { publish: async (channel: string, message: string) => void (await redis.publish(channel, message)) };
  service = new ConsultationLiveTranscriptService(
    consultations as never,
    history as never,
    { emit: () => true } as never,
    cls as never,
    cache as never,
    subscriber,
  );

  store(1, 'already stored before the reader came');
  cls.runWith({ tenantId, user: { id: 'admin-1' } } as never, () => {
    subscription = service.openStream(consultationId).subscribe({
      next: (event) => frames.push(JSON.parse(event.data as string) as ConsultationLiveTranscriptFrame),
      complete: () => {
        completed = true;
      },
    });
  });
  await until(() => segments().length === 1);
  // Both relays are subscribed once the start markers are through.
  await new Promise((resolve) => setTimeout(resolve, 100));
});

afterAll(async () => {
  subscription?.unsubscribe();
  const keys = await redis.keys(`consultation:*${consultationId}*`);
  const liveKeys = await redis.keys(`consultation:live:*${tenantId}*`); // W5b: `consultation:live:{<tenant>}:…`
  for (const key of [...keys, ...liveKeys]) await redis.del(key);
  await subscriber.onModuleDestroy();
  await wire.quit();
  await redis.quit();
});

describe('over a real Redis', () => {
  it('replays what was stored before the reader came', () => {
    expect(segments().map((frame) => frame.idx)).toEqual([1]);
  });

  it('a stored segment reaches the reader, and the wire carries only its consultation id', async () => {
    store(2, SECRET);
    await stored();
    await until(() => segments().length === 2 && onTheWire.length > 0);

    expect(segments().map((frame) => frame.idx)).toEqual([1, 2]);
    expect(segments()[1].text).toBe(SECRET);
    expect(onTheWire).toContainEqual(JSON.stringify({ type: 'segments_stored', consultationId }));
    expect(onTheWire.join('\n')).not.toContain(SECRET);
  });

  it('a partial on the raw STT channel reaches nobody', async () => {
    await redis.publish(`stt:result:${sttSessionId}`, JSON.stringify({ type: 'partial', text: 'a word still forming', isFinal: false }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(JSON.stringify(frames)).not.toContain('a word still forming');
  });

  it('a stop stays for its last utterance, then ends the stream with a frame saying so', async () => {
    const publisher = new ConsultationLifecycleEventPublisher(
      { emit: () => true } as never,
      { get: () => undefined } as never,
      {
        incr: (key: string) => redis.incr(key),
        eval: (script: string, numKeys: number, ...args: Array<string | number>) => redis.eval(script, numKeys, ...args),
      } as never,
      undefined,
    );
    const subject = { id: consultationId, tenantId, status: 'STOPPED', currentEncounterSeq: 1, version: 2 };

    state.status = 'STOPPED';
    state.processing = 'FINALIZING_TRANSCRIPT';
    await publisher.publish({ ...subject, processing: 'FINALIZING_TRANSCRIPT' }, 'stopped');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(completed).toBe(false);

    store(3, 'the last utterance');
    await stored();
    await until(() => segments().length === 3);

    state.processing = 'IDLE';
    await publisher.publish({ ...subject, processing: 'IDLE' }, 'transcript_final');
    await until(() => completed);

    expect(completed).toBe(true);
    expect(frames[frames.length - 1]).toMatchObject({ type: 'closed', reason: 'stopped', status: 'STOPPED', lastSeq: 3 });
    expect(onTheWire.join('\n')).not.toContain('the last utterance');
  });
});
