/**
 * TASK-1139 — the real guard stack. A tenant admin, and a service account, must not reach a
 * platform-only policy through clone, attach or parent, whatever the role is called.
 *
 * Runs as the seeded Global tenant admin. Every role and user this spec creates is removed again in
 * `afterAll`, so a missing guard leaves nothing behind.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, generateUniqueSuffix, loginUser } from '../../../../tests/helpers';
import {
  GLOBAL_OPD,
  ROLE_DOCTOR,
  TENANT_GLOBAL,
  TEST_PASSWORD,
  bearer,
  listOf,
  login,
  serviceAccountToken,
  svc,
  type Headers,
} from './helpers/task-1102.helper';

const ROLE_SUPER_ADMIN = '00000000-0000-0000-0000-000000000003';
const ROLE_TENANT_ADMIN = '00000000-0000-0000-0000-000000000002';
const POLICY_SYSTEM_FULL_ACCESS = '00000000-0000-0000-0001-000000000001';
const POLICY_RBAC_SYSTEM_MANAGE = '00000000-0000-0000-0001-000000000010';
const POLICY_PRISMA_STUDIO = '00000000-0000-0000-0001-000000000080';
const UNIQUE = generateUniqueSuffix('_');
const ROLES = '/api/v1/admin/rbac/roles';

let tenantAdmin: string;
let superAdmin: string;
let machine: string;
const createdRoleIds: string[] = [];
const createdUserIds: string[] = [];
const createdAssignments: Array<{ userId: string; assignmentId: string }> = [];

async function rolesNamed(request: APIRequestContext, name: string): Promise<Array<{ id: string }>> {
  const res = await request.get(`${ROLES}?search=${encodeURIComponent(name)}&page=1&pageSize=20`, { headers: bearer(superAdmin) });
  expect(res.status(), await res.text()).toBe(200);
  return listOf<{ id: string }>(await res.json());
}

async function ownRole(request: APIRequestContext, suffix: string, headers: Headers = bearer(tenantAdmin)): Promise<string> {
  const res = await request.post(`${ROLES}/${ROLE_DOCTOR}/clone`, { headers, data: { name: `t1139_${suffix}_${UNIQUE}` } });
  expect(res.status(), `clone DOCTOR: ${await res.text()}`).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  createdRoleIds.push(id);
  return id;
}

async function superAdminRole(request: APIRequestContext, suffix: string, data: Record<string, unknown>): Promise<string> {
  const res = await request.post(ROLES, { headers: bearer(superAdmin), data: { name: `t1139_${suffix}_${UNIQUE}`, ...data } });
  expect(res.status(), `create role: ${await res.text()}`).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  createdRoleIds.push(id);
  return id;
}

async function member(request: APIRequestContext, suffix: string): Promise<string> {
  const res = await request.post('/api/v1/admin/users', {
    headers: bearer(tenantAdmin),
    data: { username: `t1139_${suffix}_${UNIQUE}`, password: TEST_PASSWORD, isServiceAccount: false, roleId: ROLE_DOCTOR, departmentId: GLOBAL_OPD },
  });
  expect(res.status(), `create user: ${await res.text()}`).toBeLessThan(300);
  const id = ((await res.json()) as { id: string }).id;
  createdUserIds.push(id);
  return id;
}

async function assignmentsOf(request: APIRequestContext, userId: string): Promise<Array<{ id: string; roleId: string }>> {
  const res = await request.get(`/api/v1/admin/users/${userId}/roles`, { headers: bearer(superAdmin) });
  expect(res.status(), await res.text()).toBe(200);
  return listOf<{ id: string; roleId: string }>(await res.json());
}

test.beforeAll(async ({ request }) => {
  const session = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
  expect(session, 'super_admin login').not.toBeNull();
  superAdmin = session!.token;
  tenantAdmin = await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
  machine = await serviceAccountToken(request);
});

test.afterAll(async ({ request }) => {
  for (const { userId, assignmentId } of createdAssignments) {
    await request.delete(`/api/v1/admin/users/${userId}/roles/${assignmentId}`, { headers: bearer(superAdmin) }).catch(() => undefined);
  }
  for (const id of createdUserIds) {
    await request.delete(`/api/v1/admin/users/${id}`, { headers: bearer(superAdmin) }).catch(() => undefined);
  }
  for (const id of [...createdRoleIds].reverse()) {
    const confirm = await request.get(`${ROLES}/${id}`, { headers: bearer(superAdmin) });
    const name = confirm.ok() ? ((await confirm.json()) as { name: string }).name : undefined;
    await request
      .delete(`${ROLES}/${id}`, { headers: bearer(superAdmin), data: { password: SEEDED_USERS.superAdmin.password, confirmationName: name } })
      .catch(() => undefined);
  }
});

test.describe('TASK-1139 a tenant admin and platform-only policies', () => {
  test('AC-1: cloning SUPER_ADMIN is refused and no role is written', async ({ request }) => {
    const name = `t1139_ac1_${UNIQUE}`;

    const res = await request.post(`${ROLES}/${ROLE_SUPER_ADMIN}/clone`, { headers: bearer(tenantAdmin), data: { name } });

    if (res.ok()) createdRoleIds.push(((await res.json()) as { id: string }).id);
    expect(res.status()).toBe(403);
    expect(await rolesNamed(request, name)).toEqual([]);
  });

  for (const [label, policyId] of [
    ['system-full-access', POLICY_SYSTEM_FULL_ACCESS],
    ['rbac-system-manage', POLICY_RBAC_SYSTEM_MANAGE],
    ['prisma-studio-manage', POLICY_PRISMA_STUDIO],
  ]) {
    test(`AC-2: attaching ${label} is refused and nothing is written`, async ({ request }) => {
      const roleId = await ownRole(request, `ac2_${label.replace(/-/g, '_')}`);

      const res = await request.post(`${ROLES}/${roleId}/policies/${policyId}`, { headers: bearer(tenantAdmin), data: {} });

      expect(res.status(), await res.text()).toBe(403);
      const read = await request.get(`${ROLES}/${roleId}`, { headers: bearer(superAdmin) });
      expect(JSON.stringify(await read.json())).not.toContain(policyId);
    });
  }

  test('AC-3: a parent reaching a platform-only policy is refused, directly and indirectly', async ({ request }) => {
    const roleId = await ownRole(request, 'ac3');
    // A seed role id is not a UUID the DTO accepts, so the SUPER_ADMIN row itself never reaches the service
    // over HTTP (400). A super admin's clone has a real id and reaches the same policies.
    for (const verb of ['put', 'patch'] as const) {
      const direct = await request[verb](`${ROLES}/${roleId}`, { headers: bearer(tenantAdmin), data: { parentRoleId: ROLE_SUPER_ADMIN } });
      expect([400, 403], await direct.text()).toContain(direct.status());
    }
    const clone = await request.post(`${ROLES}/${ROLE_SUPER_ADMIN}/clone`, {
      headers: bearer(superAdmin),
      data: { name: `t1139_ac3_child_${UNIQUE}` },
    });
    expect(clone.status(), await clone.text()).toBe(201);
    const child = ((await clone.json()) as { id: string }).id;
    createdRoleIds.push(child);

    const put = await request.put(`${ROLES}/${roleId}`, { headers: bearer(tenantAdmin), data: { parentRoleId: child } });
    expect(put.status(), await put.text()).toBe(403);
    const patch = await request.patch(`${ROLES}/${roleId}`, { headers: bearer(tenantAdmin), data: { parentRoleId: child } });
    expect(patch.status(), await patch.text()).toBe(403);

    const read = await request.get(`${ROLES}/${roleId}`, { headers: bearer(superAdmin) });
    expect(((await read.json()) as { parentRoleId?: string | null }).parentRoleId ?? null).toBeNull();
  });

  test('AC-4: a role reaching a platform-only policy is refused under any name, on both assignment routes', async ({ request }) => {
    const renamedRoot = await superAdminRole(request, 'ac4_root', {});
    const attach = await request.post(`${ROLES}/${renamedRoot}/policies/${POLICY_SYSTEM_FULL_ACCESS}`, { headers: bearer(superAdmin), data: {} });
    expect(attach.status(), await attach.text()).toBeLessThan(300);
    const target = await member(request, 'ac4');

    const assign = await request.post(`/api/v1/admin/users/${target}/roles`, { headers: bearer(tenantAdmin), data: { roleId: renamedRoot } });
    expect(assign.status(), await assign.text()).toBe(403);
    expect((await assignmentsOf(request, target)).map((row) => row.roleId)).not.toContain(renamedRoot);

    const create = await request.post('/api/v1/admin/users', {
      headers: bearer(tenantAdmin),
      data: { username: `t1139_ac4new_${UNIQUE}`, password: TEST_PASSWORD, isServiceAccount: false, roleId: renamedRoot, departmentId: GLOBAL_OPD },
    });
    if (create.ok()) createdUserIds.push(((await create.json()) as { id: string }).id);
    expect(create.status()).toBe(403);
  });

  test('AC-5: cloning TENANT_ADMIN and DOCTOR, an allowed policy and an allowed parent all still work', async ({ request }) => {
    const copy = await request.post(`${ROLES}/${ROLE_TENANT_ADMIN}/clone`, {
      headers: bearer(tenantAdmin),
      data: { name: `t1139_ac5_ta_${UNIQUE}` },
    });
    expect(copy.status(), await copy.text()).toBe(201);
    createdRoleIds.push(((await copy.json()) as { id: string }).id);

    const roleId = await ownRole(request, 'ac5');
    const policies = await request.get('/api/v1/admin/rbac/policies?search=user-profile-own&page=1&pageSize=5', { headers: bearer(tenantAdmin) });
    expect(policies.status(), await policies.text()).toBe(200);
    const [policy] = listOf<{ id: string }>(await policies.json());
    const attach = await request.post(`${ROLES}/${roleId}/policies/${policy!.id}`, { headers: bearer(tenantAdmin), data: {} });
    expect(attach.status(), await attach.text()).toBeLessThan(300);

    const allowedParent = await ownRole(request, 'ac5_parent');
    const parent = await request.patch(`${ROLES}/${roleId}`, { headers: bearer(tenantAdmin), data: { parentRoleId: allowedParent } });
    expect(parent.status(), await parent.text()).toBe(200);
  });

  test('AC-6: a human SUPER_ADMIN may still clone SUPER_ADMIN', async ({ request }) => {
    const res = await request.post(`${ROLES}/${ROLE_SUPER_ADMIN}/clone`, { headers: bearer(superAdmin), data: { name: `t1139_ac6_${UNIQUE}` } });
    expect(res.status(), await res.text()).toBe(201);
    createdRoleIds.push(((await res.json()) as { id: string }).id);
  });

  test('AC-7: a service account gets the same refusals', async ({ request }) => {
    const clone = await request.post(`${ROLES}/${ROLE_SUPER_ADMIN}/clone`, { headers: svc(machine), data: { name: `t1139_ac7_${UNIQUE}` } });
    if (clone.ok()) createdRoleIds.push(((await clone.json()) as { id: string }).id);
    expect(clone.status()).toBe(403);
  });

  test('AC-8: removal honours :id and refuses a SUPER_ADMIN row', async ({ request }) => {
    const target = await member(request, 'ac8');
    const other = await member(request, 'ac8other');
    const [ownAssignment] = await assignmentsOf(request, target);

    const mismatched = await request.delete(`/api/v1/admin/users/${other}/roles/${ownAssignment!.id}`, { headers: bearer(tenantAdmin) });
    expect(mismatched.status(), await mismatched.text()).toBe(404);
    expect((await assignmentsOf(request, target)).map((row) => row.id)).toContain(ownAssignment!.id);

    const grant = await request.post(`/api/v1/admin/users/${target}/roles`, {
      headers: bearer(superAdmin),
      data: { roleId: ROLE_SUPER_ADMIN, tenantId: TENANT_GLOBAL },
    });
    expect(grant.status(), await grant.text()).toBeLessThan(300);
    const grantId = ((await grant.json()) as { id: string }).id;
    createdAssignments.push({ userId: target, assignmentId: grantId });

    const refused = await request.delete(`/api/v1/admin/users/${target}/roles/${grantId}`, { headers: bearer(tenantAdmin) });
    expect([403, 404], await refused.text()).toContain(refused.status());
    expect((await assignmentsOf(request, target)).map((row) => row.id)).toContain(grantId);

    const ordinary = await request.delete(`/api/v1/admin/users/${target}/roles/${ownAssignment!.id}`, { headers: bearer(tenantAdmin) });
    expect(ordinary.status(), await ordinary.text()).toBe(204);
  });
});
