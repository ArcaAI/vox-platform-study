/**
 * TASK-1162 platform checkpoint routes over real HTTP: who may reach them, and what they refuse.
 * The wipe-and-recover path itself is proven by `wipe-restore.integration.test.ts` and the live drill
 * recorded in the ticket; this spec must not start a run, because exports race the sibling specs.
 */
import { expect, test } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_API_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const BASE = '/api/v1/admin/tenant-checkpoints';
const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const ROUTES: { name: string; method: 'get' | 'post'; path: string; data?: unknown }[] = [
  { name: 'start a run', method: 'post', path: `${BASE}/runs`, data: { includesMedia: false } },
  { name: 'list runs', method: 'get', path: `${BASE}/runs` },
  { name: 'get a run', method: 'get', path: `${BASE}/runs/01900000-0000-7000-8000-00000000c0de` },
  { name: 'list archives', method: 'get', path: `${BASE}/archives` },
  { name: 'adopt', method: 'post', path: `${BASE}/archives/adopt`, data: { objectKey: 'x' } },
  {
    name: 'recovery upload',
    method: 'post',
    path: `${BASE}/recovery-uploads`,
    data: { tenantId: '01900000-0000-7000-8000-00000000c0de', filename: 'a.hcp', sizeBytes: 1 },
  },
  { name: 'recover a tenant', method: 'post', path: `${BASE}/01900000-0000-7000-8000-00000000c0de/recover-tenant`, data: {} },
];

test.describe('platform checkpoint routes', () => {
  let superAdminToken: string;
  let tenantAdminToken: string;

  test.beforeAll(async ({ request }) => {
    const sa = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    expect(sa).not.toBeNull();
    superAdminToken = sa!.token;
    const ta = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(ta).not.toBeNull();
    tenantAdminToken = ta!.token;
  });

  for (const route of ROUTES) {
    test(`AC-5: ${route.name} refuses no token, an API key and a tenant admin`, async ({ request }) => {
      const call = (headers: Record<string, string>) => request[route.method](route.path, { headers, data: route.data });
      expect((await call({})).status()).toBe(401);
      expect((await call({ 'X-API-Key': SEEDED_API_KEY })).status()).toBe(403);
      expect((await call(auth(tenantAdminToken))).status()).toBe(403);
    });
  }

  test('a platform admin can read runs and archives', async ({ request }) => {
    expect((await request.get(`${BASE}/runs`, { headers: auth(superAdminToken) })).status()).toBe(200);
    expect((await request.get(`${BASE}/archives`, { headers: auth(superAdminToken) })).status()).toBe(200);
  });

  test('an unknown run is 404', async ({ request }) => {
    expect((await request.get(`${BASE}/runs/01900000-0000-7000-8000-00000000c0de`, { headers: auth(superAdminToken) })).status()).toBe(404);
  });

  test('adopt refuses a key outside the archive layout, and the SYSTEM tenant', async ({ request }) => {
    const adopt = (objectKey: string) => request.post(`${BASE}/archives/adopt`, { headers: auth(superAdminToken), data: { objectKey } });
    expect((await adopt('../../etc/passwd')).status()).toBe(400);
    expect((await adopt(`${SYSTEM_TENANT_ID}/01900000-0000-7000-8000-00000000c0de.hcp`)).status()).toBe(400);
  });

  test('recovering from an unknown checkpoint is 404', async ({ request }) => {
    const response = await request.post(`${BASE}/01900000-0000-7000-8000-00000000c0de/recover-tenant`, { headers: auth(superAdminToken), data: {} });
    expect(response.status()).toBe(404);
  });
});
