/**
 * TASK-1102 T9 — `DepartmentAdminGuard.assertMayManageDepartment`.
 *
 * A caller whose tenant-scoped role assignments include `DEPARTMENT_ADMIN` and no tenant-wide role
 * (TENANT_ADMIN / SUPER_ADMIN) may act only on the departments named in its assignments'
 * `scopeOverrides.departmentIds`; anything else is 403 `DEPARTMENT_ADMIN_SCOPE`. Roles are read
 * from the role assignments, never from the JWT role list, and an unreadable role list fails closed.
 */
import { ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalizationErrorCode } from '../../services/personalization/contracts';
import { DepartmentAdminGuard } from '../department-admin.guard';

const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const TENANT = 'tenant-1';

const findMany = vi.fn();
// The built-in roles' policy links, as the guard's role-graph walk reads them (W4 C1: the limit
// follows the `department-admin-manage` policy, not the role name).
const ROLE_POLICIES: Record<string, string[]> = {
  'role-DEPARTMENT_ADMIN': ['department-admin-manage', 'user-profile-own'],
  'role-TENANT_ADMIN': ['tenant-full-access'],
  'role-SUPER_ADMIN': ['system-full-access'],
  'role-DOCTOR': ['doctor-access'],
};
const roleFindMany = vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
  where.id.in.map((id) => ({ id, parentRoleId: null, RolePolicies: (ROLE_POLICIES[id] ?? []).map((name) => ({ Policy: { name } })) })),
);
const databaseService = { baseClient: { userRoleAssignment: { findMany }, role: { findMany: roleFindMany } } };
const cls = { get: vi.fn() };

function clsWith(values: Record<string, unknown>) {
  cls.get.mockImplementation((key: string) => values[key] ?? null);
}

/** An assignment of a BUILT-IN role (SYSTEM-tier row), as the guard selects it. */
function row(tenantId: string, roleName: string, scopeOverrides: unknown = null, resourceStatus = 'ENABLED') {
  return { tenantId, roleId: `role-${roleName}`, scopeOverrides, Role: { name: roleName, tenantId: SYSTEM_TENANT_ID, resourceStatus } };
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(ForbiddenException);
    return ((error as ForbiddenException).getResponse() as { code?: string }).code;
  }
}

describe('DepartmentAdminGuard (TASK-1102 T9)', () => {
  let guard: DepartmentAdminGuard;

  beforeEach(() => {
    vi.clearAllMocks();
    clsWith({ user: { id: 'user-1', roles: [] } });
    guard = new DepartmentAdminGuard(databaseService as never, cls as never);
  });

  it('lets a department admin manage a department it administers', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1', 'd-2'] })]);

    await expect(guard.assertMayManageDepartment(TENANT, 'd-2')).resolves.toBeUndefined();
  });

  it('refuses a sibling department of the same tenant with 403 DEPARTMENT_ADMIN_SCOPE', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1'] })]);

    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-sibling'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('refuses a department admin with no departments named', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', null)]);

    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-1'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('passes a department admin who is also TENANT_ADMIN of this tenant', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1'] }), row(TENANT, 'TENANT_ADMIN')]);

    await expect(guard.assertMayManageDepartment(TENANT, 'd-other')).resolves.toBeUndefined();
  });

  it('passes a SUPER_ADMIN whose assignment lives in the SYSTEM tenant', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1'] }), row(SYSTEM_TENANT_ID, 'SUPER_ADMIN')]);

    await expect(guard.assertMayManageDepartment(TENANT, 'd-other')).resolves.toBeUndefined();
  });

  it('passes a caller without DEPARTMENT_ADMIN (the route decorator already gated it)', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DOCTOR')]);

    await expect(guard.assertMayManageDepartment(TENANT, 'd-any')).resolves.toBeUndefined();
  });

  it('reads the role assignments of this tenant and SYSTEM only, never the JWT role list', async () => {
    clsWith({ user: { id: 'user-1', roles: ['TENANT_ADMIN', 'SUPER_ADMIN'] } });
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1'] })]);

    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-2'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: 'user-1', resourceStatus: 'ENABLED', tenantId: { in: [TENANT, SYSTEM_TENANT_ID] } }),
      }),
    );
  });

  it('ignores DEPARTMENT_ADMIN rows and department ids outside the request tenant', async () => {
    // A TENANT_ADMIN of another tenant is nobody here, and SYSTEM-tier department ids are not this tenant's.
    findMany.mockResolvedValue([
      row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1'] }),
      row(SYSTEM_TENANT_ID, 'TENANT_ADMIN'),
      row(SYSTEM_TENANT_ID, 'DEPARTMENT_ADMIN', { departmentIds: ['d-2'] }),
    ]);

    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-2'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('ignores a disabled role', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1'] }), row(TENANT, 'TENANT_ADMIN', null, 'DISABLED')]);

    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-2'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('fails closed when the role list cannot be read', async () => {
    findMany.mockRejectedValue(new Error('db down'));

    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-1'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('fails closed when there is no user and no service account', async () => {
    clsWith({});

    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-1'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('passes a service account (admin-plane machine identity) without reading roles', async () => {
    clsWith({ serviceAccount: { id: 'sa-1' } });

    await expect(guard.assertMayManageDepartment(TENANT, 'd-1')).resolves.toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });
});

// TASK-1102 integration — the tenant-tier half: a department-limited caller never writes a
// TENANT-tier row (nor a doctor's general row, which applies in every department).
describe('DepartmentAdminGuard.assertMayManageTenantTier (TASK-1102 integration)', () => {
  let guard: DepartmentAdminGuard;

  beforeEach(() => {
    vi.clearAllMocks();
    clsWith({ user: { id: 'user-1', roles: [] } });
    guard = new DepartmentAdminGuard(databaseService as never, cls as never);
  });

  it('refuses a department admin, even one that administers departments', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1'] })]);

    expect(await codeOf(guard.assertMayManageTenantTier(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('passes a department admin who is also TENANT_ADMIN of this tenant', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DEPARTMENT_ADMIN', { departmentIds: ['d-1'] }), row(TENANT, 'TENANT_ADMIN')]);

    await expect(guard.assertMayManageTenantTier(TENANT)).resolves.toBeUndefined();
  });

  it('passes a caller without DEPARTMENT_ADMIN (the route decorator already gated it)', async () => {
    findMany.mockResolvedValue([row(TENANT, 'DOCTOR')]);

    await expect(guard.assertMayManageTenantTier(TENANT)).resolves.toBeUndefined();
  });

  it('fails closed when the role list cannot be read', async () => {
    findMany.mockRejectedValue(new Error('db down'));

    expect(await codeOf(guard.assertMayManageTenantTier(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('passes a service account without reading roles', async () => {
    clsWith({ serviceAccount: { id: 'sa-1' } });

    await expect(guard.assertMayManageTenantTier(TENANT)).resolves.toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });
});
