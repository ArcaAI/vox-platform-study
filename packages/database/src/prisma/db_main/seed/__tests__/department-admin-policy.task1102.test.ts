import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICIES, DEPARTMENT_ADMIN_POLICY_NAME, DEPARTMENT_ADMIN_ROLE, PolicyScope } from '../01-policy';
import { SEED_ROLE_IDS } from '../00-constants';

/**
 * TASK-1102 AC-12 (OD-3) — the `DEPARTMENT_ADMIN` role and its policy.
 *
 * Every write is limited to the departments the user administers (`${context.departmentIds}`,
 * filled from `UserRoleAssignment.scopeOverrides.departmentIds`); catalogs are read-only; there is
 * no tenant-tier write. CASL conditions are not enforced today (type-only verdicts), so the
 * services also call `IDepartmentAdminGuard.assertMayManageDepartment` after the row lookup.
 */
const policy = DEFAULT_POLICIES.find((p) => p.name === DEPARTMENT_ADMIN_POLICY_NAME);
const DEPARTMENT_IDS = '${context.departmentIds}';
const TENANT = '${context.tenantId}';

describe('DEPARTMENT_ADMIN seed (TASK-1102)', () => {
  it('is a TENANT-scope policy', () => {
    expect(policy).toBeDefined();
    expect(policy?.scope).toBe(PolicyScope.TENANT);
  });

  it('carries exactly the department-limited manage rules and the catalog reads', () => {
    expect(policy?.rules).toEqual([
      // A DEPARTMENT row is the department's own; a DOCTOR row bound to the department is a
      // doctor-in-department binding. A doctor's general binding (no department) is not.
      {
        action: 'manage',
        subject: 'DocumentTemplateAssignment',
        conditions: { tenantId: TENANT, scope: 'DEPARTMENT', scopeId: { in: DEPARTMENT_IDS } },
      },
      {
        action: 'manage',
        subject: 'DocumentTemplateAssignment',
        conditions: { tenantId: TENANT, scope: 'DOCTOR', departmentId: { in: DEPARTMENT_IDS } },
      },
      { action: 'manage', subject: 'WorkflowAssignment', conditions: { tenantId: TENANT, scope: 'DEPARTMENT', scopeId: { in: DEPARTMENT_IDS } } },
      { action: 'manage', subject: 'DnaHouseStyle', conditions: { tenantId: TENANT, scope: 'DEPARTMENT', departmentId: { in: DEPARTMENT_IDS } } },
      { action: 'read', subject: 'DocumentTemplate', conditions: { tenantId: TENANT } },
      { action: 'read', subject: 'WorkflowDefinition', conditions: { tenantId: TENANT } },
      { action: 'read', subject: 'Department', conditions: { tenantId: TENANT, id: { in: DEPARTMENT_IDS } } },
    ]);
  });

  it('never grants a tenant-tier write: every non-read rule is bounded by departmentIds', () => {
    for (const rule of policy?.rules ?? []) {
      if (rule.action === 'read') continue;
      expect(JSON.stringify(rule.conditions)).toContain(DEPARTMENT_IDS);
      expect(rule.conditions).not.toHaveProperty('scope', 'TENANT');
    }
  });

  it('does not author catalogs (no write on DocumentTemplate or WorkflowDefinition)', () => {
    const writes = (policy?.rules ?? []).filter((r) => r.action !== 'read').map((r) => r.subject);
    expect(writes).not.toContain('DocumentTemplate');
    expect(writes).not.toContain('WorkflowDefinition');
    expect(writes).not.toContain('all');
  });

  it('defines the DEPARTMENT_ADMIN role in the SYSTEM reference set with existing policies', () => {
    expect(DEPARTMENT_ADMIN_ROLE.name).toBe('DEPARTMENT_ADMIN');
    expect(DEPARTMENT_ADMIN_ROLE.isSystemRole).toBe(true);
    expect(DEPARTMENT_ADMIN_ROLE.parentRoleId).toBeNull();
    const names = DEFAULT_POLICIES.map((p) => p.name);
    for (const name of DEPARTMENT_ADMIN_ROLE.policies) expect(names).toContain(name);
    expect(DEPARTMENT_ADMIN_ROLE.policies).toContain(DEPARTMENT_ADMIN_POLICY_NAME);
  });

  it('uses a role id no other seeded role uses', () => {
    const others = Object.entries(SEED_ROLE_IDS).filter(([key]) => key !== 'DEPARTMENT_ADMIN');
    expect(others.map(([, id]) => id)).not.toContain(DEPARTMENT_ADMIN_ROLE.id);
  });

  it('uses a policy id no other policy uses', () => {
    const ids = DEFAULT_POLICIES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
