/**
 * TASK-1188 C-4 (P3-OD-3) — `ProviderSpendCapService`: platform-governed caps on a tenant's
 * platform-funded provider spend.
 *
 *  - writes are platform-admin only (403, row-independent, checked first); a tenant admin reads its
 *    own caps on the tenant plane;
 *  - a cap of another tenant is 404 (404-over-403); an unknown tenant is 404; the SYSTEM tenant is 403;
 *  - `connectionId`, when set, is a SYSTEM connection of that (service, provider), else 400;
 *  - at most one provider-wide cap per (tenant, service, provider) (409), and a soft-deleted key is
 *    restored rather than colliding with the unique index;
 *  - PATCH is a compare-and-set on `_version`; every mutation broadcasts a sys-event and drops the
 *    tenant's cached cap state.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { ProviderSpendCapEntityMapper, ResourceStatusType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { ProviderSpendCapService } from '../provider-spend-cap.service';

const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';
const SUPER = { id: 'admin', roles: ['SUPER_ADMIN'], tenantId: T2 };
const TENANT_ADMIN = { id: 'ta', roles: ['TENANT_ADMIN'], tenantId: T1 };

const capEntity = (over: Record<string, unknown> = {}) =>
  ProviderSpendCapEntityMapper.getInstance().toDomainEntity({
    id: 'cap-1',
    tenantId: T1,
    service: 'llm',
    provider: 'azure',
    connectionId: null,
    monthlyCapMicros: 1000n,
    notifyAtPct: [80, 100],
    lastNotifiedPct: null,
    lastNotifiedPeriod: null,
    resourceStatus: ResourceStatusType.ENABLED,
    version: 2,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    ...over,
  } as never);

function make(opts: { user?: unknown; clsTenant?: string | null; existing?: unknown[]; systemConnections?: unknown[]; tenant?: unknown } = {}) {
  const store = new Map<string, unknown>([
    ['user', opts.user ?? SUPER],
    ['tenantId', opts.clsTenant === undefined ? T2 : opts.clsTenant],
  ]);
  const tenantsSeen: unknown[] = [];
  const cls = {
    get: vi.fn((k: string) => store.get(k)),
    set: vi.fn((k: string, v: unknown) => {
      store.set(k, v);
      if (k === 'tenantId') tenantsSeen.push(v);
    }),
    run: vi.fn(async (_o: unknown, fn: () => Promise<unknown>) => {
      const before = store.get('tenantId');
      try {
        return await fn();
      } finally {
        store.set('tenantId', before);
      }
    }),
    getId: vi.fn(() => 'req-1'),
  };
  const emitter = { emit: vi.fn() };
  const caps = {
    findAll: vi.fn(async () => opts.existing ?? []),
    findByIdOrNull: vi.fn(async (id: string) => (opts.existing as Array<{ id: string }> | undefined)?.find((c) => c.id === id) ?? null),
    findByKey: vi.fn(async () => (opts.existing as unknown[] | undefined)?.[0] ?? null),
    create: vi.fn(async (entity: unknown) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
    softDelete: vi.fn(async () => capEntity({ resourceStatus: ResourceStatusType.DELETED })),
    restore: vi.fn(async () => capEntity({ resourceStatus: ResourceStatusType.ENABLED, version: 5 })),
  };
  const connections = { findAll: vi.fn(async () => opts.systemConnections ?? []) };
  const tenants = { findByIdOrNull: vi.fn(async (id: string) => (opts.tenant === undefined ? { id } : opts.tenant)) };
  const meter = {
    snapshot: vi.fn(async (tenantId: string) => ({ tenantId, period: '2026-11', caps: [], state: {} })),
    invalidate: vi.fn(),
  };
  const service = new ProviderSpendCapService(emitter as never, cls as never, caps as never, connections as never, tenants as never, meter as never);
  return { service, caps, connections, tenants, meter, emitter, tenantsSeen };
}

const createDto = (over: Record<string, unknown> = {}) => ({ service: 'llm', provider: 'azure', monthlyCapMicros: 1000, ...over });
const SYS_AZURE = { id: 'sys-azure', tenantId: SYSTEM_TENANT_ID, service: 'llm', provider: 'azure', defaultForProvider: 'azure' };

describe('TASK-1188 C-4 ProviderSpendCapService — create', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a platform admin creates a provider-wide cap for the tenant, in that tenant, and broadcasts it', async () => {
    const { service, caps, emitter, meter, tenantsSeen } = make({ systemConnections: [SYS_AZURE] });
    const created = await service.create(T1, createDto() as never);
    expect(created).toMatchObject({ tenantId: T1, service: 'llm', provider: 'azure', connectionId: null, monthlyCapMicros: 1000, notifyAtPct: [80, 100] });
    expect(caps.create).toHaveBeenCalledTimes(1);
    expect(tenantsSeen).toContain(T1);
    expect(emitter.emit).toHaveBeenCalledWith(SysEventType.ResourceCreated, expect.objectContaining({ resourceType: 'ProviderSpendCap', tenantId: T1 }));
    expect(meter.invalidate).toHaveBeenCalledWith(T1);
  });

  it('a tenant admin is refused with 403 before anything is read', async () => {
    const { service, caps, tenants } = make({ user: TENANT_ADMIN, clsTenant: T1 });
    await expect(service.create(T1, createDto() as never)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tenants.findByIdOrNull).not.toHaveBeenCalled();
    expect(caps.create).not.toHaveBeenCalled();
  });

  it('the SYSTEM tenant is 403 (a configuration tier, never capped)', async () => {
    const { service } = make();
    await expect(service.create(SYSTEM_TENANT_ID, createDto() as never)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('an unknown tenant is 404', async () => {
    const { service } = make({ tenant: null });
    await expect(service.create(T1, createDto() as never)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a connection cap must name a SYSTEM connection of the same (service, provider)', async () => {
    const own = { id: 'own', tenantId: T1, service: 'llm', provider: 'azure' };
    const otherProvider = { ...SYS_AZURE, id: 'sys-openai', provider: 'openai' };
    for (const rows of [[], [own], [otherProvider]]) {
      const { service, caps } = make({ systemConnections: rows });
      const error = await service.create(T1, createDto({ connectionId: (rows[0] as { id?: string })?.id ?? 'nope' }) as never).catch((e: unknown) => e);
      expect((error as { getStatus(): number }).getStatus()).toBe(400);
      expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'SPEND_CAP_INVALID_CONNECTION' });
      expect(caps.create).not.toHaveBeenCalled();
    }
    const { service } = make({ systemConnections: [SYS_AZURE] });
    await expect(service.create(T1, createDto({ connectionId: 'sys-azure' }) as never)).resolves.toMatchObject({ connectionId: 'sys-azure' });
  });

  it('a provider with no platform connection and outside the known vocabulary is 400', async () => {
    const { service } = make({ systemConnections: [] });
    const error = await service.create(T1, createDto({ provider: 'not-a-vendor' }) as never).catch((e: unknown) => e);
    expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'SPEND_CAP_UNKNOWN_PROVIDER' });
  });

  it('at most one provider-wide cap per (tenant, service, provider): a live one is 409', async () => {
    const { service, caps } = make({ systemConnections: [SYS_AZURE], existing: [capEntity()] });
    const error = await service.create(T1, createDto() as never).catch((e: unknown) => e);
    expect((error as { getStatus(): number }).getStatus()).toBe(409);
    expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'SPEND_CAP_DUPLICATE' });
    expect(caps.findByKey).toHaveBeenCalledWith(T1, 'llm', 'azure', null);
    expect(caps.create).not.toHaveBeenCalled();
  });

  it('a soft-deleted cap on the same key is restored with the new values (the unique index still holds it)', async () => {
    const { service, caps } = make({ systemConnections: [SYS_AZURE], existing: [capEntity({ resourceStatus: ResourceStatusType.DELETED })] });
    const restored = await service.create(T1, createDto({ monthlyCapMicros: 5000 }) as never);
    expect(caps.restore).toHaveBeenCalledWith('cap-1', 'admin');
    expect(caps.create).not.toHaveBeenCalled();
    expect(caps.updateWithVersion).toHaveBeenCalledWith('cap-1', expect.anything(), 5);
    expect(restored.monthlyCapMicros).toBe(5000);
  });
});

describe('TASK-1188 C-4 ProviderSpendCapService — update / delete', () => {
  beforeEach(() => vi.clearAllMocks());

  it('PATCH is a compare-and-set on the version and broadcasts previous/new versions', async () => {
    const { service, caps, emitter, meter } = make({ existing: [capEntity()] });
    caps.updateWithVersion.mockImplementation(async (_id: string, entity: unknown) => Object.assign(entity as object, {}) as never);
    const out = await service.update(T1, 'cap-1', { monthlyCapMicros: 2000, expectedVersion: 2 } as never);
    expect(caps.updateWithVersion).toHaveBeenCalledWith('cap-1', expect.anything(), 2);
    expect(out.monthlyCapMicros).toBe(2000);
    expect(emitter.emit).toHaveBeenCalledWith(SysEventType.ResourceUpdated, expect.objectContaining({ resourceId: 'cap-1', tenantId: T1 }));
    expect(meter.invalidate).toHaveBeenCalledWith(T1);
  });

  it('a stale version is 412 before anything is written', async () => {
    const { service, caps } = make({ existing: [capEntity()] });
    const error = await service.update(T1, 'cap-1', { monthlyCapMicros: 2000, expectedVersion: 1 } as never).catch((e: unknown) => e);
    // Mapped to 412 by the gateway's exception interceptor.
    expect(error).toBeInstanceOf(OptimisticConcurrencyException);
    expect(caps.updateWithVersion).not.toHaveBeenCalled();
  });

  it('a cap of another tenant is 404, never 403', async () => {
    const { service, caps } = make({ existing: [capEntity({ tenantId: T2 })] });
    await expect(service.update(T1, 'cap-1', { monthlyCapMicros: 2000, expectedVersion: 2 } as never)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove(T1, 'cap-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(caps.updateWithVersion).not.toHaveBeenCalled();
    expect(caps.softDelete).not.toHaveBeenCalled();
  });

  it('a tenant admin cannot edit or delete its own cap (403)', async () => {
    const { service } = make({ user: TENANT_ADMIN, clsTenant: T1, existing: [capEntity()] });
    await expect(service.update(T1, 'cap-1', { monthlyCapMicros: 1, expectedVersion: 2 } as never)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.remove(T1, 'cap-1')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('delete is a soft delete, broadcast, and drops the cached state', async () => {
    const { service, caps, emitter, meter } = make({ existing: [capEntity()] });
    await service.remove(T1, 'cap-1');
    expect(caps.softDelete).toHaveBeenCalledWith('cap-1', 'admin');
    expect(emitter.emit).toHaveBeenCalledWith(SysEventType.ResourceDeleted, expect.objectContaining({ resourceId: 'cap-1', tenantId: T1 }));
    expect(meter.invalidate).toHaveBeenCalledWith(T1);
  });
});

describe('TASK-1188 C-4 ProviderSpendCapService — reads', () => {
  beforeEach(() => vi.clearAllMocks());

  it("the tenant plane lists the caller's own caps with this month's spend", async () => {
    const cap = capEntity();
    const { service, meter } = make({ user: TENANT_ADMIN, clsTenant: T1, existing: [cap] });
    meter.snapshot.mockResolvedValue({ tenantId: T1, period: '2026-11', caps: [{ cap, spentMicros: 850n, pct: 85, reached: false }], state: {} } as never);
    const rows = await service.listMine();
    expect(meter.snapshot).toHaveBeenCalledWith(T1);
    expect(rows).toEqual([expect.objectContaining({ id: 'cap-1', period: '2026-11', spentMicros: 850, spentPct: 85, reached: false, version: 2 })]);
  });

  it('a platform admin reads any tenant; a tenant admin reading another tenant on the admin plane is 404', async () => {
    const { service } = make({ existing: [capEntity()] });
    await expect(service.listForTenant(T1)).resolves.toHaveLength(1);
    const tenantAdmin = make({ user: TENANT_ADMIN, clsTenant: T1, existing: [capEntity()] }).service;
    await expect(tenantAdmin.listForTenant(T2)).rejects.toBeInstanceOf(NotFoundException);
    await expect(tenantAdmin.getForTenant(T1, 'cap-1')).resolves.toMatchObject({ id: 'cap-1' });
  });

  it('a disabled cap reports no spend', async () => {
    const { service } = make({ existing: [capEntity({ resourceStatus: ResourceStatusType.DISABLED })] });
    const [row] = await service.listForTenant(T1);
    expect(row).toMatchObject({ resourceStatus: 'DISABLED', spentMicros: null, spentPct: null, reached: false });
  });
});
