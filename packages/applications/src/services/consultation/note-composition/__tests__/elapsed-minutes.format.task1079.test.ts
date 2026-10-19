/** TASK-1079 lane L (M5) — one interval string for the live and the final note. */
import { describe, expect, it } from 'vitest';

import { formatElapsed } from '../elapsed-minutes';

const MIN = 60_000;
describe('formatElapsed', () => {
  it.each([
    [20_000, 'less than a minute'],
    [1 * MIN, '1 minute'],
    [61 * MIN, '61 minutes'],
    [90 * MIN, '90 minutes'],
    [150 * MIN, '3 hours'],
    [36 * 60 * MIN, '36 hours'],
    [Math.round(2.6 * 24 * 60) * MIN, '3 days'],
  ])('%i ms → %s', (ms, expected) => {
    expect(formatElapsed(ms)).toBe(expected);
  });
});
