/**
 * TASK-1102 T10 — the admin CRUD over `DocumentTemplateAssignment` (AC-1, AC-13).
 *
 * Pins: key-shape validation, referential checks (doctor, department, slug), the 409 duplicate
 * (pre-check AND a raced unique violation), OCC, 404-over-403, existence-before-privilege for the
 * department-admin guard, factory use and one sys-event per mutation, and the `resolve` dry run.
 */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DocumentTemplateAssignmentFactory, PipelinePolicyScope, SysEventType } from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalizationErrorCode } from '../../personalization/contracts';
import { DocumentTemplateAssignmentService } from '../document-template-assignment.service';

const TENANT = 'tenant-a';
const DOCTOR = 'doctor-1';
const DEPT = 'dept-surgery';
const OTHER_DEPT = 'dept-other';

const row = (over: Record<string, unknown> = {}) =>
  DocumentTemplateAssignmentFactory.CreateDocumentTemplateAssignment({
    tenantId: TENANT,
    scope: PipelinePolicyScope.TENANT,
    visitTypeKey: 'new-visit',
    documentTemplateSlug: 'consultation_note_new_visit',
    ...over,
  } as never);

function makeService(opts: { live?: unknown; byId?: unknown; servable?: boolean; department?: { tenantId: string } | null; member?: boolean; doctorDepartments?: string[] } = {}) {
  const repo = {
    findById: vi.fn(async () => opts.byId ?? null),
    findLiveForKey: vi.fn(async () => opts.live ?? null),
    findAllForTenant: vi.fn(async () => (opts.byId ? [opts.byId] : [])),
    create: vi.fn(async (entity: unknown) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
    softDelete: vi.fn(async () => opts.byId),
  };
  const departmentRepository = { findById: vi.fn(async () => (opts.department === undefined ? { id: DEPT, tenantId: TENANT } : opts.department)) };
  const userRoleAssignmentRepository = { findFirst: vi.fn(async () => (opts.member === false ? null : { id: 'ura' })) };
  const doctorDepartments = opts.doctorDepartments ?? [DEPT];
  const userDepartmentRepository = {
    findFirst: vi.fn(async ({ where }: { where: { departmentId?: string } }) =>
      where.departmentId === undefined || doctorDepartments.includes(where.departmentId) ? { id: 'ud' } : null,
    ),
  };
  const userRepository = { findFirst: vi.fn(async () => null) };
  const templates = {
    resolveForGeneration: vi.fn(async (_t: string, slug: string) =>
      opts.servable === false ? { templateId: null, slug: 'soap_note' } : { templateId: 'tpl-1', slug },
    ),
  };
  const guard = {
    assertMayManageDepartment: vi.fn(async () => undefined),
    assertMayManageTenantTier: vi.fn(async () => undefined),
    // Not department-limited: the department-scoped reads are pinned in the W4 C3 suite.
    managedDepartmentIds: vi.fn(async () => null),
  };
  const resolution = {
    resolveForConsultation: vi.fn(async () => ({
      slug: 'consultation_note_new_visit',
      name: 'New visit',
      templateId: 'tpl-1',
      versionNumber: 1,
      documentTemplateVersionId: 'v1',
      compiled: { big: true },
      resolvedFrom: 'tenant',
      resolvedVia: 'binding',
      matchedVisitTypeKey: 'new-visit',
      visitTypeKey: 'new-visit',
      overrideSlug: null,
      enforced: true,
    })),
  };
  const moduleRef = { get: vi.fn(() => resolution) };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'admin-1' } : undefined)) };

  const service = new DocumentTemplateAssignmentService(
    repo as never,
    departmentRepository as never,
    userRoleAssignmentRepository as never,
    userDepartmentRepository as never,
    userRepository as never,
    templates as never,
    guard as never,
    moduleRef as never,
    new EventEmitter2(),
    cls as never,
  );
  const emit = vi.spyOn(service as unknown as { broadcastSysEvent: (t: string, p: unknown) => void }, 'broadcastSysEvent');
  return { service, repo, templates, guard, resolution, emit, departmentRepository };
}

const tenantDto = { scope: PipelinePolicyScope.TENANT, visitTypeKey: 'new-visit', documentTemplateSlug: 'consultation_note_new_visit' };

describe('DocumentTemplateAssignmentService.create — key shape (AC-1)', () => {
  it('creates a TENANT row through the factory and broadcasts ResourceCreated', async () => {
    const { service, repo, emit } = makeService();
    const created = await service.create({ ...tenantDto });
    expect(repo.create).toHaveBeenCalledOnce();
    expect(created.scope).toBe(PipelinePolicyScope.TENANT);
    expect(created.scopeId).toBeNull();
    expect(created.departmentId).toBeNull();
    expect(emit).toHaveBeenCalledWith(SysEventType.ResourceCreated, expect.objectContaining({ resourceId: expect.any(String) }));
  });

  it('treats an omitted visitTypeKey as "any" (empty string)', async () => {
    const { service } = makeService();
    const created = await service.create({ scope: PipelinePolicyScope.TENANT, documentTemplateSlug: 'x' });
    expect(created.visitTypeKey).toBe('');
  });

  it('rejects a TENANT row that carries a scopeId or a departmentId', async () => {
    const { service } = makeService();
    await expect(service.create({ ...tenantDto, scopeId: DEPT })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create({ ...tenantDto, departmentId: DEPT })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a DEPARTMENT row without scopeId, or with a departmentId', async () => {
    const { service } = makeService();
    await expect(service.create({ ...tenantDto, scope: PipelinePolicyScope.DEPARTMENT })).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create({ ...tenantDto, scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT, departmentId: DEPT }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a visitTypeKey outside the catalogue (400) but accepts both catalogue keys and ""', async () => {
    const { service } = makeService();
    await expect(service.create({ ...tenantDto, visitTypeKey: 'walk-in' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create({ ...tenantDto, visitTypeKey: 'revisit' })).resolves.toBeDefined();
    await expect(service.create({ ...tenantDto, visitTypeKey: '' })).resolves.toBeDefined();
  });

  it('rejects an unservable slug with DOCUMENT_TEMPLATE_NOT_SERVABLE (400)', async () => {
    const { service, repo } = makeService({ servable: false });
    const err = await service.create({ ...tenantDto }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify(err.getResponse())).toContain(PersonalizationErrorCode.DOCUMENT_TEMPLATE_NOT_SERVABLE);
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('DocumentTemplateAssignmentService.create — referenced doctor and department', () => {
  const doctorDto = { scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, visitTypeKey: 'revisit', documentTemplateSlug: 'consultation_note_revisit' };

  it('404s a DOCTOR scopeId that is not a user of the tenant', async () => {
    const { service } = makeService({ member: false });
    await expect(service.create({ ...doctorDto })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('accepts a general DOCTOR row (no departmentId) without calling the department guard', async () => {
    const { service, guard } = makeService();
    const created = await service.create({ ...doctorDto });
    expect(created.departmentId).toBeNull();
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
  });

  it('400s DEPARTMENT_NOT_ASSIGNED when the DOCTOR departmentId is not one of the doctor’s departments', async () => {
    const { service, guard, repo } = makeService({ doctorDepartments: [DEPT] });
    const err = await service.create({ ...doctorDto, departmentId: OTHER_DEPT }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify(err.getResponse())).toContain(PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED);
    // W4 C4: privilege is decided BEFORE membership, so the guard has already passed here.
    expect(guard.assertMayManageDepartment).toHaveBeenCalledWith(TENANT, OTHER_DEPT);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('accepts a DOCTOR row for one of the doctor’s departments and runs the department guard', async () => {
    const { service, guard } = makeService();
    const created = await service.create({ ...doctorDto, departmentId: DEPT });
    expect(created.departmentId).toBe(DEPT);
    expect(guard.assertMayManageDepartment).toHaveBeenCalledWith(TENANT, DEPT);
  });

  it('404s a DEPARTMENT scopeId owned by another tenant (never 403) and does not reach the guard', async () => {
    const { service, guard } = makeService({ department: { tenantId: 'tenant-b' } });
    await expect(service.create({ ...tenantDto, scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT })).rejects.toBeInstanceOf(NotFoundException);
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
  });

  it('runs the department guard for a DEPARTMENT row, AFTER the department lookup', async () => {
    const { service, guard, departmentRepository } = makeService();
    await service.create({ ...tenantDto, scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT });
    expect(guard.assertMayManageDepartment).toHaveBeenCalledWith(TENANT, DEPT);
    expect(departmentRepository.findById.mock.invocationCallOrder[0]).toBeLessThan(guard.assertMayManageDepartment.mock.invocationCallOrder[0]!);
  });

  it('never calls the department guard for a TENANT row', async () => {
    const { service, guard } = makeService();
    await service.create({ ...tenantDto });
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
  });
});

describe('DocumentTemplateAssignmentService.create — duplicates (409)', () => {
  it('409s when a live row already holds the key (pre-check)', async () => {
    const { service, repo } = makeService({ live: row() });
    await expect(service.create({ ...tenantDto })).rejects.toBeInstanceOf(ConflictException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('409s when the partial unique index rejects a raced insert (P2002)', async () => {
    const { service, repo } = makeService();
    repo.create.mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }));
    await expect(service.create({ ...tenantDto })).rejects.toBeInstanceOf(ConflictException);
  });

  it('lets any other persistence error through unchanged', async () => {
    const { service, repo } = makeService();
    repo.create.mockRejectedValueOnce(new Error('connection reset'));
    await expect(service.create({ ...tenantDto })).rejects.toThrow('connection reset');
  });
});

describe('DocumentTemplateAssignmentService.update / remove — OCC, ownership, privilege order', () => {
  it('updates only the slug, via updateWithVersion, and broadcasts ResourceUpdated', async () => {
    const existing = row();
    const { service, repo, emit } = makeService({ byId: existing });
    const updated = await service.update(existing.id, { documentTemplateSlug: 'consultation_note_revisit' }, existing.version);
    expect(repo.updateWithVersion).toHaveBeenCalledWith(existing.id, expect.anything(), existing.version);
    expect(updated.documentTemplateSlug).toBe('consultation_note_revisit');
    expect(updated.visitTypeKey).toBe('new-visit');
    expect(emit).toHaveBeenCalledWith(SysEventType.ResourceUpdated, expect.objectContaining({ resourceId: existing.id }));
  });

  it('throws OptimisticConcurrencyException on If-Match drift, before writing', async () => {
    const existing = row();
    const { service, repo } = makeService({ byId: existing });
    await expect(service.update(existing.id, { documentTemplateSlug: 'other' }, existing.version + 5)).rejects.toBeInstanceOf(
      OptimisticConcurrencyException,
    );
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('re-validates the new slug is servable', async () => {
    const existing = row();
    const { service } = makeService({ byId: existing, servable: false });
    await expect(service.update(existing.id, { documentTemplateSlug: 'gone' }, existing.version)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('404s another tenant’s id on get, update and delete (never 403)', async () => {
    const foreign = row({ tenantId: 'tenant-b' });
    const { service, guard } = makeService({ byId: foreign });
    await expect(service.getById(foreign.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.update(foreign.id, { documentTemplateSlug: 'x' }, 1)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.remove(foreign.id, 1)).rejects.toBeInstanceOf(NotFoundException);
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
  });

  it('404s an unknown id before any privilege check', async () => {
    const { service, guard } = makeService();
    await expect(service.update('missing', { documentTemplateSlug: 'x' }, 1)).rejects.toBeInstanceOf(NotFoundException);
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
  });

  it('calls the department guard AFTER the row lookup, for a DEPARTMENT row, and a guard refusal stops the write', async () => {
    const existing = row({ scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT });
    const { service, repo, guard } = makeService({ byId: existing });
    guard.assertMayManageDepartment.mockRejectedValueOnce(new Error('DEPARTMENT_ADMIN_SCOPE'));
    await expect(service.update(existing.id, { documentTemplateSlug: 'x' }, existing.version)).rejects.toThrow('DEPARTMENT_ADMIN_SCOPE');
    expect(repo.findById.mock.invocationCallOrder[0]).toBeLessThan(guard.assertMayManageDepartment.mock.invocationCallOrder[0]!);
    expect(guard.assertMayManageDepartment).toHaveBeenCalledWith(TENANT, DEPT);
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });

  it('guards a DOCTOR row on the DOCTOR’s departmentId, but not a general DOCTOR row', async () => {
    const withDept = row({ scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, departmentId: DEPT });
    const general = row({ scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, departmentId: null });
    const a = makeService({ byId: withDept });
    await a.service.remove(withDept.id, withDept.version);
    expect(a.guard.assertMayManageDepartment).toHaveBeenCalledWith(TENANT, DEPT);
    const b = makeService({ byId: general });
    await b.service.remove(general.id, general.version);
    expect(b.guard.assertMayManageDepartment).not.toHaveBeenCalled();
  });

  it('soft-deletes, checks If-Match and broadcasts ResourceDeleted', async () => {
    const existing = row();
    const { service, repo, emit } = makeService({ byId: existing });
    await service.remove(existing.id, existing.version);
    expect(repo.softDelete).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith(SysEventType.ResourceDeleted, expect.objectContaining({ resourceId: existing.id }));
    await expect(service.remove(existing.id, existing.version + 1)).rejects.toBeInstanceOf(OptimisticConcurrencyException);
  });
});

describe('DocumentTemplateAssignmentService.list', () => {
  it('filters the tenant’s live rows by scope, scopeId, departmentId and visitTypeKey', async () => {
    const rows = [
      row({ scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT, visitTypeKey: 'revisit' }),
      row(),
      row({ scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, departmentId: DEPT }),
    ];
    const { service, repo } = makeService();
    repo.findAllForTenant.mockResolvedValue(rows as never);
    expect(await service.list()).toHaveLength(3);
    expect(await service.list({ scope: PipelinePolicyScope.DEPARTMENT })).toHaveLength(1);
    expect(await service.list({ scopeId: DOCTOR })).toHaveLength(1);
    expect(await service.list({ departmentId: DEPT })).toHaveLength(1);
    expect(await service.list({ visitTypeKey: 'new-visit' })).toHaveLength(2);
  });
});

describe('DocumentTemplateAssignmentService.resolve — dry run', () => {
  it('delegates to the resolver token with a synthetic subject and returns provenance only', async () => {
    const { service, resolution } = makeService();
    const result = await service.resolve({ doctorId: DOCTOR, departmentId: DEPT, visitTypeKey: 'new-visit' });
    expect(resolution.resolveForConsultation).toHaveBeenCalledWith({
      consultationId: 'dry-run',
      tenantId: TENANT,
      doctorId: DOCTOR,
      departmentId: DEPT,
      visitTypeKey: 'new-visit',
      workflowTier: null,
    });
    expect(result).toMatchObject({ slug: 'consultation_note_new_visit', resolvedFrom: 'tenant', resolvedVia: 'binding', matchedVisitTypeKey: 'new-visit' });
    expect(result).not.toHaveProperty('compiled');
  });

  it('404s a doctor or department of another tenant, and 400s a bad visit type', async () => {
    await expect(makeService({ member: false }).service.resolve({ doctorId: DOCTOR })).rejects.toBeInstanceOf(NotFoundException);
    await expect(makeService({ department: { tenantId: 'tenant-b' } }).service.resolve({ departmentId: DEPT })).rejects.toBeInstanceOf(NotFoundException);
    await expect(makeService().service.resolve({ visitTypeKey: 'walk-in' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('writes nothing', async () => {
    const { service, repo } = makeService();
    await service.resolve({});
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.updateWithVersion).not.toHaveBeenCalled();
  });
});
