/**
 * TASK-1139 — an in-memory role graph built from the REAL seed (`DEFAULT_POLICIES`, `DEFAULT_ROLES`;
 * imported, never transcribed), read through the same `baseClient` shape `PolicyEngine` uses.
 */
import { DEFAULT_POLICIES } from '../../../../database/src/prisma/db_main/seed/01-policy';
import { DEFAULT_ROLES } from '../../../../database/src/prisma/db_main/seed/03-role';

export const POLICY_BY_NAME = new Map(DEFAULT_POLICIES.map((policy) => [policy.name, policy]));

export interface GraphRole {
  id: string;
  name: string;
  tenantId: string;
  isSystemRole: boolean;
  parentRoleId: string | null;
  policies: string[];
}

export const SYSTEM_TENANT = '00000000-0000-0000-0000-000000000000';

export const SEEDED_ROLES: GraphRole[] = DEFAULT_ROLES.map((role) => ({
  id: role.id,
  name: role.name,
  tenantId: SYSTEM_TENANT,
  isSystemRole: role.isSystemRole,
  parentRoleId: role.parentRoleId,
  policies: role.policies,
}));

export const seededRole = (name: string): GraphRole => {
  const role = SEEDED_ROLES.find((candidate) => candidate.name === name);
  if (!role) throw new Error(`no seeded role named ${name}`);
  return role;
};

const policyRow = (name: string) => {
  const policy = POLICY_BY_NAME.get(name);
  if (!policy) throw new Error(`no seeded policy named ${name}`);
  return { isProtected: false, resourceStatus: 'ENABLED', ...policy };
};

/** The `baseClient` slice: `role.findMany` by id, carrying the links and the one parent level the engine's include asks for. */
export function roleGraphClient(extraRoles: GraphRole[] = [], assignments: Array<{ userId: string; roleId: string; tenantId: string }> = []) {
  const roles = new Map([...SEEDED_ROLES, ...extraRoles].map((role) => [role.id, role]));
  const links = (role: GraphRole) => role.policies.map((name, priority) => ({ priority, Policy: policyRow(name) }));
  return {
    role: {
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.flatMap((id) => {
          const role = roles.get(id);
          if (!role) return [];
          const parent = role.parentRoleId ? roles.get(role.parentRoleId) : undefined;
          return [
            {
              ...role,
              resourceStatus: 'ENABLED',
              RolePolicies: links(role),
              ParentRole: parent ? { ...parent, RolePolicies: links(parent) } : null,
            },
          ];
        }),
    },
    userRoleAssignment: {
      findMany: async ({ where }: { where: { userId: string; tenantId: { in: string[] } } }) =>
        assignments
          .filter((row) => row.userId === where.userId && where.tenantId.in.includes(row.tenantId))
          .map((row) => ({ ...row, resourceStatus: 'ENABLED', scopeOverrides: null })),
    },
  };
}
