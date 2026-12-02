/**
 * TASK-1166 AC-C5/C6 — `PATCH admin/ai-models/:id/availability`: a platform admin limits a built-in
 * model to plans. `dryRun` returns the impact (tenants and agents that lose the model) and writes
 * nothing; a real run writes `limitedToPlans` on a CAS and broadcasts a sys-event.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { ModelAvailabilityAdminService } from '../model-availability-admin.service';

let user: Record<string, unknown> = { id: 'root', roles: ['SUPER_ADMIN'] };
let clsTenant: string | null = null;
const cls = { get: vi.fn((k: string) => (k === 'user' ? user : k === 'tenantId' ? clsTenant : undefined)) };
const emitter = { emit: vi.fn() };

function modelRow(over: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { id: 'm-1', slug: 'gemma', tenantId: SYSTEM_TENANT_ID, version: 3, limitedToPlans: [], ...over };
  return row;
}
let current = modelRow();
const models = {
  findByIdOrNull: vi.fn(async () => current),
  updateWithVersion: vi.fn(async (_id: string, entity: Record<string, unknown>) => ({ ...entity, version: 4 })),
};
const tenants = {
  findAll: vi.fn(async ({ filters }: { filters: { plan: { in: string[] } } }) =>
    [
      { id: 't-starter', name: 'Clinic S', plan: 'STARTER' },
      { id: 't-pro', name: 'Clinic P', plan: 'PRO' },
      { id: 't-ent', name: 'Clinic E', plan: 'ENTERPRISE' },
    ].filter((t) => filters.plan.in.includes(t.plan)),
  ),
};
const usage = {
  referrersOf: vi.fn(async () => [
    { kind: 'agent', tenantId: 't-starter', id: 'a-1', name: 'Summariser (summ v2)' },
    { kind: 'agent', tenantId: 't-ent', id: 'a-2', name: 'Scribe (scribe v1)' },
    { kind: 'routing-policy', tenantId: 't-starter', id: 'r-1', name: 'x' },
  ]),
};

const make = () => new ModelAvailabilityAdminService(models as never, tenants as never, usage as never, {} as never, { baseClient: { lane: 'base' } } as never, emitter as never, cls as never);

beforeEach(() => {
  vi.clearAllMocks();
  user = { id: 'root', roles: ['SUPER_ADMIN'] };
  clsTenant = null;
  current = modelRow();
});

describe('TASK-1166 ModelAvailabilityAdminService.setAvailability', () => {
  it('AC-C6: dryRun returns the tenants and agents that lose the model, and writes nothing', async () => {
    const res = await make().setAvailability('m-1', { limitedToPlans: ['ENTERPRISE'] as never, dryRun: true }, 3);
    expect(res.applied).toBe(false);
    expect(res.losingPlans.sort()).toEqual(['PRO', 'STARTER']);
    expect(res.impact.tenants.map((t) => t.id).sort()).toEqual(['t-pro', 't-starter']);
    expect(res.impact.agents).toEqual([{ tenantId: 't-starter', id: 'a-1', name: 'Summariser (summ v2)' }]);
    expect(res.impact).toMatchObject({ tenantCount: 2, agentCount: 1 });
    expect(models.updateWithVersion).not.toHaveBeenCalled();
    expect(emitter.emit).not.toHaveBeenCalled();
  });

  it('a real run writes limitedToPlans on a CAS of the expected version and broadcasts ResourceUpdated', async () => {
    const res = await make().setAvailability('m-1', { limitedToPlans: ['PRO', 'ENTERPRISE', 'PRO'] as never }, 3);
    expect(res.applied).toBe(true);
    expect(res.limitedToPlans).toEqual(['PRO', 'ENTERPRISE']);
    expect(res.version).toBe(4);
    const [id, entity, version, lane] = models.updateWithVersion.mock.calls[0] as unknown as [string, Record<string, unknown>, number, unknown];
    expect([id, version, lane]).toEqual(['m-1', 3, { lane: 'base' }]);
    expect(entity.limitedToPlans).toEqual(['PRO', 'ENTERPRISE']);
    expect(emitter.emit).toHaveBeenCalledWith(SysEventType.ResourceUpdated, expect.objectContaining({ resourceType: ResourceType.AiModel, resourceId: 'm-1' }));
  });

  it('widening to every plan loses no one', async () => {
    current = modelRow({ limitedToPlans: ['ENTERPRISE'] });
    const res = await make().setAvailability('m-1', { limitedToPlans: [], dryRun: true }, 3);
    expect(res.losingPlans).toEqual([]);
    expect(res.impact).toMatchObject({ tenantCount: 0, agentCount: 0 });
    expect(tenants.findAll).not.toHaveBeenCalled();
  });

  it('a plan outside STARTER / PRO / ENTERPRISE is 400 PLAN_NOT_OFFERED', async () => {
    await expect(make().setAvailability('m-1', { limitedToPlans: ['TRIAL'] as never }, 3)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('AC-C5: a tenant admin cannot set a plan limit (403), nor a platform admin with a working tenant', async () => {
    user = { id: 'u', roles: ['TENANT_ADMIN'] };
    await expect(make().setAvailability('m-1', { limitedToPlans: [] }, 3)).rejects.toBeInstanceOf(ForbiddenException);
    user = { id: 'root', roles: ['SUPER_ADMIN'] };
    clsTenant = 't-pro';
    await expect(make().setAvailability('m-1', { limitedToPlans: [] }, 3)).rejects.toBeInstanceOf(ForbiddenException);
    expect(models.findByIdOrNull).not.toHaveBeenCalled();
  });

  it('a tenant-owned or unknown model is 404', async () => {
    current = modelRow({ tenantId: 't-pro' });
    await expect(make().setAvailability('m-1', { limitedToPlans: [] }, 3)).rejects.toBeInstanceOf(NotFoundException);
  });
});
