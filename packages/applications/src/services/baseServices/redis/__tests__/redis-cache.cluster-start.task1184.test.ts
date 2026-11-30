/**
 * TASK-1184 lab E-13 F-E13-8 — a gateway that starts while a Valkey Cluster is still coming up.
 *
 * An api pod that started 11 s after the Cluster pods were Ready never reached the store for 30
 * minutes: every WS handshake closed 1013 "session binding store unavailable", every owner read was
 * a 503, and no reconnect was ever logged, while the Cluster accepted writes and one api restart
 * cleared it. A Cluster client reports trouble it recovers from by itself (a failed slot refresh, a
 * node that is not up yet) as an `error` event WITHOUT closing: it stays `ready` and emits no second
 * `ready`. The cache treated every `error` as "disconnected" and only a `ready` could undo it, so
 * one bring-up error latched it unavailable for the life of the pod.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('ioredis', () => ({ default: vi.fn() }));

import Redis from 'ioredis';
import { RedisCacheService } from '../redis-cache.service';
import { standaloneRedisSpec } from '../connection/redis-connection-spec';
import type { IConfigService } from '../../_meta/config';

class FakeClient extends EventEmitter {
  static last: FakeClient;
  status = 'connecting';
  store = new Map<string, string>([['stream-session-tenant:s1', '{"tenantId":"t","userId":"u"}']]);
  constructor() {
    super();
    FakeClient.last = this;
  }
  get = vi.fn(async (key: string) => this.store.get(key) ?? null);
  quit = vi.fn(async () => 'OK');
  disconnect = vi.fn();
  ready() {
    this.status = 'ready';
    this.emit('connect');
    this.emit('ready');
  }
}

const config = () =>
  ({
    isRedisConfigured: vi.fn().mockReturnValue(true),
    getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379 })),
    getConfiguration: vi.fn().mockReturnValue({}),
  }) as unknown as IConfigService;

describe('RedisCacheService — lab E-13 F-E13-8 (start during Cluster bring-up)', () => {
  beforeEach(() => {
    (Redis as unknown as Mock).mockImplementation(function () {
      return new FakeClient();
    });
  });

  afterEach(() => vi.restoreAllMocks());

  it('an `error` the client recovers from without closing does not latch the cache unavailable', async () => {
    const service = new RedisCacheService(config());
    const init = service.onModuleInit();
    FakeClient.last.ready();
    await init;
    expect(await service.getStrict('stream-session-tenant:s1')).not.toBeNull();

    // e.g. "Failed to refresh slots cache" while a node of the new Cluster is not up yet.
    FakeClient.last.emit('error', new Error('Failed to refresh slots cache.'));

    expect(FakeClient.last.status).toBe('ready');
    expect(service.isConnected()).toBe(true);
    expect(await service.getStrict('stream-session-tenant:s1')).toBe('{"tenantId":"t","userId":"u"}');
  });

  it('an error during bring-up, before the first `ready`, still recovers once the client is ready', async () => {
    const service = new RedisCacheService(config());
    const init = service.onModuleInit();
    FakeClient.last.emit('error', new Error('Failed to refresh slots cache.'));
    await init;
    expect(service.isConnected()).toBe(false);

    FakeClient.last.ready();
    FakeClient.last.emit('error', new Error('Failed to refresh slots cache.'));
    expect(service.isConnected()).toBe(true);
  });

  it('a real close still marks the cache unavailable until the client is ready again', async () => {
    const service = new RedisCacheService(config());
    const init = service.onModuleInit();
    FakeClient.last.ready();
    await init;

    FakeClient.last.status = 'close';
    FakeClient.last.emit('close');
    expect(service.isConnected()).toBe(false);
    await expect(service.getStrict('stream-session-tenant:s1')).rejects.toThrow();

    FakeClient.last.ready();
    expect(service.isConnected()).toBe(true);
  });
});
