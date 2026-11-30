/**
 * TASK-1184 W2d (E-4 §6.2) — the gateway cache client reconnects forever.
 *
 * E-4: `RedisCacheService` built its client with a `retryStrategy` that returned `null` after 3
 * retries, which ends an ioredis client for good. After ~20 s of Redis outage every `get` returned
 * null and every write was a no-op — so every stream ticket was "invalid" and every new STT/TTS
 * socket closed 4401 until `hope-api` restarted. The same happened when Redis was down at BOOT:
 * the 5 s connect wait failed and the client was dropped.
 *
 * Now the client is the W1 `command` role as built (ioredis' own capped reconnect, which never
 * gives up), and a client that is not up yet is kept: the cache serves again the moment it is.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('ioredis', () => ({ default: vi.fn() }));

import Redis from 'ioredis';
import type { RedisOptions } from 'ioredis';
import { CACHE_CONNECT_TIMEOUT_MS, RedisCacheService } from '../redis-cache.service';
import { standaloneRedisSpec } from '../connection/redis-connection-spec';
import type { IConfigService } from '../../_meta/config';

class FakeRedis extends EventEmitter {
  static last: FakeRedis;
  options: RedisOptions;
  store = new Map<string, string>();
  constructor(options: RedisOptions) {
    super();
    this.options = options;
    FakeRedis.last = this;
  }
  get = vi.fn(async (key: string) => this.store.get(key) ?? null);
  set = vi.fn(async (key: string, value: string) => {
    this.store.set(key, value);
    return 'OK';
  });
  quit = vi.fn(async () => 'OK');
  /** The socket came (back) up: ioredis emits `connect`, then `ready` after the ready check. */
  up() {
    this.emit('connect');
    this.emit('ready');
  }
  down() {
    this.emit('error', new Error('connect ECONNREFUSED'));
    this.emit('close');
    this.emit('reconnecting');
  }
}

const config = () =>
  ({
    isRedisConfigured: vi.fn().mockReturnValue(true),
    getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379, password: 'x' })),
    getConfiguration: vi.fn().mockReturnValue({}),
  }) as unknown as IConfigService;

/** The delay ioredis would wait before reconnect attempt `times`: its default when none is set. */
const reconnectDelay = (options: RedisOptions, times: number): number | null | void =>
  options.retryStrategy ? options.retryStrategy(times) : Math.min(times * 50, 2000);

describe('RedisCacheService — TASK-1184 W2d reconnect (E-4 §6.2)', () => {
  let service: RedisCacheService;

  beforeEach(() => {
    // A `function`, not an arrow: the factory calls it with `new`.
    (Redis as unknown as Mock).mockImplementation(function (options: RedisOptions) {
      return new FakeRedis(options);
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('never gives up reconnecting, with a capped backoff', async () => {
    service = new RedisCacheService(config());
    const init = service.onModuleInit();
    FakeRedis.last.up();
    await init;

    const delays = [1, 2, 3, 4, 5, 20, 100, 10_000].map((times) => reconnectDelay(FakeRedis.last.options, times));
    for (const delay of delays) expect(typeof delay).toBe('number');
    expect(Math.max(...(delays as number[]))).toBeLessThanOrEqual(2000);
  });

  it('serves again after an outage: reads null while down, the stored value once back', async () => {
    service = new RedisCacheService(config());
    const init = service.onModuleInit();
    FakeRedis.last.up();
    await init;
    await service.set('stt:ticket:abc', '{"sid":"s1"}');

    const client = FakeRedis.last;
    client.down();
    for (let i = 0; i < 50; i++) client.emit('reconnecting');
    expect(await service.get('stt:ticket:abc')).toBeNull();

    client.up();
    expect(service.isConnected()).toBe(true);
    expect(await service.get('stt:ticket:abc')).toBe('{"sid":"s1"}');
  });

  it('Redis down at boot: the client is kept, and the cache serves once Redis comes up', async () => {
    vi.useFakeTimers();
    service = new RedisCacheService(config());
    const init = service.onModuleInit();
    const client = FakeRedis.last;
    client.emit('error', new Error('connect ECONNREFUSED'));
    await vi.advanceTimersByTimeAsync(6_000);
    await init;
    expect(service.isConnected()).toBe(false);

    client.up();
    expect(service.isConnected()).toBe(true);
    await service.set('k', 'v');
    expect(await service.get('k')).toBe('v');
    expect(Redis as unknown as Mock).toHaveBeenCalledTimes(1);
  });
});

describe('RedisCacheService — TASK-1184 W2e connect timeout (E-4 A/B/C, OD-W7-19)', () => {
  beforeEach(() => {
    (Redis as unknown as Mock).mockImplementation(function (options: RedisOptions) {
      return new FakeRedis(options);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('gives up a hung connect attempt within 2 s, so a reconnect after a Redis restart is not stuck behind ioredis\' 10 s default', async () => {
    // E-4: after Redis came back, the cache client was still inside a connect attempt to the old
    // address (ioredis connectTimeout 10 s), so stream tickets read as invalid until the resume
    // grace ran out. A short connect timeout makes the next attempt start promptly.
    const service = new RedisCacheService(config());
    const init = service.onModuleInit();
    FakeRedis.last.up();
    await init;
    expect(FakeRedis.last.options.connectTimeout).toBe(CACHE_CONNECT_TIMEOUT_MS);
    expect(CACHE_CONNECT_TIMEOUT_MS).toBeLessThanOrEqual(2_000);
    expect(CACHE_CONNECT_TIMEOUT_MS).toBeGreaterThan(0);
  });
});
