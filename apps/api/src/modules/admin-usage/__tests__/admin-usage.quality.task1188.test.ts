/**
 * TASK-1188 G3 / H6 — the latency and BYO-activity routes on the usage surface: scoping and
 * delegation only (the window bounds, the super-admin gate on the cross-tenant table and the row
 * shapes are proven in `usage-analytics.quality.task1188.test.ts`).
 */
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';

import { AdminUsageController } from '../admin-usage.controller';
import { MyUsageController } from '../my-usage.controller';

const SUPER = { roles: ['SUPER_ADMIN'] };
const service = () => ({ getProviderLatency: vi.fn().mockResolvedValue({ rows: [] }), listByoActivity: vi.fn().mockResolvedValue({ data: [] }) });
const cls = (ctx: Record<string, unknown>) => ({ get: vi.fn((key: string) => ctx[key]) });

describe('tenants/me — the tenant’s own latency and BYO activity', () => {
  it('usage-latency reads the CLS tenant, never a query override', async () => {
    const usage = service();
    const controller = new MyUsageController(usage as never, cls({ tenantId: 'tenant-1' }) as never);
    await controller.latency({ from: '2026-11-01T00:00:00.000Z', to: '2026-11-08T00:00:00.000Z' });
    expect(usage.getProviderLatency).toHaveBeenCalledWith('tenant-1', { from: '2026-11-01T00:00:00.000Z', to: '2026-11-08T00:00:00.000Z' });
  });

  it('byo-activity reads the CLS tenant and passes the page through', async () => {
    const usage = service();
    const controller = new MyUsageController(usage as never, cls({ tenantId: 'tenant-1' }) as never);
    await controller.byoActivity({ limit: 10, cursor: 'c' });
    expect(usage.listByoActivity).toHaveBeenCalledWith('tenant-1', { limit: 10, cursor: 'c' });
  });

  it('a caller with no tenant context is told to use the admin routes (400)', () => {
    const controller = new MyUsageController(service() as never, cls({}) as never);
    expect(() => controller.latency({})).toThrow(BadRequestException);
    expect(() => controller.byoActivity({})).toThrow(BadRequestException);
  });
});

describe('admin/usage — the platform admin views', () => {
  it('provider-latency with no tenantId is the cross-tenant table (service gates it to a super admin)', async () => {
    const usage = service();
    const controller = new AdminUsageController(usage as never, cls({ user: SUPER, tenantId: 'working-tenant' }) as never);
    await controller.providerLatency({ limit: 20, offset: 40 });
    expect(usage.getProviderLatency).toHaveBeenCalledWith(undefined, { limit: 20, offset: 40 });
  });

  it('provider-latency with a tenantId narrows to it; a tenant-bound caller naming a foreign one is refused (403)', async () => {
    const usage = service();
    await new AdminUsageController(usage as never, cls({ user: SUPER }) as never).providerLatency({ tenantId: 'tenant-9' });
    expect(usage.getProviderLatency).toHaveBeenCalledWith('tenant-9', {});

    const pinned = new AdminUsageController(
      service() as never,
      cls({ user: { roles: ['TENANT_ADMIN'], tenantId: 'tenant-1' }, tenantId: 'tenant-1' }) as never,
    );
    expect(() => pinned.providerLatency({ tenantId: 'tenant-2' })).toThrow(ForbiddenException);
  });

  it('byo-activity is scoped like summary: a super admin names the tenant', async () => {
    const usage = service();
    await new AdminUsageController(usage as never, cls({ user: SUPER }) as never).byoActivity({ tenantId: 'tenant-9', limit: 5 });
    expect(usage.listByoActivity).toHaveBeenCalledWith('tenant-9', { limit: 5 });
  });
});
