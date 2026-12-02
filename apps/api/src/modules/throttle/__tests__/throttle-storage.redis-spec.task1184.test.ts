/**
 * TASK-1184 W2b — the throttler's Redis client comes from the ONE connection spec (W1, §5.2).
 *
 * It was the last gateway site building its own client from `REDIS_URL` / `REDIS_HOST`, which can
 * only describe one standalone node: under Sentinel it kept writing to whichever node the URL
 * named (a demoted primary after a failover), and under Cluster it could not route at all. Now it
 * takes the `command`-role client from the W1 factory, so a topology change is a spec change. Its
 * Lua keys are already hash-tagged by the library (`{<key>:<throttler>}:hits|blocked`).
 */
import { ThrottlerStorageService } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import Redis, { Cluster } from 'ioredis';
import { afterEach, describe, expect, it } from 'vitest';
import { COMMAND_MAX_RETRIES_PER_REQUEST, reconnectOnReadOnly, standaloneRedisSpec, type RedisConnectionSpec } from '@arcaai/applications';
import { createThrottlerBackend } from '../throttle.module';

const configFor = (spec: RedisConnectionSpec | null) =>
  ({
    isRedisConfigured: () => spec !== null,
    getRedisConnectionSpec: () => {
      if (!spec) throw new Error('not configured');
      return spec;
    },
  }) as never;

const opened: Array<Redis | Cluster> = [];
const backendOf = (spec: RedisConnectionSpec | null) => {
  const backend = createThrottlerBackend(configFor(spec));
  if (backend instanceof ThrottlerStorageRedisService) opened.push(backend.redis);
  return backend;
};

afterEach(() => {
  for (const client of opened.splice(0)) client.disconnect();
});

describe('createThrottlerBackend — the throttler on the W1 connection spec', () => {
  it('standalone: Redis storage over the factory’s `command`-role client (finite retries, READONLY reconnect)', () => {
    const backend = backendOf(standaloneRedisSpec({ host: '127.0.0.1', port: 1 }));
    expect(backend).toBeInstanceOf(ThrottlerStorageRedisService);
    const client = (backend as ThrottlerStorageRedisService).redis as Redis;
    // Handed over as a CLIENT (the library's `instanceof` check), not re-read as options.
    expect(client).toBeInstanceOf(Redis);
    expect(client.options.connectionName).toBe('hope-throttler');
    expect(client.options.maxRetriesPerRequest).toBe(COMMAND_MAX_RETRIES_PER_REQUEST);
    expect(client.options.reconnectOnError).toBe(reconnectOnReadOnly);
  });

  it('sentinel: the client resolves the primary through the sentinels, never a fixed node', () => {
    const spec: RedisConnectionSpec = {
      ...standaloneRedisSpec({ host: '127.0.0.1', port: 1 }),
      mode: 'sentinel',
      endpoints: [
        { host: '127.0.0.1', port: 2 },
        { host: '127.0.0.1', port: 3 },
      ],
      sentinelName: 'hope-primary',
    };
    const client = (backendOf(spec) as ThrottlerStorageRedisService).redis as Redis;
    expect(client.options.sentinels).toEqual([
      { host: '127.0.0.1', port: 2 },
      { host: '127.0.0.1', port: 3 },
    ]);
    expect(client.options.name).toBe('hope-primary');
  });

  it('cluster: the storage holds an ioredis Cluster', () => {
    const spec: RedisConnectionSpec = { ...standaloneRedisSpec({ host: '127.0.0.1', port: 1 }), mode: 'cluster' };
    const client = (backendOf(spec) as ThrottlerStorageRedisService).redis;
    expect(client).toBeInstanceOf(Cluster);
  });

  it('no Redis configured (or no config at all): the in-memory storage', () => {
    expect(createThrottlerBackend(configFor(null))).toBeInstanceOf(ThrottlerStorageService);
    expect(createThrottlerBackend(undefined)).toBeInstanceOf(ThrottlerStorageService);
  });
});
