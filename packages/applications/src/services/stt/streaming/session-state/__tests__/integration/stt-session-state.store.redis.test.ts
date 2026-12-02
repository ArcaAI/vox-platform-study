/**
 * TASK-1184 W3 (OD-12) — the gateway session store's Lua against a REAL Redis (the isolated test
 * Redis, port 6380 from `.env.test`). A mocked script cannot prove the epoch compare-and-set, the
 * ring trim, the TTLs or that both keys hash to one slot; this suite does.
 *
 * INTEGRATION: excluded from the unit run (`**\/integration/**`). Needs the test Redis. It touches
 * only keys under its own random session ids and deletes them afterwards.
 *
 *   pnpm test:integration -- stt-session-state
 */
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SttSessionStateStore, sttSessionRingKey, sttSessionStateKey, type StoredResultEntry } from '../../stt-session-state.store';

let client: Redis;
let store: SttSessionStateStore;
const touched = new Set<string>();
const TTL = 60_000;

const sid = () => {
  const id = `w23-test-${randomUUID()}`;
  touched.add(sttSessionStateKey(id));
  touched.add(sttSessionRingKey(id));
  return id;
};
const entry = (seq: number, isFinal = true): StoredResultEntry => ({
  seq,
  msg: { type: 'transcript', seq, text: `t${seq}`, isFinal },
  isFinal,
  atMs: 1_000 + seq,
});
const claim = (sessionId: string, owner: string, userId = 'u-1') => store.claim({ sessionId, owner, userId, tenantId: 't-1', ttlMs: TTL });

beforeAll(async () => {
  client = new Redis({
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number(process.env.REDIS_PORT ?? 6380),
    password: process.env.REDIS_PASS || undefined,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  await client.connect();
  store = SttSessionStateStore.withClient(client);
});

afterEach(async () => {
  if (touched.size > 0) await client.del(...touched);
  touched.clear();
});

afterAll(async () => {
  await client.quit();
});

describe('SttSessionStateStore — claim, fencing, resume state', () => {
  it('a first claim starts epoch 1 with no snapshot', async () => {
    const id = sid();
    expect(await claim(id, 'pod-a')).toEqual({ outcome: 'claimed', epoch: 1, snapshot: null });
  });

  it('a takeover bumps the epoch and hands the new owner everything it needs to continue', async () => {
    const id = sid();
    const a = await claim(id, 'pod-a');
    if (a.outcome !== 'claimed') throw new Error('claim');
    expect(await store.appendResult(id, a.epoch, entry(1), 200, TTL)).toBe(true);
    expect(await store.appendResult(id, a.epoch, entry(2, false), 200, TTL)).toBe(true);
    expect(await store.setAudioProgress(id, a.epoch, 40, 42, TTL)).toBe(true);

    const b = await claim(id, 'pod-b');
    expect(b).toMatchObject({
      outcome: 'claimed',
      epoch: 2,
      snapshot: { priorEpoch: 1, priorOwner: 'pod-a', resultSeq: 2, audioAckSeq: 40, highestForwardedSeq: 42 },
    });
    if (b.outcome !== 'claimed') throw new Error('claim');
    expect(b.snapshot!.ring.map((e) => e.seq)).toEqual([1, 2]);
  });

  it('FENCING: after a takeover every write of the old owner is refused and changes nothing', async () => {
    const id = sid();
    const a = await claim(id, 'pod-a');
    if (a.outcome !== 'claimed') throw new Error('claim');
    await store.appendResult(id, a.epoch, entry(1), 200, TTL);
    await claim(id, 'pod-b');

    expect(await store.appendResult(id, a.epoch, entry(2), 200, TTL)).toBe(false);
    expect(await store.setAudioProgress(id, a.epoch, 99, 99, TTL)).toBe(false);
    expect(await store.renew(id, a.epoch, TTL)).toBe(false);
    expect(await store.markGrace(id, a.epoch, Date.now() + 15_000, TTL)).toBe(false);
    expect(await store.release(id, a.epoch, TTL)).toBe(false);
    expect(await store.remove(id, a.epoch)).toBe(false);

    expect(await client.llen(sttSessionRingKey(id))).toBe(1);
    expect(await client.hget(sttSessionStateKey(id), 'owner')).toBe('pod-b');
    expect(await client.hget(sttSessionStateKey(id), 'audioAckSeq')).toBeNull();
  });

  it('refuses a claim by a different user, without touching the state (404-over-403 at the gateway)', async () => {
    const id = sid();
    await claim(id, 'pod-a', 'u-owner');
    expect(await claim(id, 'pod-b', 'u-intruder')).toEqual({ outcome: 'not-owner' });
    expect(await client.hget(sttSessionStateKey(id), 'epoch')).toBe('1');
    expect(await client.hget(sttSessionStateKey(id), 'owner')).toBe('pod-a');
  });

  it('bounds the ring to the newest N entries', async () => {
    const id = sid();
    const a = await claim(id, 'pod-a');
    if (a.outcome !== 'claimed') throw new Error('claim');
    for (let seq = 1; seq <= 7; seq++) await store.appendResult(id, a.epoch, entry(seq), 5, TTL);
    const b = await claim(id, 'pod-b');
    if (b.outcome !== 'claimed') throw new Error('claim');
    expect(b.snapshot!.ring.map((e) => e.seq)).toEqual([3, 4, 5, 6, 7]);
  });

  it('a release (drain) keeps the state for the next pod; a remove (finalize) deletes it', async () => {
    const id = sid();
    const a = await claim(id, 'pod-a');
    if (a.outcome !== 'claimed') throw new Error('claim');
    await store.appendResult(id, a.epoch, entry(1), 200, TTL);
    expect(await store.release(id, a.epoch, TTL)).toBe(true);
    const b = await claim(id, 'pod-b');
    if (b.outcome !== 'claimed') throw new Error('claim');
    expect(b.snapshot).toMatchObject({ priorOwner: '', resultSeq: 1 });

    expect(await store.remove(id, b.epoch)).toBe(true);
    expect(await client.exists(sttSessionStateKey(id), sttSessionRingKey(id))).toBe(0);
  });

  it('records the grace deadline and clears it on the next claim', async () => {
    const id = sid();
    const a = await claim(id, 'pod-a');
    if (a.outcome !== 'claimed') throw new Error('claim');
    await store.appendResult(id, a.epoch, entry(1), 200, TTL);
    expect(await store.markGrace(id, a.epoch, 123_456, TTL)).toBe(true);
    const b = await claim(id, 'pod-b');
    expect(b).toMatchObject({ snapshot: { graceDeadlineMs: 123_456 } });
    expect(await client.hget(sttSessionStateKey(id), 'graceDeadlineMs')).toBeNull();
  });

  it('every write sets the same TTL on both keys, so the state never outlives the resume window', async () => {
    const id = sid();
    const a = await claim(id, 'pod-a');
    if (a.outcome !== 'claimed') throw new Error('claim');
    await store.appendResult(id, a.epoch, entry(1), 200, 30_000);
    const [stateTtl, ringTtl] = await Promise.all([client.pttl(sttSessionStateKey(id)), client.pttl(sttSessionRingKey(id))]);
    expect(stateTtl).toBeGreaterThan(25_000);
    expect(stateTtl).toBeLessThanOrEqual(30_000);
    expect(ringTtl).toBeGreaterThan(25_000);
  });

  it('both keys share one Cluster hash slot (hash tag), so every script is single-slot', async () => {
    const id = sid();
    const tag = (key: string) => key.slice(key.indexOf('{') + 1, key.indexOf('}'));
    expect(tag(sttSessionStateKey(id))).toBe(tag(sttSessionRingKey(id)));
    expect(tag(sttSessionStateKey(id))).toBe(id);
  });
});
