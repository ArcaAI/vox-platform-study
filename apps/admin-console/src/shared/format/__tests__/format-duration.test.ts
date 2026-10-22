import { describe, expect, it } from 'vitest';
import { formatDurationMs } from '../index';

describe('formatDurationMs', () => {
  it('uses human units instead of raw milliseconds', () => {
    expect(formatDurationMs(850)).toBe('850 ms');
    expect(formatDurationMs(4_200)).toBe('4.2 s');
    expect(formatDurationMs(60_000)).toBe('1 min');
    expect(formatDurationMs(192_000)).toBe('3 min 12 s');
    expect(formatDurationMs(3_900_000)).toBe('1 h 5 min');
  });
  it('renders an em dash when unmeasured', () => {
    expect(formatDurationMs(null)).toBe('—');
    expect(formatDurationMs(undefined)).toBe('—');
  });
});
