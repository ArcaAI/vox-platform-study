import { describe, expect, it } from 'vitest';
import { formatBudget, formatLatency, formatPercent } from '../format';

describe('ai-platform format', () => {
  it('writes latency in the unit a person reads', () => {
    expect(formatLatency(640)).toBe('640 ms');
    expect(formatLatency(3400)).toBe('3.4 s');
    expect(formatLatency(10000)).toBe('10 s');
    expect(formatLatency(125000)).toBe('2 min 5 s');
    expect(formatLatency(null)).toBe('—');
  });
  it('writes percentages with at most one decimal', () => {
    expect(formatPercent(1.94)).toBe('1.9%');
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(null)).toBe('—');
  });
  it('writes a budget in whole seconds', () => {
    expect(formatBudget(4000)).toBe('4 s');
    expect(formatBudget(600000)).toBe('600 s');
  });
});
