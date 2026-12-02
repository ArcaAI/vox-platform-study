import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { INFERENCE_HEALTH_DEFAULTS, INFERENCE_HEALTH_KEYS } from '../../ai-provider-connection/health/provider-health.constants';

const EXPECTED: Array<[keyof typeof INFERENCE_HEALTH_KEYS, string, number | boolean]> = [
  ['enabled', 'inference.health.enabled', true],
  ['probeIntervalSeconds', 'inference.health.probeIntervalSeconds', 300],
  ['probeTimeoutMs', 'inference.health.probeTimeoutMs', 8000],
  ['concurrency', 'inference.health.concurrency', 4],
  ['windowMinutes', 'inference.health.windowMinutes', 15],
  ['degradedErrorRate', 'inference.health.degradedErrorRate', 0.2],
  ['degradedMinAttempts', 'inference.health.degradedMinAttempts', 5],
  // TASK-1188 P2-OD-3 — the engine hysteresis threshold rides the same registry block.
  ['engineDegradedAfterFailures', 'inference.health.engineDegradedAfterFailures', 3],
];

describe('inference.health.* (TASK-1166 AC-D7)', () => {
  it.each(EXPECTED)('%s is the registered key %s with SYSTEM default %s', (name, key, value) => {
    expect(INFERENCE_HEALTH_KEYS[name]).toBe(key);
    expect(INFERENCE_HEALTH_DEFAULTS[name]).toBe(value);
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.default).toBe(value);
    expect(descriptor.tier).toBe('global-kv');
    expect(descriptor.failMode).toBe('open-to-default');
    expect(descriptor.maxScope).toBe('system');
    expect(descriptor.globalOnly).toBe(true);
    expect(descriptor.validate?.(value)).toBeUndefined();
  });

  it('is not a kill-switch: switching it off removes a measurement, not a guard', () => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('inference.health.enabled').killSwitch).toBeFalsy();
  });

  it('refuses an interval so short it would hammer tenant endpoints, and one so long the screen is stale', () => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow('inference.health.probeIntervalSeconds').validate;
    expect(validate?.(5)).toEqual(expect.any(String));
    expect(validate?.(7 * 24 * 3600)).toEqual(expect.any(String));
    expect(validate?.(60)).toBeUndefined();
  });

  it("keeps the per-probe timeout above the probe's own 5 s request timeout, so its own answer wins", () => {
    expect(INFERENCE_HEALTH_DEFAULTS.probeTimeoutMs).toBeGreaterThan(5_000);
  });

  it('holds the error-rate threshold to a fraction above 0 and at most 1', () => {
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow('inference.health.degradedErrorRate').validate;
    expect(validate?.(0)).toEqual(expect.any(String));
    expect(validate?.(1.5)).toEqual(expect.any(String));
    expect(validate?.('20%')).toEqual(expect.any(String));
    expect(validate?.(1)).toBeUndefined();
  });

  it('bounds concurrency and the window', () => {
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('inference.health.concurrency').validate?.(0)).toEqual(expect.any(String));
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('inference.health.concurrency').validate?.(1000)).toEqual(expect.any(String));
    expect(HOPE_SETTINGS_REGISTRY.getOrThrow('inference.health.windowMinutes').validate?.(0)).toEqual(expect.any(String));
  });
});
