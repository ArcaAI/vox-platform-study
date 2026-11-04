import { describe, expect, it } from 'vitest';
import { percentile, summarize, tally } from '../stats';

describe('percentile (nearest rank)', () => {
  it('reads the rank, unsorted input included', () => {
    const values = [50, 10, 40, 20, 30];
    expect(percentile(values, 50)).toBe(30);
    expect(percentile(values, 95)).toBe(50);
    expect(percentile(values, 1)).toBe(10);
  });

  it('p95 of 100 values is the 95th, not an interpolation', () => {
    const values = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(values, 95)).toBe(95);
  });

  it('has no answer for no data, rather than a misleading zero', () => {
    expect(percentile([], 95)).toBeNull();
  });
});

describe('summarize', () => {
  it('reports count, p50, p95 and max', () => {
    expect(summarize([1, 2, 3, 4])).toEqual({ count: 4, p50: 2, p95: 4, max: 4 });
  });

  it('reports nulls for an empty series', () => {
    expect(summarize([])).toEqual({ count: 0, p50: null, p95: null, max: null });
  });
});

describe('tally', () => {
  it('counts by key', () => {
    expect(tally(['1000', '1006', '1000'])).toEqual({ '1000': 2, '1006': 1 });
  });
});
