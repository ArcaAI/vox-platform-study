/**
 * TASK-1102 W4 F-C (C2) — `${context.departmentIds}` is read ONLY from department-admin assignments.
 *
 * An assignment contributes its `scopeOverrides.departmentIds` only when its (ENABLED) role reaches the
 * `department-admin-manage` policy directly or through its parent chain — the same rule the
 * department-admin guard uses. Department ids stored on any other assignment never reach a rule.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PolicyEngine, PolicyRule, rolesReachingDepartmentAdminPolicy } from '../policy.engine';

const TENANT = 'tenant-1';

/** A rule that consumes `${context.departmentIds}`, so the resolved list is observable. */
const SCOPED_RULE: PolicyRule = {
  action: 'manage',
  subject: 'WorkflowAssignment',
  conditions: { tenantId: '${context.tenantId}', scope: 'DEPARTMENT', scopeId: { in: '${context.departmentIds}' } },
};

interface TestRole {
  id: string;
  name: string;
  resourceStatus: string;
  parentRoleId: string | null;
  RolePolicies: Array<{ id: string; Policy: { id: string; name: string; resourceStatus: string; rules: PolicyRule[] } }>;
  ParentRole?: unknown;
}

function testRole(
  id: string,
  policies: Array<{ name: string; rules: PolicyRule[] }>,
  parentRoleId: string | null = null,
  resourceStatus = 'ENABLED',
): TestRole {
  return {
    id,
    name: id,
    resourceStatus,
    parentRoleId,
    RolePolicies: policies.map((p) => ({
      id: `rp-${id}-${p.name}`,
      Policy: { id: `policy-${p.name}`, name: p.name, resourceStatus: 'ENABLED', rules: p.rules },
    })),
  };
}

const ROLES: Record<string, TestRole> = {
  'dept-admin': testRole('dept-admin', [{ name: 'department-admin-manage', rules: [SCOPED_RULE] }]),
  // A tenant's clone of DEPARTMENT_ADMIN: another role id, same policy.
  clone: testRole('clone', [{ name: 'department-admin-manage', rules: [SCOPED_RULE] }]),
  // A child of DEPARTMENT_ADMIN with no policy of its own.
  child: testRole('child', [], 'dept-admin'),
  doctor: testRole('doctor', [{ name: 'doctor-access', rules: [{ action: 'read', subject: 'Consultation' }] }]),
  // A role that does NOT reach the department-admin policy but carries a rule consuming the variable.
  'custom-scoped': testRole('custom-scoped', [{ name: 'custom-department-scoped', rules: [SCOPED_RULE] }]),
  'disabled-clone': testRole('disabled-clone', [{ name: 'department-admin-manage', rules: [SCOPED_RULE] }], null, 'DISABLED'),
};

const prisma = {
  userRoleAssignment: { findMany: vi.fn() },
  role: { findMany: vi.fn() },
};
const databaseService = { client: prisma, baseClient: prisma };
const cache = { isConnected: vi.fn(), get: vi.fn(), setex: vi.fn(), keys: vi.fn(), delMany: vi.fn() };

/** Honors `id in` and an optional `resourceStatus`, and attaches `ParentRole` like the engine's include. */
function roleFindManyImpl({ where }: { where: { id: { in: string[] }; resourceStatus?: string } }) {
  return where.id.in
    .map((id) => ROLES[id])
    .filter((role): role is TestRole => role !== undefined && (where.resourceStatus === undefined || role.resourceStatus === where.resourceStatus))
    .map((role) => ({ ...role, ParentRole: role.parentRoleId ? (ROLES[role.parentRoleId] ?? null) : null }));
}

function assignment(roleId: string, departmentIds: unknown) {
  return { id: `ura-${roleId}`, userId: 'user-1', roleId, tenantId: TENANT, scopeOverrides: { departmentIds }, resourceStatus: 'ENABLED' };
}

async function resolvedDepartmentIds(engine: PolicyEngine): Promise<string[][]> {
  const ability = await engine.buildAbility({ userId: 'user-1', tenantId: TENANT });
  return ability.rulesFor('manage', 'WorkflowAssignment').map((rule) => (rule.conditions as { scopeId: { in: string[] } }).scopeId.in);
}

describe('PolicyEngine — departmentIds come only from department-admin assignments (W4 C2)', () => {
  let engine: PolicyEngine;

  beforeEach(() => {
    vi.clearAllMocks();
    cache.isConnected.mockReturnValue(false);
    prisma.role.findMany.mockImplementation(roleFindManyImpl);
    engine = new PolicyEngine(databaseService as never, cache as never);
  });

  it('ignores departmentIds stored on a non-department-admin assignment', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment('dept-admin', ['d-1']), assignment('doctor', ['d-9'])]);

    expect(await resolvedDepartmentIds(engine)).toEqual([['d-1']]);
  });

  it('never feeds departmentIds to a rule reached through a role outside the department-admin policy', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment('custom-scoped', ['d-2'])]);

    expect(await resolvedDepartmentIds(engine)).toEqual([[]]);
  });

  it('reads them from a CLONED department-admin role', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment('clone', ['d-1'])]);

    expect(await resolvedDepartmentIds(engine)).toEqual([['d-1']]);
  });

  it('reads them from a CHILD role of DEPARTMENT_ADMIN (the policy is inherited)', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment('child', ['d-3'])]);

    expect(await resolvedDepartmentIds(engine)).toEqual([['d-3']]);
  });

  it('ignores an assignment whose role is disabled', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment('dept-admin', ['d-1']), assignment('disabled-clone', ['d-5'])]);

    expect(await resolvedDepartmentIds(engine)).toEqual([['d-1']]);
  });

  it('fails closed (rejects) when the role graph cannot be read', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment('dept-admin', ['d-1'])]);
    prisma.role.findMany.mockImplementation(async (args: { select?: unknown }) => {
      if (args.select) throw new Error('db down');
      return roleFindManyImpl(args as never);
    });

    await expect(engine.buildAbility({ userId: 'user-1', tenantId: TENANT })).rejects.toThrow('db down');
  });

  it('does not walk the role graph when no assignment names departments', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([{ ...assignment('dept-admin', undefined), scopeOverrides: null }]);

    await engine.buildAbility({ userId: 'user-1', tenantId: TENANT });

    // One read: the engine's own role load. No `select`-shaped graph walk.
    expect(prisma.role.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('rolesReachingDepartmentAdminPolicy', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prisma.role.findMany.mockImplementation(roleFindManyImpl);
  });

  it('returns the roles reaching the policy directly or through the parent chain', async () => {
    const reaching = await rolesReachingDepartmentAdminPolicy(prisma, ['dept-admin', 'clone', 'child', 'doctor', 'custom-scoped', 'unknown']);

    expect([...reaching].sort()).toEqual(['child', 'clone', 'dept-admin']);
  });

  it('terminates on a cyclic hierarchy', async () => {
    const cyclic: Record<string, { id: string; parentRoleId: string; RolePolicies: [] }> = {
      a: { id: 'a', parentRoleId: 'b', RolePolicies: [] },
      b: { id: 'b', parentRoleId: 'a', RolePolicies: [] },
    };
    const reader = { role: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.map((id) => cyclic[id])) } };

    expect([...(await rolesReachingDepartmentAdminPolicy(reader, ['a']))]).toEqual([]);
  });
});
