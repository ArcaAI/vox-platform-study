/**
 * TASK-1153 — `recordings.retentionDays` is the window a sweep deletes PHI by, so one tenant's value
 * must never govern another. Runs the real cascade and the real write lane over fakes. Like the other
 * files here it stays free of `@arcaai/domains`.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { SettingsRegistryWriteService, TenantSettingsService } from '@arcaai/applications';
import { createCrossTenantFixture } from './fixtures';

const KEY = 'recordings.retentionDays';
const fx = createCrossTenantFixture();

function cascade(platform: number | null, tenants: Record<string, number>) {
  return new TenantSettingsService({
    getValueFromCache: () => platform,
    getTenantValueFromCache: (tenantId: string) => tenants[tenantId] ?? null,
  } as any);
}

function writerIn(tenantId: string) {
  const user = { id: 'user-a', roles: ['TENANT_ADMIN'] };
  const globalSettings = { update: vi.fn(), create: vi.fn(async () => ({ id: 'row-1', version: 1 })) };
  const cls = {
    get: vi.fn((key: string) => (key === 'user' ? user : key === 'tenantId' ? tenantId : undefined)),
    set: vi.fn(),
    run: vi.fn(async (fn: () => unknown) => fn()),
  };
  const service = new SettingsRegistryWriteService(
    { getFromCache: vi.fn(), refreshCache: vi.fn(async () => undefined) } as any,
    globalSettings as any,
    { emit: vi.fn() } as any,
    cls as any,
    { findFirst: vi.fn(async () => null) } as any,
  );
  return { service, globalSettings };
}

describe('recordings.retentionDays across tenants', () => {
  it('AC-2: tenant A\'s window answers for A, and B gets the platform default', () => {
    const settings = cascade(365, { [fx.tenantA.id]: 30 });
    expect(settings.resolve(KEY, fx.tenantA.id)).toMatchObject({ value: 30, source: 'tenant' });
    expect(settings.resolve(KEY, fx.tenantB.id)).toMatchObject({ value: 365, source: 'system' });
  });

  it('AC-2: a tenant may keep longer than the platform, and is not clamped to it', () => {
    const settings = cascade(30, { [fx.tenantA.id]: 3650 });
    expect(settings.resolve(KEY, fx.tenantA.id)).toEqual({ key: KEY, value: 3650, source: 'tenant' });
  });

  it('AC-2: A\'s value does not reach B when the platform has none', () => {
    const settings = cascade(null, { [fx.tenantA.id]: 30 });
    expect(settings.resolve(KEY, fx.tenantB.id)).toMatchObject({ value: 0, source: 'code-default' });
  });

  it('AC-2: a tenant admin\'s write lands on their own tenant only', async () => {
    const { service, globalSettings } = writerIn(fx.tenantA.id);
    await service.write(KEY, 365, { scope: 'tenant' });
    expect(globalSettings.create).toHaveBeenCalledTimes(1);
    expect(globalSettings.create).toHaveBeenCalledWith(expect.objectContaining({ tenantId: fx.tenantA.id, key: KEY }));
  });
});
