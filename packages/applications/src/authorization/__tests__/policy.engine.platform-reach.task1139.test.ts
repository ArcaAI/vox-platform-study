/**
 * TASK-1139 — the measured reach, and which seeded policies are platform-only.
 *
 * The abilities are built by the real `PolicyEngine` from the real seed. A role that got here before
 * the fix keeps these grants until an owner removes it, so this file stays true after the fix.
 */
import { describe, it, expect } from 'vitest';
import { PolicyEngine, isPlatformOnlyPolicy, rolesReachingPlatformOnlyPolicy } from '../policy.engine';
import { isSuperAdmin } from '../../common/tenant-guards';
import { DEFAULT_POLICIES } from '../../../../database/src/prisma/db_main/seed/01-policy';
import { SEEDED_ROLES, roleGraphClient, seededRole, type GraphRole } from './seed-role-graph.task1139';

const TENANT = 'tenant-1';
const OTHER_TENANT = 'tenant-2';
const OWN: Omit<GraphRole, 'id' | 'name'> = { tenantId: TENANT, isSystemRole: false, parentRoleId: null, policies: [] };

const CLONE: GraphRole = { ...OWN, id: 'clone', name: 'NOT_SUPER', policies: seededRole('SUPER_ADMIN').policies };
const ATTACHED: GraphRole = { ...OWN, id: 'attached', name: 'ATTACHED', policies: ['system-full-access'] };
const STUDIO: GraphRole = { ...OWN, id: 'studio', name: 'STUDIO', policies: ['prisma-studio-manage'] };
const CHILD: GraphRole = { ...OWN, id: 'child', name: 'CHILD', parentRoleId: seededRole('SUPER_ADMIN').id };
const GRANDCHILD: GraphRole = { ...OWN, id: 'grandchild', name: 'GRANDCHILD', parentRoleId: CHILD.id };

async function abilityOf(role: GraphRole, requestTenant = TENANT) {
  const client = roleGraphClient([CLONE, ATTACHED, STUDIO, CHILD, GRANDCHILD], [{ userId: 'u-1', roleId: role.id, tenantId: TENANT }]);
  return new PolicyEngine({ baseClient: client } as never).buildAbility({ userId: 'u-1', tenantId: requestTenant } as never);
}

describe('TASK-1139 measured reach of a tenant role', () => {
  it.each([
    ['clone of SUPER_ADMIN', CLONE],
    ['attached system-full-access', ATTACHED],
    ['parent is SUPER_ADMIN', CHILD],
  ])('%s passes every permission gate in its tenant', async (_name, role) => {
    const ability = await abilityOf(role);
    expect(ability.can('manage', 'all')).toBe(true);
    expect(ability.can('manage', 'PrismaStudio')).toBe(true);
    expect(ability.can('manage', 'Policy')).toBe(true);
    expect(ability.can('manage', 'Tenant')).toBe(true);
  });

  it('but the name-based checks stay false, and the global unique on Role.name stops a role taking the name', () => {
    expect(isSuperAdmin({ roles: [CLONE.name] })).toBe(false);
  });

  it('the grant holds only where the assignment lives: the same user has no rules in another tenant', async () => {
    const ability = await abilityOf(CLONE, OTHER_TENANT);
    expect(ability.can('manage', 'all')).toBe(false);
    expect(ability.can('manage', 'PrismaStudio')).toBe(false);
  });

  it('prisma-studio-manage alone opens the studio without manage:all', async () => {
    const ability = await abilityOf(STUDIO);
    expect(ability.can('manage', 'PrismaStudio')).toBe(true);
    expect(ability.can('manage', 'all')).toBe(false);
  });

  it('the engine inherits one parent level: a grandparent grants nothing today', async () => {
    const ability = await abilityOf(GRANDCHILD);
    expect(ability.can('manage', 'all')).toBe(false);
  });

  it('a seeded tenant admin holds what the three routes need, and not the rest', async () => {
    const ability = await abilityOf(seededRole('TENANT_ADMIN'));
    expect(ability.can('create', 'Role')).toBe(true); // POST :id/clone
    expect(ability.can('manage', 'RolePolicy')).toBe(true); // POST :roleId/policies/:policyId
    expect(ability.can('update', 'Role')).toBe(true); // PUT and PATCH :id with parentRoleId
    expect(ability.can('manage', 'Role')).toBe(false); // POST / is closed to it at the guard
    expect(ability.can('manage', 'Policy')).toBe(false);
    expect(ability.can('manage', 'all')).toBe(false);
    expect(ability.can('manage', 'PrismaStudio')).toBe(false);
  });
});

describe('TASK-1139 platform-only is read from the policy data', () => {
  it('marks exactly the seeded GLOBAL policies that manage something, and any grant on subject all', () => {
    expect(
      DEFAULT_POLICIES.filter(isPlatformOnlyPolicy)
        .map((policy) => policy.name)
        .sort(),
    ).toEqual(['harness-platform-manage', 'prisma-studio-manage', 'rbac-system-manage', 'system-full-access']);
  });

  it('scope alone is not the test: these GLOBAL policies are held by delegable roles', () => {
    const delegable = DEFAULT_POLICIES.filter((policy) => policy.scope === 'GLOBAL' && !isPlatformOnlyPolicy(policy)).map((policy) => policy.name);
    expect(delegable.sort()).toEqual(['api-documentation-read', 'federated-learning-access']);
    expect(seededRole('TENANT_ADMIN').policies).toContain('api-documentation-read');
    expect(seededRole('DOCTOR').policies).toContain('api-documentation-read');
    expect(seededRole('SERVICE_ACCOUNT').policies).toContain('federated-learning-access');
  });

  it.each([
    ['TENANT scope with an unconditional manage:all', { scope: 'TENANT', rules: [{ action: 'manage', subject: 'all' }] }, true],
    ['manage:all behind a condition, which class-level checks do not read', { scope: 'TENANT', rules: [{ action: 'manage', subject: 'all', conditions: { tenantId: 'x' } }] }, true],
    ['read on all', { scope: 'TENANT', rules: [{ action: ['read'], subject: ['all'] }] }, true],
    ['GLOBAL with manage inside an action array', { scope: 'GLOBAL', rules: [{ action: ['read', 'manage'], subject: 'Thing' }] }, true],
    ['the protected marker, whatever the rules', { scope: 'TENANT', isProtected: true, rules: [] }, true],
    ['TENANT scope manage on one subject', { scope: 'TENANT', rules: [{ action: 'manage', subject: 'User' }] }, false],
    ['a cannot rule', { scope: 'GLOBAL', rules: [{ action: 'manage', subject: 'all', inverted: true }] }, false],
    ['rules that are not a list, which the engine ignores', { scope: 'GLOBAL', rules: 'manage' }, false],
  ])('%s', (_name, policy, expected) => {
    expect(isPlatformOnlyPolicy(policy)).toBe(expected);
  });

  it('among the seeded roles, only SUPER_ADMIN reaches one', async () => {
    const reaching = await rolesReachingPlatformOnlyPolicy(
      roleGraphClient(),
      SEEDED_ROLES.map((role) => role.id),
    );
    expect(SEEDED_ROLES.filter((role) => reaching.has(role.id)).map((role) => role.name)).toEqual(['SUPER_ADMIN']);
  });

  it('the walk follows the whole parent chain, past the level the engine inherits', async () => {
    const reaching = await rolesReachingPlatformOnlyPolicy(roleGraphClient([CHILD, GRANDCHILD, STUDIO]), [CHILD.id, GRANDCHILD.id, STUDIO.id]);
    expect([...reaching].sort()).toEqual([CHILD.id, GRANDCHILD.id, STUDIO.id].sort());
  });
});
