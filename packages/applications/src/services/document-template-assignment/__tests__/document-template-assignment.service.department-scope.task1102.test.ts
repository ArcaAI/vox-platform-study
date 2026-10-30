/**
 * TASK-1102 W4 F-C — a department admin's view of `admin/document-template-assignments`.
 *
 * C3: reads are scoped to the departments the caller administers (`managedDepartmentIds`): a list
 *     keeps DEPARTMENT rows of those departments and DOCTOR rows bound to them, and hides TENANT rows
 *     and doctors' general rows; a by-id row outside the scope is 403 `DEPARTMENT_ADMIN_SCOPE` after
 *     the lookup; `resolve` with a department outside the scope (or none) is 403 after existence.
 * C4: `create` decides privilege BEFORE the doctor-membership check, once the department is known to
 *     exist in the tenant, so a sibling department's membership is never disclosed through a 400.
 */
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DocumentTemplateAssignmentFactory, PipelinePolicyScope } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalizationErrorCode } from '../../personalization/contracts';
import { DocumentTemplateAssignmentService } from '../document-template-assignment.service';

const TENANT = 'tenant-a';
const DOCTOR = 'doctor-1';
const DEPT = 'dept-surgery';
const SIBLING = 'dept-medicine';

const row = (over: Record<string, unknown> = {}) =>
  DocumentTemplateAssignmentFactory.CreateDocumentTemplateAssignment({
    tenantId: TENANT,
    scope: PipelinePolicyScope.TENANT,
    visitTypeKey: 'new-visit',
    documentTemplateSlug: 'consultation_note_new_visit',
    ...over,
  } as never);

function refusal(): ForbiddenException {
  return new ForbiddenException({ code: PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE, message: 'refused' });
}

/** A guard fake with the real contract's semantics over a fixed scope (`null` = not department-limited). */
function guardFor(scope: string[] | null) {
  return {
    assertMayManageDepartment: vi.fn(async (_tenantId: string, departmentId: string) => {
      if (scope !== null && !scope.includes(departmentId)) throw refusal();
    }),
    assertMayManageTenantTier: vi.fn(async () => {
      if (scope !== null) throw refusal();
    }),
    managedDepartmentIds: vi.fn(async () => scope),
  };
}

function makeService(opts: { scope?: string[] | null; byId?: unknown; rows?: unknown[]; departments?: string[]; doctorDepartments?: string[] } = {}) {
  const departments = opts.departments ?? [DEPT, SIBLING];
  const repo = {
    findById: vi.fn(async () => opts.byId ?? null),
    findLiveForKey: vi.fn(async () => null),
    findAllForTenant: vi.fn(async () => opts.rows ?? []),
    create: vi.fn(async (entity: unknown) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: unknown) => entity),
    softDelete: vi.fn(async () => opts.byId),
  };
  const departmentRepository = {
    findById: vi.fn(async (id: string) => (departments.includes(id) ? { id, tenantId: TENANT } : null)),
  };
  const userRoleAssignmentRepository = { findFirst: vi.fn(async () => ({ id: 'ura' })) };
  const doctorDepartments = opts.doctorDepartments ?? [DEPT];
  const userDepartmentRepository = {
    findFirst: vi.fn(async ({ where }: { where: { departmentId?: string } }) =>
      where.departmentId === undefined || doctorDepartments.includes(where.departmentId) ? { id: 'ud' } : null,
    ),
  };
  const userRepository = { findFirst: vi.fn(async () => null) };
  const templates = { resolveForGeneration: vi.fn(async (_t: string, slug: string) => ({ templateId: 'tpl-1', slug })) };
  const guard = guardFor(opts.scope === undefined ? [DEPT] : opts.scope);
  const resolution = {
    resolveForConsultation: vi.fn(async () => ({
      slug: 'consultation_note_new_visit',
      name: 'New visit',
      templateId: 'tpl-1',
      versionNumber: 1,
      documentTemplateVersionId: 'v1',
      compiled: {},
      resolvedFrom: 'department',
      resolvedVia: 'binding',
      matchedVisitTypeKey: 'new-visit',
      visitTypeKey: 'new-visit',
      overrideSlug: null,
      enforced: true,
    })),
  };
  const moduleRef = { get: vi.fn(() => resolution) };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'dept-admin-1' } : undefined)) };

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
  return { service, repo, guard, resolution, departmentRepository, userDepartmentRepository };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (error === undefined) return undefined;
  expect(error).toBeInstanceOf(ForbiddenException);
  return ((error as ForbiddenException).getResponse() as { code?: string }).code;
}

describe('C3 — list is scoped to the administered departments', () => {
  const tenantRow = row();
  const ownDepartment = row({ scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT });
  const siblingDepartment = row({ scope: PipelinePolicyScope.DEPARTMENT, scopeId: SIBLING });
  const doctorInOwn = row({ scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, departmentId: DEPT });
  const doctorInSibling = row({ scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, departmentId: SIBLING });
  const doctorGeneral = row({ scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, departmentId: null });
  const rows = [tenantRow, ownDepartment, siblingDepartment, doctorInOwn, doctorInSibling, doctorGeneral];

  it('keeps own-department DEPARTMENT rows and DOCTOR rows bound to them; hides TENANT and general rows', async () => {
    const { service } = makeService({ rows });

    const listed = await service.list();

    expect(listed.map((r) => r.id).sort()).toEqual([ownDepartment.id, doctorInOwn.id].sort());
  });

  it('still applies the query filters inside the scope', async () => {
    const { service } = makeService({ rows });

    expect((await service.list({ scope: PipelinePolicyScope.DOCTOR })).map((r) => r.id)).toEqual([doctorInOwn.id]);
    expect(await service.list({ scope: PipelinePolicyScope.TENANT })).toEqual([]);
  });

  it('lists every row of the tenant for a caller that is not department-limited', async () => {
    const { service } = makeService({ rows, scope: null });

    expect(await service.list()).toHaveLength(rows.length);
  });

  it('fails closed when the scope cannot be read', async () => {
    const { service, guard } = makeService({ rows });
    guard.managedDepartmentIds.mockRejectedValueOnce(refusal());

    expect(await codeOf(service.list())).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });
});

describe('C3 — getById outside the scope is 403 after the lookup', () => {
  it('403s a sibling-department row, after the row lookup', async () => {
    const sibling = row({ scope: PipelinePolicyScope.DEPARTMENT, scopeId: SIBLING });
    const { service, repo, guard } = makeService({ byId: sibling });

    expect(await codeOf(service.getById(sibling.id))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(repo.findById.mock.invocationCallOrder[0]).toBeLessThan(guard.assertMayManageDepartment.mock.invocationCallOrder[0]!);
  });

  it('403s a TENANT row and a doctor general row', async () => {
    const tenantRow = row();
    const general = row({ scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, departmentId: null });

    expect(await codeOf(makeService({ byId: tenantRow }).service.getById(tenantRow.id))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(await codeOf(makeService({ byId: general }).service.getById(general.id))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('returns an own-department row and a doctor row bound to it', async () => {
    const own = row({ scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT });
    const bound = row({ scope: PipelinePolicyScope.DOCTOR, scopeId: DOCTOR, departmentId: DEPT });

    await expect(makeService({ byId: own }).service.getById(own.id)).resolves.toMatchObject({ id: own.id });
    await expect(makeService({ byId: bound }).service.getById(bound.id)).resolves.toMatchObject({ id: bound.id });
  });

  it('keeps an unknown id a 404 for the same caller', async () => {
    const { service, guard } = makeService();

    await expect(service.getById('missing')).rejects.toBeInstanceOf(NotFoundException);
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
    expect(guard.assertMayManageTenantTier).not.toHaveBeenCalled();
  });
});

describe('C3 — resolve is scoped to the administered departments', () => {
  it('403s a department outside the scope, after the department lookup, without resolving', async () => {
    const { service, resolution, departmentRepository, guard } = makeService();

    expect(await codeOf(service.resolve({ departmentId: SIBLING, visitTypeKey: 'new-visit' }))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(departmentRepository.findById.mock.invocationCallOrder[0]).toBeLessThan(guard.assertMayManageDepartment.mock.invocationCallOrder[0]!);
    expect(resolution.resolveForConsultation).not.toHaveBeenCalled();
  });

  it('403s a dry run with no department (it resolves only the tenant and doctor-general tiers)', async () => {
    const { service, resolution } = makeService();

    expect(await codeOf(service.resolve({ doctorId: DOCTOR, visitTypeKey: 'new-visit' }))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(resolution.resolveForConsultation).not.toHaveBeenCalled();
  });

  it('resolves for an administered department', async () => {
    const { service, resolution } = makeService();

    await expect(service.resolve({ doctorId: DOCTOR, departmentId: DEPT, visitTypeKey: 'new-visit' })).resolves.toMatchObject({
      resolvedFrom: 'department',
    });
    expect(resolution.resolveForConsultation).toHaveBeenCalledOnce();
  });

  it('keeps an unknown department a 404, before any privilege check', async () => {
    const { service, guard } = makeService({ departments: [DEPT] });

    await expect(service.resolve({ departmentId: 'dept-unknown' })).rejects.toBeInstanceOf(NotFoundException);
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
  });

  it('resolves anything for a caller that is not department-limited', async () => {
    const { service } = makeService({ scope: null });

    await expect(service.resolve({})).resolves.toBeDefined();
    await expect(service.resolve({ departmentId: SIBLING })).resolves.toBeDefined();
  });
});

describe('C4 — create decides privilege before the doctor-membership check', () => {
  const doctorDto = (departmentId: string) => ({
    scope: PipelinePolicyScope.DOCTOR,
    scopeId: DOCTOR,
    departmentId,
    visitTypeKey: 'revisit',
    documentTemplateSlug: 'consultation_note_revisit',
  });

  it('answers 403 for a sibling department whether or not the doctor belongs to it (no membership oracle)', async () => {
    const notMember = makeService({ doctorDepartments: [DEPT] });
    const member = makeService({ doctorDepartments: [DEPT, SIBLING] });

    expect(await codeOf(notMember.service.create(doctorDto(SIBLING)))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(await codeOf(member.service.create(doctorDto(SIBLING)))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(notMember.repo.create).not.toHaveBeenCalled();
  });

  it('runs department existence → privilege → membership, in that order', async () => {
    const { service, guard, departmentRepository, userDepartmentRepository } = makeService();

    await service.create(doctorDto(DEPT));

    const existence = departmentRepository.findById.mock.invocationCallOrder[0]!;
    const privilege = guard.assertMayManageDepartment.mock.invocationCallOrder[0]!;
    const membership = userDepartmentRepository.findFirst.mock.invocationCallOrder.at(-1)!;
    expect(existence).toBeLessThan(privilege);
    expect(privilege).toBeLessThan(membership);
  });

  it('keeps 400 DEPARTMENT_NOT_ASSIGNED for an administered department the doctor does not belong to', async () => {
    const { service } = makeService({ doctorDepartments: [SIBLING] });

    const error = await service.create(doctorDto(DEPT)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(JSON.stringify((error as BadRequestException).getResponse())).toContain(PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED);
  });

  it('404s a DOCTOR row whose department is not in the tenant, before any privilege check', async () => {
    const { service, guard } = makeService({ departments: [DEPT] });

    await expect(service.create(doctorDto('dept-unknown'))).rejects.toBeInstanceOf(NotFoundException);
    expect(guard.assertMayManageDepartment).not.toHaveBeenCalled();
  });
});
