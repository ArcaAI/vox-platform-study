/** TASK-1153 — a platform default a tenant may replace in either direction, on the existing cascade. */
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { isRecordingRetentionWindow, RECORDINGS_RETENTION_DAYS_KEY } from '../descriptors/recordings.descriptors';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import { SettingsRegistryWriteService } from '../settings-registry-write.service';
import { TenantSettingsService } from '../tenant-settings.service';

const TENANT = '01900000-0000-7000-8000-00000000000a';
const OTHER = '01900000-0000-7000-8000-00000000000b';

function resolver(platform: unknown, tenants: Record<string, unknown> = {}) {
  return new TenantSettingsService({
    getValueFromCache: vi.fn(() => platform),
    getTenantValueFromCache: vi.fn((tenantId: string) => tenants[tenantId]),
  } as never);
}

describe('recordings.retentionDays', () => {
  it('is registered tenant-writable, defaulting to keep', () => {
    expect(HOPE_SETTINGS_REGISTRY.get(RECORDINGS_RETENTION_DAYS_KEY)).toMatchObject({ maxScope: 'tenant', globalOnly: false, default: 0, category: 'Data retention' });
  });

  it('AC-4: no value at any tier is keep', () => {
    expect(resolver(null).resolve(RECORDINGS_RETENTION_DAYS_KEY, TENANT)).toMatchObject({ value: 0, source: 'code-default' });
  });

  it('AC-1: a tenant with no value takes the platform default', () => {
    expect(resolver(90).resolve(RECORDINGS_RETENTION_DAYS_KEY, TENANT)).toMatchObject({ value: 90, source: 'system' });
  });

  it.each([
    ['longer', 365],
    ['shorter', 30],
    ['keep', 0],
  ])('AC-2: a tenant value wins when %s than the platform, for that tenant only', (_label, value) => {
    const settings = resolver(90, { [TENANT]: value });
    expect(settings.resolve(RECORDINGS_RETENTION_DAYS_KEY, TENANT)).toMatchObject({ value, source: 'tenant' });
    expect(settings.resolve(RECORDINGS_RETENTION_DAYS_KEY, OTHER)).toMatchObject({ value: 90, source: 'system' });
  });

  it.each([
    [0, true],
    [30, true],
    [3650, true],
    [29, false],
    [3651, false],
    [1.5, false],
    [-1, false],
    ['30', false],
    [null, false],
  ])('accepts %j as a window: %s', (value, ok) => {
    expect(isRecordingRetentionWindow(value)).toBe(ok);
    expect(HOPE_SETTINGS_REGISTRY.get(RECORDINGS_RETENTION_DAYS_KEY)?.validate?.(value) === undefined).toBe(ok);
  });
});

describe('who may write recordings.retentionDays', () => {
  function writer(roles: string[]) {
    const user = { id: 'user-1', roles };
    const globalSettings = { update: vi.fn(), create: vi.fn(async () => ({ id: 'row-1', version: 1 })) };
    const cls = {
      get: vi.fn((key: string) => (key === 'user' ? user : key === 'tenantId' ? TENANT : undefined)),
      set: vi.fn(),
      run: vi.fn(async (fn: () => unknown) => fn()),
    };
    const service = new SettingsRegistryWriteService(
      { getFromCache: vi.fn(), refreshCache: vi.fn(async () => undefined) } as never,
      globalSettings as never,
      { emit: vi.fn() } as never,
      cls as never,
      { findFirst: vi.fn(async () => null) } as never,
    );
    return { service, globalSettings };
  }

  it('AC-2: a tenant admin writes their own tenant', async () => {
    const { service, globalSettings } = writer(['TENANT_ADMIN']);
    await service.write(RECORDINGS_RETENTION_DAYS_KEY, 365, { scope: 'tenant' });
    expect(globalSettings.create).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT, key: RECORDINGS_RETENTION_DAYS_KEY }));
  });

  it('AC-3: a tenant admin may not change the platform default', async () => {
    const { service, globalSettings } = writer(['TENANT_ADMIN']);
    await expect(service.write(RECORDINGS_RETENTION_DAYS_KEY, 90, { scope: 'system' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(globalSettings.create).not.toHaveBeenCalled();
  });

  it('AC-1: a platform admin writes the platform default', async () => {
    const { service, globalSettings } = writer(['SUPER_ADMIN']);
    await service.write(RECORDINGS_RETENTION_DAYS_KEY, 90, { scope: 'system' });
    expect(globalSettings.create).toHaveBeenCalled();
  });

  it('refuses a window under the floor at any scope', async () => {
    const { service, globalSettings } = writer(['SUPER_ADMIN']);
    await expect(service.write(RECORDINGS_RETENTION_DAYS_KEY, 7, { scope: 'tenant' })).rejects.toThrow(/whole number from 30/);
    expect(globalSettings.create).not.toHaveBeenCalled();
  });
});
