import { Inject, Injectable, Logger, Optional, UnauthorizedException } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { IRedisCacheService } from '../baseServices/redis/redis-cache.service';
import { TenantSettingsService } from '../settings-registry/tenant-settings.service';

/**
 * RefreshTokenService
 *
 * Closes the BLOCKER refresh-token forgery finding from the API-gateway
 * audit. The legacy `refresh_<userId>_<ts>_<random>` format was forgeable
 * because the random component was never persisted server-side — the
 * `userId` between the underscores was the only thing the refresh
 * handler trusted.
 *
 * This service replaces that pattern with the RFC 6749 §10.4
 * "refresh-token rotation" pattern used by Auth0 / Okta:
 *
 *   - `issue(...)`    — generate an opaque base64url token, hash it with
 *                       SHA-256, and persist the hash in Redis with
 *                       `{userId, tenantId, jti, family, expiresAt}`.
 *   - `consume(...)`  — single-use: look up the hash, delete the active
 *                       row, write a "consumed" marker, return the
 *                       recorded session attributes.
 *   - `revokeFamily(.)`— delete every member of a refresh-token family
 *                        (used on logout AND on reuse-detection).
 *
 * Family semantics: every login creates a new family id; every refresh
 * threads the same family id through. If a previously-consumed token is
 * ever presented again, the consumed-marker → family revocation kicks in
 * and ALL outstanding tokens in that family are revoked. This is the
 * defence against attackers who exfiltrated a refresh token before the
 * legitimate user rotated it.
 *
 * Wire-format (Redis keys, all TTL-bounded):
 *   refresh-token:<sha256(token)>              → JSON record
 *   refresh-token-family:<family>:<sha256>     → "1" (membership marker)
 *   refresh-token-consumed:<sha256>            → "<family>"
 *
 * TTL is the `global-kv` setting `refreshToken.ttlSeconds`,
 * resolved PER TENANT on every `issue()`; default 7 days (`604800`) per a
 * deliberate, locked product decision. `REFRESH_TOKEN_TTL_SECONDS` remains the
 * bootstrap fallback for a graph with no settings resolver.
 *
 * Documented trade-offs:
 *
 *   - **Sliding TTL via rotation.** Every successful `consume()` issues
 *     a fresh token whose TTL is `Date.now() + REFRESH_TOKEN_TTL_SECONDS`.
 *     A session that rotates indefinitely therefore persists beyond the
 *     nominal 7-day window. This is intentional UX (Auth0 / Okta share
 *     the same behaviour) — it is NOT a TTL leak. Sessions stop only
 *     when (a) the user logs out (`revokeFamily`), (b) reuse is detected
 *     (auto-revoke of the family), or (c) the user is disabled
 *     server-side. An "absolute family lifetime" hard cap remains a
 *     possible follow-up if ever needed.
 *
 *   - **Atomic `consume()` flip via Lua.** The
 *     active → consumed transition is collapsed into a single
 *     `EVAL`-driven script (`REFRESH_TOKEN_CONSUME_LUA`) so the
 *     GET / DEL / DEL / SETEX sequence runs as one atomic Redis op.
 *     This closes the microsecond race window that previously made two
 *     concurrent `consume()` calls each return the same record (legit
 *     rotation + attacker replay both winning). Race-replay covered by
 *     the `Promise.all([consume(t), consume(t)])` unit test.
 *
 *   - **TTL resolution moved out of the constructor**.
 *     It used to be a single `process.env.REFRESH_TOKEN_TTL_SECONDS` read at
 *     construction, which made the value process-wide AND restart-bound —
 *     both of which rule it out for something an admin tunes.
 *     `resolveTtlSeconds()` now walks the `global-kv` cascade per issue, so a
 *     tenant can hold a shorter session than the platform and a platform
 *     change lands without a restart. The env var survives as the documented
 *     bootstrap fallback, so a graph with no settings resolver behaves
 *     exactly as before.
 */

export const REFRESH_TOKEN_KEY_PREFIX = 'refresh-token:';
export const REFRESH_TOKEN_FAMILY_KEY_PREFIX = 'refresh-token-family:';
export const REFRESH_TOKEN_CONSUMED_KEY_PREFIX = 'refresh-token-consumed:';

const REFRESH_TOKEN_RAW_BYTES = 48;
const REFRESH_FAMILY_RAW_BYTES = 16;
const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

/**
 * TASK-1184 W5b (OD-6) — the key layout. Every key of one token carries the token hash as its
 * Cluster hash tag (`{<sha256>}`), so the consume script's three keys — active row, consumed marker,
 * family member — live in ONE slot and can all be declared in `KEYS`. The family member keeps the
 * family id in its name, so `revokeFamily` still finds a family with one SCAN.
 *
 * W5B-LEGACY-KEYS: tokens issued before W5b live under the untagged layout until they expire
 * (at most the longest `refreshToken.ttlSeconds`). `consume` falls back to it and `revokeFamily`
 * removes both; delete {@link LEGACY_REFRESH_TOKEN_KEYS} and its two call sites one release after
 * W5b has been deployed for longer than that TTL.
 */
interface RefreshTokenKeyLayout {
  active(hash: string): string;
  consumed(hash: string): string;
  member(family: string, hash: string): string;
}

export const REFRESH_TOKEN_KEYS: RefreshTokenKeyLayout = {
  active: (hash) => `${REFRESH_TOKEN_KEY_PREFIX}{${hash}}`,
  consumed: (hash) => `${REFRESH_TOKEN_CONSUMED_KEY_PREFIX}{${hash}}`,
  member: (family, hash) => `${REFRESH_TOKEN_FAMILY_KEY_PREFIX}${family}:{${hash}}`,
};

/** W5B-LEGACY-KEYS — the pre-W5b untagged layout; read and revoked only, never written. */
export const LEGACY_REFRESH_TOKEN_KEYS: RefreshTokenKeyLayout = {
  active: (hash) => `${REFRESH_TOKEN_KEY_PREFIX}${hash}`,
  consumed: (hash) => `${REFRESH_TOKEN_CONSUMED_KEY_PREFIX}${hash}`,
  member: (family, hash) => `${REFRESH_TOKEN_FAMILY_KEY_PREFIX}${family}:${hash}`,
};

/**
 * Atomic consume Lua script.
 *
 * Inputs (every key declared — TASK-1184 W5b; the family member used to be built inside the
 * script from an ARGV prefix, which a Cluster cannot route):
 *   KEYS[1] = active-token key    (`refresh-token:{<sha256>}`)
 *   KEYS[2] = consumed-marker key (`refresh-token-consumed:{<sha256>}`)
 *   KEYS[3] = family-member key   (`refresh-token-family:<family>:{<sha256>}`)
 *   ARGV[1] = the family the caller read from the active row before the call
 *   ARGV[2] = current epoch seconds (for remaining-TTL calculation)
 *
 * Returns:
 *   - the persisted JSON record (string) when the active row existed and
 *     was consumed by this call.
 *   - `false` when the active row was missing (Redis returns false → ioredis
 *     surfaces it as `null` to the JS caller), or no longer names the family
 *     KEYS[3] was built from.
 *
 * Behaviour:
 *   - Decodes the record via `cjson.decode`. If the JSON is missing
 *     `family` / `expiresAt`, drops the active row (corrupt) and returns
 *     false so the caller surfaces a 401 — same outcome as the legacy
 *     try/catch around `JSON.parse`.
 *   - Computes `remainingTtl = max(1, expiresAt - now)` so the consumed
 *     marker only lives as long as the legitimate active row would have.
 *   - DELs the active row + the family-member marker, then SETEXes the
 *     consumed-marker key to the family id so reuse-detection still works.
 *
 * The family is read before the call (a plain GET) so KEYS[3] can be named. A record's family
 * never changes, and the script re-reads the row, so a concurrent consume between the GET and the
 * EVAL simply finds the row gone: exactly one caller still wins.
 *
 * The script is sent verbatim per call (no SCRIPT LOAD / EVALSHA). The
 * call frequency for refresh-token consumes is low and the script body
 * is small, so the EVALSHA cache hit is not worth the extra `NOSCRIPT`
 * fallback complexity.
 */
export const REFRESH_TOKEN_CONSUME_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return false
end
local ok, record = pcall(cjson.decode, raw)
if not ok or type(record) ~= 'table' or type(record.family) ~= 'string' or type(record.expiresAt) ~= 'number' then
  redis.call('DEL', KEYS[1])
  return false
end
if record.family ~= ARGV[1] then
  return false
end
local remainingTtl = record.expiresAt - tonumber(ARGV[2])
if remainingTtl < 1 then
  remainingTtl = 1
end
redis.call('DEL', KEYS[1])
redis.call('DEL', KEYS[3])
redis.call('SETEX', KEYS[2], remainingTtl, record.family)
return raw
`.trim();

export interface IssuedRefreshToken {
  rawToken: string;
  family: string;
  expiresAt: number;
}

export interface ConsumedRefreshToken {
  userId: string;
  tenantId: string;
  jti: string;
  family: string;
}

export interface IssueRefreshTokenInput {
  userId: string;
  tenantId: string;
  jti: string;
  /** Optional — supply to continue an existing family (rotation). */
  family?: string;
}

export interface IRefreshTokenService {
  issue(input: IssueRefreshTokenInput): Promise<IssuedRefreshToken>;
  consume(rawToken: string): Promise<ConsumedRefreshToken>;
  revokeFamily(family: string): Promise<void>;
}

export const IRefreshTokenService = Symbol('IRefreshTokenService');

interface PersistedRecord {
  userId: string;
  tenantId: string;
  jti: string;
  family: string;
  expiresAt: number;
}

@Injectable()
export class RefreshTokenService implements IRefreshTokenService {
  private readonly logger = new Logger(RefreshTokenService.name);

  constructor(
    @Inject(IRedisCacheService) private readonly cache: IRedisCacheService,
    // `refreshToken.ttlSeconds` is a `global-kv` key at
    // `maxScope: 'tenant'`. Optional so a graph without the settings module
    // (and the pre-existing fixtures) keeps the env-var behaviour exactly.
    @Optional() private readonly tenantSettings?: TenantSettingsService,
  ) {}

  /**
   * The refresh-token lifetime for `tenantId`, in seconds.
   *
   * Resolved on EVERY issue, not once in the constructor: the whole point of
   * moving this key into the database is that a change must take effect
   * without a restart (env vars are immutable for the process lifetime). A
   * tenant may only SHORTEN it
   * (`tenant-clamp.ts`: lower-is-stricter), so this cannot be used to extend a
   * session past the platform's own ceiling.
   *
   * `REFRESH_TOKEN_TTL_SECONDS` remains the BOOTSTRAP fallback for a graph with
   * no settings resolver. A non-finite or non-positive value from EITHER source
   * degrades to the 7-day default, unchanged from before.
   */
  private resolveTtlSeconds(tenantId: string | null): number {
    const raw = this.tenantSettings
      ? this.tenantSettings.resolve<number>('refreshToken.ttlSeconds', tenantId).value
      : process.env.REFRESH_TOKEN_TTL_SECONDS;
    const parsed = raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_TTL_SECONDS;
  }

  async issue(input: IssueRefreshTokenInput): Promise<IssuedRefreshToken> {
    const rawToken = crypto.randomBytes(REFRESH_TOKEN_RAW_BYTES).toString('base64url');
    const family = input.family ?? crypto.randomBytes(REFRESH_FAMILY_RAW_BYTES).toString('hex');
    const ttlSeconds = this.resolveTtlSeconds(input.tenantId || null);
    const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
    const hash = this.hash(rawToken);

    const record: PersistedRecord = {
      userId: input.userId,
      tenantId: input.tenantId ?? '',
      jti: input.jti,
      family,
      expiresAt,
    };

    await this.cache.setex(REFRESH_TOKEN_KEYS.active(hash), ttlSeconds, JSON.stringify(record));
    await this.cache.setex(REFRESH_TOKEN_KEYS.member(family, hash), ttlSeconds, '1');

    return { rawToken, family, expiresAt };
  }

  async consume(rawToken: string): Promise<ConsumedRefreshToken> {
    if (!rawToken) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const hash = this.hash(rawToken);

    // Atomic GET / DEL / DEL / SETEX via Lua.
    // Redis serialises EVAL scripts, so two concurrent `consume()` calls
    // race-replay deterministically: exactly one observes the active row
    // and wins, the other sees null and falls through to the reuse-
    // detection branch below.
    const now = String(Math.floor(Date.now() / 1000));
    // W5B-LEGACY-KEYS: a token issued before W5b is still under the untagged layout.
    const raw = (await this.consumeIn(REFRESH_TOKEN_KEYS, hash, now)) ?? (await this.consumeIn(LEGACY_REFRESH_TOKEN_KEYS, hash, now));

    if (raw === null) {
      // Either the token is unknown/expired, OR it was consumed earlier
      // (by this call's loser sibling, by a previous flip, or by an
      // attacker replay). The consumed-marker pins the family we need
      // to revoke.
      const reusedFamily =
        (await this.cache.get(REFRESH_TOKEN_KEYS.consumed(hash))) ??
        // W5B-LEGACY-KEYS
        (await this.cache.get(LEGACY_REFRESH_TOKEN_KEYS.consumed(hash)));
      if (reusedFamily) {
        this.logger.warn({
          message: 'Refresh token reuse detected — revoking entire family (RFC 6749 §10.4)',
          family: reusedFamily,
        });
        await this.revokeFamily(reusedFamily);
      }
      throw new UnauthorizedException('Invalid refresh token');
    }

    let record: PersistedRecord;
    try {
      record = JSON.parse(raw) as PersistedRecord;
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    return {
      userId: record.userId,
      tenantId: record.tenantId,
      jti: record.jti,
      family: record.family,
    };
  }

  async revokeFamily(family: string): Promise<void> {
    if (!family) return;

    // Uses non-blocking `SCAN` (cursor iteration) rather than blocking
    // `KEYS`. The naive implementation would call
    // `cache.keys(pattern)`, which Redis services as O(N) over the
    // entire keyspace and BLOCKS the server thread for the duration —
    // a 1M-key store can stall every other Redis client for tens of
    // milliseconds. `scan()` walks the keyspace in 200-key chunks via
    // cursor without holding the lock.
    const memberPrefix = `${REFRESH_TOKEN_FAMILY_KEY_PREFIX}${family}:`;
    const memberKeys = await this.cache.scan(`${memberPrefix}*`);
    if (memberKeys.length === 0) return;

    // The member suffix is `{<sha>}` (W5b) or a bare `<sha>` (W5B-LEGACY-KEYS); both layouts'
    // active rows go. `delMany` deletes per Cluster slot.
    const tokenKeys: string[] = [];
    for (const memberKey of memberKeys) {
      const hash = memberKey.substring(memberPrefix.length).replace(/^\{(.*)\}$/, '$1');
      tokenKeys.push(REFRESH_TOKEN_KEYS.active(hash), LEGACY_REFRESH_TOKEN_KEYS.active(hash));
    }
    await this.cache.delMany([...memberKeys, ...tokenKeys]);
  }

  /**
   * Run the consume script against one key layout. The family is read first so the member key can
   * be declared in KEYS (a Cluster routes a script by its declared keys). `null` = no active row.
   */
  private async consumeIn(layout: RefreshTokenKeyLayout, hash: string, now: string): Promise<string | null> {
    const pre = await this.cache.get(layout.active(hash));
    if (pre === null) return null;
    const family = familyOf(pre);
    return (await this.cache.eval(
      REFRESH_TOKEN_CONSUME_LUA,
      3,
      layout.active(hash),
      layout.consumed(hash),
      layout.member(family, hash),
      family,
      now,
    )) as string | null;
  }

  private hash(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

}

/** The family named by a persisted record, or `''` when it is unreadable (the script then drops it as corrupt). */
function familyOf(raw: string): string {
  try {
    const record = JSON.parse(raw) as { family?: unknown };
    return typeof record.family === 'string' ? record.family : '';
  } catch {
    return '';
  }
}
