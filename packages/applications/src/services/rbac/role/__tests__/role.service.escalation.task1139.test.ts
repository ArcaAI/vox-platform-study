/**
 * TASK-1139 — a tenant role must not reach a platform-only policy under another name.
 *
 * Runs the real `RbacRoleService` and the real `PolicyEngine` over the real seed. Only the
 * persistence edge is a stub, so a refusal is observed as "nothing was written".
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { RbacRoleService } from '../role.service';
import { PolicyEngine } from '../../../../authorization/policy.engine';
import { POLICY_BY_NAME, roleGraphClient, seededRole, type GraphRole } from '../../../../authorization/__tests__/seed-role-graph.task1139';

const TENANT = 'tenant-1';
const TENANT_ADMIN = { id: 'ta-1', firstName: 'T', lastName: 'A', roles: ['TENANT_ADMIN'] };
const SUPER_ADMIN = { id: 'sa-1', firstName: 'S', lastName: 'A', roles: ['SUPER_ADMIN'] };
const SERVICE_ACCOUNT = { id: 'svc-1', clientId: 'alaas', scopes: ['svc:admin:role:write'], roles: [], workingTenantId: TENANT };
const PLATFORM_SERVICE_ACCOUNT = { ...SERVICE_ACCOUNT, roles: ['SUPER_ADMIN'] };

/** The caller's own custom role: holds nothing platform-only. */
const OWN_ROLE: GraphRole = { id: 'own-role', name: 'CARE_LEAD', tenantId: TENANT, isSystemRole: false, parentRoleId: null, policies: [] };
/** A pre-fix custom role with SUPER_ADMIN as its parent. */
const CHILD_OF_SUPER: GraphRole = { ...OWN_ROLE, id: 'child-of-super', name: 'CHILD', parentRoleId: seededRole('SUPER_ADMIN').id };
/** One step further out: grandparent is SUPER_ADMIN. */
const GRANDCHILD_OF_SUPER: GraphRole = { ...OWN_ROLE, id: 'grandchild-of-super', name: 'GRANDCHILD', parentRoleId: CHILD_OF_SUPER.id };
/** A pre-fix custom role holding the policy directly. */
const HOLDS_FULL_ACCESS: GraphRole = { ...OWN_ROLE, id: 'holds-full', name: 'RENAMED_ROOT', policies: ['system-full-access'] };

const EXTRA_ROLES = [OWN_ROLE, CHILD_OF_SUPER, GRANDCHILD_OF_SUPER, HOLDS_FULL_ACCESS];

function build(context: Record<string, unknown>) {
  const client = roleGraphClient(EXTRA_ROLES);
  const engine = new PolicyEngine({ baseClient: client, client: { userRoleAssignment: { findMany: vi.fn().mockResolvedValue([]) } } } as never);
  const graph = new Map([...EXTRA_ROLES, ...['SUPER_ADMIN', 'TENANT_ADMIN', 'DOCTOR', 'DEPARTMENT_HEAD', 'NURSE'].map(seededRole)].map((role) => [role.id, role]));

  const withPolicies = (id: string) => {
    const role = graph.get(id);
    if (!role) return null;
    return {
      ...role,
      description: null,
      externalName: null,
      externalId: null,
      RolePolicies: role.policies.map((name, priority) => ({ priority, Policy: { id: POLICY_BY_NAME.get(name)!.id, name } })),
    };
  };

  const roleRepo = {
    findByIdWithPolicies: vi.fn(async (id: string) => withPolicies(id)),
    findByIdGuardSelect: vi.fn(async (id: string) => graph.get(id) ?? null),
    findParentRoleById: vi.fn(async (id: string) => {
      const role = graph.get(id);
      return role ? { id: role.id, parentRoleId: role.parentRoleId } : null;
    }),
    findParentRoleIdById: vi.fn(async (id: string) => ({ parentRoleId: graph.get(id)?.parentRoleId ?? null })),
    create: vi.fn(async (data: { name: string }) => ({ id: 'written', ...data, RolePolicies: [] })),
    update: vi.fn(async (id: string, data: object) => ({ id, ...data, RolePolicies: [] })),
  };
  const rolePolicyRepo = {
    findFirstByRoleAndPolicy: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue({ id: 'link' }),
    reEnable: vi.fn().mockResolvedValue({ id: 'link' }),
  };
  const policyRepo = {
    findById: vi.fn(async (id: string) => [...POLICY_BY_NAME.values()].find((policy) => policy.id === id) ?? null),
  };
  const cls = { get: vi.fn((key: string) => context[key] ?? null), set: vi.fn() };
  const service = new RbacRoleService(
    roleRepo as never,
    rolePolicyRepo as never,
    policyRepo as never,
    { findById: vi.fn() } as never,
    { verify: vi.fn() } as never,
    engine,
    { emit: vi.fn() } as never,
    cls as never,
  );
  return { service, roleRepo, rolePolicyRepo, policyRepo };
}

const policyId = (name: string) => POLICY_BY_NAME.get(name)!.id;

const REFUSED_CALLERS: Array<[string, Record<string, unknown>]> = [
  ['a tenant admin', { user: TENANT_ADMIN, tenantId: TENANT }],
  ['a service account (AC-7)', { serviceAccount: SERVICE_ACCOUNT, tenantId: TENANT }],
  ['a platform service account, even with super-admin in its roles (AC-7)', { serviceAccount: PLATFORM_SERVICE_ACCOUNT, user: SUPER_ADMIN, tenantId: TENANT }],
];

describe.each(REFUSED_CALLERS)('TASK-1139 refusals for %s', (_label, context) => {
  let harness: ReturnType<typeof build>;
  beforeEach(() => {
    harness = build(context);
  });

  it('AC-1 refuses to clone SUPER_ADMIN and writes nothing', async () => {
    await expect(harness.service.clone(seededRole('SUPER_ADMIN').id, { name: 'NOT_SUPER' })).rejects.toThrow(ForbiddenException);
    expect(harness.roleRepo.create).not.toHaveBeenCalled();
    expect(harness.rolePolicyRepo.create).not.toHaveBeenCalled();
  });

  it('AC-1 refuses to clone a role that only reaches the grant through its parent', async () => {
    await expect(harness.service.clone(CHILD_OF_SUPER.id, { name: 'NOT_SUPER' })).rejects.toThrow(ForbiddenException);
    expect(harness.roleRepo.create).not.toHaveBeenCalled();
  });

  it.each(['system-full-access', 'rbac-system-manage', 'prisma-studio-manage', 'harness-platform-manage'])(
    'AC-2 refuses to attach %s and writes nothing',
    async (policy) => {
      await expect(harness.service.assignPolicy(OWN_ROLE.id, policyId(policy), {})).rejects.toThrow(ForbiddenException);
      expect(harness.rolePolicyRepo.create).not.toHaveBeenCalled();
      expect(harness.rolePolicyRepo.reEnable).not.toHaveBeenCalled();
    },
  );

  it('AC-2 refuses to re-enable a soft-deleted link to a platform-only policy', async () => {
    harness.rolePolicyRepo.findFirstByRoleAndPolicy.mockResolvedValue({ id: 'old-link', priority: 0 });
    await expect(harness.service.assignPolicy(OWN_ROLE.id, policyId('system-full-access'), {})).rejects.toThrow(ForbiddenException);
    expect(harness.rolePolicyRepo.reEnable).not.toHaveBeenCalled();
  });

  it('AC-2 judges a policy by its rules, not its name', async () => {
    harness.policyRepo.findById.mockResolvedValue({
      id: 'custom',
      name: 'looks-harmless',
      scope: 'TENANT',
      isProtected: false,
      rules: [{ action: 'manage', subject: 'all', conditions: { tenantId: '${context.tenantId}' } }],
    } as never);
    await expect(harness.service.assignPolicy(OWN_ROLE.id, 'custom', {})).rejects.toThrow(ForbiddenException);
    expect(harness.rolePolicyRepo.create).not.toHaveBeenCalled();
  });

  it.each([
    ['SUPER_ADMIN directly', () => seededRole('SUPER_ADMIN').id],
    ['a role whose parent is SUPER_ADMIN', () => CHILD_OF_SUPER.id],
    ['a role two steps from SUPER_ADMIN', () => GRANDCHILD_OF_SUPER.id],
    ['a role holding the policy itself', () => HOLDS_FULL_ACCESS.id],
  ])('AC-3 refuses create, update and patch with a parent reaching it: %s', async (_name, parent) => {
    await expect(harness.service.create({ name: 'NEW', parentRoleId: parent() })).rejects.toThrow(ForbiddenException);
    expect(harness.roleRepo.create).not.toHaveBeenCalled();
    await expect(harness.service.update(OWN_ROLE.id, { parentRoleId: parent() })).rejects.toThrow(ForbiddenException);
    await expect(harness.service.patch(OWN_ROLE.id, { parentRoleId: parent() })).rejects.toThrow(ForbiddenException);
    expect(harness.roleRepo.update).not.toHaveBeenCalled();
  });
});

describe('TASK-1139 AC-5 what a tenant admin may still do', () => {
  let harness: ReturnType<typeof build>;
  beforeEach(() => {
    harness = build({ user: TENANT_ADMIN, tenantId: TENANT });
  });

  it.each(['TENANT_ADMIN', 'DOCTOR', 'DEPARTMENT_HEAD', 'NURSE'])('clones %s, copying its policies', async (name) => {
    const source = seededRole(name);
    const cloned = await harness.service.clone(source.id, { name: `${name}_COPY` });
    expect(cloned.name).toBe(`${name}_COPY`);
    expect(harness.rolePolicyRepo.create).toHaveBeenCalledTimes(source.policies.length);
  });

  it.each(['user-profile-own', 'consultation-own-manage', 'api-documentation-read', 'federated-learning-access'])('attaches %s', async (policy) => {
    await harness.service.assignPolicy(OWN_ROLE.id, policyId(policy), {});
    expect(harness.rolePolicyRepo.create).toHaveBeenCalledTimes(1);
  });

  it('uses DOCTOR and TENANT_ADMIN as parents on create and update', async () => {
    await harness.service.create({ name: 'NEW', parentRoleId: seededRole('DOCTOR').id });
    expect(harness.roleRepo.create).toHaveBeenCalledTimes(1);
    await harness.service.update(OWN_ROLE.id, { parentRoleId: seededRole('TENANT_ADMIN').id });
    expect(harness.roleRepo.update).toHaveBeenCalledTimes(1);
  });

  it('an update that does not touch the parent is left alone, even on a role made before the fix', async () => {
    await harness.service.update(HOLDS_FULL_ACCESS.id, { description: 'audit me' });
    expect(harness.roleRepo.update).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-1139 AC-6 a human super admin and a principal-less path are unchanged', () => {
  it.each<[string, Record<string, unknown>]>([
    ['human super admin in a tenant', { user: SUPER_ADMIN, tenantId: TENANT }],
    ['human super admin with no tenant', { user: SUPER_ADMIN, tenantId: null }],
    ['system path with no principal', { tenantId: TENANT }],
  ])('%s may clone SUPER_ADMIN, attach system-full-access and parent to SUPER_ADMIN', async (_name, context) => {
    const { service, roleRepo, rolePolicyRepo } = build(context);
    await service.clone(seededRole('SUPER_ADMIN').id, { name: 'ROOT_COPY' });
    expect(roleRepo.create).toHaveBeenCalledTimes(1);
    rolePolicyRepo.create.mockClear();
    await service.assignPolicy(OWN_ROLE.id, policyId('system-full-access'), {});
    expect(rolePolicyRepo.create).toHaveBeenCalledTimes(1);
    await service.create({ name: 'CHILD_OF_ROOT', parentRoleId: seededRole('SUPER_ADMIN').id });
    expect(roleRepo.create).toHaveBeenCalledTimes(2);
  });
});
