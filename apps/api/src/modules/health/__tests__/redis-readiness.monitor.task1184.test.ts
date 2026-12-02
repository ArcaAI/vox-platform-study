/**
 * TASK-1184 W8 F7 (OD-W7-45, lab E-8) — Redis-aware readiness with hysteresis.
 *
 * A gateway partitioned from Valkey stayed Ready (`/health/ready` checked only the shutdown flag), so
 * Traefik kept routing resumes and creates to it. The monitor PINGs the cache connection every
 * interval, each probe bounded by its own timeout; after N consecutive failures Redis is unready, and
 * the first success makes it ready again. Without a configured Redis it has no opinion (always ready).
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  REDIS_READINESS_FAILURE_THRESHOLD,
  REDIS_READINESS_PROBE_INTERVAL_MS,
  REDIS_READINESS_PROBE_TIMEOUT_MS,
  RedisReadinessMonitor,
} from '../redis-readiness.monitor';

function harness(opts: { configured?: boolean } = {}) {
  let answer: () => Promise<boolean> = async () => true;
  const cache = { ping: vi.fn(() => answer()) };
  const config = { isRedisConfigured: vi.fn(() => opts.configured ?? true) };
  const monitor = new RedisReadinessMonitor(cache as never, config as never);
  return {
    monitor,
    cache,
    answerWith(fn: () => Promise<boolean>) {
      answer = fn;
    },
  };
}

const tick = (n = 1) => vi.advanceTimersByTimeAsync(REDIS_READINESS_PROBE_INTERVAL_MS * n);

describe('RedisReadinessMonitor (TASK-1184 W8 F7)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('probes every ~1 s, each probe bounded to at most one interval, and needs ~3 s of failures', () => {
    expect(REDIS_READINESS_PROBE_INTERVAL_MS).toBe(1_000);
    expect(REDIS_READINESS_PROBE_TIMEOUT_MS).toBeLessThanOrEqual(REDIS_READINESS_PROBE_INTERVAL_MS);
    expect(REDIS_READINESS_FAILURE_THRESHOLD).toBe(3);
  });

  it('starts ready and stays ready while PING answers', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    expect(h.monitor.isRedisReady).toBe(true);
    await tick(5);
    expect(h.cache.ping).toHaveBeenCalledTimes(5);
    expect(h.monitor.isRedisReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('turns unready only after N consecutive failed pings (hysteresis), then ready on the FIRST success', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    h.answerWith(async () => false);
    await tick(REDIS_READINESS_FAILURE_THRESHOLD - 1);
    expect(h.monitor.isRedisReady).toBe(true);
    await tick();
    expect(h.monitor.isRedisReady).toBe(false);
    h.answerWith(async () => true);
    await tick();
    expect(h.monitor.isRedisReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('a success in between resets the failure count', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    h.answerWith(async () => false);
    await tick(REDIS_READINESS_FAILURE_THRESHOLD - 1);
    h.answerWith(async () => true);
    await tick();
    h.answerWith(async () => false);
    await tick(REDIS_READINESS_FAILURE_THRESHOLD - 1);
    expect(h.monitor.isRedisReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('a PING that never answers (dead link) counts as a failure after the probe timeout', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    h.answerWith(() => new Promise<boolean>(() => undefined));
    await tick(REDIS_READINESS_FAILURE_THRESHOLD);
    await vi.advanceTimersByTimeAsync(REDIS_READINESS_PROBE_TIMEOUT_MS);
    expect(h.monitor.isRedisReady).toBe(false);
    h.monitor.onModuleDestroy();
  });

  it('a ping that throws counts as a failure (never escapes the timer)', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    h.answerWith(async () => {
      throw new Error('boom');
    });
    await tick(REDIS_READINESS_FAILURE_THRESHOLD);
    expect(h.monitor.isRedisReady).toBe(false);
    h.monitor.onModuleDestroy();
  });

  it('without a configured Redis it never probes and is always ready', async () => {
    const h = harness({ configured: false });
    h.monitor.onModuleInit();
    await tick(10);
    expect(h.cache.ping).not.toHaveBeenCalled();
    expect(h.monitor.isRedisReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('stops probing on module destroy', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    h.monitor.onModuleDestroy();
    await tick(5);
    expect(h.cache.ping).not.toHaveBeenCalled();
  });
});

/**
 * TASK-1184 W10b (F-E6-3, lab E-6 §6.3) — the stream-ticket store is its OWN cache connection
 * (`RedisCacheModule.register()` per importing module), so a PING on the monitor's connection says
 * nothing about it. In E-6 the ticket client of one pod stayed dead for minutes while its readiness
 * PING answered, and Traefik kept sending it a third of the creates. The monitor now also probes the
 * ticket store; down for longer than `gatewayReadiness.ticketStoreGraceMs` = ticket store unready.
 */
describe('RedisReadinessMonitor — stream-ticket store (TASK-1184 W10b, F-E6-3)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const GRACE_KEY = 'gatewayReadiness.ticketStoreGraceMs';

  function storeHarness(opts: { graceMs?: number } = {}) {
    let storeAnswer: () => Promise<boolean> = async () => true;
    const cache = { ping: vi.fn(async () => true) };
    const config = { isRedisConfigured: vi.fn(() => true) };
    const ticketStore = { pingStore: vi.fn(() => storeAnswer()) };
    const settings =
      opts.graceMs === undefined
        ? undefined
        : {
            hasSetting: vi.fn((key: string) => key === GRACE_KEY),
            getValueWithDefault: vi.fn((key: string, fallback: unknown) => (key === GRACE_KEY ? opts.graceMs : fallback)),
          };
    const monitor = new RedisReadinessMonitor(cache as never, config as never, ticketStore as never, settings as never);
    return {
      monitor,
      cache,
      ticketStore,
      storeAnswersWith(fn: () => Promise<boolean>) {
        storeAnswer = fn;
      },
    };
  }

  it('probes the ticket store on every tick and is ready while it answers', async () => {
    const h = storeHarness();
    h.monitor.onModuleInit();
    await tick(3);
    expect(h.ticketStore.pingStore).toHaveBeenCalledTimes(3);
    expect(h.monitor.isTicketStoreReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('turns unready once the store has been down for longer than the governed grace, while the cache PING still answers', async () => {
    const h = storeHarness({ graceMs: 5_000 });
    h.monitor.onModuleInit();
    await tick();
    h.storeAnswersWith(async () => false);
    await tick(5);
    expect(h.monitor.isTicketStoreReady).toBe(true);
    await tick(2);
    expect(h.monitor.isTicketStoreReady).toBe(false);
    expect(h.monitor.isRedisReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('uses the 15 s descriptor default when no setting is readable', async () => {
    const h = storeHarness();
    h.monitor.onModuleInit();
    h.storeAnswersWith(async () => false);
    await tick(14);
    expect(h.monitor.isTicketStoreReady).toBe(true);
    await tick(3);
    expect(h.monitor.isTicketStoreReady).toBe(false);
    h.monitor.onModuleDestroy();
  });

  it('is ready again on the FIRST successful store probe, and a blip shorter than the grace never trips it', async () => {
    const h = storeHarness({ graceMs: 5_000 });
    h.monitor.onModuleInit();
    h.storeAnswersWith(async () => false);
    await tick(8);
    expect(h.monitor.isTicketStoreReady).toBe(false);
    h.storeAnswersWith(async () => true);
    await tick();
    expect(h.monitor.isTicketStoreReady).toBe(true);
    h.storeAnswersWith(async () => false);
    await tick(3);
    h.storeAnswersWith(async () => true);
    await tick();
    h.storeAnswersWith(async () => false);
    await tick(3);
    expect(h.monitor.isTicketStoreReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('a store probe that hangs or throws counts as down', async () => {
    const h = storeHarness({ graceMs: 3_000 });
    h.monitor.onModuleInit();
    h.storeAnswersWith(() => new Promise<boolean>(() => undefined));
    await tick(5);
    expect(h.monitor.isTicketStoreReady).toBe(false);
    h.storeAnswersWith(async () => true);
    await tick();
    h.storeAnswersWith(async () => {
      throw new Error('boom');
    });
    await tick(5);
    expect(h.monitor.isTicketStoreReady).toBe(false);
    h.monitor.onModuleDestroy();
  });

  it('without a ticket store in the graph it has no opinion', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    await tick(30);
    expect(h.monitor.isTicketStoreReady).toBe(true);
    h.monitor.onModuleDestroy();
  });
});
