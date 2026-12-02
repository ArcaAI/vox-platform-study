/**
 * RefreshTokenService unit tests
 *
 * Covers:
 *   - refresh token forgery — opaque, server-persisted, single-use,
 *     family-revoke on reuse-detection (RFC 6749 §10.4).
 *   - refresh ignoring tenant scope — `issue(...)` records the
 *     active session's tenantId; `consume(...)` returns it so the
 *     refreshed access token can bind to the original tenant.
 *   - refresh leaking userId — opaque base64url payload, no
 *     userId / timestamp in the wire format.
 *
 * Pattern mirrors the existing JwtRevocationService tests
 * (`jwt-revocation.service.test.ts`) — direct construction with a
 * mock `IRedisCacheService`, no Nest container.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { LEGACY_REFRESH_TOKEN_KEYS, REFRESH_TOKEN_CONSUME_LUA, RefreshTokenService } from '../refresh-token.service';
import { keyHashSlot } from '../../baseServices/redis/connection/redis-slot';
import * as crypto from 'node:crypto';

interface MockCache {
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  setex: ReturnType<typeof vi.fn>;
  del: ReturnType<typeof vi.fn>;
  delMany: ReturnType<typeof vi.fn>;
  keys: ReturnType<typeof vi.fn>;
  scan: ReturnType<typeof vi.fn>;
  exists: ReturnType<typeof vi.fn>;
  publish: ReturnType<typeof vi.fn>;
  lpush: ReturnType<typeof vi.fn>;
  rpush: ReturnType<typeof vi.fn>;
  hset: ReturnType<typeof vi.fn>;
  incr: ReturnType<typeof vi.fn>;
  expire: ReturnType<typeof vi.fn>;
  // Atomic Lua eval support. The mock
  // implementation in `createMockCache` interprets the
  // `REFRESH_TOKEN_CONSUME_LUA` script JS-side; this single helper
  // mirrors the Redis-side guarantee that the GET / DEL / DEL / SETEX
  // sequence runs without interleaving against the in-memory store.
  eval: ReturnType<typeof vi.fn>;
  isConnected: ReturnType<typeof vi.fn>;
}

/**
 * Builds a stub `IRedisCacheService` whose `setex` / `get` / `del` /
 * `delMany` / `scan` collaborate on a single in-memory Map so the
 * round-trip tests can mimic the real Redis behaviour.
 *
 * `scan` sits alongside `keys` so the
 * `revokeFamily` cursor walk has a working in-memory implementation
 * after the migration off blocking `KEYS`. Both `keys` and `scan`
 * return the same matches against the in-memory map; the test surface
 * is identical (both end up calling `delMany` with the same key list).
 */
function createMockCache(): { mock: MockCache; store: Map<string, string> } {
  const store = new Map<string, string>();
  const matchPattern = (pattern: string): string[] => {
    const re = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
    return Array.from(store.keys()).filter((k) => re.test(k));
  };
  const mock: MockCache = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      store.set(key, value);
    }),
    del: vi.fn(async (key: string) => {
      store.delete(key);
    }),
    delMany: vi.fn(async (keys: string[]) => {
      for (const key of keys) store.delete(key);
    }),
    keys: vi.fn(async (pattern: string) => matchPattern(pattern)),
    scan: vi.fn(async (pattern: string) => matchPattern(pattern)),
    exists: vi.fn(async (key: string) => store.has(key)),
    publish: vi.fn(),
    lpush: vi.fn(),
    rpush: vi.fn(),
    hset: vi.fn(),
    incr: vi.fn(),
    expire: vi.fn(),
    eval: vi.fn(),
    isConnected: vi.fn().mockReturnValue(true),
  };

  // Mock the Lua eval the service ships.
  // Mirrors the script body in JS against the same in-memory store so
  // the consume call is atomic from the test's point of view (the
  // GET / DEL / DEL / SETEX sequence runs without any micro-task
  // interleaving — same guarantee Redis gives via `EVAL`).
  mock.eval.mockImplementation(async (script: string, _numKeys: number, ...args: (string | number)[]) => {
    if (script !== REFRESH_TOKEN_CONSUME_LUA) {
      throw new Error(`Unexpected Lua script: ${script.slice(0, 40)}…`);
    }
    // TASK-1184 W5b — every key is declared: KEYS = active, consumed, family member; ARGV = family, now.
    expect(_numKeys).toBe(3);
    const [activeKey, consumedKey, memberKey, familyArg, nowArg] = args as [string, string, string, string, string];
    const now = parseInt(nowArg, 10);
    const raw = store.get(activeKey);
    if (raw === undefined) return null;
    let record: { family?: string; expiresAt?: number };
    try {
      record = JSON.parse(raw);
    } catch {
      // Corrupt — drop the active row, return null so the caller surfaces 401.
      store.delete(activeKey);
      return null;
    }
    if (typeof record.family !== 'string' || typeof record.expiresAt !== 'number') {
      store.delete(activeKey);
      return null;
    }
    if (record.family !== familyArg) return null;
    const remainingTtl = Math.max(1, record.expiresAt - now);
    store.delete(activeKey);
    store.delete(memberKey);
    // SETEX written through the same store; TTL ignored (in-memory mock).
    void remainingTtl;
    store.set(consumedKey, record.family);
    return raw;
  });

  return { mock, store };
}

describe('RefreshTokenService', () => {
  let cache: ReturnType<typeof createMockCache>;
  let service: RefreshTokenService;
  const originalEnvTtl = process.env.REFRESH_TOKEN_TTL_SECONDS;

  beforeEach(() => {
    cache = createMockCache();
    service = new RefreshTokenService(cache.mock as never);
  });

  afterEach(() => {
    if (originalEnvTtl === undefined) {
      delete process.env.REFRESH_TOKEN_TTL_SECONDS;
    } else {
      process.env.REFRESH_TOKEN_TTL_SECONDS = originalEnvTtl;
    }
  });

  describe('issue', () => {
    it('returns an opaque base64url token (no userId / timestamp leak)', async () => {
      const { rawToken } = await service.issue({
        userId: 'user-001',
        tenantId: 'tenant-A',
        jti: 'jti-1',
      });

      // Must NOT match the legacy `refresh_<userId>_<ts>_<hex>` format.
      expect(rawToken).not.toMatch(/^refresh_/);
      expect(rawToken).not.toContain('user-001');

      // Must be a base64url payload of at least 48 bytes (~64 chars).
      expect(rawToken).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(rawToken.length).toBeGreaterThanOrEqual(64);
    });

    it('generates a unique family id when none is supplied', async () => {
      const a = await service.issue({ userId: 'u1', tenantId: 't1', jti: 'j1' });
      const b = await service.issue({ userId: 'u1', tenantId: 't1', jti: 'j2' });

      expect(a.family).not.toBe(b.family);
      expect(a.family).toMatch(/^[0-9a-f]{32}$/);
      expect(b.family).toMatch(/^[0-9a-f]{32}$/);
    });

    it('threads an explicit family through to the persisted record (rotation continuity)', async () => {
      const issued = await service.issue({
        userId: 'u1',
        tenantId: 't1',
        jti: 'j1',
        family: 'family-abc',
      });

      expect(issued.family).toBe('family-abc');

      // Family-member marker must exist with the supplied family id.
      const memberKeys = Array.from(cache.store.keys()).filter((k) => k.startsWith('refresh-token-family:family-abc:'));
      expect(memberKeys.length).toBe(1);
    });

    it('persists only the sha256 hash of the raw token (server-side verification)', async () => {
      const { rawToken } = await service.issue({
        userId: 'u1',
        tenantId: 't1',
        jti: 'j1',
      });

      // The raw token MUST NOT appear in any Redis key or value.
      for (const [key, value] of cache.store.entries()) {
        expect(key).not.toContain(rawToken);
        expect(value).not.toContain(rawToken);
      }
    });

    it('writes the record with userId + tenantId + jti + family + expiresAt', async () => {
      const issued = await service.issue({
        userId: 'doctor-001',
        tenantId: 'tenant-A',
        jti: 'jti-active',
      });

      const refreshKeys = Array.from(cache.store.keys()).filter((k) => k.startsWith('refresh-token:'));
      expect(refreshKeys.length).toBe(1);
      const record = JSON.parse(cache.store.get(refreshKeys[0])!);
      expect(record).toMatchObject({
        userId: 'doctor-001',
        tenantId: 'tenant-A',
        jti: 'jti-active',
        family: issued.family,
      });
      expect(typeof record.expiresAt).toBe('number');
      expect(record.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000));
    });

    it('uses the default 7-day TTL (604800 s) when REFRESH_TOKEN_TTL_SECONDS is unset', async () => {
      delete process.env.REFRESH_TOKEN_TTL_SECONDS;
      const freshService = new RefreshTokenService(cache.mock as never);

      await freshService.issue({ userId: 'u1', tenantId: 't1', jti: 'j1' });

      // Both setex calls (active row + family member) get the same TTL.
      for (const call of cache.mock.setex.mock.calls) {
        expect(call[1]).toBe(7 * 24 * 60 * 60);
      }
    });

    it('honours REFRESH_TOKEN_TTL_SECONDS env override', async () => {
      process.env.REFRESH_TOKEN_TTL_SECONDS = '3600';
      const freshService = new RefreshTokenService(cache.mock as never);

      await freshService.issue({ userId: 'u1', tenantId: 't1', jti: 'j1' });

      for (const call of cache.mock.setex.mock.calls) {
        expect(call[1]).toBe(3600);
      }
    });
  });

  describe('consume', () => {
    it('round-trip: issue → consume returns the recorded user/tenant/jti/family', async () => {
      const issued = await service.issue({
        userId: 'doctor-001',
        tenantId: 'tenant-A',
        jti: 'jti-active',
      });

      const consumed = await service.consume(issued.rawToken);

      expect(consumed).toEqual({
        userId: 'doctor-001',
        tenantId: 'tenant-A',
        jti: 'jti-active',
        family: issued.family,
      });
    });

    it('carries forward the original session tenantId on consume', async () => {
      // Multi-tenant user is logged into tenant B (not their User.tenantId).
      const issued = await service.issue({
        userId: 'doctor-multi',
        tenantId: 'tenant-B',
        jti: 'jti-B',
      });

      const consumed = await service.consume(issued.rawToken);

      // The consume return MUST carry tenant-B forward so the refreshed
      // access token does not silently switch to User.tenantId.
      expect(consumed.tenantId).toBe('tenant-B');
    });

    it('is single-use: second consume of the same token throws UnauthorizedException', async () => {
      const { rawToken } = await service.issue({
        userId: 'u1',
        tenantId: 't1',
        jti: 'j1',
      });

      await service.consume(rawToken);
      await expect(service.consume(rawToken)).rejects.toMatchObject({
        status: 401,
      });
    });

    it('reuse-detection: replaying a consumed token revokes the ENTIRE family (RFC 6749 §10.4)', async () => {
      // T1 is issued and consumed; T2 is then rotated in the same family.
      const t1 = await service.issue({ userId: 'u1', tenantId: 't1', jti: 'j1' });
      await service.consume(t1.rawToken);
      const t2 = await service.issue({
        userId: 'u1',
        tenantId: 't1',
        jti: 'j2',
        family: t1.family,
      });

      // Replaying T1 → reuse detected → entire family revoked.
      await expect(service.consume(t1.rawToken)).rejects.toMatchObject({ status: 401 });

      // T2 must now be unusable as well.
      await expect(service.consume(t2.rawToken)).rejects.toMatchObject({ status: 401 });
    });

    it('rejects an unknown / forged token with no family side effects', async () => {
      await expect(service.consume('forged-base64url-token-zzz')).rejects.toMatchObject({
        status: 401,
      });

      // No family revoke should have been triggered (no consumed marker exists for an unknown token).
      expect(cache.mock.delMany).not.toHaveBeenCalled();
    });

    it('rejects an empty / missing token', async () => {
      await expect(service.consume('')).rejects.toMatchObject({ status: 401 });
      await expect(service.consume(undefined as any)).rejects.toMatchObject({ status: 401 });
    });

    /**
     * Race-replay test.
     *
     * The naive `consume()` was a non-atomic sequence:
     *   get(activeKey) → del(activeKey) → del(memberKey) → setex(consumedKey)
     *
     * Two concurrent calls each saw the active row from their own `get`
     * (the awaits between calls let the second `get` land before the
     * first `del`), so BOTH resolved with the same record — the
     * legitimate user and an attacker who got their hands on the token
     * could each mint a fresh access token. The fix collapses the
     * sequence into a single Lua `EVAL` so Redis serialises it.
     *
     * Assertion: exactly one of `Promise.allSettled([consume, consume])`
     * resolves; the other rejects with 401. Promise.all WOULD reject
     * fast on the loser, but `allSettled` lets us inspect both outcomes.
     */
    it('atomic Promise.all([consume(t), consume(t)]) → exactly one resolves, the other 401s', async () => {
      const { rawToken } = await service.issue({
        userId: 'race-user',
        tenantId: 'race-tenant',
        jti: 'race-jti',
      });

      const results = await Promise.allSettled([service.consume(rawToken), service.consume(rawToken)]);

      const fulfilled = results.filter((r): r is PromiseFulfilledResult<unknown> => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      const err = rejected[0].reason as { status?: number };
      expect(err.status).toBe(401);
    });

    // Updated by TASK-1184 W5b: the family-member key is now DECLARED (KEYS[3]) instead of being
    // built inside the script from an ARGV prefix, and every key carries the token hash as its
    // Cluster hash tag, so all three map to one slot.
    it('the Lua eval is called once per consume with every key declared and tagged by the token hash', async () => {
      const { rawToken, family } = await service.issue({
        userId: 'u1',
        tenantId: 't1',
        jti: 'j1',
      });

      cache.mock.eval.mockClear();
      await service.consume(rawToken);

      expect(cache.mock.eval).toHaveBeenCalledTimes(1);
      const [script, numKeys, ...args] = cache.mock.eval.mock.calls[0];
      expect(script).toBe(REFRESH_TOKEN_CONSUME_LUA);
      expect(numKeys).toBe(3);
      const [activeKey, consumedKey, memberKey, familyArg, nowArg] = args as string[];
      expect(activeKey).toMatch(/^refresh-token:\{[0-9a-f]{64}\}$/);
      const sha = activeKey.slice('refresh-token:{'.length, -1);
      expect(consumedKey).toBe(`refresh-token-consumed:{${sha}}`);
      expect(memberKey).toBe(`refresh-token-family:${family}:{${sha}}`);
      expect(familyArg).toBe(family);
      expect(new Set([activeKey, consumedKey, memberKey].map((k) => keyHashSlot(k))).size).toBe(1);
      // now is the current epoch seconds as a string.
      expect(parseInt(nowArg, 10)).toBeGreaterThan(1_700_000_000);
    });

    it('the script reads no key it was not given in KEYS', () => {
      expect(REFRESH_TOKEN_CONSUME_LUA).not.toMatch(/ARGV\[\d+\]\s*\.\./);
      for (const [, firstArg] of REFRESH_TOKEN_CONSUME_LUA.matchAll(/redis\.call\('\w+',\s*([^,)]+)/g)) {
        expect(firstArg).toMatch(/^KEYS\[\d\]$/);
      }
    });
  });

  // W5B-LEGACY-KEYS — a token issued before W5b (untagged layout) must keep working until it
  // expires: single use, reuse detection and family revocation all still apply to it.
  describe('legacy (pre-W5b) key layout window', () => {
    function seedLegacy(family: string): { rawToken: string; hash: string } {
      const rawToken = crypto.randomBytes(48).toString('base64url');
      const hash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const record = { userId: 'u-old', tenantId: 't-old', jti: 'j-old', family, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
      cache.store.set(LEGACY_REFRESH_TOKEN_KEYS.active(hash), JSON.stringify(record));
      cache.store.set(LEGACY_REFRESH_TOKEN_KEYS.member(family, hash), '1');
      return { rawToken, hash };
    }

    it('consumes a legacy token once and returns its record', async () => {
      const { rawToken, hash } = seedLegacy('fam-old');
      await expect(service.consume(rawToken)).resolves.toMatchObject({ userId: 'u-old', tenantId: 't-old', family: 'fam-old' });
      expect(cache.store.has(LEGACY_REFRESH_TOKEN_KEYS.active(hash))).toBe(false);
      expect(cache.store.has(LEGACY_REFRESH_TOKEN_KEYS.member('fam-old', hash))).toBe(false);
      await expect(service.consume(rawToken)).rejects.toMatchObject({ status: 401 });
    });

    it('replaying a consumed legacy token revokes the whole family, both layouts', async () => {
      const old = seedLegacy('fam-mixed');
      const fresh = await service.issue({ userId: 'u-old', tenantId: 't-old', jti: 'j-new', family: 'fam-mixed' });
      await service.consume(old.rawToken);

      await expect(service.consume(old.rawToken)).rejects.toMatchObject({ status: 401 });

      await expect(service.consume(fresh.rawToken)).rejects.toMatchObject({ status: 401 });
      expect(Array.from(cache.store.keys()).filter((k) => k.startsWith('refresh-token-family:fam-mixed:'))).toEqual([]);
    });

    it('revokeFamily removes legacy and tagged members and active rows', async () => {
      const old = seedLegacy('fam-r');
      const fresh = await service.issue({ userId: 'u', tenantId: 't', jti: 'j', family: 'fam-r' });

      await service.revokeFamily('fam-r');

      await expect(service.consume(old.rawToken)).rejects.toMatchObject({ status: 401 });
      await expect(service.consume(fresh.rawToken)).rejects.toMatchObject({ status: 401 });
      expect(Array.from(cache.store.keys()).filter((k) => k.startsWith('refresh-token'))).toEqual([]);
    });
  });

  describe('revokeFamily', () => {
    it('deletes every member of the named family (covers logout)', async () => {
      const t1 = await service.issue({ userId: 'u1', tenantId: 't1', jti: 'j1' });
      const t2 = await service.issue({
        userId: 'u1',
        tenantId: 't1',
        jti: 'j2',
        family: t1.family,
      });

      await service.revokeFamily(t1.family);

      await expect(service.consume(t1.rawToken)).rejects.toMatchObject({ status: 401 });
      await expect(service.consume(t2.rawToken)).rejects.toMatchObject({ status: 401 });

      // No active or family-member key for this family should remain.
      const remaining = Array.from(cache.store.keys()).filter(
        (k) => k.startsWith(`refresh-token-family:${t1.family}:`) || k.startsWith('refresh-token:'),
      );
      expect(remaining).toEqual([]);
    });

    it('is a no-op for an empty family id', async () => {
      await expect(service.revokeFamily('')).resolves.toBeUndefined();
      expect(cache.mock.delMany).not.toHaveBeenCalled();
    });
  });
});
