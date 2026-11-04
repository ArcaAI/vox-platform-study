import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { CONSULTATION_REALTIME_DEFAULTS, CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY } from '../descriptors/consultation-realtime.descriptors';

const DEFAULTS: Array<[string, number]> = [
  ['inference.retry.maxRetries', 3],
  ['inference.retry.live.maxRetries', 1],
  ['inference.retry.totalBudgetMs', 600_000],
  ['inference.retry.live.totalBudgetMs', 8000],
];

describe('inference.retry.* (TASK-1150 OD-5, OD-6)', () => {
  it.each(DEFAULTS)('%s defaults to %d and cascades tenant → SYSTEM', (key, value) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.default).toBe(value);
    expect(descriptor.tier).toBe('global-kv');
    expect(descriptor.maxScope).toBe('tenant');
    expect(descriptor.validate?.(value)).toBeUndefined();
  });

  it('the live budget ends well inside the gateway timeout that bounds the same HTTP call', () => {
    const budget = HOPE_SETTINGS_REGISTRY.getOrThrow('inference.retry.live.totalBudgetMs');
    expect(budget.default).toBeLessThan(CONSULTATION_REALTIME_DEFAULTS[CONSULTATION_REALTIME_TEXT_TIMEOUT_MS_KEY]);
  });

  it('holds retries to the ceiling apps/text enforces', () => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('inference.retry.maxRetries').validate?.(4)).toEqual(expect.any(String));
  });

  it('refuses a live budget that is not a few seconds to a minute', () => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow('inference.retry.live.totalBudgetMs').validate;
    expect(validate?.(100)).toEqual(expect.any(String));
    expect(validate?.(120_000)).toEqual(expect.any(String));
  });
});
