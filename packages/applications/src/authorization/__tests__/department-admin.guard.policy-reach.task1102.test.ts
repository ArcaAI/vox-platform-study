/**
 * TASK-1102 W4 F-C (C1) — the department limit is decided by POLICY, not by role name.
 *
 * A caller is department-limited when any of its live role assignments in the tenant (or the SYSTEM
 * tier, whose grants apply in every tenant) reaches the `department-admin-manage` policy — directly,
 * or through the role's parent chain — unless it also holds a tenant-wide BUILT-IN role
 * (TENANT_ADMIN of this tenant, or SUPER_ADMIN). Exploit closed: a tenant admin cloned
 * `DEPARTMENT_ADMIN` (the clone copies the policy) or made a child role of it, assigned it with
 * `departmentIds: [D1]`, and the guard treated the holder as tenant-wide.
 */
import { ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonalizationErrorCode } from '../../services/personalization/contracts';
import { DepartmentAdminGuard } from '../department-admin.guard';

const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const TENANT = 'tenant-1';

interface RoleNode {
  id: string;
  name: string;
  tenantId: string;
  resourceStatus: string;
  parentRoleId: string | null;
  RolePolicies: Array<{ Policy: { name: string } | null }>;
}

function roleNode(id: string, name: string, tenantId: string, policies: string[], parentRoleId: string | null = null): RoleNode {
  return { id, name, tenantId, resourceStatus: 'ENABLED', parentRoleId, RolePolicies: policies.map((p) => ({ Policy: { name: p } })) };
}

const ROLES: Record<string, RoleNode> = {
  'role-dept-admin': roleNode('role-dept-admin', 'DEPARTMENT_ADMIN', SYSTEM_TENANT_ID, ['department-admin-manage', 'user-profile-own']),
  'role-tenant-admin': roleNode('role-tenant-admin', 'TENANT_ADMIN', SYSTEM_TENANT_ID, ['tenant-full-access']),
  'role-super-admin': roleNode('role-super-admin', 'SUPER_ADMIN', SYSTEM_TENANT_ID, ['system-full-access']),
  'role-doctor': roleNode('role-doctor', 'DOCTOR', SYSTEM_TENANT_ID, ['doctor-access']),
  // `POST admin/rbac/roles/:id/clone` of DEPARTMENT_ADMIN: a tenant-owned role that copies the policy link.
  'role-clone': roleNode('role-clone', 'WARD_LEAD', TENANT, ['department-admin-manage', 'user-profile-own']),
  // A tenant role whose parent is DEPARTMENT_ADMIN (inherits the policy), and a grandchild of it.
  'role-child': roleNode('role-child', 'WARD_CHILD', TENANT, [], 'role-dept-admin'),
  'role-grandchild': roleNode('role-grandchild', 'WARD_GRANDCHILD', TENANT, [], 'role-child'),
  // A tenant-owned role that only borrows a built-in NAME: it is not the built-in.
  'role-fake-tenant-admin': roleNode('role-fake-tenant-admin', 'TENANT_ADMIN', TENANT, ['tenant-full-access']),
};

const assignmentFindMany = vi.fn();
const roleFindMany = vi.fn();
const databaseService = { baseClient: { userRoleAssignment: { findMany: assignmentFindMany }, role: { findMany: roleFindMany } } };
const cls = { get: vi.fn() };

function clsWith(values: Record<string, unknown>) {
  cls.get.mockImplementation((key: string) => values[key] ?? null);
}

/** One assignment row as the guard selects it. */
function assigned(tenantId: string, roleId: string, scopeOverrides: unknown = null, roleStatus = 'ENABLED') {
  const role = ROLES[roleId]!;
  return { tenantId, roleId, scopeOverrides, Role: { name: role.name, tenantId: role.tenantId, resourceStatus: roleStatus } };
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

describe('DepartmentAdminGuard — the department limit follows the department-admin POLICY (W4 C1)', () => {
  let guard: DepartmentAdminGuard;

  beforeEach(() => {
    vi.clearAllMocks();
    clsWith({ user: { id: 'user-1', roles: [] } });
    roleFindMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ROLES[id]).filter((role): role is RoleNode => role !== undefined),
    );
    guard = new DepartmentAdminGuard(databaseService as never, cls as never);
  });

  it('limits the holder of a CLONED department-admin role to its departments', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-clone', { departmentIds: ['d-1'] })]);

    expect(await guard.managedDepartmentIds(TENANT)).toEqual(['d-1']);
    expect(await codeOf(guard.assertMayManageTenantTier(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-2'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    await expect(guard.assertMayManageDepartment(TENANT, 'd-1')).resolves.toBeUndefined();
  });

  it('limits the holder of a CHILD role of DEPARTMENT_ADMIN (the policy is inherited)', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-child', { departmentIds: ['d-1'] })]);

    expect(await guard.managedDepartmentIds(TENANT)).toEqual(['d-1']);
    expect(await codeOf(guard.assertMayManageTenantTier(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-2'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('walks the whole parent chain (a grandchild of DEPARTMENT_ADMIN is limited too)', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-grandchild', { departmentIds: ['d-1'] })]);

    expect(await guard.managedDepartmentIds(TENANT)).toEqual(['d-1']);
  });

  it('limits the holder of the original DEPARTMENT_ADMIN role', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-dept-admin', { departmentIds: ['d-1', 'd-2'] })]);

    expect(await guard.managedDepartmentIds(TENANT)).toEqual(['d-1', 'd-2']);
    expect(await codeOf(guard.assertMayManageTenantTier(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('lifts the limit for the original role held together with TENANT_ADMIN of this tenant', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-dept-admin', { departmentIds: ['d-1'] }), assigned(TENANT, 'role-tenant-admin')]);

    expect(await guard.managedDepartmentIds(TENANT)).toBeNull();
    await expect(guard.assertMayManageTenantTier(TENANT)).resolves.toBeUndefined();
    await expect(guard.assertMayManageDepartment(TENANT, 'd-other')).resolves.toBeUndefined();
  });

  it('does NOT lift the limit for a tenant-owned role that merely borrows the TENANT_ADMIN name', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-clone', { departmentIds: ['d-1'] }), assigned(TENANT, 'role-fake-tenant-admin')]);

    expect(await guard.managedDepartmentIds(TENANT)).toEqual(['d-1']);
    expect(await codeOf(guard.assertMayManageTenantTier(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('limits a SYSTEM-tier assignment that reaches the policy, with no departments from that tier', async () => {
    // Its grants apply in every tenant; its department ids belong to no customer tenant.
    assignmentFindMany.mockResolvedValue([assigned(SYSTEM_TENANT_ID, 'role-dept-admin', { departmentIds: ['d-1'] })]);

    expect(await guard.managedDepartmentIds(TENANT)).toEqual([]);
    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-1'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('reads department ids only from the assignments that reach the policy', async () => {
    assignmentFindMany.mockResolvedValue([
      assigned(TENANT, 'role-clone', { departmentIds: ['d-1'] }),
      assigned(TENANT, 'role-doctor', { departmentIds: ['d-2'] }),
    ]);

    expect(await guard.managedDepartmentIds(TENANT)).toEqual(['d-1']);
  });

  it('ignores a disabled role even when it reaches the policy', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-clone', { departmentIds: ['d-1'] }, 'DISABLED')]);

    expect(await guard.managedDepartmentIds(TENANT)).toBeNull();
  });

  it('leaves a caller with no role reaching the policy unlimited', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-doctor', { departmentIds: ['d-1'] })]);

    expect(await guard.managedDepartmentIds(TENANT)).toBeNull();
  });

  it('reads only ENABLED role-policy links when walking the roles', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-clone', { departmentIds: ['d-1'] })]);

    await guard.managedDepartmentIds(TENANT);

    expect(roleFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['role-clone'] } },
        select: expect.objectContaining({ RolePolicies: expect.objectContaining({ where: { resourceStatus: 'ENABLED' } }) }),
      }),
    );
  });

  it('fails closed (403) on all three methods when the role graph cannot be read', async () => {
    assignmentFindMany.mockResolvedValue([assigned(TENANT, 'role-clone', { departmentIds: ['d-1'] })]);
    roleFindMany.mockRejectedValue(new Error('db down'));

    expect(await codeOf(guard.managedDepartmentIds(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(await codeOf(guard.assertMayManageTenantTier(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
    expect(await codeOf(guard.assertMayManageDepartment(TENANT, 'd-1'))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });

  it('fails closed (403) when the role assignments cannot be read', async () => {
    assignmentFindMany.mockRejectedValue(new Error('db down'));

    expect(await codeOf(guard.managedDepartmentIds(TENANT))).toBe(PersonalizationErrorCode.DEPARTMENT_ADMIN_SCOPE);
  });
});
