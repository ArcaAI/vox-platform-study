/**
 * TASK-1184 W8 lane B (§1(c), §1(d), C-W8-1/2/4/6) — the gateway reads the session owner and the
 * STT fleet from Redis.
 *
 * Owner: the lease `stt:wo:{sid}:lease` = `"<wid>|<epoch>"` → `{stt:admission}:addrs[wid]`, if the
 * worker is alive (`:workers` score > now); with no lease, the session hash `worker_id`; otherwise
 * `null` (the caller uses the Service). Placement: power-of-two-choices over the alive workers that
 * publish an address, load = their count of `:owners` values / `:capacity`.
 */
import { describe, expect, it } from 'vitest';
import {
  STT_ADMISSION_KEYS,
  SttOwnerRouter,
  sttSessionEpochKey,
  sttSessionLeaseKey,
  sttWorkerKey,
  type SttFleetRedis,
} from '../stt-owner-router';

const NOW = 1_000_000;

/** A Map-backed fake of the five read commands the router uses. */
class FakeRedis implements SttFleetRedis {
  strings = new Map<string, string>();
  hashes = new Map<string, Map<string, string>>();
  zsets = new Map<string, Map<string, number>>();
  failing = false;

  private guard(): void {
    if (this.failing) throw new Error('ECONNREFUSED');
  }
  async get(key: string) {
    this.guard();
    return this.strings.get(key) ?? null;
  }
  async hget(key: string, field: string) {
    this.guard();
    return this.hashes.get(key)?.get(field) ?? null;
  }
  async hgetall(key: string) {
    this.guard();
    return Object.fromEntries(this.hashes.get(key) ?? []);
  }
  async hvals(key: string) {
    this.guard();
    return [...(this.hashes.get(key)?.values() ?? [])];
  }
  async zscore(key: string, member: string) {
    this.guard();
    const score = this.zsets.get(key)?.get(member);
    return score === undefined ? null : String(score);
  }
  async zrangebyscore(key: string, min: number | string, max: number | string) {
    this.guard();
    const lo = min === '-inf' ? -Infinity : Number(String(min).replace('(', ''));
    const exclusive = String(min).startsWith('(');
    const hi = max === '+inf' ? Infinity : Number(max);
    return [...(this.zsets.get(key) ?? [])].filter(([, s]) => (exclusive ? s > lo : s >= lo) && s <= hi).map(([m]) => m);
  }

  hset(key: string, field: string, value: string) {
    if (!this.hashes.has(key)) this.hashes.set(key, new Map());
    this.hashes.get(key)!.set(field, value);
  }
  zadd(key: string, score: number, member: string) {
    if (!this.zsets.has(key)) this.zsets.set(key, new Map());
    this.zsets.get(key)!.set(member, score);
  }
  /** A live worker publishing `addr` with `capacity` and `sessions` held. */
  worker(wid: string, opts: { capacity?: number; sessions?: number; addr?: string | null; aliveFor?: number } = {}) {
    this.zadd(STT_ADMISSION_KEYS.workers, NOW + (opts.aliveFor ?? 15_000), wid);
    this.hset(STT_ADMISSION_KEYS.capacity, wid, String(opts.capacity ?? 10));
    if (opts.addr !== null) this.hset(STT_ADMISSION_KEYS.addrs, wid, opts.addr ?? `http://10.0.0.${wid.slice(-1)}:8861`);
    for (let i = 0; i < (opts.sessions ?? 0); i++) this.hset(STT_ADMISSION_KEYS.owners, `${wid}-s${i}`, `${wid}|tenant-1`);
  }
}

/** A seeded RNG: returns the queued values in order (each in [0, 1)). */
const seeded = (...values: number[]) => {
  let i = 0;
  return () => values[i++ % values.length]!;
};

const build = (redis: FakeRedis, random = seeded(0)) => SttOwnerRouter.withClient(redis, { random, now: () => NOW });

describe('TASK-1184 W8 — wire keys (C-W8-1/2/4)', () => {
  it('names the lease, epoch, worker hash and admission keys exactly as apps/stt writes them', () => {
    expect(sttSessionLeaseKey('s-1')).toBe('stt:wo:{s-1}:lease');
    expect(sttSessionEpochKey('s-1')).toBe('stt:wo:{s-1}:epoch');
    expect(sttWorkerKey('stt-pod-a')).toBe('stt:worker:stt-pod-a');
    expect(STT_ADMISSION_KEYS).toEqual({
      leases: '{stt:admission}:leases',
      owners: '{stt:admission}:owners',
      tenants: '{stt:admission}:tenants',
      workers: '{stt:admission}:workers',
      capacity: '{stt:admission}:capacity',
      addrs: '{stt:admission}:addrs',
    });
  });
});

describe('TASK-1184 W8 — owner resolution (plan §1(c), test 9)', () => {
  it('1. the lease names the owner: its published address, when the worker is alive', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-a', { addr: 'http://10.0.0.7:8861' });
    redis.strings.set(sttSessionLeaseKey('s-1'), 'stt-a|4');

    expect(await build(redis).resolveOwner('s-1')).toEqual({ workerId: 'stt-a', baseUrl: 'http://10.0.0.7:8861' });
  });

  it('1. a lease held by a worker whose heartbeat expired is not routed to (Service)', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-a', { aliveFor: -1 });
    redis.strings.set(sttSessionLeaseKey('s-1'), 'stt-a|4');

    expect(await build(redis).resolveOwner('s-1')).toBeNull();
  });

  it('1. a lease held by an old STT pod that publishes no address is not routed to (Service)', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-a', { addr: null });
    redis.strings.set(sttSessionLeaseKey('s-1'), 'stt-a|4');

    expect(await build(redis).resolveOwner('s-1')).toBeNull();
  });

  it('2. no lease: the session hash worker_id, if alive', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-b', { addr: 'http://10.0.0.8:8861' });
    redis.hset('stt:{s-1}:session', 'worker_id', 'stt-b');

    expect(await build(redis).resolveOwner('s-1')).toEqual({ workerId: 'stt-b', baseUrl: 'http://10.0.0.8:8861' });
  });

  it('3. no lease and no session hash: null (Service)', async () => {
    expect(await build(new FakeRedis()).resolveOwner('s-1')).toBeNull();
  });

  it('a Redis error is a Service fallback, never a failed call', async () => {
    const redis = new FakeRedis();
    redis.failing = true;
    expect(await build(redis).resolveOwner('s-1')).toBeNull();
  });
});

describe('TASK-1184 W8 — P2C placement (plan §1(d), test 10)', () => {
  it('takes two random alive workers and puts the less loaded (owners/capacity) first', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-1', { capacity: 10, sessions: 8 });
    redis.worker('stt-2', { capacity: 10, sessions: 1 });
    redis.worker('stt-3', { capacity: 10, sessions: 5 });
    // Alive workers sorted: [stt-1, stt-2, stt-3]. 0.0 → index 0 (stt-1); 0.5 → of the remaining
    // [stt-2, stt-3], index 1 (stt-3). stt-3 (0.5) is lighter than stt-1 (0.8).
    const pair = await build(redis, seeded(0, 0.5)).placementCandidates(new Set());
    expect(pair.map((w) => w.workerId)).toEqual(['stt-3', 'stt-1']);
  });

  it('compares load per unit of capacity, not raw counts', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-1', { capacity: 100, sessions: 20 }); // 0.2
    redis.worker('stt-2', { capacity: 10, sessions: 5 }); // 0.5
    const pair = await build(redis, seeded(0.9, 0)).placementCandidates(new Set());
    expect(pair.map((w) => w.workerId)).toEqual(['stt-1', 'stt-2']);
    expect(pair[0]!.baseUrl).toBe('http://10.0.0.1:8861');
  });

  it('skips dead workers, workers without an address (old pods, or draining), and excluded ones', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-1', { aliveFor: -1 });
    redis.worker('stt-2', { addr: null }); // draining: the address is removed
    redis.worker('stt-3');
    redis.worker('stt-4');
    const pair = await build(redis).placementCandidates(new Set(['stt-4']));
    expect(pair.map((w) => w.workerId)).toEqual(['stt-3']);
  });

  it('no published addresses: no candidates (the caller uses the Service)', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-1', { addr: null });
    expect(await build(redis).placementCandidates(new Set())).toEqual([]);
  });

  it('a Redis error yields no candidates', async () => {
    const redis = new FakeRedis();
    redis.worker('stt-1');
    redis.failing = true;
    expect(await build(redis).placementCandidates(new Set())).toEqual([]);
  });
});

describe('TASK-1184 W8 — gateway epoch check (C-W8-6, decision b)', () => {
  it('an epoch lower than the current lease is stale', async () => {
    const redis = new FakeRedis();
    redis.strings.set(sttSessionLeaseKey('s-1'), 'stt-b|5');
    const router = build(redis);
    expect(await router.isEpochStale('s-1', 4)).toBe(true);
    expect(await router.isEpochStale('s-1', 5)).toBe(false);
    expect(await router.isEpochStale('s-1', 6)).toBe(false);
  });

  it('no lease (ended or legacy session) or an unreachable Redis is not stale', async () => {
    const redis = new FakeRedis();
    expect(await build(redis).isEpochStale('s-1', 1)).toBe(false);
    redis.strings.set(sttSessionLeaseKey('s-1'), 'stt-b|5');
    redis.failing = true;
    expect(await build(redis).isEpochStale('s-1', 1)).toBe(false);
  });
});

describe('TASK-1184 W8 — kill switches (C-W8-5)', () => {
  const settings = (values: Record<string, unknown>) => ({ getValueWithDefault: <T>(key: string, fallback: T): T => (key in values ? (values[key] as T) : fallback) });

  it('default: p2c placement and owner routing on', () => {
    const router = SttOwnerRouter.withClient(new FakeRedis(), { appSettings: settings({}) as never });
    expect(router.placementMode()).toBe('p2c');
    expect(router.ownerRoutingOn()).toBe(true);
  });

  it('service / false switch both off; an unknown value keeps the default', () => {
    const off = SttOwnerRouter.withClient(new FakeRedis(), {
      appSettings: settings({ 'sttStreaming.placementMode': 'service', 'sttStreaming.ownerRouting': false }) as never,
    });
    expect(off.placementMode()).toBe('service');
    expect(off.ownerRoutingOn()).toBe(false);
    const odd = SttOwnerRouter.withClient(new FakeRedis(), { appSettings: settings({ 'sttStreaming.placementMode': 'nope' }) as never });
    expect(odd.placementMode()).toBe('p2c');
  });

  it('without Redis the router is disabled', () => {
    expect(new SttOwnerRouter().enabled).toBe(false);
  });
});
