import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

/**
 * TASK-1184 W5b (OD-6) — the shared cache service on a Cluster.
 *
 * Twelve SCAN/KEYS call sites (policy engine, service accounts, checkpoint restore, refresh-token
 * families, STT batch readiness, vLLM fleet, guard-test leases, socket registry) reach Redis only
 * through `IRedisCacheService.keys/scan/delMany`, so these three methods are where Cluster-awareness
 * is proven once:
 * - `scan` and `keys` walk EVERY master (a Cluster SCAN cursor covers one node only);
 * - `keys` no longer issues `KEYS` (O(N), blocking — OD-29), it walks SCAN;
 * - `delMany` deletes per slot, never one cross-slot `DEL`.
 */
vi.mock('ioredis', () => ({ default: vi.fn() }));

import Redis from 'ioredis';
import { RedisCacheService } from '../redis-cache.service';
import { standaloneRedisSpec } from '../connection/redis-connection-spec';
import { keyHashSlot } from '../connection/redis-slot';
import type { IConfigService } from '../../_meta/config';

function configService(): IConfigService {
  return {
    isRedisConfigured: vi.fn().mockReturnValue(true),
    getRedisConnectionSpec: vi.fn().mockReturnValue(standaloneRedisSpec({ host: 'localhost', port: 6379 })),
    getConfiguration: vi.fn().mockReturnValue({}),
  } as unknown as IConfigService;
}

function scanReplies(...pages: Array<[string, string[]]>) {
  const fn = vi.fn();
  for (const page of pages) fn.mockResolvedValueOnce(page);
  return fn;
}

async function serviceOver(client: Record<string, unknown>): Promise<RedisCacheService> {
  client.on = vi.fn().mockImplementation((event: string, cb: () => void) => {
    if (event === 'connect') setImmediate(cb);
    return client;
  });
  client.once = vi.fn().mockImplementation((event: string, cb: () => void) => {
    if (event === 'ready') setImmediate(cb);
    return client;
  });
  client.removeListener = vi.fn();
  client.quit = vi.fn().mockResolvedValue('OK');
  client.status = 'ready';
  (Redis as unknown as Mock).mockImplementation(function () {
    return client;
  });
  const service = new RedisCacheService(configService());
  await service.onModuleInit();
  await new Promise((r) => setImmediate(r));
  return service;
}

describe('RedisCacheService on a Cluster (W5b)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('scan walks every master and de-duplicates', async () => {
    const m1 = { scan: scanReplies(['7', ['a:1']], ['0', ['a:2']]) };
    const m2 = { scan: scanReplies(['0', ['a:3', 'a:1']]) };
    const service = await serviceOver({ nodes: vi.fn().mockReturnValue([m1, m2]), scan: vi.fn(), keys: vi.fn() });

    expect((await service.scan('a:*')).sort()).toEqual(['a:1', 'a:2', 'a:3']);
    expect(m1.scan).toHaveBeenCalledTimes(2);
    expect(m2.scan).toHaveBeenCalledTimes(1);
  });

  it('keys walks SCAN on every master and never sends KEYS', async () => {
    const m1 = { scan: scanReplies(['0', ['p:1']]) };
    const m2 = { scan: scanReplies(['0', ['p:2']]) };
    const client = { nodes: vi.fn().mockReturnValue([m1, m2]), keys: vi.fn().mockResolvedValue(['WRONG']) };
    const service = await serviceOver(client);

    expect((await service.keys('p:*')).sort()).toEqual(['p:1', 'p:2']);
    expect(client.keys).not.toHaveBeenCalled();
  });

  it('keys on standalone also walks SCAN instead of KEYS', async () => {
    const client = { scan: scanReplies(['0', ['k:1']]), keys: vi.fn().mockResolvedValue(['WRONG']) };
    const service = await serviceOver(client);

    expect(await service.keys('k:*')).toEqual(['k:1']);
    expect(client.keys).not.toHaveBeenCalled();
  });

  it('delMany sends one DEL per slot, so no DEL spans two slots', async () => {
    const del = vi.fn().mockResolvedValue(1);
    const service = await serviceOver({ del });
    const keys = ['x:{t1}:a', 'x:{t1}:b', 'refresh-token:h', 'refresh-token-consumed:h'];

    await service.delMany(keys);

    const calls = del.mock.calls as string[][];
    expect(calls.flat().sort()).toEqual([...keys].sort());
    for (const call of calls) expect(new Set(call.map((k) => keyHashSlot(k))).size).toBe(1);
    expect(calls).toContainEqual(['x:{t1}:a', 'x:{t1}:b']);
  });
});
