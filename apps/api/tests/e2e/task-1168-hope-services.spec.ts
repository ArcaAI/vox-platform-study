/**
 * `GET admin/ai-services/hope-services` (TASK-1168 AC-12..AC-14). Needs a live gateway + seeded DB.
 * Same guard as `readiness`: platform admin only; a tenant admin gets whatever `readiness` gives them.
 */
import { test, expect } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_API_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const ROUTE = '/api/v1/admin/ai-services/hope-services';
const READINESS = '/api/v1/admin/ai-services/readiness';
const IDS = ['stt', 'stt-worker', 'nlp', 'guardrail', 'tts'];
const STATUSES = ['HEALTHY', 'DEGRADED', 'UNREACHABLE', 'NOT_CHECKED'];

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
let superAdminToken: string;
let tenantAdminToken: string;

test.beforeAll(async ({ request }) => {
  const sa = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
  expect(sa, 'super admin login failed').toBeTruthy();
  superAdminToken = sa!.token;
  const ta = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
  expect(ta, 'tenant admin login failed').toBeTruthy();
  tenantAdminToken = ta!.token;
});

test.describe('authorization', () => {
  test('a tenant admin is refused exactly as on readiness', async ({ request }) => {
    const readiness = await request.get(READINESS, { headers: auth(tenantAdminToken) });
    const hope = await request.get(ROUTE, { headers: auth(tenantAdminToken) });
    expect([403, 404]).toContain(hope.status());
    expect(hope.status()).toBe(readiness.status());
  });

  test('an API key is refused and an anonymous caller is 401', async ({ request }) => {
    expect((await request.get(ROUTE, { headers: { 'X-API-Key': SEEDED_API_KEY } })).status()).toBe(403);
    expect((await request.get(ROUTE)).status()).toBe(401);
  });
});

test.describe('the document', () => {
  test('lists the five services in the frozen shape, 200 whatever the platform health', async ({ request }) => {
    const response = await request.get(ROUTE, { headers: auth(superAdminToken) });
    expect(response.status()).toBe(200);
    const body = (await response.json()) as { services: Array<Record<string, unknown>>; checkedAt: string | null };
    expect(body.services.map((s) => s.id)).toEqual(IDS);
    for (const s of body.services) {
      expect(STATUSES).toContain(s.status);
      expect(Array.isArray(s.models)).toBe(true);
    }
    const worker = body.services.find((s) => s.id === 'stt-worker')!;
    expect(worker.queue).toEqual({ name: 'stt-batch', depth: null, oldestAgeMs: null });
  });
});
