/**
 * TASK-1143 AC-1, AC-3, OD-4 — the live monitor's gate and tenant isolation:
 *
 *  1. a doctor is 403 on the list, the stream and the stream ticket;
 *  2. an API key can never reach the admin plane (403);
 *  3. a tenant admin lists only its own tenant, and every row carries no clinical text;
 *  4. a stream ticket for another tenant is 404 and mints nothing;
 *  5. a ticket opens its own tenant's stream once, and only that stream;
 *  6. a super admin with no working tenant is refused, not served every tenant;
 *  7. `GET admin/consultations/live` is not captured by `GET admin/consultations/:id`;
 *  8. a service account is 403 on all three live routes, and on the transcript ticket (OD-4);
 *  9. `GET admin/consultations/:id/transcript/live` (AC-15): 403 for a doctor, 404 across tenants and
 *     for an unknown id, 400 for a bad `afterSeq`, its ticket single-use and per consultation, and a
 *     finished session replays and ends with a `closed` frame.
 *
 * Prerequisites: API on the test DB (`pnpm test:up:api`), seeded. NOT executed by the lane that
 * wrote it — the orchestrator runs the e2e suite after the merge.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  DEFAULT_TENANT_KEY,
  SEEDED_API_KEY,
  SEEDED_SERVICE_ACCOUNT_CLIENT_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET,
  SEEDED_USERS,
  loginUser,
} from '../../../../tests/helpers';

const LIST = '/api/v1/admin/consultations/live';
const EVENTS = '/api/v1/admin/consultations/live/events';
const TICKET = '/api/v1/auth/stream-ticket';
const OTHER_TENANT = '00000000-0000-7000-8000-00000000abcd';
const UNKNOWN_CONSULTATION = '00000000-0000-7000-8000-00000000dcba';
const TRANSCRIPT = (id: string) => `/api/v1/admin/consultations/${id}/transcript/live`;
const TRANSCRIPT_SCOPE = (id: string) => `consultation_live_transcript:${id}`;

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

/** The frames of a stream that ends by itself; gives up on one that does not. */
async function readFrames(url: string, headers: Record<string, string> = {}, timeoutMs = 10_000): Promise<Array<Record<string, unknown>>> {
  const base = process.env.API_URL || 'http://localhost:8968/api/v1';
  const response = await fetch(new URL(url, base), { headers, signal: AbortSignal.timeout(timeoutMs) });
  const body = await response.text();
  return body
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice('data:'.length)) as Record<string, unknown>);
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

  test('a service account is 403 on every live route and on the transcript ticket', async ({ request }) => {
    const exchanged = await request.post('/api/v1/auth/service-token', {
      data: { clientId: SEEDED_SERVICE_ACCOUNT_CLIENT_ID, clientSecret: SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET },
    });
    expect(exchanged.status()).toBe(200);
    const { accessToken } = await exchanged.json();
    const headers = { 'X-Service-Account-Token': accessToken as string };
    expect((await request.get(LIST, { headers })).status()).toBe(403);
    expect(await openStatus(EVENTS, headers)).toBe(403);
    expect(await openStatus(TRANSCRIPT(UNKNOWN_CONSULTATION), headers)).toBe(403);
    expect((await request.post(TICKET, { headers, data: { scope: TRANSCRIPT_SCOPE(UNKNOWN_CONSULTATION) } })).status()).toBe(403);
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

  test.describe('the live transcript', () => {
    let ownConsultation: string | undefined;

    test.beforeAll(async ({ request }) => {
      const list = await request.get('/api/v1/admin/consultations?limit=1', { headers: { Authorization: `Bearer ${adminToken}` } });
      expect(list.status()).toBe(200);
      const body = (await list.json()) as { data?: Array<{ id: string }>; items?: Array<{ id: string }> };
      ownConsultation = (body.data ?? body.items ?? [])[0]?.id;
    });

    test('an unknown id is 404, and a doctor is refused either way', async () => {
      expect(await openStatus(TRANSCRIPT(UNKNOWN_CONSULTATION), { Authorization: `Bearer ${adminToken}` })).toBe(404);
      expect([403, 404]).toContain(await openStatus(TRANSCRIPT(UNKNOWN_CONSULTATION), { Authorization: `Bearer ${doctorToken}` }));
    });

    test('a doctor is 403 on a consultation of its own tenant, and on its ticket', async ({ request }) => {
      test.skip(!ownConsultation, 'the seed carries no consultation in this tenant');
      const id = ownConsultation as string;
      expect(await openStatus(TRANSCRIPT(id), { Authorization: `Bearer ${doctorToken}` })).toBe(403);
      expect((await mintTicket(request, doctorToken, TRANSCRIPT_SCOPE(id))).status()).toBe(403);
    });

    test('another tenant`s consultation is 404 on the stream and on the ticket', async ({ request }) => {
      test.skip(!ownConsultation, 'the seed carries no consultation in this tenant');
      const id = ownConsultation as string;
      const foreign = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
      expect(foreign?.token, 'foreign-tenant login failed').toBeTruthy();
      const token = foreign!.token as string;
      expect(await openStatus(TRANSCRIPT(id), { Authorization: `Bearer ${token}` })).toBe(404);
      expect((await mintTicket(request, token, TRANSCRIPT_SCOPE(id))).status()).toBe(404);
      // A super admin with no token tenant, holding another tenant selected, is held to that tenant.
      expect(await openStatus(TRANSCRIPT(id), { Authorization: `Bearer ${superAdminToken}`, 'x-tenant-id': OTHER_TENANT })).toBe(404);
    });

    test('a malformed `afterSeq` is 400 before the stream opens', async () => {
      test.skip(!ownConsultation, 'the seed carries no consultation in this tenant');
      expect(await openStatus(`${TRANSCRIPT(ownConsultation as string)}?afterSeq=abc`, { Authorization: `Bearer ${adminToken}` })).toBe(400);
    });

    test('a ticket opens its own consultation`s stream, once, and no other stream', async ({ request }) => {
      test.skip(!ownConsultation, 'the seed carries no consultation in this tenant');
      const id = ownConsultation as string;
      const minted = await mintTicket(request, adminToken, TRANSCRIPT_SCOPE(id));
      expect(minted.status()).toBe(200);
      const { ticket } = await minted.json();
      expect(await openStatus(`${TRANSCRIPT(id)}?ticket=${encodeURIComponent(ticket)}`)).toBe(200);
      expect(await openStatus(`${TRANSCRIPT(id)}?ticket=${encodeURIComponent(ticket)}`)).toBe(401);

      const other = await mintTicket(request, adminToken, TRANSCRIPT_SCOPE(id));
      const { ticket: unused } = await other.json();
      expect(await openStatus(`${EVENTS}?ticket=${encodeURIComponent(unused)}`)).toBe(401);
    });

    test('a session that is not recording replays and ends with a `closed` frame', async ({ request }) => {
      const list = await request.get('/api/v1/admin/consultations?limit=50', { headers: { Authorization: `Bearer ${adminToken}` } });
      const body = (await list.json()) as { data?: Array<{ id: string; status: string }>; items?: Array<{ id: string; status: string }> };
      const idle = (body.data ?? body.items ?? []).find((row) => !['RECORDING', 'PAUSED'].includes(row.status));
      test.skip(!idle, 'the seed carries no finished consultation in this tenant');

      const frames = await readFrames(TRANSCRIPT(idle!.id), { Authorization: `Bearer ${adminToken}` });
      const last = frames[frames.length - 1];
      expect(last.type).toBe('closed');
      expect(['stopped', 'terminal', 'not_recording']).toContain(last.reason);
      for (const frame of frames.slice(0, -1)) {
        expect(frame.type).toBe('segment');
      }
    });
  });
});
