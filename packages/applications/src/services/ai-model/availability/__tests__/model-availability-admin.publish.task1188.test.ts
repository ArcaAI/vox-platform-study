/**
 * TASK-1188 C-3 / J5 — publishing a built-in model, or a SYSTEM connection, to a list of tenants.
 *
 *  - `PATCH admin/ai-models/:id/availability` now takes `limitedToTenants` beside `limitedToPlans`
 *    (either may be omitted = unchanged). Empty = every tenant.
 *  - `PATCH admin/ai-models/connections/:connectionId/availability` sets it on a SYSTEM connection.
 *  - Tenant ids must exist and must not be SYSTEM (400). SYSTEM rows only (404), platform admin only (403).
 *  - `dryRun` returns the tenants that LOSE the model × their agents AND workflows; writes nothing.
 *
 * Boundaries mocked: repositories and the usage reader (I/O).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { ModelAvailabilityAdminService } from '../model-availability-admin.service';

const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';
const T3 = '33333333-3333-3333-3333-333333333333';
const TENANTS = [
  { id: T1, name: 'Clinic 1', plan: 'STARTER' },
  { id: T2, name: 'Clinic 2', plan: 'PRO' },
  { id: T3, name: 'Clinic 3', plan: 'ENTERPRISE' },
];

let user: Record<string, unknown> = { id: 'root', roles: ['SUPER_ADMIN'] };
let clsTenant: string | null = null;
const cls = { get: vi.fn((k: string) => (k === 'user' ? user : k === 'tenantId' ? clsTenant : undefined)) };
const emitter = { emit: vi.fn() };

let model: Record<string, unknown>;
let connection: Record<string, unknown>;
const models = {
  findByIdOrNull: vi.fn(async () => model),
  findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) =>
    filters.sourceConnectionId === 'c-sys' ? [{ id: 'm-on-conn', slug: 'pool-model', tenantId: SYSTEM_TENANT_ID }] : [],
  ),
  updateWithVersion: vi.fn(async (_id: string, entity: Record<string, unknown>) => ({ ...entity, version: 4 })),
};
const connections = {
  findByIdOrNull: vi.fn(async () => connection),
  updateWithVersion: vi.fn(async (_id: string, entity: Record<string, unknown>) => ({ ...entity, version: 9 })),
};
const matches = (row: Record<string, unknown>, filters: Record<string, unknown>) =>
  Object.entries(filters).every(([key, want]) =>
    want && typeof want === 'object' && 'in' in (want as object) ? (want as { in: unknown[] }).in.includes(row[key]) : row[key] === want,
  );
const tenants = { findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => TENANTS.filter((t) => matches(t, filters ?? {}))) };
const usage = {
  referrersOf: vi.fn(async (m: { slug: string }) => [
    { kind: 'agent', tenantId: T1, id: `a-1-${m.slug}`, name: 'Scribe (scribe v1)' },
    { kind: 'agent', tenantId: T3, id: `a-3-${m.slug}`, name: 'Summariser (summ v2)' },
    { kind: 'workflow', tenantId: T3, id: `wf-3-${m.slug}`, name: 'Intake (intake v1)' },
    { kind: 'workflow', tenantId: T1, id: `wf-1-${m.slug}`, name: 'Discharge (discharge v1)' },
    { kind: 'routing-policy', tenantId: T3, id: 'r-1', name: 'x' },
  ]),
};

const make = () =>
  new ModelAvailabilityAdminService(
    models as never,
    tenants as never,
    usage as never,
    connections as never,
    { baseClient: { lane: 'base' } } as never,
    emitter as never,
    cls as never,
  );

beforeEach(() => {
  vi.clearAllMocks();
  user = { id: 'root', roles: ['SUPER_ADMIN'] };
  clsTenant = null;
  model = { id: 'm-1', slug: 'gemma', tenantId: SYSTEM_TENANT_ID, version: 3, limitedToPlans: [], limitedToTenants: [] };
  connection = {
    id: 'c-sys',
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: 'openai-compatible',
    slug: 'gpu-pool',
    defaultForProvider: null,
    version: 8,
    limitedToTenants: [],
  };
});

describe('TASK-1188 C-3 setAvailability — limitedToTenants on a built-in model', () => {
  it('J5: a dry run publishing to T1 and T2 returns T3 as losing, with its agents AND workflows; nothing is written', async () => {
    const res = await make().setAvailability('m-1', { limitedToTenants: [T1, T2], dryRun: true }, 3);
    expect(res.applied).toBe(false);
    expect(res.limitedToTenants).toEqual([T1, T2]);
    expect(res.previousLimitedToTenants).toEqual([]);
    expect(res.limitedToPlans).toEqual([]); // omitted = unchanged
    expect(res.impact.tenants.map((t) => t.id)).toEqual([T3]);
    expect(res.impact.agents).toEqual([{ tenantId: T3, id: 'a-3-gemma', name: 'Summariser (summ v2)' }]);
    expect(res.impact.workflows).toEqual([{ tenantId: T3, id: 'wf-3-gemma', name: 'Intake (intake v1)' }]);
    expect(res.impact).toMatchObject({ tenantCount: 1, agentCount: 1, workflowCount: 1 });
    expect(models.updateWithVersion).not.toHaveBeenCalled();
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('a real run writes limitedToTenants (de-duplicated) on a CAS, keeps the plans, and broadcasts ResourceUpdated', async () => {
    model = { ...model, limitedToPlans: ['PRO'] };
    const res = await make().setAvailability('m-1', { limitedToTenants: [T2, T2] }, 3);
    expect(res.applied).toBe(true);
    const [, entity, version] = models.updateWithVersion.mock.calls[0] as unknown as [string, Record<string, unknown>, number];
    expect(version).toBe(3);
    expect(entity).toMatchObject({ limitedToTenants: [T2], limitedToPlans: ['PRO'] });
    expect(emitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceUpdated,
      expect.objectContaining({ resourceType: ResourceType.AiModel, resourceId: 'm-1', data: expect.objectContaining({ limitedToTenants: [T2] }) }),
    );
  });

  it('widening back to every tenant loses no one', async () => {
    model = { ...model, limitedToTenants: [T1] };
    const res = await make().setAvailability('m-1', { limitedToTenants: [], dryRun: true }, 3);
    expect(res.impact).toMatchObject({ tenantCount: 0, agentCount: 0, workflowCount: 0 });
  });

  it('a plan change dry run also reports workflows (J5)', async () => {
    const res = await make().setAvailability('m-1', { limitedToPlans: ['ENTERPRISE'] as never, dryRun: true }, 3);
    expect(res.impact.tenants.map((t) => t.id).sort()).toEqual([T1, T2]);
    expect(res.impact.workflows).toEqual([{ tenantId: T1, id: 'wf-1-gemma', name: 'Discharge (discharge v1)' }]);
  });

  it('a tenant already outside the plans is not reported as losing by a publish change', async () => {
    model = { ...model, limitedToPlans: ['STARTER', 'PRO'] };
    const res = await make().setAvailability('m-1', { limitedToTenants: [T1], dryRun: true }, 3);
    expect(res.impact.tenants.map((t) => t.id)).toEqual([T2]);
  });

  it('the SYSTEM tenant cannot be listed (400 TENANT_NOT_PUBLISHABLE)', async () => {
    const error = await make()
      .setAvailability('m-1', { limitedToTenants: [SYSTEM_TENANT_ID] }, 3)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'TENANT_NOT_PUBLISHABLE' });
  });

  it('an unknown tenant id is 400 TENANT_NOT_FOUND and nothing is written', async () => {
    const error = await make()
      .setAvailability('m-1', { limitedToTenants: [T1, '99999999-9999-9999-9999-999999999999'] }, 3)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toMatchObject({ code: 'TENANT_NOT_FOUND' });
    expect(models.updateWithVersion).not.toHaveBeenCalled();
  });

  it('a tenant admin is 403 before any read', async () => {
    user = { id: 'u', roles: ['TENANT_ADMIN'] };
    await expect(make().setAvailability('m-1', { limitedToTenants: [T1] }, 3)).rejects.toBeInstanceOf(ForbiddenException);
    expect(models.findByIdOrNull).not.toHaveBeenCalled();
  });
});

describe('TASK-1188 C-3 setConnectionAvailability — limitedToTenants on a SYSTEM connection', () => {
  it('J5: a dry run reports the losing tenants × agents and workflows of every model declared on the connection', async () => {
    const res = await make().setConnectionAvailability('c-sys', { limitedToTenants: [T1], dryRun: true }, 8);
    expect(res).toMatchObject({
      connectionId: 'c-sys',
      slug: 'gpu-pool',
      service: 'llm',
      applied: false,
      limitedToTenants: [T1],
      previousLimitedToTenants: [],
    });
    expect(res.models).toEqual([{ id: 'm-on-conn', slug: 'pool-model' }]);
    expect(res.impact.tenants.map((t) => t.id).sort()).toEqual([T2, T3]);
    expect(res.impact.agents).toEqual([{ tenantId: T3, id: 'a-3-pool-model', name: 'Summariser (summ v2)' }]);
    expect(res.impact.workflows).toEqual([{ tenantId: T3, id: 'wf-3-pool-model', name: 'Intake (intake v1)' }]);
    expect(connections.updateWithVersion).not.toHaveBeenCalled();
  });

  it('a real run writes on a CAS of the expected version and broadcasts ResourceUpdated for the connection', async () => {
    const res = await make().setConnectionAvailability('c-sys', { limitedToTenants: [T1, T1] }, 8);
    expect(res).toMatchObject({ applied: true, version: 9, limitedToTenants: [T1] });
    const [, entity, version] = connections.updateWithVersion.mock.calls[0] as unknown as [string, Record<string, unknown>, number];
    expect([entity.limitedToTenants, version]).toEqual([[T1], 8]);
    expect(emitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceUpdated,
      expect.objectContaining({ resourceType: ResourceType.AiProviderConnection, resourceId: 'c-sys' }),
    );
  });

  it("a tenant's own connection is 404 (only SYSTEM rows are published)", async () => {
    connection = { ...connection, tenantId: T1 };
    await expect(make().setConnectionAvailability('c-sys', { limitedToTenants: [T1] }, 8)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a platform admin with a working tenant is 403', async () => {
    clsTenant = T1;
    await expect(make().setConnectionAvailability('c-sys', { limitedToTenants: [T1] }, 8)).rejects.toBeInstanceOf(ForbiddenException);
    expect(connections.findByIdOrNull).not.toHaveBeenCalled();
  });

  it('SYSTEM in the list is 400', async () => {
    await expect(make().setConnectionAvailability('c-sys', { limitedToTenants: [SYSTEM_TENANT_ID] }, 8)).rejects.toBeInstanceOf(BadRequestException);
  });
});
