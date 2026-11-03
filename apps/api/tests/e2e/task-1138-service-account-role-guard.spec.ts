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
import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, generateUniqueSuffix, loginUser } from '../../../../tests/helpers';
import {
  ARCAAI_GEN,
  GLOBAL_OPD,
  ROLE_DOCTOR,
  TEST_PASSWORD,
  TENANT_ARCAAI,
  TENANT_GLOBAL,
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

/** A throwaway user holding SUPER_ADMIN in `tenantId`, granted by the human super admin. */
async function grantSuperAdmin(request: APIRequestContext, userId: string, tenantId: string): Promise<string> {
  const grant = await request.post(`/api/v1/admin/users/${userId}/roles`, {
    headers: bearer(superAdmin),
    data: { roleId: ROLE_SUPER_ADMIN, tenantId },
  });
  expect(grant.status(), `human super admin grants: ${await grant.text()}`).toBe(201);
  const assignmentId = ((await grant.json()) as { id: string }).id;
  createdSuperAdminAssignments.push({ userId, assignmentId });
  return assignmentId;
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

    expect(res.status(), await res.text()).toBe(404);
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
    const assignmentId = await grantSuperAdmin(request, target, TENANT_ARCAAI);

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

test.describe('TASK-1138 D1: credentials and identity of a SUPER_ADMIN holder', () => {
  test('a service account gets 403 on every credential and identity route, and the holder keeps their login', async ({ request }) => {
    const holder = await createMember(request, 'd1m');
    await grantSuperAdmin(request, holder, TENANT_ARCAAI);
    const username = `t1138_d1m_${UNIQUE}`;

    const attempts: Array<[string, Promise<APIResponse>]> = [
      ['temporary password', request.post(`/api/v1/admin/users/${holder}/reset-password`, { headers: svc(machine), data: { mode: 'temporary' } })],
      ['reset link', request.post(`/api/v1/admin/users/${holder}/reset-password`, { headers: svc(machine), data: { mode: 'link' } })],
      ['PATCH password', request.patch(`/api/v1/admin/users/${holder}`, { headers: svc(machine), data: { password: `${TEST_PASSWORD}x` } })],
      ['PATCH externalId', request.patch(`/api/v1/admin/users/${holder}`, { headers: svc(machine), data: { externalId: `t1138-${UNIQUE}` } })],
      [
        'PATCH profile email',
        request.patch(`/api/v1/admin/users/${holder}/profile`, { headers: svc(machine), data: { email: `t1138_${UNIQUE}@example.com` } }),
      ],
      ['disable', request.patch(`/api/v1/admin/users/${holder}/status`, { headers: svc(machine), data: { resourceStatus: 'DISABLED' } })],
      ['delete', request.delete(`/api/v1/admin/users/${holder}`, { headers: svc(machine) })],
    ];
    for (const [name, attempt] of attempts) {
      const res = await attempt;
      expect(res.status(), `${name}: ${await res.text()}`).toBe(403);
    }

    const bulk = await request.post('/api/v1/admin/users/bulk-actions', { headers: svc(machine), data: { action: 'disable', ids: [holder] } });
    expect(await bulk.json()).toMatchObject({ succeeded: 0, failed: 1 });

    expect(await loginUser(request, username, TEST_PASSWORD), 'holder still logs in with the original password').not.toBeNull();
  });

  test('a tenant admin gets 403 resetting a holder in their tenant', async ({ request }) => {
    const holder = await createForeignMember(request, 'd1ta');
    await grantSuperAdmin(request, holder, TENANT_GLOBAL);

    const res = await request.post(`/api/v1/admin/users/${holder}/reset-password`, { headers: bearer(foreignAdmin), data: { mode: 'temporary' } });

    expect(res.status(), await res.text()).toBe(403);
  });

  test('the human super admin can still reset a holder', async ({ request }) => {
    const holder = await createMember(request, 'd1sa');
    await grantSuperAdmin(request, holder, TENANT_ARCAAI);

    const res = await request.post(`/api/v1/admin/users/${holder}/reset-password`, { headers: bearer(superAdmin), data: { mode: 'temporary' } });

    expect(res.status(), await res.text()).toBe(200);
  });

  test('a tenant admin and a service account can still reset a user who does not hold it', async ({ request }) => {
    const foreign = await createForeignMember(request, 'd1ta2');
    const byAdmin = await request.post(`/api/v1/admin/users/${foreign}/reset-password`, {
      headers: bearer(foreignAdmin),
      data: { mode: 'temporary' },
    });
    expect(byAdmin.status(), await byAdmin.text()).toBe(200);

    const member = await createMember(request, 'd1m2');
    const byMachine = await request.post(`/api/v1/admin/users/${member}/reset-password`, { headers: svc(machine), data: { mode: 'temporary' } });
    expect(byMachine.status(), await byMachine.text()).toBe(200);
  });

  test('API keys: a tenant admin gets 403 rotating or widening a holder key; revoke is allowed; the owner and the super admin can still rotate', async ({
    request,
  }) => {
    const holder = await createForeignMember(request, 'd1key');
    await grantSuperAdmin(request, holder, TENANT_GLOBAL);
    const holderToken = await login(request, `t1138_d1key_${UNIQUE}`, TEST_PASSWORD, DEFAULT_TENANT_KEY);
    const createKey = async (name: string): Promise<string> => {
      const res = await request.post('/api/v1/admin/api-keys', {
        headers: bearer(holderToken),
        data: { keyName: `t1138 ${name} ${UNIQUE}`, scopes: ['stt:transcription:read'] },
      });
      expect(res.status(), `create key: ${await res.text()}`).toBe(201);
      return ((await res.json()) as { apiKey: { id: string } }).apiKey.id;
    };

    const keyId = await createKey('a');
    const rotate = await request.post(`/api/v1/admin/api-keys/${keyId}/rotate`, { headers: bearer(foreignAdmin) });
    expect(rotate.status(), await rotate.text()).toBe(403);
    const widen = await request.patch(`/api/v1/admin/api-keys/${keyId}`, { headers: bearer(foreignAdmin), data: { rateLimit: 0 } });
    expect(widen.status(), await widen.text()).toBe(403);

    const byOwner = await request.post(`/api/v1/admin/api-keys/${keyId}/rotate`, { headers: bearer(holderToken) });
    expect(byOwner.status(), await byOwner.text()).toBeLessThan(300);

    const second = await createKey('b');
    const bySuperAdmin = await request.post(`/api/v1/admin/api-keys/${second}/rotate`, { headers: bearer(superAdmin) });
    expect(bySuperAdmin.status(), await bySuperAdmin.text()).toBeLessThan(300);

    const third = await createKey('c');
    const revoke = await request.post(`/api/v1/admin/api-keys/${third}/revoke`, { headers: bearer(foreignAdmin) });
    expect(revoke.status(), await revoke.text()).toBeLessThan(300);
  });
});
