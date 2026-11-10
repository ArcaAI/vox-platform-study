/**
 * TASK-1170 AC-10..AC-16 (reader) — the STT batch worker heartbeat and the `stt_batch` queue, read
 * straight from Redis. An in-memory fake answers the five calls the reader makes (SCAN, GET, LLEN,
 * LRANGE, HMGET); both frozen contract fixtures are asserted against the reader's constants and used
 * as the written shapes.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { STT_BATCH_QUEUE_LAYOUT, STT_BATCH_WORKER_KEY_PREFIX } from '../inference-readiness.constants';
import { SttBatchReader } from '../stt-batch.reader';

const CONTRACTS = resolve(__dirname, '../../../../../../tests/contracts');
const HEARTBEAT = JSON.parse(readFileSync(resolve(CONTRACTS, 'stt-batch-worker-heartbeat.fixture.json'), 'utf8')) as {
  keyPattern: string;
  example: { key: string; value: Record<string, unknown> };
};
const LAYOUT = JSON.parse(readFileSync(resolve(CONTRACTS, 'dramatiq-stt-batch-queue.fixture.json'), 'utf8')) as {
  namespace: string;
  queue: string;
  idsKey: string;
  bodiesKey: string;
  timestampField: string;
  timestampUnit: string;
  oldestScanLimit: number;
};

const NOW = new Date('2026-11-10T09:00:30.000Z');

/** A Redis keyspace held in memory: strings, lists and hashes. */
function fakeRedis(opts: { connected?: boolean; strings?: Record<string, string>; lists?: Record<string, string[]>; hashes?: Record<string, Record<string, string>> } = {}) {
  const strings = opts.strings ?? {};
  const lists = opts.lists ?? {};
  const hashes = opts.hashes ?? {};
  const glob = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  return {
    isConnected: vi.fn(() => opts.connected ?? true),
    scan: vi.fn(async (pattern: string) => Object.keys(strings).filter((k) => glob(pattern).test(k))),
    get: vi.fn(async (key: string) => strings[key] ?? null),
    llen: vi.fn(async (key: string) => (lists[key] ?? []).length),
    lrange: vi.fn(async (key: string, start: number, stop: number) => (lists[key] ?? []).slice(start, stop + 1)),
    hmget: vi.fn(async (key: string, fields: string[]) => fields.map((f) => hashes[key]?.[f] ?? null)),
  };
}

function heartbeat(instanceId: string, over: Record<string, unknown> = {}): [string, string] {
  return [`stt:batch-worker:${instanceId}`, JSON.stringify({ ...HEARTBEAT.example.value, instanceId, ...over })];
}

/** A Dramatiq message body as `Message.asdict()` / the gateway's enqueue writes it. */
function body(id: string, ts: number, args: unknown[] = ['tenant-a', 's3://bucket/patient-recording.wav']): string {
  return JSON.stringify({
    queue_name: 'stt_batch',
    actor_name: 'transcribe_file',
    args,
    kwargs: { patientName: 'Jane Roe' },
    options: {},
    message_id: id,
    message_timestamp: ts,
  });
}

describe('contract fixtures (AC-16)', () => {
  it('the worker key prefix is the fixture key pattern without `<instanceId>`', () => {
    expect(`${STT_BATCH_WORKER_KEY_PREFIX}<instanceId>`).toBe(HEARTBEAT.keyPattern);
    expect(HEARTBEAT.example.key.startsWith(STT_BATCH_WORKER_KEY_PREFIX)).toBe(true);
  });

  it('the queue layout constants equal the Dramatiq fixture', () => {
    expect(STT_BATCH_QUEUE_LAYOUT).toEqual({
      namespace: LAYOUT.namespace,
      queue: LAYOUT.queue,
      idsKey: LAYOUT.idsKey,
      bodiesKey: LAYOUT.bodiesKey,
      timestampField: LAYOUT.timestampField,
      oldestScanLimit: LAYOUT.oldestScanLimit,
    });
    expect(LAYOUT.timestampUnit).toBe('ms');
  });

  it('reads the fixture example value as one live instance', async () => {
    const redis = fakeRedis({ strings: { [HEARTBEAT.example.key]: JSON.stringify(HEARTBEAT.example.value) } });
    const out = await new SttBatchReader(redis as never).read();
    expect(out.worker).toEqual({ healthy: true, instances: 1, lastSeenAt: HEARTBEAT.example.value.writtenAt, version: '2.3.4' });
  });
});

describe('SttBatchReader — worker (AC-10, AC-11)', () => {
  it('AC-10: several live instances → healthy, counted, newest version, latest writtenAt', async () => {
    const redis = fakeRedis({
      strings: Object.fromEntries([
        heartbeat('pod-a:1', { version: '2.3.4', writtenAt: '2026-11-10T09:00:20.000Z' }),
        heartbeat('pod-b:1', { version: '2.10.0', writtenAt: '2026-11-10T09:00:10.000Z' }),
        heartbeat('pod-c:1', { version: '2.3.5', writtenAt: '2026-11-10T09:00:25.000Z' }),
      ]),
    });
    const out = await new SttBatchReader(redis as never).read();
    expect(out.worker).toEqual({ healthy: true, instances: 3, lastSeenAt: '2026-11-10T09:00:25.000Z', version: '2.10.0' });
  });

  it('a released version outranks a pre-release of the same core; a null version never wins', async () => {
    const redis = fakeRedis({
      strings: Object.fromEntries([
        heartbeat('a:1', { version: '2.4.0-rc.1' }),
        heartbeat('b:1', { version: '2.4.0' }),
        heartbeat('c:1', { version: null }),
      ]),
    });
    expect((await new SttBatchReader(redis as never).read()).worker?.version).toBe('2.4.0');
  });

  it('every instance with a null version → version null, still healthy', async () => {
    const redis = fakeRedis({ strings: Object.fromEntries([heartbeat('a:1', { version: null })]) });
    expect((await new SttBatchReader(redis as never).read()).worker).toMatchObject({ healthy: true, instances: 1, version: null });
  });

  it('a malformed or foreign value, or a key expired between SCAN and GET, is not an instance', async () => {
    const redis = fakeRedis({
      strings: {
        'stt:batch-worker:bad:1': 'not json',
        'stt:batch-worker:other:1': JSON.stringify({ schemaVersion: 1, service: 'stt', instanceId: 'other:1', writtenAt: NOW.toISOString() }),
        'stt:batch-worker:v2:1': JSON.stringify({ ...HEARTBEAT.example.value, schemaVersion: 2 }),
      },
    });
    redis.scan.mockResolvedValueOnce(['stt:batch-worker:bad:1', 'stt:batch-worker:other:1', 'stt:batch-worker:v2:1', 'stt:batch-worker:gone:1']);
    const out = await new SttBatchReader(redis as never).read();
    expect(out.worker).toEqual({ healthy: false, instances: 0, lastSeenAt: null, version: null });
  });

  it('AC-11: Redis readable and no worker key → healthy false, 0 instances (not null)', async () => {
    const out = await new SttBatchReader(fakeRedis() as never).read();
    expect(out.worker).toEqual({ healthy: false, instances: 0, lastSeenAt: null, version: null });
  });

  it('AC-11: Redis down → worker null (NOT_CHECKED downstream), queue figures null', async () => {
    const redis = fakeRedis({ connected: false });
    const out = await new SttBatchReader(redis as never).read();
    expect(out).toEqual({ worker: null, queue: { name: 'stt_batch', depth: null, oldestEnqueuedAt: null } });
    expect(redis.scan).not.toHaveBeenCalled();
    expect(redis.llen).not.toHaveBeenCalled();
  });

  it('a reader failure is never thrown: worker null', async () => {
    const redis = fakeRedis();
    redis.scan.mockRejectedValue(new Error('boom'));
    const out = await new SttBatchReader(redis as never).read();
    expect(out.worker).toBeNull();
  });

  it('scans only the batch-worker prefix (never the streaming `stt:worker:` keys), bounded count', async () => {
    const redis = fakeRedis();
    await new SttBatchReader(redis as never).read();
    expect(redis.scan).toHaveBeenCalledWith('stt:batch-worker:*', expect.objectContaining({ count: expect.any(Number) }));
  });
});

describe('SttBatchReader — queue (AC-12..AC-15)', () => {
  it('AC-12: depth = LLEN; oldest = min message_timestamp over the first 100 ids', async () => {
    const ids = Array.from({ length: 120 }, (_, i) => `m${i}`);
    const bodies: Record<string, string> = {};
    ids.forEach((id, i) => (bodies[id] = body(id, Date.parse('2026-11-10T08:00:00.000Z') + i * 1000)));
    // A requeued message sits at position 50 (tail-pushed) but is the oldest of the first 100.
    bodies.m50 = body('m50', Date.parse('2026-11-10T07:00:00.000Z'));
    // Older still, but beyond the scan limit: not seen.
    bodies.m110 = body('m110', Date.parse('2026-11-10T06:00:00.000Z'));
    const redis = fakeRedis({ lists: { 'dramatiq:stt_batch': ids }, hashes: { 'dramatiq:stt_batch.msgs': bodies } });

    const out = await new SttBatchReader(redis as never).read();

    expect(out.queue).toEqual({ name: 'stt_batch', depth: 120, oldestEnqueuedAt: '2026-11-10T07:00:00.000Z' });
    expect(redis.lrange).toHaveBeenCalledWith('dramatiq:stt_batch', 0, 99);
    expect(redis.hmget).toHaveBeenCalledTimes(1);
    expect(redis.hmget.mock.calls[0][1]).toHaveLength(100);
  });

  it('AC-13: empty queue → depth 0, oldest null, no LRANGE/HMGET', async () => {
    const redis = fakeRedis();
    const out = await new SttBatchReader(redis as never).read();
    expect(out.queue).toEqual({ name: 'stt_batch', depth: 0, oldestEnqueuedAt: null });
    expect(redis.lrange).not.toHaveBeenCalled();
    expect(redis.hmget).not.toHaveBeenCalled();
  });

  it('AC-13: a missing or non-JSON body counts in depth and is skipped for the age', async () => {
    const redis = fakeRedis({
      lists: { 'dramatiq:stt_batch': ['a', 'b', 'c', 'd'] },
      hashes: { 'dramatiq:stt_batch.msgs': { b: '{not json', c: JSON.stringify({ message_timestamp: 'x' }), d: body('d', Date.parse('2026-11-10T08:30:00.000Z')) } },
    });
    const out = await new SttBatchReader(redis as never).read();
    expect(out.queue).toEqual({ name: 'stt_batch', depth: 4, oldestEnqueuedAt: '2026-11-10T08:30:00.000Z' });
  });

  it('AC-13: every body unreadable → depth counted, oldest null', async () => {
    const redis = fakeRedis({ lists: { 'dramatiq:stt_batch': ['a'] } });
    expect((await new SttBatchReader(redis as never).read()).queue).toEqual({ name: 'stt_batch', depth: 1, oldestEnqueuedAt: null });
  });

  it('AC-13: LLEN unknown (Redis call failed) → depth null, oldest null', async () => {
    const redis = fakeRedis();
    redis.llen.mockResolvedValue(null as never);
    expect((await new SttBatchReader(redis as never).read()).queue).toEqual({ name: 'stt_batch', depth: null, oldestEnqueuedAt: null });
  });

  it('AC-14: only the timestamp leaves the reader — no argument, kwarg or id in the result', async () => {
    const redis = fakeRedis({
      lists: { 'dramatiq:stt_batch': ['secret-id'] },
      hashes: { 'dramatiq:stt_batch.msgs': { 'secret-id': body('secret-id', Date.parse('2026-11-10T08:59:00.000Z')) } },
    });
    const serialized = JSON.stringify(await new SttBatchReader(redis as never).read());
    for (const leak of ['tenant-a', 'patient-recording', 'Jane Roe', 'secret-id', 'transcribe_file']) expect(serialized).not.toContain(leak);
  });

  it('AC-15: messages waiting and no worker alive → queue figures still reported', async () => {
    const redis = fakeRedis({
      lists: { 'dramatiq:stt_batch': ['a', 'b'] },
      hashes: { 'dramatiq:stt_batch.msgs': { a: body('a', Date.parse('2026-11-10T08:59:00.000Z')), b: body('b', Date.parse('2026-11-10T08:59:30.000Z')) } },
    });
    const out = await new SttBatchReader(redis as never).read();
    expect(out.worker).toEqual({ healthy: false, instances: 0, lastSeenAt: null, version: null });
    expect(out.queue).toEqual({ name: 'stt_batch', depth: 2, oldestEnqueuedAt: '2026-11-10T08:59:00.000Z' });
  });
});
