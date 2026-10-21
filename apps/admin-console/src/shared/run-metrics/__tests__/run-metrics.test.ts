/**
 * TASK-1083 — shared formatting for server-measured run metrics. Cost is always an ESTIMATE, and a
 * value the server could not measure is left out rather than shown as zero.
 */
import { describe, expect, it } from 'vitest';
import { formatCostEstimate, formatLatency, hasRunMetrics, parseRunMetrics } from '../index';

describe('formatCostEstimate', () => {
  it('shows a tiny cost to the precision it was rated at, marked approximate', () => {
    expect(formatCostEstimate({ amount: 0.0042, currency: 'USD' })).toBe('≈ $0.0042');
    expect(formatCostEstimate({ amount: 0.006, currency: 'USD' })).toBe('≈ $0.006');
  });

  it('keeps ordinary amounts at two decimals', () => {
    expect(formatCostEstimate({ amount: 1.5, currency: 'USD' })).toBe('≈ $1.50');
  });

  it('shows a legitimate zero price as free-of-charge, not as missing', () => {
    expect(formatCostEstimate({ amount: 0, currency: 'USD' })).toBe('≈ $0.00');
  });

  it('is an em dash when there is no estimate', () => {
    expect(formatCostEstimate(null)).toBe('—');
    expect(formatCostEstimate(undefined)).toBe('—');
  });

  it('falls back to the raw code for a currency Intl does not know', () => {
    expect(formatCostEstimate({ amount: 2, currency: 'not-a-code' })).toBe('≈ 2 not-a-code');
  });
});

describe('formatLatency', () => {
  it('uses ms under a second and seconds above', () => {
    expect(formatLatency(850)).toBe('850 ms');
    expect(formatLatency(2400)).toBe('2.4 s');
  });

  it('is an em dash when unmeasured', () => {
    expect(formatLatency(null)).toBe('—');
    expect(formatLatency(undefined)).toBe('—');
  });
});

describe('hasRunMetrics', () => {
  it('is true when any value was measured', () => {
    expect(hasRunMetrics({ latencyMs: null, ttftMs: null, inputTokens: 3, outputTokens: null, costEstimate: null, provider: null, model: null })).toBe(true);
  });

  it('is false for nothing or an all-null block', () => {
    expect(hasRunMetrics(null)).toBe(false);
    expect(hasRunMetrics({ latencyMs: null, ttftMs: null, inputTokens: null, outputTokens: null, costEstimate: null, provider: null, model: null })).toBe(false);
  });
});

describe('parseRunMetrics', () => {
  it('reads a well-formed metrics object', () => {
    expect(
      parseRunMetrics({ latencyMs: 10, ttftMs: 2, inputTokens: 3, outputTokens: 4, costEstimate: { amount: 0.5, currency: 'USD' }, provider: 'p', model: 'm' }),
    ).toEqual({ latencyMs: 10, ttftMs: 2, inputTokens: 3, outputTokens: 4, costEstimate: { amount: 0.5, currency: 'USD' }, provider: 'p', model: 'm' });
  });

  it('turns anything unrecognised into null rather than throwing', () => {
    expect(parseRunMetrics(null)).toBeNull();
    expect(parseRunMetrics('nope')).toBeNull();
    expect(parseRunMetrics({})).toBeNull();
    expect(parseRunMetrics({ latencyMs: 'fast', costEstimate: { amount: 'x' } })).toBeNull();
  });
});
