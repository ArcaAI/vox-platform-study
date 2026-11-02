/**
 * TASK-1138 — the real guard stack, with a real service-account token.
 *
 * The seeded ArcaAI service account holds `svc:admin:user:write`. A machine
 * principal must not reach the SUPER_ADMIN role through any user-admin route.
 * Every user this spec creates, and any assignment it manages to write, is
 * removed again in `afterAll`.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { generateUniqueSuffix } from '../../../../tests/helpers';
import { ARCAAI_GEN, ROLE_DOCTOR, TEST_PASSWORD, serviceAccountToken, svc } from './helpers/task-1102.helper';

const ROLE_SUPER_ADMIN = '00000000-0000-0000-0000-000000000003';
const ROLE_NURSE = '00000000-0000-0000-0000-000000000011';
const UNIQUE = generateUniqueSuffix('_');

let machine: string;
const createdUserIds: string[] = [];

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

test.beforeAll(async ({ request }) => {
  machine = await serviceAccountToken(request);
});

test.afterAll(async ({ request }) => {
  for (const id of createdUserIds) {
    await request.delete(`/api/v1/admin/users/${id}`, { headers: svc(machine) }).catch(() => undefined);
  }
});

test.describe('TASK-1138 service account and the SUPER_ADMIN role', () => {
  test('AC-1: POST admin/users/:id/roles refuses SUPER_ADMIN', async ({ request }) => {
    const target = await createMember(request, 'ac1');

    const res = await request.post(`/api/v1/admin/users/${target}/roles`, { headers: svc(machine), data: { roleId: ROLE_SUPER_ADMIN } });

    expect(res.status(), await res.text()).toBe(403);
  });

  test('AC-3: POST admin/users refuses a new user with SUPER_ADMIN', async ({ request }) => {
    const res = await request.post('/api/v1/admin/users', {
      headers: svc(machine),
      data: { username: `t1138_ac3_${UNIQUE}`, password: TEST_PASSWORD, isServiceAccount: false, roleId: ROLE_SUPER_ADMIN, departmentId: ARCAAI_GEN },
    });

    if (res.ok()) createdUserIds.push(((await res.json()) as { id: string }).id);
    expect(res.status()).toBe(403);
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
