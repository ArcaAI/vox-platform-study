/**
 * TASK-1166 OD-5 — task defaults use EVERY live routing row of a tier, the elected default first and
 * then by `priority`, capped at 3, with the models read in ONE batched query.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import { AiRoutingPolicyFactory, AiRoutingPolicyStatus, ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiRoutingPolicyService } from '../ai-routing-policy.service';
import { TaskSelectionVetoedError } from '../task-selection-veto';

const TENANT = 'tenant-abc';
const KEY = 'text.generation';

function row(over: Record<string, any> = {}) {
  const entity = AiRoutingPolicyFactory.CreateAiRoutingPolicy({
    tenantId: over.tenantId ?? SYSTEM_TENANT_ID,
    taskKey: KEY,
    modelId: over.modelId,
    isDefault: over.isDefault ?? false,
    enabled: over.enabled ?? true,
    priority: over.priority ?? 0,
    status: AiRoutingPolicyStatus.ACTIVE,
  });
  if (over.resourceStatus) (entity as unknown as { _resourceStatus: ResourceStatusType })._resourceStatus = over.resourceStatus;
  return entity;
}

const isLive = (r: any) => r.resourceStatus === ResourceStatusType.ENABLED && r.enabled === true;

function makeService(rows: any[], models: Record<string, any>) {
  const repo = {
    findCandidates: vi.fn(async (tenantIds: string[], taskKey: string, _tx?: unknown, options: { includeParked?: boolean } = {}) =>
      rows
        .filter((r) => tenantIds.includes(r.tenantId) && r.taskKey === taskKey)
        .filter((r) => options.includeParked === true || isLive(r))
        .sort((a, b) => a.priority - b.priority),
    ),
  };
  const modelRepo = {
    findById: vi.fn(),
    findAll: vi.fn(async ({ filters }: { filters: { id: { in: string[] } } }) => filters.id.in.map((id) => models[id]).filter(Boolean)),
  };
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'u1', roles: [] } : undefined)) };
  const svc = new AiRoutingPolicyService(repo as any, {} as any, modelRepo as any, {} as any, { baseClient: {} } as any, {} as any, { emit: vi.fn() } as any, cls as any);
  return { svc, repo, modelRepo };
}

const m = (id: string, status = 'ENABLED') => ({ id, slug: id, resourceStatus: status });

describe('TASK-1166 AiRoutingPolicyService.resolveOrderedDefaults', () => {
  it('SYSTEM tier: elected default first, then by priority, de-duplicated, disabled models dropped, capped at 3', async () => {
    const rows = [
      row({ modelId: 'b', priority: 1 }),
      row({ modelId: 'elected', priority: 9, isDefault: true }),
      row({ modelId: 'a', priority: 0 }),
      row({ modelId: 'a', priority: 2 }), // duplicate model
      row({ modelId: 'off', priority: 3 }), // model not ENABLED
      row({ modelId: 'c', priority: 4 }),
      row({ modelId: 'd', priority: 5 }),
      row({ modelId: 'parked', priority: 0, enabled: false }),
    ];
    const { svc, modelRepo, repo } = makeService(rows, { elected: m('elected'), a: m('a'), b: m('b'), c: m('c'), d: m('d'), off: m('off', 'DISABLED') });
    const result = await svc.resolveOrderedDefaults(TENANT, KEY, { tier: 'system' });
    expect(result.source).toBe('system');
    expect(result.models.map((x) => x.id)).toEqual(['elected', 'a', 'b']);
    expect(repo.findCandidates.mock.calls[0][0]).toEqual([SYSTEM_TENANT_ID]);
    expect(modelRepo.findAll).toHaveBeenCalledTimes(1);
    expect(modelRepo.findById).not.toHaveBeenCalled();
  });

  it("tenant tier reads the tenant's own rows only, never widening", async () => {
    const { svc, repo } = makeService([row({ modelId: 'sys', isDefault: true })], { sys: m('sys') });
    const result = await svc.resolveOrderedDefaults(TENANT, KEY, { tier: 'tenant' });
    expect(result).toEqual({ source: null, models: [] });
    expect(repo.findCandidates.mock.calls[0][0]).toEqual([TENANT]);
  });

  it('tenant tier: a parked election with nothing live is a VETO', async () => {
    const { svc } = makeService([row({ tenantId: TENANT, modelId: 'x', isDefault: true, enabled: false })], { x: m('x') });
    await expect(svc.resolveOrderedDefaults(TENANT, KEY, { tier: 'tenant' })).rejects.toBeInstanceOf(TaskSelectionVetoedError);
  });

  it('honours a smaller limit', async () => {
    const { svc } = makeService([row({ modelId: 'a', isDefault: true }), row({ modelId: 'b', priority: 1 })], { a: m('a'), b: m('b') });
    expect((await svc.resolveOrderedDefaults(TENANT, KEY, { tier: 'system', limit: 1 })).models.map((x) => x.id)).toEqual(['a']);
  });
});
