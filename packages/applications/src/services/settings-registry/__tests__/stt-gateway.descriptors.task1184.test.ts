// TASK-1184 W2/W3 — the zero-loss audio and drain budgets are GOVERNED, not literals.
//
// OD-10 fixes the ack cadence at 100–250 ms; OD-9 asks for a per-session in-flight cap and an
// explicit shed; OD-12 asks for a bounded drain. Each is a number an operator must be able to move
// without a rebuild (`09-infrastructure-devops.md` §Configuration Tiers corollary L1), so each is a
// platform-owned `global-kv` key shaped exactly like the TASK-985 transport budgets beside it.

import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  STT_AUDIO_ACK_INTERVAL_MS_KEY,
  STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY,
  STT_AUDIO_SHED_RETRY_AFTER_MS_KEY,
  STT_DRAIN_TIMEOUT_MS_KEY,
  STT_GATEWAY_DEFAULTS,
} from '../descriptors/stt-gateway.descriptors';

const KEYS = [STT_AUDIO_ACK_INTERVAL_MS_KEY, STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY, STT_AUDIO_SHED_RETRY_AFTER_MS_KEY, STT_DRAIN_TIMEOUT_MS_KEY];

describe('TASK-1184 — zero-loss audio and drain budgets', () => {
  it.each(KEYS)('%s is a platform-owned tuning knob that degrades to its default', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.tier).toBe('global-kv');
    expect(descriptor.dataType).toBe('number');
    expect(descriptor.maxScope).toBe('system');
    expect(descriptor.globalOnly).toBe(true);
    expect(descriptor.failMode).toBe('open-to-default');
    expect(descriptor.consumedBy).toBeUndefined();
    expect(descriptor.envOverride).toBeUndefined();
    expect(descriptor.default).toBe(STT_GATEWAY_DEFAULTS[key as keyof typeof STT_GATEWAY_DEFAULTS]);
  });

  it('the ack cadence defaults inside the OD-10 band and refuses a value outside it', () => {
    expect(STT_GATEWAY_DEFAULTS[STT_AUDIO_ACK_INTERVAL_MS_KEY]).toBe(200);
    const validate = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_AUDIO_ACK_INTERVAL_MS_KEY).validate!;
    expect(validate(100)).toBeUndefined();
    expect(validate(250)).toBeUndefined();
    expect(validate(99)).toEqual(expect.any(String));
    expect(validate(251)).toEqual(expect.any(String));
    expect(validate(150.5)).toEqual(expect.any(String));
  });

  it('the per-session in-flight cap is a few seconds of 16 kHz PCM16, well inside the 30 s client ring', () => {
    const bytes = STT_GATEWAY_DEFAULTS[STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY];
    const seconds = bytes / (16_000 * 2);
    expect(seconds).toBeGreaterThanOrEqual(2);
    expect(seconds).toBeLessThanOrEqual(10);
  });
});
