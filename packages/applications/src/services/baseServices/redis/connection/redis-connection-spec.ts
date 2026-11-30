/**
 * TASK-1184 W1 (OD-7) — the ONE structured Redis connection spec.
 *
 * Every Redis client in the gateway is built from this spec through the role
 * factories in `./redis-client.factory`; nothing else reads `REDIS_*` env.
 * The Python services read the SAME variables through `hope_env.redis`.
 *
 * It is transport bootstrap (rule 00: env is the bootstrap floor), so it is env,
 * and it is kept minimal:
 *
 * | Variable              | Meaning                                                             |
 * |-----------------------|---------------------------------------------------------------------|
 * | `REDIS_MODE`          | `standalone` (default when unset) · `sentinel` · `cluster`          |
 * | `REDIS_HOST/PORT`     | standalone address — today's variables, unchanged                   |
 * | `REDIS_ENDPOINTS`     | `host:port,host:port` — Sentinel nodes (sentinel) or seeds (cluster) |
 * | `REDIS_SENTINEL_NAME` | the Sentinel master set name (sentinel only, required, no default)  |
 * | `REDIS_SENTINEL_USERNAME` | Sentinel ACL user (sentinel only; unset = password-only AUTH)   |
 * | `REDIS_TLS`           | `true`/`1` → TLS to data nodes AND Sentinels                        |
 * | `REDIS_NAT_MAP`       | `from:port=to:port,...` — announced address → reachable address     |
 *
 * Passwords are NOT read here: `REDIS_PASS` and `REDIS_SENTINEL_PASS` come from
 * the secret path (`SecretsService`, Vault → env fallback) and are passed in.
 *
 * Backward compatibility: with `REDIS_MODE` unset the spec is exactly today's
 * `{REDIS_HOST, REDIS_PORT, REDIS_PASS}`, so dev and prod need no manifest change.
 */

export const REDIS_MODES = ['standalone', 'sentinel', 'cluster'] as const;
export type RedisMode = (typeof REDIS_MODES)[number];

export interface RedisEndpoint {
  host: string;
  port: number;
}

/** Announced `host:port` → the address this process can actually reach. */
export type RedisNatMap = Record<string, RedisEndpoint>;

export interface RedisConnectionSpec {
  mode: RedisMode;
  /** standalone: exactly one data node · sentinel: the Sentinels · cluster: seed nodes. */
  endpoints: RedisEndpoint[];
  /** Sentinel master set name (sentinel only). */
  sentinelName?: string;
  /** Data-node password (`REDIS_PASS`, secret path). */
  password?: string;
  /** Sentinel ACL username (`REDIS_SENTINEL_USERNAME`, sentinel only). Unset = AUTH as `default`. */
  sentinelUsername?: string;
  /** Sentinel password (`REDIS_SENTINEL_PASS`, secret path, sentinel only). */
  sentinelPassword?: string;
  tls: boolean;
  natMap?: RedisNatMap;
}

/** The env subset the spec reads. Values are raw strings, as in `process.env`. */
export interface RedisSpecEnv {
  REDIS_MODE?: string;
  REDIS_HOST?: string;
  REDIS_PORT?: string;
  REDIS_ENDPOINTS?: string;
  REDIS_SENTINEL_NAME?: string;
  REDIS_SENTINEL_USERNAME?: string;
  REDIS_TLS?: string;
  REDIS_NAT_MAP?: string;
}

/** Secrets resolved on the secret path, never read from env here. */
export interface RedisSpecSecrets {
  password?: string;
  sentinelPassword?: string;
}

/** Every env variable the spec owns — mirrored in `turbo.json#globalEnv`. */
export const REDIS_SPEC_ENV_VARS = [
  'REDIS_MODE',
  'REDIS_HOST',
  'REDIS_PORT',
  'REDIS_ENDPOINTS',
  'REDIS_SENTINEL_NAME',
  'REDIS_SENTINEL_USERNAME',
  'REDIS_TLS',
  'REDIS_NAT_MAP',
] as const;

export class RedisConnectionSpecError extends Error {
  constructor(message: string) {
    super(`Invalid Redis connection spec: ${message}`);
    this.name = 'RedisConnectionSpecError';
  }
}

const DEFAULT_STANDALONE_HOST = 'localhost';
const DEFAULT_REDIS_PORT = 6379;
const DEFAULT_SENTINEL_PORT = 26379;
const TRUTHY = new Set(['true', '1']);
/** `PLACEHOLDER_SECRET` (`common/internal-service-headers.ts`): the unfilled `.env.sample` value, i.e. absent. */
const UNFILLED_SECRET = 'CHANGE_ME';

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** A secret, or undefined when empty or still the unfilled placeholder. */
function filledSecret(value: string | undefined): string | undefined {
  const v = nonEmpty(value);
  return v === UNFILLED_SECRET ? undefined : v;
}

function parsePort(raw: string, where: string): number {
  const port = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new RedisConnectionSpecError(`${where}: port "${raw}" must be an integer in 1..65535`);
  }
  return port;
}

function parseEndpoint(raw: string, defaultPort: number, where: string): RedisEndpoint {
  const entry = raw.trim();
  const idx = entry.lastIndexOf(':');
  if (idx === -1) {
    if (!entry) throw new RedisConnectionSpecError(`${where}: empty endpoint`);
    return { host: entry, port: defaultPort };
  }
  const host = entry.slice(0, idx).trim();
  if (!host) throw new RedisConnectionSpecError(`${where}: endpoint "${entry}" has no host`);
  return { host, port: parsePort(entry.slice(idx + 1), where) };
}

function parseEndpointList(raw: string | undefined, defaultPort: number): RedisEndpoint[] {
  const list = nonEmpty(raw);
  if (!list) return [];
  return list
    .split(',')
    .filter((part) => part.trim().length > 0)
    .map((part) => parseEndpoint(part, defaultPort, 'REDIS_ENDPOINTS'));
}

function parseNatMap(raw: string | undefined): RedisNatMap | undefined {
  const value = nonEmpty(raw);
  if (!value) return undefined;
  const map: RedisNatMap = {};
  for (const pair of value.split(',')) {
    if (!pair.trim()) continue;
    const [from, to, ...rest] = pair.split('=');
    if (!from?.trim() || !to?.trim() || rest.length > 0 || !from.includes(':')) {
      throw new RedisConnectionSpecError(`REDIS_NAT_MAP: entry "${pair.trim()}" must be "fromHost:port=toHost:port"`);
    }
    const source = parseEndpoint(from, DEFAULT_REDIS_PORT, 'REDIS_NAT_MAP');
    map[`${source.host}:${source.port}`] = parseEndpoint(to, DEFAULT_REDIS_PORT, 'REDIS_NAT_MAP');
  }
  return Object.keys(map).length > 0 ? map : undefined;
}

function parseMode(raw: string | undefined): RedisMode {
  const value = nonEmpty(raw)?.toLowerCase();
  if (!value) return 'standalone';
  if ((REDIS_MODES as readonly string[]).includes(value)) return value as RedisMode;
  throw new RedisConnectionSpecError(`REDIS_MODE "${raw}" must be one of ${REDIS_MODES.join(', ')}`);
}

/**
 * Build the spec from env + secret-path values. Throws
 * {@link RedisConnectionSpecError} on any inconsistency — a misconfigured
 * topology fails at boot, it never silently falls back to standalone.
 */
export function parseRedisConnectionSpec(env: RedisSpecEnv, secrets: RedisSpecSecrets = {}): RedisConnectionSpec {
  const mode = parseMode(env.REDIS_MODE);
  const tls = TRUTHY.has(nonEmpty(env.REDIS_TLS)?.toLowerCase() ?? '');
  const password = nonEmpty(secrets.password);

  if (mode === 'standalone') {
    const host = nonEmpty(env.REDIS_HOST) ?? DEFAULT_STANDALONE_HOST;
    const rawPort = nonEmpty(env.REDIS_PORT);
    const port = rawPort ? parsePort(rawPort, 'REDIS_PORT') : DEFAULT_REDIS_PORT;
    return withOptional({ mode, endpoints: [{ host, port }], tls }, { password });
  }

  const endpoints = parseEndpointList(env.REDIS_ENDPOINTS, mode === 'sentinel' ? DEFAULT_SENTINEL_PORT : DEFAULT_REDIS_PORT);
  if (endpoints.length === 0) {
    throw new RedisConnectionSpecError(`REDIS_ENDPOINTS is required when REDIS_MODE=${mode}`);
  }
  const natMap = parseNatMap(env.REDIS_NAT_MAP);

  if (mode === 'sentinel') {
    const sentinelName = nonEmpty(env.REDIS_SENTINEL_NAME);
    if (!sentinelName) {
      throw new RedisConnectionSpecError('REDIS_SENTINEL_NAME is required when REDIS_MODE=sentinel');
    }
    return withOptional(
      { mode, endpoints, tls },
      {
        sentinelName,
        password,
        sentinelUsername: nonEmpty(env.REDIS_SENTINEL_USERNAME),
        sentinelPassword: filledSecret(secrets.sentinelPassword),
        natMap,
      },
    );
  }

  return withOptional({ mode, endpoints, tls }, { password, natMap });
}

/** Today's single-address shape as a spec — scripts and tests. */
export function standaloneRedisSpec(address: { host: string; port: number; password?: string; tls?: boolean }): RedisConnectionSpec {
  return withOptional(
    { mode: 'standalone', endpoints: [{ host: address.host, port: address.port }], tls: address.tls ?? false },
    { password: nonEmpty(address.password) },
  );
}

/** A log-safe description of the target (no secret ever). */
export function describeRedisTarget(spec: RedisConnectionSpec): {
  mode: RedisMode;
  endpoints: string;
  sentinelName?: string;
  tls: boolean;
} {
  return withOptional(
    { mode: spec.mode, endpoints: spec.endpoints.map((e) => `${e.host}:${e.port}`).join(','), tls: spec.tls },
    { sentinelName: spec.sentinelName },
  );
}

/** Attach only the defined optional fields, so equality checks see no `undefined` keys. */
function withOptional<T extends object, O extends Record<string, unknown>>(base: T, optional: O): T & Partial<O> {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) out[key] = value;
  }
  return out as T & Partial<O>;
}
