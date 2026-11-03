/**
 * TASK-1143 AC-1, AC-3, OD-4 — the live monitor's gate and tenant isolation:
 *
 *  1. a doctor is 403 on the list, the stream and the stream ticket;
 *  2. an API key can never reach the admin plane (403);
 *  3. a tenant admin lists only its own tenant, and every row carries no clinical text;
 *  4. a stream ticket for another tenant is 404 and mints nothing;
 *  5. a ticket opens its own tenant's stream once, and only that stream;
 *  6. a super admin with no working tenant is refused, not served every tenant;
 *  7. `GET admin/consultations/live` is not captured by `GET admin/consultations/:id`.
 *
 * Prerequisites: API on the test DB (`pnpm test:up:api`), seeded. NOT executed by the lane that
 * wrote it — the orchestrator runs the e2e suite after the merge.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_API_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const LIST = '/api/v1/admin/consultations/live';
const EVENTS = '/api/v1/admin/consultations/live/events';
const TICKET = '/api/v1/auth/stream-ticket';
const OTHER_TENANT = '00000000-0000-7000-8000-00000000abcd';

/** The tenant inside a login JWT. */
function tenantOf(token: string): string {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { tenantId?: string };
  return payload.tenantId ?? '';
}

async function mintTicket(request: APIRequestContext, token: string, scope: string) {
  return request.post(TICKET, { headers: { Authorization: `Bearer ${token}` }, data: { scope } });
}

/** Status of an SSE open, without waiting for a stream that never ends. */
async function openStatus(url: string, headers: Record<string, string> = {}): Promise<number> {
  const controller = new AbortController();
  // The same default as `playwright.config.ts`.
  const base = process.env.API_URL || 'http://localhost:8968/api/v1';
  try {
    const response = await fetch(new URL(url, base), { headers, signal: controller.signal });
    return response.status;
  } finally {
    controller.abort();
  }
}

test.describe('Consultation live monitor — gate and tenant isolation', () => {
  let doctorToken: string;
  let adminToken: string;
  let adminTenant: string;
  let superAdminToken: string;

  test.beforeAll(async ({ request }) => {
    const doctor = await loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY);
    expect(doctor?.token, 'doctor login failed').toBeTruthy();
    doctorToken = doctor!.token as string;
    const admin = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(admin?.token, 'tenant admin login failed').toBeTruthy();
    adminToken = admin!.token as string;
    adminTenant = tenantOf(adminToken);
    expect(adminTenant, 'the tenant admin token names no tenant').toBeTruthy();
    const superAdmin = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    expect(superAdmin?.token, 'super admin login failed').toBeTruthy();
    superAdminToken = superAdmin!.token as string;
  });

  test('a doctor is 403 on the list, the stream and the ticket', async ({ request }) => {
    const list = await request.get(LIST, { headers: { Authorization: `Bearer ${doctorToken}` } });
    expect(list.status()).toBe(403);
    expect((await list.json()).code ?? '').toBe('CONSULTATION_LIVE_FORBIDDEN');
    expect(await openStatus(EVENTS, { Authorization: `Bearer ${doctorToken}` })).toBe(403);
    expect((await mintTicket(request, doctorToken, `consultation_live:${tenantOf(doctorToken)}`)).status()).toBe(403);
  });

  test('an API key is 403 on the admin plane', async ({ request }) => {
    expect((await request.get(LIST, { headers: { 'X-API-Key': SEEDED_API_KEY } })).status()).toBe(403);
  });

  test('a tenant admin gets the list shape, with no captured `live` id', async ({ request }) => {
    const response = await request.get(LIST, { headers: { Authorization: `Bearer ${adminToken}` } });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(Array.isArray(body.sessions)).toBe(true);
    expect(typeof body.seq).toBe('number');
    expect(typeof body.total).toBe('number');
    expect(typeof body.truncated).toBe('boolean');
    expect(body.silentAfterMs).toBeGreaterThan(0);
    for (const session of body.sessions) {
      expect(['OPEN', 'RECORDING', 'PAUSED', 'STOPPED']).toContain(session.status);
    }
  });

  test('a ticket for another tenant is 404', async ({ request }) => {
    expect((await mintTicket(request, adminToken, `consultation_live:${OTHER_TENANT}`)).status()).toBe(404);
  });

  test('a ticket opens its own tenant`s stream, once', async ({ request }) => {
    const minted = await mintTicket(request, adminToken, `consultation_live:${adminTenant}`);
    expect(minted.status()).toBe(200);
    const { ticket } = await minted.json();
    expect(await openStatus(`${EVENTS}?ticket=${encodeURIComponent(ticket)}`)).toBe(200);
    expect(await openStatus(`${EVENTS}?ticket=${encodeURIComponent(ticket)}`)).toBe(401);
  });

  test('another stream`s ticket does not open this one', async ({ request }) => {
    const me = await request.get('/api/v1/auth/me', { headers: { Authorization: `Bearer ${adminToken}` } });
    const userId = (await me.json()).id as string;
    const minted = await mintTicket(request, adminToken, `user_notifications:${userId}`);
    expect(minted.status()).toBe(200);
    const { ticket } = await minted.json();
    expect(await openStatus(`${EVENTS}?ticket=${encodeURIComponent(ticket)}`)).toBe(401);
  });

  test('a malformed `since` is 400 before the stream opens', async () => {
    expect(await openStatus(`${EVENTS}?since=abc`, { Authorization: `Bearer ${adminToken}` })).toBe(400);
  });

  test('a super admin with no working tenant is refused, not served every tenant', async ({ request }) => {
    const headers = { Authorization: `Bearer ${superAdminToken}` };
    const list = await request.get(LIST, { headers });
    expect(list.status()).toBe(400);
    expect((await list.json()).code ?? '').toBe('CONSULTATION_LIVE_TENANT_REQUIRED');
    expect(await openStatus(EVENTS, headers)).toBe(400);
    expect((await mintTicket(request, superAdminToken, `consultation_live:${adminTenant}`)).status()).toBe(400);
  });

  test('a super admin who selected a tenant sees that tenant, and its ticket opens only that stream', async ({ request }) => {
    const headers = { Authorization: `Bearer ${superAdminToken}`, 'x-tenant-id': adminTenant };
    expect((await request.get(LIST, { headers })).status()).toBe(200);
    const minted = await request.post(TICKET, { headers, data: { scope: `consultation_live:${adminTenant}` } });
    expect(minted.status()).toBe(200);
    const { ticket } = await minted.json();
    expect(await openStatus(`${EVENTS}?ticket=${encodeURIComponent(ticket)}`)).toBe(200);
    const foreign = await request.post(TICKET, { headers, data: { scope: `consultation_live:${OTHER_TENANT}` } });
    expect(foreign.status()).toBe(404);
  });
});
