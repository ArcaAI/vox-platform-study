// TASK-1184 W2b (§5.3, OD-10) — the `audio_ack` durability level is GOVERNED, not a literal.
//
// Profile M acks audio only once `WAITAOF` confirms it is fsynced locally AND on a replica;
// Profile S acks once it is fsynced on the primary (`local`, E-3's pick and the code default). Both are one setting a platform
// admin writes, read by the gateway about its own Redis writes — no env var, no code literal.

import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  STT_AUDIO_DURABILITY_DEFAULTS,
  STT_AUDIO_DURABILITY_LEVEL_KEY,
  STT_AUDIO_DURABILITY_LEVELS,
  STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY,
  STT_AUDIO_DURABILITY_WAITAOF,
  STT_GATEWAY_DEFAULTS,
} from '../descriptors/stt-gateway.descriptors';

describe('TASK-1184 W2b — audio ack durability settings', () => {
  it.each([STT_AUDIO_DURABILITY_LEVEL_KEY, STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY])('%s is platform-owned and degrades to its default', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.tier).toBe('global-kv');
    expect(descriptor.maxScope).toBe('system');
    expect(descriptor.globalOnly).toBe(true);
    expect(descriptor.failMode).toBe('open-to-default');
    expect(descriptor.consumedBy).toBeUndefined();
    expect(descriptor.envOverride).toBeUndefined();
  });

  // TASK-1184 W2d — E-3 picked Profile S's level: `local` (WAITAOF 1 0) cost no latency and lost 0
  // acked frames, so it is the code default; Profile M still sets `replica`.
  it('the level is an enum of none | local | replica, default local (E-3; Profile M sets replica)', () => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_AUDIO_DURABILITY_LEVEL_KEY);
    expect(descriptor.dataType).toBe('enum');
    expect([...STT_AUDIO_DURABILITY_LEVELS]).toEqual(['none', 'local', 'replica']);
    expect(descriptor.default).toBe('local');
    expect(STT_AUDIO_DURABILITY_DEFAULTS[STT_AUDIO_DURABILITY_LEVEL_KEY]).toBe('local');
    expect(descriptor.description).toMatch(/default.*`local`/i);
    const validate = descriptor.validate!;
    for (const level of STT_AUDIO_DURABILITY_LEVELS) expect(validate(level)).toBeUndefined();
    expect(validate('always')).toEqual(expect.any(String));
    expect(validate(1)).toEqual(expect.any(String));
  });

  // TASK-1184 OD-W7-62 (F-E6-9) — `replica` used to be `WAITAOF 1 1`: ANY one replica met it, so a
  // lagging replica Sentinel promoted lost the audio acked in its lag (E-6 r10). It now waits for
  // every replica online on the primary at wait time (min 1), resolved per primary by the bridge.
  it('maps each level to the WAITAOF it needs: none = no wait, local = 1 0, replica = 1 <every online replica>', () => {
    expect(STT_AUDIO_DURABILITY_WAITAOF).toEqual({
      none: null,
      local: { numLocal: 1, numReplicas: 0 },
      replica: { numLocal: 1, numReplicas: 'all-online' },
    });
  });

  it('the wait timeout is a whole number of ms, numeric like the other gateway budgets', () => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY);
    expect(descriptor.dataType).toBe('number');
    expect(descriptor.default).toBe(STT_GATEWAY_DEFAULTS[STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY]);
    // `appendfsync everysec` fsyncs within ~1 s; the default must sit above that or every wait fails.
    expect(STT_GATEWAY_DEFAULTS[STT_AUDIO_DURABILITY_TIMEOUT_MS_KEY]).toBeGreaterThan(1_000);
    const validate = descriptor.validate!;
    expect(validate(100)).toBeUndefined();
    expect(validate(10_000)).toBeUndefined();
    expect(validate(99)).toEqual(expect.any(String));
    expect(validate(10_001)).toEqual(expect.any(String));
    expect(validate(1500.5)).toEqual(expect.any(String));
  });
});
