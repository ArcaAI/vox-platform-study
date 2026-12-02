/**
 * TASK-1184 W11a (F-E14-1, OD-W7-54, lab E-14) — database-aware readiness, with a grace.
 *
 * In E-14 the gateway's pool sat on dead sockets for ~17 minutes after the Postgres primary's node
 * was lost, while `/health` and `/health/ready` stayed 200 throughout, so nothing took the pod out of
 * rotation. The monitor runs one cheap `SELECT 1` per interval through the SAME pool requests use,
 * each bounded client-side; once the database has been unreachable for longer than the grace it is
 * unready, and the first success makes it ready again. Without a database service it has no opinion.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DB_READINESS_GRACE_MS,
  DB_READINESS_GRACE_MS_MAX,
  DB_READINESS_GRACE_MS_MIN,
  DB_READINESS_PROBE_INTERVAL_MS,
  DB_READINESS_PROBE_TIMEOUT_MS,
  DatabaseReadinessMonitor,
} from '../database-readiness.monitor';

function harness() {
  let answer: () => Promise<unknown> = async () => [{ '?column?': 1 }];
  const queryRaw = vi.fn((..._args: unknown[]) => answer());
  const db = { client: { $queryRaw: queryRaw } };
  const monitor = new DatabaseReadinessMonitor(db as never);
  return {
    monitor,
    queryRaw,
    db,
    answerWith(fn: () => Promise<unknown>) {
      answer = fn;
    },
  };
}

const tick = (n = 1) => vi.advanceTimersByTimeAsync(DB_READINESS_PROBE_INTERVAL_MS * n);
const down = () => Promise.reject(new Error('timeout exceeded when trying to connect'));
/** Ticks needed for the outage to outlast the grace (the first failed probe starts the clock). */
const TICKS_TO_UNREADY = Math.ceil(DB_READINESS_GRACE_MS / DB_READINESS_PROBE_INTERVAL_MS) + 1;

describe('DatabaseReadinessMonitor (TASK-1184 W11a, F-E14-1)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('probe mechanics: each probe bounded within one interval; the grace has a code default inside its documented range', () => {
    expect(DB_READINESS_PROBE_TIMEOUT_MS).toBeLessThanOrEqual(DB_READINESS_PROBE_INTERVAL_MS);
    expect(DB_READINESS_GRACE_MS).toBe(15_000);
    expect(DB_READINESS_GRACE_MS).toBeGreaterThanOrEqual(DB_READINESS_GRACE_MS_MIN);
    expect(DB_READINESS_GRACE_MS).toBeLessThanOrEqual(DB_READINESS_GRACE_MS_MAX);
    // One slow probe (or a GC pause) must never flip readiness on its own.
    expect(DB_READINESS_GRACE_MS).toBeGreaterThanOrEqual(2 * DB_READINESS_PROBE_INTERVAL_MS);
  });

  it('starts ready and stays ready while SELECT 1 answers, probing once per interval', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    expect(h.monitor.isDatabaseReady).toBe(true);
    await tick(5);
    expect(h.queryRaw).toHaveBeenCalledTimes(5);
    expect(h.monitor.isDatabaseReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('stays ready inside the grace, turns unready once the outage outlasts it, and ready again on the FIRST success', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    h.answerWith(down);
    await tick(TICKS_TO_UNREADY - 1);
    expect(h.monitor.isDatabaseReady).toBe(true);
    await tick();
    expect(h.monitor.isDatabaseReady).toBe(false);
    h.answerWith(async () => [{ '?column?': 1 }]);
    await tick();
    expect(h.monitor.isDatabaseReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('a success inside the grace restarts the outage clock', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    h.answerWith(down);
    await tick(TICKS_TO_UNREADY - 1);
    h.answerWith(async () => [{ '?column?': 1 }]);
    await tick();
    h.answerWith(down);
    await tick(TICKS_TO_UNREADY - 1);
    expect(h.monitor.isDatabaseReady).toBe(true);
    h.monitor.onModuleDestroy();
  });

  it('a hung SELECT 1 counts as a failure, and no second probe query is issued while it is pending', async () => {
    const h = harness();
    h.monitor.onModuleInit();
    h.answerWith(() => new Promise(() => undefined)); // a socket to a dead node: never answers
    await tick(TICKS_TO_UNREADY + 2);
    expect(h.monitor.isDatabaseReady).toBe(false);
    // At most one probe holds a pool slot, however long the dead socket hangs.
    expect(h.queryRaw).toHaveBeenCalledTimes(1);
    h.monitor.onModuleDestroy();
  });

  it('a client that is not available yet (Vault-mode init) is a failed probe, not a crash', async () => {
    const h = harness();
    Object.defineProperty(h.db, 'client', {
      get() {
        throw new Error('not initialised');
      },
    });
    h.monitor.onModuleInit();
    await tick(TICKS_TO_UNREADY);
    expect(h.monitor.isDatabaseReady).toBe(false);
    h.monitor.onModuleDestroy();
  });

  it('has no opinion (always ready, no timer) without a database service', async () => {
    const monitor = new DatabaseReadinessMonitor(undefined);
    monitor.onModuleInit();
    await tick(TICKS_TO_UNREADY + 1);
    expect(monitor.isDatabaseReady).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    monitor.onModuleDestroy();
  });
});
