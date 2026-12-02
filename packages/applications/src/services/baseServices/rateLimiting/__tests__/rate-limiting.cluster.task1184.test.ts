import { describe, expect, it, vi } from 'vitest';
import { RateLimitingService } from '../rate-limiting.service';
import { keyHashSlot } from '../../redis/connection/redis-slot';

/**
 * TASK-1184 W5b (OD-6) — the sliding window reads the current AND the previous window key in one
 * pipeline. On a Cluster a pipeline must stay on one node, so both window keys carry the limit key
 * as their hash tag: `rate_limit:{<key>}:<window>`.
 */
function pipelineRedis(store: Record<string, string> = {}) {
  const pipelines: string[][] = [];
  const redis = {
    pipeline: vi.fn(() => {
      const keys: string[] = [];
      const results: Array<[null, unknown]> = [];
      const p = {
        get: (key: string) => (keys.push(key), results.push([null, store[key] ?? null]), p),
        incr: (key: string) => {
          keys.push(key);
          store[key] = String(Number(store[key] ?? 0) + 1);
          results.push([null, Number(store[key])]);
          return p;
        },
        expire: (key: string) => (keys.push(key), results.push([null, 1]), p),
        exec: async () => (pipelines.push(keys), results),
      };
      return p;
    }),
  };
  return { redis, pipelines, store };
}

function serviceOver(redis: unknown): RateLimitingService {
  const service = new RateLimitingService();
  service.setRedisInstance(redis as never);
  return service;
}

describe('RateLimitingService on a Redis Cluster (TASK-1184 W5b)', () => {
  it('checkRateLimit pipelines only keys of one slot', async () => {
    const { redis, pipelines } = pipelineRedis();
    await serviceOver(redis).checkRateLimit('user:123', { requests: 10, windowMs: 60_000 });

    expect(pipelines).toHaveLength(1);
    expect(pipelines[0].every((k) => k.startsWith('rate_limit:{user:123}:'))).toBe(true);
    expect(new Set(pipelines[0].map((k) => keyHashSlot(k))).size).toBe(1);
  });

  it('getRateLimitStatus pipelines only keys of one slot', async () => {
    const { redis, pipelines } = pipelineRedis();
    await serviceOver(redis).getRateLimitStatus('ip:10.0.0.1', { requests: 10, windowMs: 60_000 });

    expect(new Set(pipelines[0].map((k) => keyHashSlot(k))).size).toBe(1);
  });

  it('counts the previous window under the same tag', async () => {
    const now = Date.now();
    const prev = Math.floor(now / 60_000) - 1;
    const { redis } = pipelineRedis({ [`rate_limit:{user:1}:${prev}`]: '100' });
    const result = await serviceOver(redis).checkRateLimit('user:1', { requests: 10, windowMs: 60_000 });
    expect(result.allowed).toBe(false);
  });
});
