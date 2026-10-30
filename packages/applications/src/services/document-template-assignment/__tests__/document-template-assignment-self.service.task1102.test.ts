/**
 * TASK-1102 T11 (L-AUTHZ) — `users/me/document-template-assignments`: a clinician's own
 * DOCTOR-tier bindings, and the machine-on-behalf posture (OD-3 row 1).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { PipelinePolicyScope, ResourceStatusType, ResourceType, SysEventType } from '@arcaai/domains';
import { DocumentTemplateAssignmentSelfService, type SelfServiceCaller } from '../document-template-assignment-self.service';
import { PersonalizationErrorCode } from '../../personalization/contracts';

const TENANT = 'tenant-1';
const DOCTOR = '0192aaaa-0000-7000-8000-000000000001';
const OTHER_DOCTOR = '0192aaaa-0000-7000-8000-000000000002';
const ADMIN = '0192aaaa-0000-7000-8000-000000000003';
const DEPT = '0192bbbb-0000-7000-8000-000000000001';
const FOREIGN_DEPT = '0192bbbb-0000-7000-8000-000000000009';

const assignmentRepo = { findLiveForKey: vi.fn(), findCandidates: vi.fn(), create: vi.fn(), updateWithVersion: vi.fn(), softDelete: vi.fn() };
const templateRepo = { findByTenantAndSlug: vi.fn() };
const userRoleAssignmentRepo = { findFirst: vi.fn(), findAll: vi.fn() };
const userDepartmentRepo = { findFirst: vi.fn() };
const userRepo = { findFirst: vi.fn() };
const eventEmitter = { emit: vi.fn() };
const clsStore: Record<string, unknown> = {};
const cls = { get: vi.fn((key: string) => clsStore[key]), set: vi.fn() };

/** Role names per user, IN THIS TENANT. */
let rolesInTenant: Record<string, string[]>;
/** Department memberships per user. */
let departmentsOf: Record<string, string[]>;

function make(): DocumentTemplateAssignmentSelfService {
  return new DocumentTemplateAssignmentSelfService(
    assignmentRepo as never,
    templateRepo as never,
    userRoleAssignmentRepo as never,
    userDepartmentRepo as never,
    userRepo as never,
    eventEmitter as never,
    cls as never,
  );
}

const jwt = (id = DOCTOR): SelfServiceCaller => ({ credentialClass: 'jwt', principalId: id });
const sa = (): SelfServiceCaller => ({ credentialClass: 'service-account', principalId: 'sa-1' });
const apiKey = (boundUserId: string | null = DOCTOR): SelfServiceCaller => ({ credentialClass: 'api-key', principalId: 'key-1', boundUserId });

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'row-1',
  tenantId: TENANT,
  scope: PipelinePolicyScope.DOCTOR,
  scopeId: DOCTOR,
  departmentId: null,
  visitTypeKey: 'new-visit',
  documentTemplateSlug: 'gen_soap',
  version: 2,
  createdAt: new Date('2026-10-30T00:00:00Z'),
  updatedAt: new Date('2026-10-30T00:00:00Z'),
  ...overrides,
});

function codeOf(error: unknown): unknown {
  return ((error as { getResponse?: () => unknown }).getResponse?.() as { code?: string } | undefined)?.code;
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(clsStore)) delete clsStore[key];
  clsStore.tenantId = TENANT;
  clsStore.user = { id: DOCTOR, roles: ['DOCTOR'] };
  rolesInTenant = { [DOCTOR]: ['DOCTOR'], [OTHER_DOCTOR]: ['DOCTOR'], [ADMIN]: ['TENANT_ADMIN'] };
  departmentsOf = { [DOCTOR]: [DEPT], [OTHER_DOCTOR]: [DEPT], [ADMIN]: [DEPT] };

  const member = (where: { userId: string; tenantId: string }) => where.tenantId === TENANT && where.userId in rolesInTenant;
  userRoleAssignmentRepo.findFirst.mockImplementation(async ({ where }: { where: { userId: string; tenantId: string } }) =>
    member(where) ? { id: 'ura', userId: where.userId, tenantId: TENANT, resourceStatus: ResourceStatusType.ENABLED } : null,
  );
  userRoleAssignmentRepo.findAll.mockImplementation(async ({ where }: { where: { userId: string; tenantId: string } }) =>
    where.tenantId === TENANT ? (rolesInTenant[where.userId] ?? []).map((name) => ({ Roles: [{ name }] })) : [],
  );
  userDepartmentRepo.findFirst.mockImplementation(async ({ where }: { where: { userId: string; tenantId: string; departmentId?: string } }) => {
    const departments = departmentsOf[where.userId] ?? [];
    if (where.tenantId !== TENANT) return null;
    if (where.departmentId !== undefined) return departments.includes(where.departmentId) ? { id: 'ud' } : null;
    return departments.length ? { id: 'ud' } : null;
  });
  userRepo.findFirst.mockResolvedValue({ id: DOCTOR, isServiceAccount: false });
  templateRepo.findByTenantAndSlug.mockImplementation(async (_t: string, slug: string) =>
    slug === 'draft_only' ? { slug, isServable: false } : slug === 'missing' ? null : { slug, isServable: true },
  );
  assignmentRepo.findLiveForKey.mockResolvedValue(null);
  assignmentRepo.findCandidates.mockResolvedValue([]);
  assignmentRepo.create.mockImplementation(async (entity: Record<string, unknown>) => ({ ...row(), id: entity.id, version: 1 }));
  assignmentRepo.updateWithVersion.mockImplementation(async (_id: string, entity: { documentTemplateSlug: string }) =>
    row({ documentTemplateSlug: entity.documentTemplateSlug, version: 3 }),
  );
  assignmentRepo.softDelete.mockResolvedValue(row({ resourceStatus: ResourceStatusType.DELETED }));
});

describe('machine posture (row-independent, runs first)', () => {
  it('a service account without clinicianUserId is 400 CLINICIAN_REQUIRED', async () => {
    const error = await rejectionOf(make().list(sa(), {}));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(codeOf(error)).toBe('CLINICIAN_REQUIRED');
    expect(userRoleAssignmentRepo.findFirst).not.toHaveBeenCalled();
  });

  it('a service account naming a clinician acts for them', async () => {
    await make().put(sa(), 'new-visit', { clinicianUserId: OTHER_DOCTOR }, { documentTemplateSlug: 'gen_soap' });
    expect(assignmentRepo.create.mock.calls[0][0]).toMatchObject({ scope: PipelinePolicyScope.DOCTOR, scopeId: OTHER_DOCTOR });
  });

  it('a service account naming a user outside its working tenant is 404', async () => {
    const error = await rejectionOf(make().list(sa(), { clinicianUserId: '0192ffff-0000-7000-8000-000000000000' }));
    expect(error).toBeInstanceOf(NotFoundException);
  });

  it('an API key with no clinicianUserId acts for its bound user', async () => {
    await make().put(apiKey(DOCTOR), 'new-visit', {}, { documentTemplateSlug: 'gen_soap' });
    expect(assignmentRepo.create.mock.calls[0][0]).toMatchObject({ scopeId: DOCTOR });
  });

  it('an unbound API key must name a clinician (400)', async () => {
    expect(codeOf(await rejectionOf(make().list(apiKey(null), {})))).toBe('CLINICIAN_REQUIRED');
  });

  it('an API key naming another user is 403 (a credential never exceeds its human)', async () => {
    const error = await rejectionOf(make().put(apiKey(DOCTOR), 'new-visit', { clinicianUserId: OTHER_DOCTOR }, { documentTemplateSlug: 'gen_soap' }));
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(codeOf(error)).toBe('CLINICIAN_NOT_ALLOWED');
    expect(assignmentRepo.create).not.toHaveBeenCalled();
  });

  it('…unless its bound human is a TENANT_ADMIN in THIS tenant (tenant-scoped role read)', async () => {
    await make().put(apiKey(ADMIN), 'new-visit', { clinicianUserId: OTHER_DOCTOR }, { documentTemplateSlug: 'gen_soap' });
    expect(userRoleAssignmentRepo.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: ADMIN, tenantId: TENANT }) }),
    );
    expect(assignmentRepo.create.mock.calls[0][0]).toMatchObject({ scopeId: OTHER_DOCTOR });
  });

  it('a role read that fails is not an administrative one (fail closed)', async () => {
    userRoleAssignmentRepo.findAll.mockRejectedValueOnce(new Error('db down'));
    const error = await rejectionOf(make().list(apiKey(ADMIN), { clinicianUserId: OTHER_DOCTOR }));
    expect(error).toBeInstanceOf(ForbiddenException);
  });

  it('a human acts as themselves; naming someone else is 400 CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER', async () => {
    expect(codeOf(await rejectionOf(make().list(jwt(), { clinicianUserId: OTHER_DOCTOR })))).toBe('CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER');
    await expect(make().list(jwt(), { clinicianUserId: DOCTOR })).resolves.toEqual([]);
  });

  it('a non-clinician cannot hold a doctor binding (OD-3: nurse ❌) — 403 on write', async () => {
    rolesInTenant[DOCTOR] = ['NURSE'];
    const error = await rejectionOf(make().put(jwt(), 'new-visit', {}, { documentTemplateSlug: 'gen_soap' }));
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(codeOf(error)).toBe('CLINICIAN_ROLE_REQUIRED');
  });
});

describe('list / get', () => {
  it('lists only the clinician`s own DOCTOR rows, optionally narrowed to one department', async () => {
    assignmentRepo.findCandidates.mockResolvedValue([
      row(),
      row({ id: 'row-2', departmentId: DEPT, visitTypeKey: '' }),
      row({ id: 'dept-row', scope: PipelinePolicyScope.DEPARTMENT, scopeId: DEPT }),
      row({ id: 'tenant-row', scope: PipelinePolicyScope.TENANT, scopeId: null }),
    ]);
    const all = await make().list(jwt(), {});
    expect(assignmentRepo.findCandidates).toHaveBeenCalledWith(TENANT, { doctorId: DOCTOR, departmentId: null });
    expect(all.map((entry) => entry.id)).toEqual(['row-1', 'row-2']);
    expect(all[0]).toMatchObject({
      clinicianUserId: DOCTOR,
      departmentId: null,
      visitTypeKey: 'new-visit',
      version: 2,
      createdAt: '2026-10-30T00:00:00.000Z',
    });

    const narrowed = await make().list(jwt(), { departmentId: DEPT });
    expect(narrowed.map((entry) => entry.id)).toEqual(['row-2']);
  });

  it('get: `any` in the path is the "" visit-type key; a missing row is 404', async () => {
    await expect(make().get(jwt(), 'any', {})).rejects.toBeInstanceOf(NotFoundException);
    expect(assignmentRepo.findLiveForKey).toHaveBeenCalledWith(TENANT, PipelinePolicyScope.DOCTOR, DOCTOR, null, '');
  });

  it('an unknown visit type in the path is 400 VISIT_TYPE_INVALID', async () => {
    expect(codeOf(await rejectionOf(make().get(jwt(), 'emergency', {})))).toBe('VISIT_TYPE_INVALID');
  });

  it('a department the doctor does not belong to is 400 DEPARTMENT_NOT_ASSIGNED', async () => {
    const error = await rejectionOf(make().get(jwt(), 'new-visit', { departmentId: FOREIGN_DEPT }));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(codeOf(error)).toBe(PersonalizationErrorCode.DEPARTMENT_NOT_ASSIGNED);
  });
});

describe('put', () => {
  it('creates through the factory and broadcasts ResourceCreated', async () => {
    const result = await make().put(jwt(), 'new-visit', { departmentId: DEPT }, { documentTemplateSlug: 'gen_soap' });
    const created = assignmentRepo.create.mock.calls[0][0];
    expect(created.constructor.name).toBe('DocumentTemplateAssignmentEntity');
    expect(created).toMatchObject({
      tenantId: TENANT,
      scope: PipelinePolicyScope.DOCTOR,
      scopeId: DOCTOR,
      departmentId: DEPT,
      visitTypeKey: 'new-visit',
    });
    expect(result.version).toBe(1);
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceCreated,
      expect.objectContaining({ resourceType: ResourceType.DocumentTemplateAssignment }),
    );
  });

  it('a slug that is not servable is 400 DOCUMENT_TEMPLATE_NOT_SERVABLE', async () => {
    for (const slug of ['draft_only', 'missing']) {
      expect(codeOf(await rejectionOf(make().put(jwt(), 'new-visit', {}, { documentTemplateSlug: slug })))).toBe(
        PersonalizationErrorCode.DOCUMENT_TEMPLATE_NOT_SERVABLE,
      );
    }
    expect(assignmentRepo.create).not.toHaveBeenCalled();
  });

  it('create with a non-zero If-Match is a 412 (the row it names does not exist)', async () => {
    await expect(make().put(jwt(), 'new-visit', {}, { documentTemplateSlug: 'gen_soap' }, 3)).rejects.toBeInstanceOf(OptimisticConcurrencyException);
    await expect(make().put(jwt(), 'new-visit', {}, { documentTemplateSlug: 'gen_soap' }, 0)).resolves.toBeDefined();
  });

  it('update of an existing row needs If-Match (428), CAS-updates and broadcasts ResourceUpdated', async () => {
    assignmentRepo.findLiveForKey.mockResolvedValue(row());
    const missing = await rejectionOf(make().put(jwt(), 'new-visit', {}, { documentTemplateSlug: 'free_text' }));
    expect(missing).toBeInstanceOf(HttpException);
    expect((missing as HttpException).getStatus()).toBe(428);

    const result = await make().put(jwt(), 'new-visit', {}, { documentTemplateSlug: 'free_text' }, 2);
    expect(assignmentRepo.updateWithVersion).toHaveBeenCalledWith('row-1', expect.anything(), 2);
    expect(result).toMatchObject({ documentTemplateSlug: 'free_text', version: 3 });
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      SysEventType.ResourceUpdated,
      expect.objectContaining({ data: expect.objectContaining({ previousVersion: 2, newVersion: 3 }) }),
    );
  });

  it('a stale If-Match is 412 even when the slug is unchanged', async () => {
    assignmentRepo.findLiveForKey.mockResolvedValue(row());
    await expect(make().put(jwt(), 'new-visit', {}, { documentTemplateSlug: 'gen_soap' }, 1)).rejects.toBeInstanceOf(OptimisticConcurrencyException);
  });

  it('re-sending the same slug with the current version writes nothing', async () => {
    assignmentRepo.findLiveForKey.mockResolvedValue(row());
    const result = await make().put(jwt(), 'new-visit', {}, { documentTemplateSlug: 'gen_soap' }, 2);
    expect(result.version).toBe(2);
    expect(assignmentRepo.updateWithVersion).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });
});

describe('remove', () => {
  it('404 when there is no row', async () => {
    await expect(make().remove(jwt(), 'new-visit', {}, 1)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('428 without If-Match, 412 when stale, else soft-deletes and broadcasts ResourceDeleted', async () => {
    assignmentRepo.findLiveForKey.mockResolvedValue(row());
    expect(((await rejectionOf(make().remove(jwt(), 'new-visit', {}))) as HttpException).getStatus()).toBe(428);
    await expect(make().remove(jwt(), 'new-visit', {}, 1)).rejects.toBeInstanceOf(OptimisticConcurrencyException);
    expect(assignmentRepo.softDelete).not.toHaveBeenCalled();

    await make().remove(jwt(), 'new-visit', {}, 2);
    expect(assignmentRepo.softDelete).toHaveBeenCalledWith('row-1', DOCTOR);
    expect(eventEmitter.emit).toHaveBeenCalledWith(SysEventType.ResourceDeleted, expect.objectContaining({ resourceId: 'row-1' }));
  });
});
