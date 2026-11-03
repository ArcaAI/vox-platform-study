/**
 * TASK-1143 AC-7, OD-6 — the silent-session threshold: a registered tenant setting, three minutes
 * through SYSTEM, never a literal at the read and never an env var.
 */
import { describe, expect, it, vi } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  CONSULTATION_LIVE_SILENT_AFTER_DEFAULT_SECONDS,
  CONSULTATION_LIVE_SILENT_AFTER_KEY,
  resolveSilentAfterMs,
} from '../descriptors/consultation-live.descriptors';
import { TenantSettingsService } from '../tenant-settings.service';
import { EffectiveSettingsService } from '../effective-settings.service';

describe('consultation.live.silentAfterSeconds', () => {
  const descriptor = () => HOPE_SETTINGS_REGISTRY.getOrThrow(CONSULTATION_LIVE_SILENT_AFTER_KEY);

  it('is a tenant-editable global-kv number, three minutes by default', () => {
    expect(CONSULTATION_LIVE_SILENT_AFTER_KEY).toBe('consultation.live.silentAfterSeconds');
    expect(CONSULTATION_LIVE_SILENT_AFTER_DEFAULT_SECONDS).toBe(180);
    expect(descriptor()).toMatchObject({
      tier: 'global-kv',
      dataType: 'number',
      maxScope: 'tenant',
      editableBy: 'GlobalSetting',
      failMode: 'open-to-default',
      sensitivity: 'internal',
      default: 180,
    });
    expect(descriptor().globalOnly).not.toBe(true);
  });

  it.each([
    [29, false],
    [30, true],
    [180, true],
    [3600, true],
    [3601, false],
    [90.5, false],
    ['180', false],
  ])('validates %s: %s', (value, ok) => {
    expect(descriptor().validate?.(value) === undefined).toBe(ok);
  });

  it('turns a usable value into milliseconds and an unusable one into the default', () => {
    expect(resolveSilentAfterMs(240)).toBe(240_000);
    expect(resolveSilentAfterMs(undefined)).toBe(180_000);
    expect(resolveSilentAfterMs('soon')).toBe(180_000);
    expect(resolveSilentAfterMs(5)).toBe(180_000);
  });

  it('cascades tenant, then SYSTEM, then the default', async () => {
    const platform: Record<string, unknown> = {};
    const tenant: Record<string, unknown> = {};
    const appSettings = {
      getValueFromCache: vi.fn((key: string) => platform[key] ?? null),
      getTenantValueFromCache: vi.fn((_tenantId: string, key: string) => tenant[key] ?? null),
    };
    const effective = new EffectiveSettingsService(new TenantSettingsService(appSettings as never));
    const read = () => effective.resolveEffective(CONSULTATION_LIVE_SILENT_AFTER_KEY, { tenantId: 'tenant-a' });

    await expect(read()).resolves.toMatchObject({ value: 180, sourceScope: 'code-default' });
    platform[CONSULTATION_LIVE_SILENT_AFTER_KEY] = 300;
    await expect(read()).resolves.toMatchObject({ value: 300, sourceScope: 'system' });
    tenant[CONSULTATION_LIVE_SILENT_AFTER_KEY] = 60;
    await expect(read()).resolves.toMatchObject({ value: 60, sourceScope: 'tenant' });
  });
});
