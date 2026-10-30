/**
 * TASK-1102 AC-12 / D-W0-1 c — the ability context carries `departmentIds`.
 *
 * `loadUserPolicies` reads them from the `scopeOverrides.departmentIds` of the
 * user's role assignments in the REQUEST tenant only, and `${context.departmentIds}`
 * interpolates the array into a rule condition. The cache key stays `userId:tenantId`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { subject } from '@casl/ability';
import { PolicyEngine, PolicyRule } from '../policy.engine';

const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const TENANT = 'tenant-1';

const prisma = {
  userRoleAssignment: { findMany: vi.fn() },
  role: { findMany: vi.fn() },
};
const databaseService = { client: prisma, baseClient: prisma };
const cache = { isConnected: vi.fn(), get: vi.fn(), setex: vi.fn(), keys: vi.fn(), delMany: vi.fn() };

/** The shape `seed/01-policy.ts` gives the `DEPARTMENT_ADMIN` rules. */
const DEPARTMENT_RULES: PolicyRule[] = [
  {
    action: 'manage',
    subject: 'WorkflowAssignment',
    conditions: { tenantId: '${context.tenantId}', scope: 'DEPARTMENT', scopeId: { in: '${context.departmentIds}' } },
  },
  {
    action: 'manage',
    subject: 'DnaHouseStyle',
    conditions: { tenantId: '${context.tenantId}', scope: 'DEPARTMENT', departmentId: { in: '${context.departmentIds}' } },
  },
];

function role(id: string, rules: PolicyRule[]) {
  return {
    id,
    name: id,
    resourceStatus: 'ENABLED',
    // W4 C2: departmentIds feed the context only from roles reaching the department-admin policy.
    RolePolicies: [{ id: `rp-${id}`, Policy: { id: `policy-${id}`, name: 'department-admin-manage', resourceStatus: 'ENABLED', rules } }],
    ParentRole: null,
  };
}

function assignment(tenantId: string, roleId: string, scopeOverrides: unknown) {
  return { id: `ura-${tenantId}-${roleId}`, userId: 'user-1', roleId, tenantId, scopeOverrides, resourceStatus: 'ENABLED' };
}

describe('PolicyEngine — ${context.departmentIds} (TASK-1102)', () => {
  let engine: PolicyEngine;

  beforeEach(() => {
    vi.clearAllMocks();
    cache.isConnected.mockReturnValue(false);
    prisma.role.findMany.mockResolvedValue([role('dept-admin', DEPARTMENT_RULES)]);
    engine = new PolicyEngine(databaseService as never, cache as never);
  });

  it('interpolates the request tenant assignment departmentIds into an `in` condition', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment(TENANT, 'dept-admin', { departmentIds: ['d-1', 'd-2'] })]);

    const ability = await engine.buildAbility({ userId: 'user-1', tenantId: TENANT });

    const rule = ability.rulesFor('manage', 'WorkflowAssignment')[0];
    expect(rule?.conditions).toEqual({ tenantId: TENANT, scope: 'DEPARTMENT', scopeId: { in: ['d-1', 'd-2'] } });
  });

  it('allows the own department and denies a sibling department and the tenant tier on an instance', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment(TENANT, 'dept-admin', { departmentIds: ['d-1'] })]);

    const ability = await engine.buildAbility({ userId: 'user-1', tenantId: TENANT });

    const own = { tenantId: TENANT, scope: 'DEPARTMENT', scopeId: 'd-1' };
    const sibling = { tenantId: TENANT, scope: 'DEPARTMENT', scopeId: 'd-2' };
    const tenantTier = { tenantId: TENANT, scope: 'TENANT', scopeId: null };
    expect(ability.can('manage', subject('WorkflowAssignment', own) as never)).toBe(true);
    expect(ability.can('manage', subject('WorkflowAssignment', sibling) as never)).toBe(false);
    expect(ability.can('manage', subject('WorkflowAssignment', tenantTier) as never)).toBe(false);
    expect(ability.can('manage', subject('DnaHouseStyle', { tenantId: TENANT, scope: 'TENANT', departmentId: null }) as never)).toBe(false);
  });

  it('reads departmentIds only from the request tenant assignments, never the SYSTEM tier', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([
      assignment(SYSTEM_TENANT_ID, 'dept-admin', { departmentIds: ['d-system'] }),
      assignment(TENANT, 'dept-admin', { departmentIds: ['d-1'] }),
    ]);

    const ability = await engine.buildAbility({ userId: 'user-1', tenantId: TENANT });

    const ids = ability.rulesFor('manage', 'WorkflowAssignment').map((r) => (r.conditions as { scopeId: { in: string[] } }).scopeId.in);
    expect(ids.flat()).not.toContain('d-system');
    expect(ids.flat()).toContain('d-1');
  });

  it('resolves an empty list (matching nothing) when no assignment names departments', async () => {
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment(TENANT, 'dept-admin', null)]);

    const ability = await engine.buildAbility({ userId: 'user-1', tenantId: TENANT });

    const rule = ability.rulesFor('manage', 'WorkflowAssignment')[0];
    expect(rule?.conditions).toEqual({ tenantId: TENANT, scope: 'DEPARTMENT', scopeId: { in: [] } });
    expect(ability.can('manage', subject('WorkflowAssignment', { tenantId: TENANT, scope: 'DEPARTMENT', scopeId: 'd-1' }) as never)).toBe(false);
  });

  it('ignores malformed departmentIds values (non-array, non-string entries)', async () => {
    prisma.role.findMany.mockResolvedValue([role('dept-admin', DEPARTMENT_RULES), role('other', DEPARTMENT_RULES)]);
    prisma.userRoleAssignment.findMany.mockResolvedValue([
      assignment(TENANT, 'dept-admin', { departmentIds: 'd-1' }),
      assignment(TENANT, 'other', { departmentIds: [42, '', 'd-3'] }),
    ]);

    const ability = await engine.buildAbility({ userId: 'user-1', tenantId: TENANT });

    const rule = ability.rulesFor('manage', 'WorkflowAssignment')[0];
    expect(rule?.conditions).toEqual({ tenantId: TENANT, scope: 'DEPARTMENT', scopeId: { in: ['d-3'] } });
  });

  it('keeps the cache key as userId:tenantId', async () => {
    cache.isConnected.mockReturnValue(true);
    cache.get.mockResolvedValue(null);
    prisma.userRoleAssignment.findMany.mockResolvedValue([assignment(TENANT, 'dept-admin', { departmentIds: ['d-1'] })]);

    await engine.buildAbility({ userId: 'user-1', tenantId: TENANT });

    expect(cache.setex).toHaveBeenCalledWith(`policy:ability:user-1:${TENANT}`, 300, expect.any(String));
  });
});
