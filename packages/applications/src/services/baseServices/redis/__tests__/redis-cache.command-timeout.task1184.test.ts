/**
 * TASK-1184 W8 F7 (OD-W7-45, lab E-8) — a dead link that never closes.
 *
 * A gateway partitioned from Valkey keeps its socket: no `close`, no `error`, so the cache stayed
 * "connected" and every command hung. With the `command` role's per-command deadline a command now
 * rejects with ioredis' "Command timed out". The cache then:
 *  - surfaces it on the STRICT read as `CacheStoreUnavailableError` (→ 503 + Retry-After / WS 1013);
 *  - treats the link as dead: it stops reporting connected and recycles the socket, so the fail-soft
 *    reads short-circuit instead of each waiting out a deadline, the ticket-store probe
 *    (`isConnected`) answers "unavailable" (WS 1013, not 4401), and the normal reconnect brings the
 *    cache back the moment the network does.
 * `ping()` is the readiness probe's view of the same link.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('ioredis', () => ({ default: vi.fn() }));

import Redis from 'ioredis';
import { CacheStoreUnavailableError, RedisCacheService } from '../redis-cache.service';
import { standaloneRedisSpec } from '../connection/redis-connection-spec';

const config = {
  isRedisConfigured: vi.fn().mockReturnValue(true),
  getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: 'x' })),
};

const timedOut = () => new Error('Command timed out');

function mockRedis() {
  const instance: Record<string, unknown> = {
    on: vi.fn().mockReturnThis(),
    once: vi.fn().mockImplementation((event: string, cb: () => void) => {
      if (event === 'ready') setImmediate(cb);
      return instance;
    }),
    quit: vi.fn().mockResolvedValue('OK'),
    disconnect: vi.fn(),
    get: vi.fn().mockResolvedValue('v'),
    ping: vi.fn().mockResolvedValue('PONG'),
  };
  return instance as Record<string, ReturnType<typeof vi.fn>> & typeof instance;
}

async function build() {
  const redis = mockRedis();
  vi.mocked(Redis).mockImplementation(function () {
    return redis;
  } as never);
  const service = new RedisCacheService(config as never);
  await service.onModuleInit();
  const listener = (event: string) => (redis.on as ReturnType<typeof vi.fn>).mock.calls.find(([e]) => e === event)?.[1] as () => void;
  listener('ready')();
  return { service, redis, listener };
}

describe('RedisCacheService — command timeout on a dead link (TASK-1184 W8 F7)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('getStrict maps a timed-out command to CacheStoreUnavailableError (command_timeout)', async () => {
    const { service, redis } = await build();
    redis.get.mockRejectedValueOnce(timedOut());
    const error = (await service.getStrict('k').catch((e: unknown) => e)) as CacheStoreUnavailableError;
    expect(error).toBeInstanceOf(CacheStoreUnavailableError);
    expect(error.reason).toBe('command_timeout');
  });

  it('a timed-out command marks the store unavailable and recycles the socket (reconnect)', async () => {
    const { service, redis } = await build();
    redis.get.mockRejectedValueOnce(timedOut());
    await service.getStrict('k').catch(() => undefined);
    expect(service.isConnected()).toBe(false);
    expect(redis.disconnect).toHaveBeenCalledWith(true);
    // The next strict read fails fast, without sending a command into the dead link.
    redis.get.mockClear();
    await expect(service.getStrict('k')).rejects.toBeInstanceOf(CacheStoreUnavailableError);
    expect(redis.get).not.toHaveBeenCalled();
  });

  it('a FAIL-SOFT read that times out (e.g. the ticket GET) still returns null but recycles the dead link', async () => {
    const { service, redis } = await build();
    redis.get.mockRejectedValueOnce(timedOut());

    await expect(service.get('k')).resolves.toBeNull();

    expect(service.isConnected()).toBe(false);
    expect(redis.disconnect).toHaveBeenCalledWith(true);
  });

  it('a command that fails for another reason does NOT recycle the connection', async () => {
    const { service, redis } = await build();
    redis.get.mockRejectedValueOnce(new Error('LOADING Redis is loading the dataset in memory'));
    const error = (await service.getStrict('k').catch((e: unknown) => e)) as CacheStoreUnavailableError;
    expect(error.reason).toBe('command_failed');
    expect(service.isConnected()).toBe(true);
    expect(redis.disconnect).not.toHaveBeenCalled();
  });

  it('the reconnect after the partition heals brings the store back', async () => {
    const { service, redis, listener } = await build();
    redis.get.mockRejectedValueOnce(timedOut());
    await service.getStrict('k').catch(() => undefined);
    listener('ready')();
    expect(service.isConnected()).toBe(true);
    await expect(service.getStrict('k')).resolves.toBe('v');
  });

  describe('ping()', () => {
    it('is true on PONG', async () => {
      const { service } = await build();
      await expect(service.ping()).resolves.toBe(true);
    });

    it('is false while not connected — and sends nothing', async () => {
      const { service, redis, listener } = await build();
      listener('close')();
      await expect(service.ping()).resolves.toBe(false);
      expect(redis.ping).not.toHaveBeenCalled();
    });

    it('is false on a timed-out PING, which also recycles the dead link', async () => {
      const { service, redis } = await build();
      redis.ping.mockRejectedValueOnce(timedOut());
      await expect(service.ping()).resolves.toBe(false);
      expect(service.isConnected()).toBe(false);
      expect(redis.disconnect).toHaveBeenCalledWith(true);
    });

    it('is false on any other failure, without recycling', async () => {
      const { service, redis } = await build();
      redis.ping.mockRejectedValueOnce(new Error('LOADING'));
      await expect(service.ping()).resolves.toBe(false);
      expect(redis.disconnect).not.toHaveBeenCalled();
    });

    it('is false when Redis is not configured (no client)', async () => {
      const service = new RedisCacheService({ isRedisConfigured: () => false } as never);
      await service.onModuleInit();
      await expect(service.ping()).resolves.toBe(false);
    });
  });
});
