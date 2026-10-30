/**
 * TASK-1102 W1 — repository reads for tiered personalization.
 *  - findLatestForDoctor filters departmentId (default null = general), so every existing caller keeps its meaning
 *  - WorkflowAssignmentRepository.findForScopeSelector returns the DEFAULT row
 *  - DocumentTemplateAssignment / DnaHouseStyle reads
 */
import { describe, expect, it, vi } from 'vitest';
import 'reflect-metadata';
import { DnaWritingStyleReportRepository } from '../generated/core/DnaWritingStyleReportRepository';
import { WorkflowAssignmentRepository } from '../generated/core/WorkflowAssignmentRepository';
import { DocumentTemplateAssignmentRepository } from '../generated/core/DocumentTemplateAssignmentRepository';
import { DnaHouseStyleRepository } from '../generated/core/DnaHouseStyleRepository';
import { PipelinePolicyScope, ResourceStatusType } from '../../enums';

const T = 'tenant-1';

function make<R>(Ctor: new (uow: never) => R, key: string, rows: Record<string, unknown>[] = []) {
  const delegate = { findMany: vi.fn().mockResolvedValue(rows), findFirst: vi.fn().mockResolvedValue(rows[0] ?? null), count: vi.fn().mockResolvedValue(rows.length) };
  const uow = { getDatabaseService: () => ({ [key]: delegate }) };
  return { repo: new Ctor(uow as never), delegate };
}

describe('DnaWritingStyleReportRepository.findLatestForDoctor', () => {
  it('defaults to the GENERAL profile: departmentId = null', async () => {
    const { repo, delegate } = make(DnaWritingStyleReportRepository, 'dnaWritingStyleReport', [{ id: 'r', tenantId: T, doctorId: 'd' }]);
    await repo.findLatestForDoctor('d');
    expect(delegate.findFirst.mock.calls[0][0].where).toMatchObject({ doctorId: 'd', isLatest: true, departmentId: null });
  });

  it('filters the named department when given', async () => {
    const { repo, delegate } = make(DnaWritingStyleReportRepository, 'dnaWritingStyleReport', [{ id: 'r', tenantId: T, doctorId: 'd' }]);
    await repo.findLatestForDoctor('d', 'dept-1');
    expect(delegate.findFirst.mock.calls[0][0].where).toMatchObject({ doctorId: 'd', isLatest: true, departmentId: 'dept-1' });
  });
});

describe('WorkflowAssignmentRepository default-row reads', () => {
  const row = { id: 'a', tenantId: T, scope: 'DEPARTMENT', scopeId: 'dept', paletteKey: 'p', selectorKey: '', workflowDefinitionSlug: 's', isDefault: true, resourceStatus: 'ENABLED' };

  it('findForScopeSelector returns the DEFAULT live row only', async () => {
    const { repo, delegate } = make(WorkflowAssignmentRepository, 'workflowAssignment', [row]);
    const e = await repo.findForScopeSelector(T, PipelinePolicyScope.DEPARTMENT, 'dept', 'p', '');
    expect(e?.id).toBe('a');
    expect(delegate.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId: T, scope: 'DEPARTMENT', scopeId: 'dept', paletteKey: 'p', selectorKey: '', isDefault: true, resourceStatus: ResourceStatusType.ENABLED });
  });

  it('findDefaultForScopeSelector is the same read; findAllForScopeSelector does not filter isDefault', async () => {
    const { repo, delegate } = make(WorkflowAssignmentRepository, 'workflowAssignment', [row]);
    await repo.findDefaultForScopeSelector(T, PipelinePolicyScope.DEPARTMENT, 'dept', 'p', '');
    expect(delegate.findFirst.mock.calls[0][0].where.isDefault).toBe(true);
    const all = await repo.findAllForScopeSelector(T, PipelinePolicyScope.DEPARTMENT, 'dept', 'p', '');
    expect(all).toHaveLength(1);
    const where = delegate.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ tenantId: T, scope: 'DEPARTMENT', scopeId: 'dept', paletteKey: 'p', selectorKey: '' });
    expect('isDefault' in where).toBe(false);
  });
});

describe('DocumentTemplateAssignmentRepository', () => {
  const r = (o: Record<string, unknown>) => ({ id: 'x', tenantId: T, scope: 'TENANT', scopeId: null, departmentId: null, visitTypeKey: '', documentTemplateSlug: 's', resourceStatus: 'ENABLED', ...o });

  it('findLiveForKey addresses the full uniqueness key (nulls kept as null)', async () => {
    const { repo, delegate } = make(DocumentTemplateAssignmentRepository, 'documentTemplateAssignment', [r({})]);
    const e = await repo.findLiveForKey(T, PipelinePolicyScope.TENANT, null, null, '');
    expect(e).not.toBeNull();
    expect(delegate.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId: T, scope: 'TENANT', scopeId: null, departmentId: null, visitTypeKey: '', resourceStatus: ResourceStatusType.ENABLED });
  });

  it('findLiveForKey returns null on a miss', async () => {
    const { repo } = make(DocumentTemplateAssignmentRepository, 'documentTemplateAssignment', []);
    expect(await repo.findLiveForKey(T, PipelinePolicyScope.TENANT, null, null, '')).toBeNull();
  });

  it('findCandidates is ONE query: the doctor rows, the department rows and the tenant rows', async () => {
    const { repo, delegate } = make(DocumentTemplateAssignmentRepository, 'documentTemplateAssignment', [r({ scope: 'TENANT' }), r({ scope: 'DOCTOR', scopeId: 'doc' })]);
    const out = await repo.findCandidates(T, { doctorId: 'doc', departmentId: 'dept' });
    expect(out).toHaveLength(2);
    expect(delegate.findMany).toHaveBeenCalledTimes(1);
    const where = delegate.findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe(T);
    expect(where.OR).toEqual(
      expect.arrayContaining([
        { scope: 'DOCTOR', scopeId: 'doc' },
        { scope: 'DEPARTMENT', scopeId: 'dept' },
        { scope: 'TENANT' },
      ]),
    );
  });

  it('findCandidates omits the DOCTOR / DEPARTMENT branches when the id is null', async () => {
    const { repo, delegate } = make(DocumentTemplateAssignmentRepository, 'documentTemplateAssignment', []);
    await repo.findCandidates(T, { doctorId: null, departmentId: null });
    expect(delegate.findMany.mock.calls[0][0].where.OR).toEqual([{ scope: 'TENANT' }]);
  });
});

describe('DnaHouseStyleRepository', () => {
  const r = (o: Record<string, unknown>) => ({ id: 'h', tenantId: T, scope: 'DEPARTMENT', departmentId: 'dept', name: 'n', isActive: true, resourceStatus: 'ENABLED', ...o });

  it('findActive filters isActive and the owner', async () => {
    const { repo, delegate } = make(DnaHouseStyleRepository, 'dnaHouseStyle', [r({})]);
    const e = await repo.findActive(T, PipelinePolicyScope.DEPARTMENT, 'dept');
    expect(e?.id).toBe('h');
    expect(delegate.findFirst.mock.calls[0][0].where).toMatchObject({ tenantId: T, scope: 'DEPARTMENT', departmentId: 'dept', isActive: true, resourceStatus: ResourceStatusType.ENABLED });
  });

  it('findActive returns null on a miss; TENANT owner uses departmentId null', async () => {
    const { repo, delegate } = make(DnaHouseStyleRepository, 'dnaHouseStyle', []);
    expect(await repo.findActive(T, PipelinePolicyScope.TENANT, null)).toBeNull();
    expect(delegate.findFirst.mock.calls[0][0].where.departmentId).toBeNull();
  });
});
