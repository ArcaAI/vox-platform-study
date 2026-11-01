/**
 * TASK-1105 L1 (T9) — the capture-lock Lua against a REAL Redis (the isolated test Redis, port 6380
 * from `.env.test`). A mocked `eval` cannot prove cjson decoding, sid membership, TTL handling or
 * the single-threaded arbitration of concurrent claims; this suite does.
 *
 * INTEGRATION: excluded from the unit run (`**\/integration/**`). Needs `pnpm infra:test:up`.
 * It touches only keys under its own random tenant id and deletes them afterwards; it needs no DB.
 *
 *   pnpm test:integration -- capture-lock
 */
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ConsultationCaptureLockService } from '../../consultation-capture-lock.service';
import { captureLockRedisKey } from '../../capture-lock.keys';
import {
  CONSULTATION_CAPTURE_EXCLUSIVE_KEY,
  CONSULTATION_CAPTURE_LEASE_SECONDS_KEY,
} from '../../../../settings-registry/descriptors/consultation-lifecycle.descriptors';

const TENANT = `it-capture-${randomUUID()}`;
const DOCTOR = { credentialClass: 'jwt' as const, principalId: 'u-doctor' };
const OTHER = { credentialClass: 'jwt' as const, principalId: 'u-other' };

let client: Redis;
const touched = new Set<string>();

/** The `IRedisCacheService.eval` contract over a raw client: null on failure. */
const adapter = {
  eval: async (script: string, numKeys: number, ...args: (string | number)[]) => {
    try {
      return await client.eval(script, numKeys, ...(args as never[]));
    } catch {
      return null;
    }
  },
};

function service(options: { leaseSeconds?: number; statuses?: Record<string, string | null> } = {}) {
  const settings = {
    resolveEffective: async (key: string) => ({
      value:
        key === CONSULTATION_CAPTURE_EXCLUSIVE_KEY ? true : key === CONSULTATION_CAPTURE_LEASE_SECONDS_KEY ? (options.leaseSeconds ?? 45) : undefined,
    }),
  };
  const sessions = {
    getSessionStatus: async (sid: string) => {
      const status = options.statuses?.[sid] ?? 'active';
      return status === null ? null : { status };
    },
  };
  return new ConsultationCaptureLockService(adapter as never, settings as never, sessions as never);
}

function target() {
  const t = { tenantId: TENANT, consultationId: randomUUID() };
  touched.add(captureLockRedisKey(t));
  return t;
}

beforeAll(async () => {
  client = new Redis({
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number(process.env.REDIS_PORT ?? 6380),
    password: process.env.REDIS_PASS || undefined,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  await client.connect();
});

afterEach(async () => {
  if (touched.size > 0) await client.del(...touched);
  touched.clear();
});

afterAll(async () => {
  await client.quit();
});

describe('claim (Lua)', () => {
  it('AC-12 — 50 concurrent claims by different sessions on a free key: exactly one acquires, the rest are held', async () => {
    const t = target();
    const lock = service();

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) => lock.claim(t, { sessionIds: [`s-${i}`], principal: i % 2 ? DOCTOR : OTHER })),
    );

    const acquired = results.filter((r) => r.outcome === 'acquired');
    expect(acquired).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'held')).toHaveLength(49);
    const winner = acquired[0].outcome === 'acquired' ? acquired[0].lease : undefined;
    const raw = JSON.parse((await client.get(captureLockRedisKey(t))) as string);
    expect(raw.sids).toEqual(winner?.sessionIds);
    for (const r of results) if (r.outcome === 'held') expect(r.holder.holderKey).toBe(winner?.holderKey);
  });

  it('sets the TTL to leaseSeconds', async () => {
    const t = target();
    await service({ leaseSeconds: 30 }).claim(t, { sessionIds: ['s-a'], principal: DOCTOR });
    const ttl = await client.ttl(captureLockRedisKey(t));
    expect(ttl).toBeGreaterThan(25);
    expect(ttl).toBeLessThanOrEqual(30);
  });

  it('the same holder joins: a sibling of the group is added, since and principal are kept', async () => {
    const t = target();
    const lock = service();
    const first = await lock.claim(t, { sessionIds: ['s-a'], captureGroupId: 'g-1', principal: DOCTOR });
    const second = await lock.claim(t, { sessionIds: ['s-b', 's-a'], captureGroupId: 'g-1', principal: OTHER });

    expect(first.outcome).toBe('acquired');
    expect(second.outcome).toBe('joined');
    if (second.outcome !== 'joined' || first.outcome !== 'acquired') return;
    expect(second.lease.sessionIds).toEqual(['s-a', 's-b']);
    expect(second.lease.principal).toEqual(DOCTOR);
    expect(second.lease.since).toBe(first.lease.since);
    expect(second.lease.captureGroupId).toBe('g-1');
  });

  it('takeover replaces a different live holder and returns it', async () => {
    const t = target();
    const lock = service();
    await lock.claim(t, { sessionIds: ['s-a'], principal: DOCTOR });

    const result = await lock.claim(t, { sessionIds: ['s-b'], principal: OTHER }, { takeover: true });

    expect(result).toMatchObject({
      outcome: 'taken_over',
      lease: { holderKey: 'session:s-b', sessionIds: ['s-b'], principal: OTHER },
      replaced: { holderKey: 'session:s-a', sessionIds: ['s-a'], principal: DOCTOR },
    });
    expect(JSON.parse((await client.get(captureLockRedisKey(t))) as string).sids).toEqual(['s-b']);
  });

  it('AC-7 — a stale holder (apps/stt reports no member active) is stolen by CAS', async () => {
    const t = target();
    await service().claim(t, { sessionIds: ['s-a'], principal: DOCTOR });

    const result = await service({ statuses: { 's-a': 'closed' } }).claim(t, { sessionIds: ['s-b'], principal: OTHER });

    expect(result).toMatchObject({ outcome: 'acquired', lease: { holderKey: 'session:s-b' }, replaced: { holderKey: 'session:s-a' } });
  });

  it('AC-7 — TTL expiry frees the lease: the next claim acquires without takeover', async () => {
    const t = target();
    const lock = service();
    await lock.claim(t, { sessionIds: ['s-a'], principal: DOCTOR });
    await client.pexpire(captureLockRedisKey(t), 50);
    await new Promise((resolve) => setTimeout(resolve, 120));

    const result = await lock.claim(t, { sessionIds: ['s-b'], principal: OTHER });

    expect(result.outcome).toBe('acquired');
    expect(result.outcome === 'acquired' && result.replaced).toBeFalsy();
  });
});

describe('renew (Lua)', () => {
  it('a member extends the TTL; a sibling of the holding group is added; another holder is lost; no key is absent', async () => {
    const t = target();
    const key = captureLockRedisKey(t);
    const lock = service();
    await lock.claim(t, { sessionIds: ['s-a'], captureGroupId: 'g-1', principal: DOCTOR });
    await client.expire(key, 5);

    expect((await lock.renew(t, { sessionId: 's-a', captureGroupId: 'g-1' })).outcome).toBe('renewed');
    expect(await client.ttl(key)).toBeGreaterThan(40);

    expect((await lock.renew(t, { sessionId: 's-b', captureGroupId: 'g-1' })).outcome).toBe('renewed');
    expect(JSON.parse((await client.get(key)) as string).sids).toEqual(['s-a', 's-b']);

    const before = await client.get(key);
    expect(await lock.renew(t, { sessionId: 's-x' })).toEqual({ outcome: 'lost' });
    expect(await client.get(key)).toBe(before);

    await client.del(key);
    expect(await lock.renew(t, { sessionId: 's-a', captureGroupId: 'g-1' })).toEqual({ outcome: 'absent' });
    expect(await client.exists(key)).toBe(0);
  });
});

describe('release (Lua)', () => {
  it('a non-member is a no-op; one member of two is retained (TTL kept); the last member deletes the key', async () => {
    const t = target();
    const key = captureLockRedisKey(t);
    const lock = service();
    await lock.claim(t, { sessionIds: ['s-a', 's-b'], captureGroupId: 'g-1', principal: DOCTOR });
    await client.expire(key, 40);

    expect(await lock.release(t, { sessionIds: ['s-x'] })).toEqual({ outcome: 'not_holder' });
    expect(await client.exists(key)).toBe(1);

    const retained = await lock.release(t, { sessionIds: ['s-a'] });
    expect(retained).toMatchObject({ outcome: 'retained', lease: { sessionIds: ['s-b'] } });
    const ttl = await client.ttl(key);
    expect(ttl).toBeGreaterThan(30);
    expect(ttl).toBeLessThanOrEqual(40);

    expect(await lock.release(t, { sessionIds: ['s-b'] })).toEqual({ outcome: 'released' });
    expect(await client.exists(key)).toBe(0);
    expect(await lock.release(t, { sessionIds: ['s-b'] })).toEqual({ outcome: 'absent' });
  });

  it('unconditional release deletes whoever holds; then absent', async () => {
    const t = target();
    const lock = service();
    await lock.claim(t, { sessionIds: ['s-a'], principal: DOCTOR });

    expect(await lock.release(t)).toEqual({ outcome: 'released' });
    expect(await lock.release(t)).toEqual({ outcome: 'absent' });
  });
});

describe('peek (Lua)', () => {
  it('free, then held with the stored holder', async () => {
    const t = target();
    const lock = service();
    expect(await lock.peek(t)).toEqual({ outcome: 'free' });
    await lock.claim(t, { sessionIds: ['s-a'], principal: DOCTOR });
    expect(await lock.peek(t)).toMatchObject({ outcome: 'held', lease: { holderKey: 'session:s-a', principal: DOCTOR } });
  });
});
