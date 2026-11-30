/**
 * TASK-1170 (F-9) — `llen`, `lrange`, `hmget` on the cache service, for the stt_batch queue reader.
 *
 * `llen` answers `null` (unknown) rather than `0` when Redis is absent or the call fails: a queue
 * depth of 0 is a measurement, and an outage must not read as "nothing waiting".
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('ioredis', () => ({ default: vi.fn() }));

import Redis from 'ioredis';
import { RedisCacheService } from '../redis-cache.service';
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
    llen: vi.fn().mockResolvedValue(3),
    lrange: vi.fn().mockResolvedValue(['a', 'b']),
    hmget: vi.fn().mockResolvedValue(['{"x":1}', null]),
  };
  return instance as Record<string, ReturnType<typeof vi.fn>> & typeof instance;
}

async function connected() {
  const redis = mockRedis();
  vi.mocked(Redis).mockImplementation(function () {
    return redis;
  } as never);
  const service = new RedisCacheService(config as never);
  await service.onModuleInit();
  // The 'connect' listener flips `connected`; fire it.
  const onConnect = (redis.on as ReturnType<typeof vi.fn>).mock.calls.find(([e]) => e === 'connect')?.[1] as () => void;
  onConnect();
  return { service, redis };
}

describe('RedisCacheService list/hash reads (TASK-1170)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('llen returns the list length', async () => {
    const { service, redis } = await connected();
    expect(await service.llen('dramatiq:stt_batch')).toBe(3);
    expect(redis.llen).toHaveBeenCalledWith('dramatiq:stt_batch');
  });

  it('lrange returns the slice', async () => {
    const { service, redis } = await connected();
    expect(await service.lrange('dramatiq:stt_batch', 0, 99)).toEqual(['a', 'b']);
    expect(redis.lrange).toHaveBeenCalledWith('dramatiq:stt_batch', 0, 99);
  });

  it('hmget returns one value per field, null for a missing field', async () => {
    const { service, redis } = await connected();
    expect(await service.hmget('dramatiq:stt_batch.msgs', ['a', 'b'])).toEqual(['{"x":1}', null]);
    expect(redis.hmget).toHaveBeenCalledWith('dramatiq:stt_batch.msgs', 'a', 'b');
  });

  it('hmget with no fields makes no call', async () => {
    const { service, redis } = await connected();
    expect(await service.hmget('h', [])).toEqual([]);
    expect(redis.hmget).not.toHaveBeenCalled();
  });

  it('a failing call degrades: llen null, lrange [], hmget all-null', async () => {
    const { service, redis } = await connected();
    redis.llen.mockRejectedValue(new Error('boom'));
    redis.lrange.mockRejectedValue(new Error('boom'));
    redis.hmget.mockRejectedValue(new Error('boom'));
    expect(await service.llen('k')).toBeNull();
    expect(await service.lrange('k', 0, 1)).toEqual([]);
    expect(await service.hmget('h', ['a', 'b'])).toEqual([null, null]);
  });

  it('disconnected: llen null, lrange [], hmget all-null — never throws', async () => {
    const service = new RedisCacheService(undefined);
    await service.onModuleInit();
    expect(await service.llen('k')).toBeNull();
    expect(await service.lrange('k', 0, 1)).toEqual([]);
    expect(await service.hmget('h', ['a'])).toEqual([null]);
  });
});
