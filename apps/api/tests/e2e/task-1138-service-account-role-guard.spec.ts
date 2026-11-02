/**
 * TASK-1138 — the real guard stack, with a real service-account token.
 *
 * The seeded ArcaAI service account holds `svc:admin:user:write`. A machine
 * principal must not reach the SUPER_ADMIN role through any user-admin route,
 * must not touch another tenant's users, and must not remove a SUPER_ADMIN
 * assignment. Every user this spec creates, and any assignment it manages to
 * write, is removed again in `afterAll`. AC-2 and AC-7 run against throwaway
 * users only, so a missing guard cannot damage seed data.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, generateUniqueSuffix, loginUser } from '../../../../tests/helpers';
import {
  ARCAAI_GEN,
  GLOBAL_OPD,
  ROLE_DOCTOR,
  TEST_PASSWORD,
  TENANT_ARCAAI,
  bearer,
  listOf,
  login,
  serviceAccountToken,
  svc,
} from './helpers/task-1102.helper';

const ROLE_SUPER_ADMIN = '00000000-0000-0000-0000-000000000003';
const ROLE_NURSE = '00000000-0000-0000-0000-000000000011';
const UNIQUE = generateUniqueSuffix('_');

let machine: string;
let superAdmin: string;
let foreignAdmin: string;
const createdUserIds: string[] = [];
const createdForeignUserIds: string[] = [];
const createdSuperAdminAssignments: Array<{ userId: string; assignmentId: string }> = [];

async function createMember(request: APIRequestContext, suffix: string): Promise<string> {
  const res = await request.post('/api/v1/admin/users', {
    headers: svc(machine),
    data: { username: `t1138_${suffix}_${UNIQUE}`, password: TEST_PASSWORD, isServiceAccount: false, roleId: ROLE_DOCTOR, departmentId: ARCAAI_GEN },
  });
  expect(res.status(), `create user: ${await res.text()}`).toBeLessThan(300);
  const id = ((await res.json()) as { id: string }).id;
  createdUserIds.push(id);
  return id;
}

/** A throwaway user in the Global tenant: foreign to the machine, which is bound to ArcaAI. */
async function createForeignMember(request: APIRequestContext, suffix: string): Promise<string> {
  const res = await request.post('/api/v1/admin/users', {
    headers: bearer(foreignAdmin),
    data: { username: `t1138_${suffix}_${UNIQUE}`, password: TEST_PASSWORD, isServiceAccount: false, roleId: ROLE_DOCTOR, departmentId: GLOBAL_OPD },
  });
  expect(res.status(), `create foreign user: ${await res.text()}`).toBeLessThan(300);
  const id = ((await res.json()) as { id: string }).id;
  createdForeignUserIds.push(id);
  return id;
}

interface AssignmentRow {
  id: string;
  roleId: string;
}

async function assignmentsOf(request: APIRequestContext, userId: string): Promise<AssignmentRow[]> {
  const res = await request.get(`/api/v1/admin/users/${userId}/roles`, { headers: bearer(superAdmin) });
  expect(res.status(), `list assignments: ${await res.text()}`).toBe(200);
  return listOf<AssignmentRow>(await res.json());
}

test.beforeAll(async ({ request }) => {
  machine = await serviceAccountToken(request);
  const session = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
  expect(session, 'super_admin login').not.toBeNull();
  superAdmin = session!.token;
  foreignAdmin = await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
});

test.afterAll(async ({ request }) => {
  for (const { userId, assignmentId } of createdSuperAdminAssignments) {
    await request.delete(`/api/v1/admin/users/${userId}/roles/${assignmentId}`, { headers: bearer(superAdmin) }).catch(() => undefined);
  }
  for (const id of createdUserIds) {
    await request.delete(`/api/v1/admin/users/${id}`, { headers: svc(machine) }).catch(() => undefined);
  }
  for (const id of createdForeignUserIds) {
    await request.delete(`/api/v1/admin/users/${id}`, { headers: bearer(foreignAdmin) }).catch(() => undefined);
  }
});

test.describe('TASK-1138 service account and the SUPER_ADMIN role', () => {
  test('AC-1: POST admin/users/:id/roles refuses SUPER_ADMIN', async ({ request }) => {
    const target = await createMember(request, 'ac1');

    const res = await request.post(`/api/v1/admin/users/${target}/roles`, { headers: svc(machine), data: { roleId: ROLE_SUPER_ADMIN } });

    expect(res.status(), await res.text()).toBe(403);
    expect((await assignmentsOf(request, target)).map((row) => row.roleId)).not.toContain(ROLE_SUPER_ADMIN);
  });

  test('AC-2: POST admin/users/:id/roles refuses a user whose memberships are all in another tenant', async ({ request }) => {
    const foreign = await createForeignMember(request, 'ac2');

    const res = await request.post(`/api/v1/admin/users/${foreign}/roles`, { headers: svc(machine), data: { roleId: ROLE_NURSE } });

    expect(res.status(), await res.text()).toBe(403);
    expect((await assignmentsOf(request, foreign)).map((row) => row.roleId)).toEqual([ROLE_DOCTOR]);
  });

  test('AC-3: POST admin/users refuses a new user with SUPER_ADMIN', async ({ request }) => {
    const res = await request.post('/api/v1/admin/users', {
      headers: svc(machine),
      data: { username: `t1138_ac3_${UNIQUE}`, password: TEST_PASSWORD, isServiceAccount: false, roleId: ROLE_SUPER_ADMIN, departmentId: ARCAAI_GEN },
    });

    if (res.ok()) createdUserIds.push(((await res.json()) as { id: string }).id);
    expect(res.status()).toBe(403);
  });

  test('AC-4: POST admin/users/bulk-actions refuses assign-role', async ({ request }) => {
    const target = await createMember(request, 'ac4');

    const res = await request.post('/api/v1/admin/users/bulk-actions', {
      headers: svc(machine),
      data: { action: 'assign-role', ids: [target], roleId: ROLE_SUPER_ADMIN },
    });

    expect(res.status(), await res.text()).toBe(403);
    expect((await assignmentsOf(request, target)).map((row) => row.roleId)).not.toContain(ROLE_SUPER_ADMIN);
  });

  test('AC-7: DELETE admin/users/:id/roles/:assignmentId answers 403 for a SUPER_ADMIN assignment in its own tenant', async ({ request }) => {
    const target = await createMember(request, 'ac7sa');
    const grant = await request.post(`/api/v1/admin/users/${target}/roles`, {
      headers: bearer(superAdmin),
      data: { roleId: ROLE_SUPER_ADMIN, tenantId: TENANT_ARCAAI },
    });
    expect(grant.status(), `human super admin grants: ${await grant.text()}`).toBe(201);
    const assignmentId = ((await grant.json()) as { id: string }).id;
    createdSuperAdminAssignments.push({ userId: target, assignmentId });

    const res = await request.delete(`/api/v1/admin/users/${target}/roles/${assignmentId}`, { headers: svc(machine) });

    expect(res.status(), await res.text()).toBe(403);
    expect((await assignmentsOf(request, target)).map((row) => row.id)).toContain(assignmentId);
  });

  test('AC-7: DELETE admin/users/:id/roles/:assignmentId answers 404 for an assignment in another tenant', async ({ request }) => {
    const foreign = await createForeignMember(request, 'ac7foreign');
    const [assignment] = await assignmentsOf(request, foreign);

    const res = await request.delete(`/api/v1/admin/users/${foreign}/roles/${assignment.id}`, { headers: svc(machine) });

    expect(res.status(), await res.text()).toBe(404);
    expect((await assignmentsOf(request, foreign)).map((row) => row.id)).toContain(assignment.id);
  });

  test('AC-7: still removes a tenant-scoped assignment in its own tenant', async ({ request }) => {
    const target = await createMember(request, 'ac7own');
    const grant = await request.post(`/api/v1/admin/users/${target}/roles`, { headers: svc(machine), data: { roleId: ROLE_NURSE } });
    expect(grant.status(), await grant.text()).toBeLessThan(300);
    const assignmentId = ((await grant.json()) as { id: string }).id;

    const res = await request.delete(`/api/v1/admin/users/${target}/roles/${assignmentId}`, { headers: svc(machine) });

    expect(res.status(), await res.text()).toBe(204);
  });

  test('AC-5: still assigns a tenant-scoped role in its own tenant', async ({ request }) => {
    const target = await createMember(request, 'ac5');

    const res = await request.post(`/api/v1/admin/users/${target}/roles`, {
      headers: svc(machine),
      data: { roleId: ROLE_NURSE },
    });

    expect(res.status(), await res.text()).toBeLessThan(300);
  });
});
