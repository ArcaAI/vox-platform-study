// TASK-1184 W1 (OD-7) — the Redis connection spec beyond the bootstrap floor.
//
// Tier `env` (transport bootstrap, rule 00) but NOT the floor: a default standalone
// deployment needs none of these — `redis.host`/`redis.port` (floor) plus the
// `redis.pass` secret are today's whole contract, and an unset `REDIS_MODE` keeps it.
// They are read by `ConfigService` → `parseRedisConnectionSpec` (TS) and by
// `hope_env.redis.redis_spec_from_env` (Python), so both runtimes parse the SAME
// variables. The Sentinel password is a platform secret (`redis.sentinelPass`).

import { EDITABLE_BY_NONE, SettingDescriptor } from '../registry.types';

/** An `env`-tier, deploy-time value (same field semantics as the bootstrap floor). */
function envTopology(
  key: string,
  dataType: SettingDescriptor['dataType'],
  label: string,
  description: string,
  defaultValue?: unknown,
): SettingDescriptor {
  return {
    key,
    tier: 'env',
    dataType,
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: EDITABLE_BY_NONE,
    failMode: 'open-to-default',
    category: 'Data Plane',
    label,
    description,
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
  };
}

export const REDIS_TOPOLOGY_SETTINGS: SettingDescriptor[] = [
  {
    ...envTopology(
      'redis.mode',
      'enum',
      'Redis topology',
      "Redis topology: `standalone` | `sentinel` | `cluster`. Unset = `standalone` from `REDIS_HOST`/`REDIS_PORT` (gateway) or each service's Redis URL (Python). Sentinel is what Profile M deploys (TASK-1184 OD-22); cluster runs in the lab only.",
      'standalone',
    ),
    sampleValue: 'standalone',
  },
  envTopology(
    'redis.endpoints',
    'string',
    'Redis endpoints',
    'Comma-separated `host:port` list: the Sentinels (`REDIS_MODE=sentinel`, default port 26379) or the seed nodes (`REDIS_MODE=cluster`, default port 6379). Required in those modes; ignored in standalone.',
  ),
  envTopology(
    'redis.sentinelName',
    'string',
    'Redis Sentinel master name',
    'The Sentinel master set name. Required when `REDIS_MODE=sentinel` (no default: a wrong name silently reaches nothing).',
  ),
  envTopology(
    'redis.sentinelUsername',
    'string',
    'Redis Sentinel username',
    'The ACL user the clients authenticate to the Sentinels as, with the Sentinel password (`REDIS_MODE=sentinel` only). Set it when the Sentinels disable the `default` user (valkey-helm: `sentinel`). Unset = password-only AUTH as `default`.',
  ),
  envTopology(
    'redis.tls',
    'boolean',
    'Redis TLS',
    'TLS to the Redis data nodes AND (sentinel mode) the Sentinels. `true`/`1` enables it; a `rediss://` service URL also enables it on the Python side.',
    false,
  ),
  envTopology(
    'redis.natMap',
    'string',
    'Redis NAT map',
    'Optional `announcedHost:port=reachableHost:port,...` map for sentinel/cluster nodes that announce an address this process cannot reach (lab NAT, a cluster behind NodePorts).',
  ),
];
