/**
 * TASK-1184 W11a (F-E14-1, OD-W7-54) — every Postgres pool the gateway and the TS workers build carries
 * TCP keepalive, a bounded connect timeout, an idle timeout and a CLIENT-side query timeout, and the
 * one tunable (`PRISMA_PG_QUERY_TIMEOUT_MS`) is parsed and validated like `PRISMA_PG_MAX`.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import {
  DeadPeerAwareClient,
  PG_CONNECTION_TIMEOUT_MS,
  PG_IDLE_TIMEOUT_MS,
  PG_KEEPALIVE_INITIAL_DELAY_MS,
  PG_QUERY_TIMEOUT_MS_DEFAULT,
  PG_QUERY_TIMEOUT_MS_MAX,
  PG_QUERY_TIMEOUT_MS_MIN,
  resolvePgPoolResilienceOptions,
  resolvePgQueryTimeoutMs,
} from '../pool-resilience.js';

describe('resolvePgPoolResilienceOptions (F-E14-1)', () => {
  it('turns on TCP keepalive and bounds connect, idle and query time by default', () => {
    expect(resolvePgPoolResilienceOptions({})).toEqual({
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
      query_timeout: 30_000,
      Client: DeadPeerAwareClient,
    });
  });

  it('exports the same values as named constants', () => {
    expect(PG_KEEPALIVE_INITIAL_DELAY_MS).toBe(10_000);
    expect(PG_CONNECTION_TIMEOUT_MS).toBe(5_000);
    expect(PG_IDLE_TIMEOUT_MS).toBe(30_000);
    expect(PG_QUERY_TIMEOUT_MS_DEFAULT).toBe(30_000);
  });

  it('every bound fits the ~30 s recovery the owner asked for (OD-W7-54)', () => {
    // A dead idle socket is dropped by the idle timeout at the latest; a dead busy one by the query
    // timeout; a waiter by the connect timeout. None may exceed ~30 s by default.
    for (const ms of [PG_IDLE_TIMEOUT_MS, PG_QUERY_TIMEOUT_MS_DEFAULT, PG_CONNECTION_TIMEOUT_MS, PG_KEEPALIVE_INITIAL_DELAY_MS]) {
      expect(ms).toBeLessThanOrEqual(30_000);
    }
  });
});

describe('resolvePgQueryTimeoutMs — PRISMA_PG_QUERY_TIMEOUT_MS', () => {
  it('defaults when unset or blank', () => {
    expect(resolvePgQueryTimeoutMs({})).toBe(30_000);
    expect(resolvePgQueryTimeoutMs({ PRISMA_PG_QUERY_TIMEOUT_MS: '' })).toBe(30_000);
    expect(resolvePgQueryTimeoutMs({ PRISMA_PG_QUERY_TIMEOUT_MS: '  ' })).toBe(30_000);
  });

  it('honours an override inside the range, including both ends', () => {
    expect(resolvePgQueryTimeoutMs({ PRISMA_PG_QUERY_TIMEOUT_MS: '45000' })).toBe(45_000);
    expect(resolvePgQueryTimeoutMs({ PRISMA_PG_QUERY_TIMEOUT_MS: String(PG_QUERY_TIMEOUT_MS_MIN) })).toBe(PG_QUERY_TIMEOUT_MS_MIN);
    expect(resolvePgQueryTimeoutMs({ PRISMA_PG_QUERY_TIMEOUT_MS: String(PG_QUERY_TIMEOUT_MS_MAX) })).toBe(PG_QUERY_TIMEOUT_MS_MAX);
    expect(resolvePgPoolResilienceOptions({ PRISMA_PG_QUERY_TIMEOUT_MS: '45000' }).query_timeout).toBe(45_000);
  });

  it.each(['abc', '0', '-1', '1.5', '999', '600001', 'Infinity', '30s'])('rejects %j as a hard error, naming the variable', (raw) => {
    expect(() => resolvePgQueryTimeoutMs({ PRISMA_PG_QUERY_TIMEOUT_MS: raw })).toThrow(/PRISMA_PG_QUERY_TIMEOUT_MS/);
  });
});
