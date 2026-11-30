// TASK-1184 W8 (C-W8-5) — the gateway's STT routing kill switches are GOVERNED.
//
// `sttStreaming.placementMode` chooses where a NEW session is created (`p2c`: the gateway picks a
// worker by power-of-two-choices and calls its pod IP; `service`: the ClusterIP Service, as before
// W8). `sttStreaming.ownerRouting` sends every per-session call to the worker that holds the
// session. Both are platform-owned, read per call (no restart), and a missing row is the W8 default.

import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  STT_OWNER_ROUTING_KEY,
  STT_PLACEMENT_MODE_KEY,
  STT_PLACEMENT_MODES,
  STT_ROUTING_DEFAULTS,
} from '../descriptors/stt-gateway.descriptors';

describe('TASK-1184 W8 — STT routing kill switches', () => {
  it('the keys are the frozen contract names (C-W8-5)', () => {
    expect(STT_PLACEMENT_MODE_KEY).toBe('sttStreaming.placementMode');
    expect(STT_OWNER_ROUTING_KEY).toBe('sttStreaming.ownerRouting');
  });

  it.each([STT_PLACEMENT_MODE_KEY, STT_OWNER_ROUTING_KEY])('%s is platform-owned, gateway-read, and degrades to its default', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.tier).toBe('global-kv');
    expect(descriptor.maxScope).toBe('system');
    expect(descriptor.editableBy).toBe('GlobalSetting');
    expect(descriptor.globalOnly).toBe(true);
    expect(descriptor.failMode).toBe('open-to-default');
    expect(descriptor.consumedBy).toBeUndefined();
    expect(descriptor.envOverride).toBeUndefined();
    // Default ON: a kill switch in the registry's sense must default OFF, so this is not one.
    expect(descriptor.killSwitch).toBeUndefined();
  });

  it('placement is an enum of service | p2c, default p2c', () => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_PLACEMENT_MODE_KEY);
    expect(descriptor.dataType).toBe('enum');
    expect([...STT_PLACEMENT_MODES]).toEqual(['service', 'p2c']);
    expect(descriptor.default).toBe('p2c');
    expect(STT_ROUTING_DEFAULTS[STT_PLACEMENT_MODE_KEY]).toBe('p2c');
    const validate = descriptor.validate!;
    expect(validate('service')).toBeUndefined();
    expect(validate('p2c')).toBeUndefined();
    expect(validate('random')).toEqual(expect.any(String));
    expect(validate(true)).toEqual(expect.any(String));
  });

  it('owner routing is a boolean, default on', () => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(STT_OWNER_ROUTING_KEY);
    expect(descriptor.dataType).toBe('boolean');
    expect(descriptor.default).toBe(true);
    expect(STT_ROUTING_DEFAULTS[STT_OWNER_ROUTING_KEY]).toBe(true);
    const validate = descriptor.validate!;
    expect(validate(true)).toBeUndefined();
    expect(validate(false)).toBeUndefined();
    expect(validate('true')).toEqual(expect.any(String));
  });
});
