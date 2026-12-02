import { describe, expect, it } from 'vitest';
import { RateLimitingService } from '../rate-limiting.service';

/**
 * TASK-1184 W1 (OD-29) — `resetRateLimit` must not use `KEYS` (O(N), blocks the
 * server, and per-node only on a Cluster) nor a multi-key `DEL` (CROSSSLOT on a
 * Cluster: the window keys differ by window number, so they hash to different slots).
 *
 * The first test CHARACTERISES the behaviour that must survive the change.
 */

/** In-memory Redis with just enough of KEYS/SCAN/DEL/UNLINK, recording every call. */
function fakeRedis(initial: string[], opts: { scanPageSize?: number } = {}) {
  const store = new Set(initial);
  const calls: Array<{ cmd: string; args: unknown[] }> = [];
  const glob = (pattern: string) => {
    let re = '';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      if (c === '\\') re += `\\${pattern[++i] ?? ''}`.replace(/\\([.*+?^${}()|[\]\\/-])/, '\\$1');
      else if (c === '*') re += '.*';
      else if (c === '?') re += '.';
      else re += c.replace(/[.+^${}()|[\]\\/-]/g, '\\$&');
    }
    return new RegExp(`^${re}$`);
  };
  const page = opts.scanPageSize ?? 1000;
  return {
    store,
    calls,
    async keys(pattern: string) {
      calls.push({ cmd: 'keys', args: [pattern] });
      return [...store].filter((k) => glob(pattern).test(k));
    },
    async scan(cursor: string, ...args: Array<string | number>) {
      calls.push({ cmd: 'scan', args: [cursor, ...args] });
      const pattern = String(args[args.indexOf('MATCH') + 1]);
      const all = [...store].sort();
      const start = Number(cursor);
      const slice = all.slice(start, start + page);
      const next = start + page >= all.length ? '0' : String(start + page);
      return [next, slice.filter((k) => glob(pattern).test(k))] as [string, string[]];
    },
    async del(...keys: string[]) {
      calls.push({ cmd: 'del', args: keys });
      let n = 0;
      for (const k of keys) if (store.delete(k)) n++;
      return n;
    },
    async unlink(...keys: string[]) {
      calls.push({ cmd: 'unlink', args: keys });
      let n = 0;
      for (const k of keys) if (store.delete(k)) n++;
      return n;
    },
  };
}

function serviceOver(redis: ReturnType<typeof fakeRedis>): RateLimitingService {
  const service = new RateLimitingService();
  service.setRedisInstance(redis as never);
  return service;
}

const KEYS = ['rate_limit:user:123:1000', 'rate_limit:user:123:999', 'rate_limit:user:1234:1000', 'rate_limit:ip:10.0.0.1:1000', 'other:key'];

describe('RateLimitingService.resetRateLimit (TASK-1184 OD-29)', () => {
  it('characterisation: deletes every window of that limit and nothing else', async () => {
    const redis = fakeRedis(KEYS);

    await expect(serviceOver(redis).resetRateLimit('user:123')).resolves.toBe(true);

    expect([...redis.store].sort()).toEqual(['other:key', 'rate_limit:ip:10.0.0.1:1000', 'rate_limit:user:1234:1000']);
  });

  it('never calls KEYS, and deletes one key per command (Cluster-safe)', async () => {
    const redis = fakeRedis(KEYS);

    await serviceOver(redis).resetRateLimit('user:123');

    expect(redis.calls.some((c) => c.cmd === 'keys')).toBe(false);
    const deletes = redis.calls.filter((c) => c.cmd === 'del' || c.cmd === 'unlink');
    expect(deletes).toHaveLength(2);
    for (const d of deletes) expect(d.args).toHaveLength(1);
  });

  it('walks the whole SCAN cursor, not just the first page', async () => {
    const many = Array.from({ length: 25 }, (_, i) => `rate_limit:user:123:${i}`);
    const redis = fakeRedis([...many, 'rate_limit:user:9:1'], { scanPageSize: 4 });

    await serviceOver(redis).resetRateLimit('user:123');

    expect([...redis.store]).toEqual(['rate_limit:user:9:1']);
    expect(redis.calls.filter((c) => c.cmd === 'scan').length).toBeGreaterThan(1);
  });

  it('W5b: also resets the tagged windows `rate_limit:{<key>}:<n>`, and only that limit', async () => {
    const redis = fakeRedis(['rate_limit:{user:123}:1000', 'rate_limit:{user:123}:999', 'rate_limit:{user:1234}:1000', ...KEYS]);

    await serviceOver(redis).resetRateLimit('user:123');

    expect([...redis.store].sort()).toEqual(['other:key', 'rate_limit:ip:10.0.0.1:1000', 'rate_limit:user:1234:1000', 'rate_limit:{user:1234}:1000']);
  });

  it('a glob character in the key is literal — "user:*" cannot reset every user', async () => {
    const redis = fakeRedis(['rate_limit:user:*:1', 'rate_limit:user:123:1']);

    await serviceOver(redis).resetRateLimit('user:*');

    expect([...redis.store]).toEqual(['rate_limit:user:123:1']);
  });
});
