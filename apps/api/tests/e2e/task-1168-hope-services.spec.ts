/**
 * `GET admin/ai-services/hope-services` (TASK-1168 AC-12..AC-14, TASK-1170 AC-19). Needs a live gateway + seeded DB.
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
    // TASK-1170 AC-19: the real Dramatiq queue name (was the invented `stt-batch`).
    const worker = body.services.find((s) => s.id === 'stt-worker')!;
    expect((worker.queue as { name: string }).name).toBe('stt_batch');
  });

  test('TASK-1170 AC-19: once a readiness sweep has run, the stt_batch depth is measured (the test stack has Redis)', async ({ request }) => {
    test.setTimeout(90_000);
    type Queue = { name: string; depth: number | null; oldestAgeMs: number | null };
    let queue: Queue | null = null;
    // The sweep runs every 30 s; wait for an observation rather than racing a cold gateway.
    await expect
      .poll(
        async () => {
          const body = (await (await request.get(ROUTE, { headers: auth(superAdminToken) })).json()) as {
            services: Array<{ id: string; queue: Queue | null }>;
            checkedAt: string | null;
          };
          queue = body.services.find((s) => s.id === 'stt-worker')!.queue;
          return body.checkedAt !== null && queue?.depth !== null;
        },
        { timeout: 75_000, intervals: [2_000, 5_000] },
      )
      .toBe(true);
    const measured = queue as unknown as Queue;
    expect(measured.name).toBe('stt_batch');
    expect(typeof measured.depth).toBe('number');
    expect(measured.oldestAgeMs === null || typeof measured.oldestAgeMs === 'number').toBe(true);
  });
});
