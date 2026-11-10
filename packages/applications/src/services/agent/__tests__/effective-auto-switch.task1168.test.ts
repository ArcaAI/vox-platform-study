/**
 * TASK-1168 OD-3 (AC-7, AC-8) — the tenant's fallback choice wins everywhere, including on a
 * primary the platform funds. The TASK-870 #4 funding exception is retired.
 */
import { describe, expect, it } from 'vitest';
import { effectiveAutoSwitch } from '../text-generation-spec';

describe('effectiveAutoSwitch (TASK-1168 OD-3)', () => {
  it('off stays off, whoever funds the primary (AC-7)', () => {
    expect(effectiveAutoSwitch(false)).toBe(false);
  });

  it('on stays on (AC-8)', () => {
    expect(effectiveAutoSwitch(true)).toBe(true);
  });
});
