/**
 * TASK-1143 — the publisher's Lua against a real Redis: numbering, atomic fan-out, the throttle and
 * the replay read. A mocked `eval` proves none of that.
 *
 * Uses only keys named after a random tenant and consultation, and removes them afterwards.
 */
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CONSULTATION_LIVE_REPLAY_SIZE,
  ConsultationLifecycleEventPublisher,
  lifecycleChannel,
  LIFECYCLE_REPLAY_SIZE,
  liveChannel,
} from '../lifecycle-event.publisher';

const tenantId = `it-${randomUUID()}`;
const otherTenantId = `it-${randomUUID()}`;
const consultationId = `it-${randomUUID()}`;

let redis: Redis;
let listener: Redis;
const received: Array<{ channel: string; frame: Record<string, unknown> }> = [];

function makePublisher(): ConsultationLifecycleEventPublisher {
  const cache = {
    incr: (key: string) => redis.incr(key),
    eval: (script: string, numKeys: number, ...args: Array<string | number>) => redis.eval(script, numKeys, ...args),
  };
  return new ConsultationLifecycleEventPublisher({ emit: () => true } as never, { get: () => undefined } as never, cache as never, undefined);
}

const subject = (over: Partial<{ id: string; tenantId: string }> = {}) => ({
  id: consultationId,
  tenantId,
  status: 'RECORDING',
  processing: 'IDLE',
  currentEncounterSeq: 1,
  version: 1,
  ...over,
});

const stored = {
  consultationId,
  tenantId,
  timestamp: '2026-11-04T10:00:00.000Z',
  status: 'RECORDING',
  processing: 'IDLE',
  processingReason: null,
  closedReason: null,
  encounterSeq: 1,
  version: 1,
};

async function untilReceived(count: number): Promise<void> {
  for (let i = 0; i < 100 && received.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 10));
}

beforeAll(async () => {
  const options = { host: process.env.REDIS_HOST, port: Number(process.env.REDIS_PORT), password: process.env.REDIS_PASS };
  redis = new Redis(options);
  listener = new Redis(options);
  await listener.subscribe(lifecycleChannel(consultationId), liveChannel(tenantId), liveChannel(otherTenantId));
  listener.on('message', (channel, raw) => received.push({ channel, frame: JSON.parse(raw) }));
});

afterAll(async () => {
  const keys = await redis.keys(`consultation:*${consultationId}*`);
  const liveKeys = await redis.keys(`consultation:live:it-*`);
  const toDelete = [...keys, ...liveKeys.filter((key) => key.includes(tenantId) || key.includes(otherTenantId))];
  if (toDelete.length > 0) await redis.del(...toDelete);
  await listener.quit();
  await redis.quit();
});

describe('the tenant stream on a real Redis', () => {
  it('numbers frames 1, 2, 3 and publishes each on both channels', async () => {
    const publisher = makePublisher();
    await publisher.publish(subject(), 'started');
    await publisher.publish(subject(), 'paused');
    await publisher.publish(subject(), 'stopped');
    await untilReceived(6);

    const live = received.filter((entry) => entry.channel === liveChannel(tenantId)).map((entry) => entry.frame);
    const perConsultation = received.filter((entry) => entry.channel === lifecycleChannel(consultationId)).map((entry) => entry.frame);
    expect(live.map((frame) => [frame.type, frame.seq])).toEqual([
      ['started', 1],
      ['paused', 2],
      ['stopped', 3],
    ]);
    expect(perConsultation.map((frame) => [frame.type, frame.seq])).toEqual([
      ['started', 1],
      ['paused', 2],
      ['stopped', 3],
    ]);
    expect(await publisher.currentLiveSeq(tenantId)).toBe(3);
  });

  it('numbers concurrent publishers without a gap or a repeat', async () => {
    const publisher = makePublisher();
    const before = await publisher.currentLiveSeq(tenantId);
    await Promise.all(Array.from({ length: 20 }, () => publisher.publish(subject(), 'processing_changed')));
    const buffered = await redis.lrange(`${liveChannel(tenantId)}:replay`, -20, -1);
    expect(buffered.map((raw) => JSON.parse(raw).seq)).toEqual(Array.from({ length: 20 }, (_, i) => before + i + 1));
  });

  it('keeps tenants apart: the other tenant has its own counter and channel', async () => {
    const publisher = makePublisher();
    const consultation = `${consultationId}-other`;
    await publisher.publish(subject({ id: consultation, tenantId: otherTenantId }), 'started');
    expect(await publisher.currentLiveSeq(otherTenantId)).toBe(1);
    await untilReceived(1);
    const frames = received.filter((entry) => entry.channel === liveChannel(otherTenantId)).map((entry) => entry.frame);
    expect(frames.map((frame) => frame.consultationId)).toEqual([consultation]);
    expect(received.filter((entry) => entry.channel === liveChannel(tenantId)).map((entry) => entry.frame.consultationId)).not.toContain(consultation);
  });

  it('trims each buffer to its own size and sets a TTL on every key', async () => {
    expect(await redis.llen(`${lifecycleChannel(consultationId)}:replay`)).toBeLessThanOrEqual(LIFECYCLE_REPLAY_SIZE);
    expect(await redis.llen(`${liveChannel(tenantId)}:replay`)).toBeLessThanOrEqual(CONSULTATION_LIVE_REPLAY_SIZE);
    expect(await redis.ttl(`${liveChannel(tenantId)}:replay`)).toBeGreaterThan(0);
    expect(await redis.ttl(`${liveChannel(tenantId)}:seq`)).toBeGreaterThan(0);
  });

  it('lets one activity frame through per consultation in the throttle window', async () => {
    const publisher = makePublisher();
    const before = await publisher.currentLiveSeq(tenantId);
    await publisher.onSegmentsStored(stored as never);
    await publisher.onSegmentsStored(stored as never);
    await publisher.onSegmentsStored(stored as never);
    expect(await publisher.currentLiveSeq(tenantId)).toBe(before + 1);
    const [last] = await redis.lrange(`${liveChannel(tenantId)}:replay`, -1, -1);
    expect(JSON.parse(last)).toMatchObject({ type: 'activity', consultationId, seq: before + 1 });
    expect(await redis.pttl(`consultation:live:activity:${consultationId}`)).toBeGreaterThan(0);
    // The per-consultation stream saw none of them.
    expect(received.filter((entry) => entry.channel === lifecycleChannel(consultationId)).map((entry) => entry.frame.type)).not.toContain('activity');
  });

  it('numbers a governing run frame on the tenant stream alone, and buffers it for replay', async () => {
    const publisher = makePublisher();
    const before = await publisher.currentLiveSeq(tenantId);
    const perConsultation = await redis.llen(`${lifecycleChannel(consultationId)}:replay`);
    const at = new Date().toISOString();

    await publisher.publishGoverningRun({ tenantId, consultationId, governingRunStatus: 'FAILED', at });

    expect(await publisher.currentLiveSeq(tenantId)).toBe(before + 1);
    const [last] = await redis.lrange(`${liveChannel(tenantId)}:replay`, -1, -1);
    expect(JSON.parse(last)).toEqual({ type: 'governing_run', consultationId, governingRunStatus: 'FAILED', at, seq: before + 1 });
    expect(await redis.llen(`${lifecycleChannel(consultationId)}:replay`)).toBe(perConsultation);
    await vi.waitFor(() =>
      expect(received.filter((entry) => entry.channel === liveChannel(tenantId)).map((entry) => entry.frame.type)).toContain('governing_run'),
    );
  });

  it('reads a head with no counter behind it as 0, the value that tells a heartbeat Redis restarted', async () => {
    const publisher = makePublisher();
    const read = vi.spyOn(redis, 'eval');
    await expect(publisher.currentLiveSeq(`${tenantId}-never-published`)).resolves.toBe(0);
    // Not null: the cache answers null only when it could not read, and that must not look like a restart.
    await expect(read.mock.results[0].value).resolves.toBe('0');
    read.mockRestore();
  });

  it('replays from `since`, then asks for a re-read once the gap is out of reach', async () => {
    const publisher = makePublisher();
    const head = await publisher.currentLiveSeq(tenantId);
    const read = (since: number) =>
      new Promise<Record<string, unknown>[]>((resolve) => {
        const channelClient = { subscribeToChannel: async () => ({ subscribe: () => ({ unsubscribe: () => undefined }) }) };
        const reader = new ConsultationLifecycleEventPublisher(
          { emit: () => true } as never,
          { get: () => undefined } as never,
          { incr: (key: string) => redis.incr(key), eval: (script: string, n: number, ...args: Array<string | number>) => redis.eval(script, n, ...args) } as never,
          channelClient as never,
        );
        const frames: Record<string, unknown>[] = [];
        const subscription = reader.subscribeTenant(tenantId, since).subscribe((event) => frames.push(JSON.parse(event.data as string)));
        setTimeout(() => {
          subscription.unsubscribe();
          resolve(frames);
        }, 100);
      });

    expect((await read(head - 2)).map((frame) => frame.seq)).toEqual([head - 1, head]);
    expect(await read(head)).toEqual([]);

    await redis.ltrim(`${liveChannel(tenantId)}:replay`, -1, -1);
    expect(await read(head - 5)).toEqual([expect.objectContaining({ type: 'resync', seq: head })]);
    expect(await read(head + 100)).toEqual([expect.objectContaining({ type: 'resync', seq: head })]);
  });
});
