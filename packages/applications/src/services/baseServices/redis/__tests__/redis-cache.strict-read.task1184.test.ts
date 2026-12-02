/**
 * TASK-1184 W8 E6 — `getStrict`: the read an OWNERSHIP check uses.
 *
 * `get()` is fail-soft (disconnected or a failed command reads as `null`), which is right for a
 * cache but wrong for an authorization record: a stream session whose binding could not be READ
 * answered 404 for a live session during a Valkey restart (lab E-18 §17 test ii). `getStrict`
 * keeps `null` for "read, and absent" and throws `CacheStoreUnavailableError` for every outage.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('ioredis', () => ({ default: vi.fn() }));

import Redis from 'ioredis';
import { CacheStoreUnavailableError, RedisCacheService, isCacheStoreUnavailableError } from '../redis-cache.service';
import { standaloneRedisSpec } from '../connection/redis-connection-spec';

const config = {
  isRedisConfigured: vi.fn().mockReturnValue(true),
  getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: 'x' })),
};

function mockRedis() {
  const instance: Record<string, unknown> = {
    on: vi.fn().mockReturnThis(),
    once: vi.fn().mockImplementation((event: string, cb: () => void) => {
      if (event === 'ready') setImmediate(cb);
      return instance;
    }),
    quit: vi.fn().mockResolvedValue('OK'),
    get: vi.fn().mockResolvedValue('v'),
  };
  return instance as Record<string, ReturnType<typeof vi.fn>> & typeof instance;
}

async function build(opts: { connect: boolean }) {
  const redis = mockRedis();
  vi.mocked(Redis).mockImplementation(function () {
    return redis;
  } as never);
  const service = new RedisCacheService(config as never);
  await service.onModuleInit();
  const listener = (event: string) => (redis.on as ReturnType<typeof vi.fn>).mock.calls.find(([e]) => e === event)?.[1] as () => void;
  if (opts.connect) listener('connect')();
  return { service, redis, listener };
}

describe('RedisCacheService.getStrict (TASK-1184 W8 E6)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the stored value', async () => {
    const { service, redis } = await build({ connect: true });
    await expect(service.getStrict('k')).resolves.toBe('v');
    expect(redis.get).toHaveBeenCalledWith('k');
  });

  it('returns null for a key that was read and is absent (a miss is not an outage)', async () => {
    const { service, redis } = await build({ connect: true });
    redis.get.mockResolvedValueOnce(null);
    await expect(service.getStrict('k')).resolves.toBeNull();
  });

  it('throws CacheStoreUnavailableError while the client is not connected — and sends no command', async () => {
    const { service, redis } = await build({ connect: false });
    const error = await service.getStrict('k').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CacheStoreUnavailableError);
    expect(isCacheStoreUnavailableError(error)).toBe(true);
    expect(redis.get).not.toHaveBeenCalled();
  });

  it('throws CacheStoreUnavailableError after the connection closed', async () => {
    const { service, listener } = await build({ connect: true });
    listener('close')();
    await expect(service.getStrict('k')).rejects.toBeInstanceOf(CacheStoreUnavailableError);
  });

  it('throws CacheStoreUnavailableError on a LOADING reply (the dataset is still loading)', async () => {
    const { service, redis } = await build({ connect: true });
    redis.get.mockRejectedValueOnce(new Error('LOADING Valkey is loading the dataset in memory'));
    const error = (await service.getStrict('k').catch((e: unknown) => e)) as CacheStoreUnavailableError;
    expect(error).toBeInstanceOf(CacheStoreUnavailableError);
    expect(error.message).not.toContain('k'); // the key (a session id) never rides on the error
  });

  it('throws CacheStoreUnavailableError when the command fails or exhausts its retries', async () => {
    const { service, redis } = await build({ connect: true });
    redis.get.mockRejectedValueOnce(
      Object.assign(new Error('Reached the max retries per request limit (which is 2).'), { name: 'MaxRetriesPerRequestError' }),
    );
    await expect(service.getStrict('k')).rejects.toBeInstanceOf(CacheStoreUnavailableError);
  });

  it('leaves get() fail-soft: the same outage still reads as null there', async () => {
    const { service, redis } = await build({ connect: true });
    redis.get.mockRejectedValueOnce(new Error('LOADING'));
    await expect(service.get('k')).resolves.toBeNull();
  });

  it('throws when Redis is not configured at all (no client)', async () => {
    const service = new RedisCacheService({ isRedisConfigured: () => false } as never);
    await service.onModuleInit();
    await expect(service.getStrict('k')).rejects.toBeInstanceOf(CacheStoreUnavailableError);
  });

  it('isCacheStoreUnavailableError recognises the error by name across module copies, and nothing else', () => {
    const foreign = Object.assign(new Error('x'), { name: 'CacheStoreUnavailableError' });
    expect(isCacheStoreUnavailableError(foreign)).toBe(true);
    expect(isCacheStoreUnavailableError(new Error('redis down'))).toBe(false);
    expect(isCacheStoreUnavailableError(null)).toBe(false);
  });
});
