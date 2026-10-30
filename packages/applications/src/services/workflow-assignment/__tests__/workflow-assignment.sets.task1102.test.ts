/**
 * TASK-1102 AC-11 (OD-12) — workflow SETS: several workflows per assignment key, exactly one
 * default per key.
 *
 *  - the first row for a key becomes the default; later rows join the set as non-defaults;
 *  - `setDefault` swaps the default in ONE transaction (demote, then promote);
 *  - deleting the default while siblings remain is 409; the last row may go;
 *  - `resolve()` serves only DEFAULT rows (exact selector, then `''`) and reports the tier;
 *  - `listWorkflowSets` returns the department and tenant sets for the picker and the gate;
 *  - department rows are guarded by `IDepartmentAdminGuard`, after the row lookup.
 */
import { ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PipelinePolicyScope, SysEventType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowAssignmentService } from '../workflow-assignment.service';

const TENANT = 'tenant-a';
const DEPT = 'dept-surgery';
const PALETTE = 'core';

interface Row {
  id: string;
  tenantId: string;
  scope: PipelinePolicyScope;
  scopeId: string | null;
  paletteKey: string;
  workflowDefinitionSlug: string;
  selectorKey: string;
  isDefault: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  hasChanges?: boolean;
  validate?: () => void;
}

function row(id: string, scope: PipelinePolicyScope, scopeId: string | null, slug: string, isDefault: boolean, selectorKey = ''): Row {
  return {
    id,
    tenantId: TENANT,
    scope,
    scopeId,
    paletteKey: PALETTE,
    workflowDefinitionSlug: slug,
    selectorKey,
    isDefault,
    version: 3,
    createdAt: new Date('2026-10-01'),
    updatedAt: new Date('2026-10-01'),
    hasChanges: true,
    validate: () => undefined,
  };
}

function make(rows: Row[], opts: { guardRejects?: boolean; tenantTierRejects?: boolean; managed?: string[] | null } = {}) {
  const live = (r: Row) => r.tenantId === TENANT;
  const assignmentRepository = {
    findAllForScope: vi.fn(async (t: string, scope: PipelinePolicyScope, scopeId: string | null, palette: string) =>
      rows.filter((r) => live(r) && r.tenantId === t && r.scope === scope && r.scopeId === scopeId && r.paletteKey === palette),
    ),
    findForScopeSelector: vi.fn(
      async (t: string, scope: PipelinePolicyScope, scopeId: string | null, palette: string, selectorKey: string) =>
        rows.find((r) => r.tenantId === t && r.scope === scope && r.scopeId === scopeId && r.paletteKey === palette && r.selectorKey === selectorKey && r.isDefault) ??
        null,
    ),
    findDefaultForScopeSelector: vi.fn(
      async (t: string, scope: PipelinePolicyScope, scopeId: string | null, palette: string, selectorKey: string) =>
        rows.find((r) => r.tenantId === t && r.scope === scope && r.scopeId === scopeId && r.paletteKey === palette && r.selectorKey === selectorKey && r.isDefault) ??
        null,
    ),
    findAllForScopeSelector: vi.fn(async (t: string, scope: PipelinePolicyScope, scopeId: string | null, palette: string, selectorKey: string) =>
      rows.filter((r) => r.tenantId === t && r.scope === scope && r.scopeId === scopeId && r.paletteKey === palette && r.selectorKey === selectorKey),
    ),
    findAllForPalette: vi.fn(async () => rows),
    findById: vi.fn(async (id: string) => rows.find((r) => r.id === id) ?? null),
    // The factory-built entity, as the repository answers it (getters intact).
    create: vi.fn(async (entity: Row) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: Row) => ({ ...entity, version: entity.version + 1 })),
    softDelete: vi.fn(async (id: string) => rows.find((r) => r.id === id)),
  };
  const changeRepository = { create: vi.fn(async (entity: unknown) => entity) };
  const workflowDefinitionRepository = { findPublishedBySlug: vi.fn(async (_t: string, slug: string) => ({ slug, paletteKey: PALETTE })) };
  const departmentRepository = { findById: vi.fn(async (id: string) => ({ id, tenantId: TENANT })) };
  const transaction = vi.fn(async (cb: (tx: unknown) => unknown) => cb({ tx: true }));
  const databaseService = { baseClient: { $transaction: transaction } };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : undefined)) };
  const departmentAdminGuard = {
    assertMayManageDepartment: vi.fn(async () => {
      if (opts.guardRejects) throw new ForbiddenException({ code: 'DEPARTMENT_ADMIN_SCOPE' });
    }),
    // TASK-1102 integration: tenant-tier rows refuse a department-limited caller.
    assertMayManageTenantTier: vi.fn(async () => {
      if (opts.tenantTierRejects) throw new ForbiddenException({ code: 'DEPARTMENT_ADMIN_SCOPE' });
    }),
    // W4 fix-wave contract: null = not department-limited.
    managedDepartmentIds: vi.fn(async () => opts.managed ?? null),
  };

  const service = new WorkflowAssignmentService(
    assignmentRepository as never,
    changeRepository as never,
    workflowDefinitionRepository as never,
    departmentRepository as never,
    databaseService as never,
    new EventEmitter2(),
    cls as never,
    undefined,
    departmentAdminGuard as never,
  );
  const broadcast = vi.spyOn(service as unknown as { broadcastSysEvent: (t: string, p: unknown) => void }, 'broadcastSysEvent');
  return { service, assignmentRepository, changeRepository, transaction, departmentAdminGuard, broadcast };
}

beforeEach(() => {
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

describe('upsert — several rows per key, exactly one default', () => {
  const dto = { scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT, paletteKey: PALETTE, workflowDefinitionSlug: 'surg-preop' };

  it('the first row for a key becomes the default', async () => {
    const { service, assignmentRepository } = make([]);
    const result = await service.upsert({ ...dto });
    expect((assignmentRepository.create.mock.calls[0][0] as Row).isDefault).toBe(true);
    expect(result.isDefault).toBe(true);
  });

  it('a second workflow for the same key JOINS the set as a non-default — the default row is untouched', async () => {
    const current = row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true);
    const { service, assignmentRepository } = make([current]);

    const result = await service.upsert({ ...dto });

    expect(assignmentRepository.updateWithVersion).not.toHaveBeenCalled();
    expect(assignmentRepository.create).toHaveBeenCalledOnce();
    expect((assignmentRepository.create.mock.calls[0][0] as Row).isDefault).toBe(false);
    expect(result.workflowDefinitionSlug).toBe('surg-preop');
    expect(result.isDefault).toBe(false);
    expect(current.workflowDefinitionSlug).toBe('surg-consult');
  });

  it('re-posting a slug already in the set is an idempotent no-op', async () => {
    const sibling = row('r-2', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-preop', false);
    const { service, assignmentRepository } = make([row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true), sibling]);

    const result = await service.upsert({ ...dto });

    expect(assignmentRepository.create).not.toHaveBeenCalled();
    expect(result.id).toBe('r-2');
  });

  it('PATCH (If-Match) re-points the DEFAULT row, as before', async () => {
    const current = row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true);
    const { service, assignmentRepository } = make([current]);

    await service.upsert({ ...dto }, 3);

    expect(assignmentRepository.updateWithVersion).toHaveBeenCalledWith('r-1', expect.anything(), 3, expect.anything());
    expect(assignmentRepository.create).not.toHaveBeenCalled();
  });

  it('PATCH to a slug that is already a sibling in the set is 409 — one row per (key, slug)', async () => {
    const { service } = make([
      row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true),
      row('r-2', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-preop', false),
    ]);
    await expect(service.upsert({ ...dto }, 3)).rejects.toBeInstanceOf(ConflictException);
  });

  it('a DEPARTMENT-scope write consults the department-admin guard after the department lookup', async () => {
    const { service, departmentAdminGuard } = make([], { guardRejects: true });
    await expect(service.upsert({ ...dto })).rejects.toBeInstanceOf(ForbiddenException);
    expect(departmentAdminGuard.assertMayManageDepartment).toHaveBeenCalledWith(TENANT, DEPT);
  });

  it('a TENANT-scope write does not consult the department guard', async () => {
    const { service, departmentAdminGuard } = make([]);
    await service.upsert({ scope: PipelinePolicyScope.TENANT, paletteKey: PALETTE, workflowDefinitionSlug: 'house' });
    expect(departmentAdminGuard.assertMayManageDepartment).not.toHaveBeenCalled();
    expect(departmentAdminGuard.assertMayManageTenantTier).toHaveBeenCalledWith(TENANT);
  });

  it('a TENANT-scope write by a department-limited caller is 403 (integration: tenant-tier gate)', async () => {
    const { service } = make([], { tenantTierRejects: true });
    await expect(
      service.upsert({ scope: PipelinePolicyScope.TENANT, paletteKey: PALETTE, workflowDefinitionSlug: 'house' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('setDefault — PATCH admin/workflow-assignments/:id/default', () => {
  it('swaps the default in ONE transaction: demote the current default first, then promote the target', async () => {
    const current = row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true);
    const target = row('r-2', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-preop', false);
    const { service, assignmentRepository, changeRepository, transaction, broadcast } = make([current, target]);

    const result = await service.setDefault('r-2', 3);

    expect(transaction).toHaveBeenCalledOnce();
    // Both halves are compare-and-set writes inside the one transaction; the demotion runs FIRST
    // so the partial "one default per key" index never sees two defaults.
    const [demote, promote] = assignmentRepository.updateWithVersion.mock.calls;
    expect(demote[0]).toBe('r-1');
    expect((demote[1] as Row).isDefault).toBe(false);
    expect(demote[2]).toBe(3);
    expect(demote[3]).toEqual({ tx: true });
    expect(promote[0]).toBe('r-2');
    expect((promote[1] as Row).isDefault).toBe(true);
    expect(promote[2]).toBe(3);
    expect(promote[3]).toEqual({ tx: true });
    const change = changeRepository.create.mock.calls[0][0] as { beforeSlug: string; afterSlug: string };
    expect(change).toMatchObject({ beforeSlug: 'surg-consult', afterSlug: 'surg-preop' });
    expect(result.isDefault).toBe(true);
    expect(broadcast).toHaveBeenCalledWith(SysEventType.ResourceUpdated, expect.objectContaining({ resourceId: 'r-2' }));
  });

  it('is an idempotent no-op for the row that is already the default', async () => {
    const { service, transaction } = make([row('r-1', PipelinePolicyScope.TENANT, null, 'house', true)]);
    const result = await service.setDefault('r-1', 3);
    expect(transaction).not.toHaveBeenCalled();
    expect(result.isDefault).toBe(true);
  });

  it('404s — never 403s — for another tenant’s row', async () => {
    const foreign = { ...row('r-9', PipelinePolicyScope.TENANT, null, 'x', false), tenantId: 'tenant-b' };
    const { service } = make([foreign]);
    await expect(service.setDefault('r-9', 3)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('checks the department guard AFTER the row lookup (an unknown id is 404, never 403)', async () => {
    const { service, departmentAdminGuard } = make([], { guardRejects: true });
    await expect(service.setDefault('missing', 3)).rejects.toBeInstanceOf(NotFoundException);
    expect(departmentAdminGuard.assertMayManageDepartment).not.toHaveBeenCalled();

    const guarded = make([row('r-2', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-preop', false)], { guardRejects: true });
    await expect(guarded.service.setDefault('r-2', 3)).rejects.toBeInstanceOf(ForbiddenException);
    expect(guarded.transaction).not.toHaveBeenCalled();
  });
});

describe('remove — the default row cannot leave while siblings remain', () => {
  it('409s for the default row while other rows share its key', async () => {
    const { service, assignmentRepository } = make([
      row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true),
      row('r-2', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-preop', false),
    ]);
    await expect(service.remove('r-1', 3)).rejects.toBeInstanceOf(ConflictException);
    expect(assignmentRepository.softDelete).not.toHaveBeenCalled();
  });

  it('removes a non-default sibling', async () => {
    const { service, assignmentRepository } = make([
      row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true),
      row('r-2', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-preop', false),
    ]);
    await service.remove('r-2', 3);
    expect(assignmentRepository.softDelete).toHaveBeenCalled();
  });

  it('removes the default when it is the last row of its key', async () => {
    const { service, assignmentRepository } = make([row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true)]);
    await service.remove('r-1', 3);
    expect(assignmentRepository.softDelete).toHaveBeenCalled();
  });
});

describe('resolve — only DEFAULT rows serve, and the tier is reported', () => {
  it('a non-default sibling never resolves, even when it sorts first', async () => {
    const { service } = make([
      row('r-0', PipelinePolicyScope.DEPARTMENT, DEPT, 'aaa-sibling', false),
      row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true),
    ]);
    await expect(service.resolve(TENANT, PALETTE, DEPT)).resolves.toEqual({ workflowDefinitionSlug: 'surg-consult', source: 'department', selector: [] });
  });

  it('department default (exact selector first, then "") → tenant default', async () => {
    const rows = [
      row('d-any', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true),
      row('d-rev', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-revisit', true, 'visit-type:revisit'),
      row('t-any', PipelinePolicyScope.TENANT, null, 'house', true),
    ];
    const { service } = make(rows);
    await expect(service.resolve(TENANT, PALETTE, DEPT, ['visit-type:revisit'])).resolves.toMatchObject({ workflowDefinitionSlug: 'surg-revisit', source: 'department' });
    await expect(service.resolve(TENANT, PALETTE, DEPT, ['visit-type:new-visit'])).resolves.toMatchObject({ workflowDefinitionSlug: 'surg-consult', source: 'department' });
    await expect(service.resolve(TENANT, PALETTE, 'dept-other')).resolves.toMatchObject({ workflowDefinitionSlug: 'house', source: 'tenant' });
  });

  it('a department with only non-default rows has no opinion → the tenant default serves', async () => {
    const { service } = make([row('d-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-x', false), row('t-any', PipelinePolicyScope.TENANT, null, 'house', true)]);
    await expect(service.resolve(TENANT, PALETTE, DEPT)).resolves.toMatchObject({ workflowDefinitionSlug: 'house', source: 'tenant' });
  });

  it('migrated single rows (isDefault = true) resolve exactly as before', async () => {
    const { service } = make([row('d-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true), row('t-1', PipelinePolicyScope.TENANT, null, 'house', true)]);
    await expect(service.resolve(TENANT, PALETTE, DEPT)).resolves.toEqual({ workflowDefinitionSlug: 'surg-consult', source: 'department', selector: [] });
    await expect(service.resolve(TENANT, PALETTE, null)).resolves.toEqual({ workflowDefinitionSlug: 'house', source: 'tenant', selector: [] });
  });
});

describe('listWorkflowSets — the department set and the tenant set', () => {
  it('returns every live row of each tier, de-duplicated by slug, with the "" default marked', async () => {
    const { service } = make([
      row('d-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true),
      row('d-2', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-preop', false),
      row('d-3', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-revisit', true, 'visit-type:revisit'),
      row('t-1', PipelinePolicyScope.TENANT, null, 'house', true),
    ]);

    const sets = await service.listWorkflowSets(TENANT, PALETTE, DEPT);

    expect(sets.department).toEqual([
      { slug: 'surg-consult', isDefault: true },
      { slug: 'surg-preop', isDefault: false },
      { slug: 'surg-revisit', isDefault: false },
    ]);
    expect(sets.tenant).toEqual([{ slug: 'house', isDefault: true }]);
  });

  it('has an empty department set when no department is given', async () => {
    const { service, assignmentRepository } = make([row('t-1', PipelinePolicyScope.TENANT, null, 'house', true)]);
    const sets = await service.listWorkflowSets(TENANT, PALETTE, null);
    expect(sets.department).toEqual([]);
    expect(assignmentRepository.findAllForScope).toHaveBeenCalledTimes(1);
  });
});

// ── TASK-1102 W4 fix wave (lane F-B) ─────────────────────────────────────────

describe('W4 B7 — a key never ends up with no default when a remove and a sibling add race', () => {
  const dto = { scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT, paletteKey: PALETTE, workflowDefinitionSlug: 'surg-preop' };

  it('a sibling added while the default is removed concurrently is promoted to default after its commit', async () => {
    const current = row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true);
    const rows = [current];
    const { service, assignmentRepository, changeRepository } = make(rows);
    // The concurrent remove commits while this add's transaction runs.
    assignmentRepository.create.mockImplementation(async (entity: Row) => {
      rows.splice(rows.indexOf(current), 1);
      rows.push(entity);
      return entity;
    });
    // The created row is a real entity (getters); the spreading default double would drop them.
    assignmentRepository.updateWithVersion.mockImplementation(async (_id: string, entity: Row) => entity);

    const result = await service.upsert({ ...dto });

    const created = assignmentRepository.create.mock.calls[0][0] as Row;
    expect(created.isDefault).toBe(true); // promoted in place after the commit
    expect(assignmentRepository.updateWithVersion).toHaveBeenCalledWith(created.id, expect.objectContaining({ isDefault: true }), 1, expect.anything());
    expect(changeRepository.create).toHaveBeenCalledTimes(2); // the add + the promotion, each audited
    expect(result.isDefault).toBe(true);
  });

  it('removing a default raced by a sibling add promotes that sibling after the remove commits', async () => {
    const current = row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true);
    const sibling = row('r-2', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-preop', false);
    const rows = [current];
    const { service, assignmentRepository } = make(rows);
    // The concurrent add commits after the remove's sibling check, before its delete.
    assignmentRepository.softDelete.mockImplementation(async (id: string) => {
      rows.splice(rows.indexOf(current), 1);
      rows.push(sibling);
      return { ...current, id };
    });

    await service.remove('r-1', 3);

    expect(assignmentRepository.updateWithVersion).toHaveBeenCalledWith('r-2', expect.objectContaining({ isDefault: true }), 3, expect.anything());
  });

  it('a lost promotion race (CAS / unique-index conflict) is not a failure of the committed write', async () => {
    const current = row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true);
    const rows = [current];
    const { service, assignmentRepository } = make(rows);
    assignmentRepository.create.mockImplementation(async (entity: Row) => {
      rows.splice(rows.indexOf(current), 1);
      return entity;
    });
    assignmentRepository.updateWithVersion.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));

    const result = await service.upsert({ ...dto });

    expect(result.workflowDefinitionSlug).toBe('surg-preop');
  });

  it('two FIRST rows racing: the loser of the one-default index joins the set as a sibling', async () => {
    const winner = row('r-w', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true);
    const rows: Row[] = [];
    const { service, assignmentRepository } = make(rows);
    assignmentRepository.create
      .mockImplementationOnce(async () => {
        rows.push(winner);
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      })
      .mockImplementationOnce(async (entity: Row) => entity);

    const result = await service.upsert({ ...dto });

    expect(assignmentRepository.create).toHaveBeenCalledTimes(2);
    expect((assignmentRepository.create.mock.calls[1][0] as Row).isDefault).toBe(false);
    expect(result.isDefault).toBe(false);
  });

  it('a sibling insert that hits the unique index is 409 WORKFLOW_ASSIGNMENT_DUPLICATE, not a 500', async () => {
    const current = row('r-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true);
    const { service, assignmentRepository } = make([current]);
    assignmentRepository.create.mockRejectedValue(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));

    const error = await service.upsert({ ...dto }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect(((error as ConflictException).getResponse() as { code: string }).code).toBe('WORKFLOW_ASSIGNMENT_DUPLICATE');
  });
});

describe('W4 B8 — department-admin READS are scoped to the departments they administer', () => {
  const OTHER = 'dept-cardio';
  const rows = () => [
    row('t-1', PipelinePolicyScope.TENANT, null, 'tenant-wf', true),
    row('d-1', PipelinePolicyScope.DEPARTMENT, DEPT, 'surg-consult', true),
    row('d-2', PipelinePolicyScope.DEPARTMENT, OTHER, 'cardio-wf', true),
  ];

  it('list: a department admin sees only DEPARTMENT rows of their departments (TENANT rows hidden)', async () => {
    const { service, departmentAdminGuard } = make(rows(), { managed: [DEPT] });
    const result = await service.listForPalette(PALETTE);
    expect(departmentAdminGuard.managedDepartmentIds).toHaveBeenCalledWith(TENANT);
    expect(result.map((r) => r.id)).toEqual(['d-1']);
  });

  it('list: a caller that is not department-limited sees every row', async () => {
    const { service } = make(rows(), { managed: null });
    expect((await service.listForPalette(PALETTE)).map((r) => r.id)).toEqual(['t-1', 'd-1', 'd-2']);
  });

  it('get: a row of an administered department is readable', async () => {
    const { service } = make(rows(), { managed: [DEPT] });
    expect((await service.getById('d-1')).id).toBe('d-1');
  });

  it.each(['t-1', 'd-2'])('get: %s outside the administered departments is 403 DEPARTMENT_ADMIN_SCOPE', async (id) => {
    const { service } = make(rows(), { managed: [DEPT] });
    const error = await service.getById(id).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(((error as ForbiddenException).getResponse() as { code: string }).code).toBe('DEPARTMENT_ADMIN_SCOPE');
  });

  it('get: an unknown id is 404 before the scope is consulted', async () => {
    const { service, departmentAdminGuard } = make(rows(), { managed: [DEPT] });
    await expect(service.getById('missing')).rejects.toBeInstanceOf(NotFoundException);
    expect(departmentAdminGuard.managedDepartmentIds).not.toHaveBeenCalled();
  });
});
