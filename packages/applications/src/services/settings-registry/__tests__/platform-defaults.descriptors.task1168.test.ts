/**
 * TASK-1168 (OD-2, AC-5) — the "Follow platform defaults" switch and its three per-task overrides.
 * `global-kv`, tenant → SYSTEM → descriptor default, editable by a tenant admin for its own tenant.
 */
import { describe, expect, it, vi } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { TenantSettingsService } from '../tenant-settings.service';

const SWITCH = 'inference.platformDefaults.follow';
const OVERRIDES = [
  'inference.platformDefaults.followTextGeneration',
  'inference.platformDefaults.followSpeechToText',
  'inference.platformDefaults.followTextToSpeech',
];

describe('inference.platformDefaults.* (TASK-1168)', () => {
  it.each([SWITCH, ...OVERRIDES])('%s is tenant-editable global-kv in the Inference category', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor).toMatchObject({
      tier: 'global-kv',
      maxScope: 'tenant',
      editableBy: 'GlobalSetting',
      category: 'Inference',
      failMode: 'open-to-default',
    });
    expect(descriptor.globalOnly).toBeFalsy();
    expect(descriptor.consumedBy).toBeUndefined();
  });

  it('the tenant-wide switch is a boolean that starts ON, so nothing changes for any tenant (AC-1)', () => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(SWITCH);
    expect(descriptor.dataType).toBe('boolean');
    expect(descriptor.default).toBe(true);
  });

  it.each(OVERRIDES)('%s is inherit | on | off and defaults to inherit', (key) => {
    const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(descriptor.dataType).toBe('enum');
    expect(descriptor.default).toBe('inherit');
    for (const value of ['inherit', 'on', 'off']) expect(descriptor.validate?.(value)).toBeUndefined();
    expect(descriptor.validate?.('maybe')).toEqual(expect.any(String));
    expect(descriptor.validate?.(true)).toEqual(expect.any(String));
  });

  it('resolves tenant → SYSTEM → default (AC-5)', () => {
    const cascade = (platform: Record<string, unknown>, tenant: Record<string, unknown>) =>
      new TenantSettingsService({
        getValueFromCache: vi.fn((key: string) => (key in platform ? platform[key] : null)),
        getTenantValueFromCache: vi.fn((tenantId: string, key: string) => (tenantId === 'tenant-a' && key in tenant ? tenant[key] : null)),
      } as never);
    expect(cascade({}, {}).resolve(SWITCH, 'tenant-a')).toMatchObject({ value: true, source: 'code-default' });
    expect(cascade({ [SWITCH]: false }, {}).resolve(SWITCH, 'tenant-a')).toMatchObject({ value: false, source: 'system' });
    expect(cascade({ [SWITCH]: false }, { [SWITCH]: true }).resolve(SWITCH, 'tenant-a')).toMatchObject({ value: true, source: 'tenant' });
    expect(cascade({}, { [OVERRIDES[1]]: 'on' }).resolve(OVERRIDES[1], 'tenant-a')).toMatchObject({ value: 'on', source: 'tenant' });
  });
});
