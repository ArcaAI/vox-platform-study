/**
 * TASK-1104 L3 — the clinician notification inbox (`/api/v1/notifications*`) as an HTTP contract.
 *
 * Proves what only a live gateway can: that all three credential classes reach the routes through
 * the scope registries, the seeded grants and the boot audits; that the OWNER rules hold (a human
 * and a key see only their own inbox, a service account must name a clinician of ITS tenant, a
 * foreign clinician is a 404 never a 403); and that the SSE routes refuse the credentials they
 * must. Producer-written rows (NOTE_READY etc.) are not created here, so list/read assertions are
 * about shape and status codes, not about specific rows.
 *
 * Credentials come ONLY from `tests/helpers/e2e.helper.ts` (rule 05 §API Test Standard).
 * Prerequisites: a live gateway against the seeded test DB (`pnpm test:up:api`).
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  DEFAULT_TENANT_KEY,
  SEEDED_API_KEY,
  SEEDED_ARCAAI_DOCTOR_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET,
  SEEDED_USERS,
  loginUser,
} from '../../../../tests/helpers';

const BASE = '/api/v1/notifications';
const UNKNOWN_ID = '00000000-0000-4000-8000-00000000dead';

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function serviceAccountToken(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/service-token', {
    data: { clientId: SEEDED_SERVICE_ACCOUNT_CLIENT_ID, clientSecret: SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET },
  });
  expect(res.status(), 'service-token exchange').toBe(200);
  return (await res.json()).accessToken as string;
}

/** Open an SSE route and return the status of the response head without holding the stream open. */
async function sseStatus(request: APIRequestContext, url: string, headers: Record<string, string> = {}): Promise<number> {
  const res = await request.get(url, { headers, timeout: 3000, failOnStatusCode: false }).catch(() => null);
  // A 200 stream never completes inside the timeout; a refusal answers immediately.
  return res ? res.status() : 200;
}

test.describe('TASK-1104 — clinician notification inbox', () => {
  let doctorJwt: string;
  let doctorId: string;
  let adminJwt: string;
  let svcToken: string;

  test.beforeAll(async ({ request }) => {
    const [doctor, admin] = await Promise.all([
      loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY),
      loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY),
    ]);
    expect(doctor?.token, 'doctor login failed').toBeTruthy();
    expect(admin?.token, 'tenant-admin login failed').toBeTruthy();
    doctorJwt = doctor!.token as string;
    adminJwt = admin!.token as string;
    doctorId = SEEDED_USERS.doctor.id;
    svcToken = await serviceAccountToken(request);
  });

  // ─── Reach: all three credential classes ────────────────────────────────────────────────────

  test('a clinician JWT lists their OWN inbox — the page envelope', async ({ request }) => {
    const res = await request.get(BASE, { headers: bearer(doctorJwt) });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.data)).toBe(true);
    expect(body).toHaveProperty('hasMore');
    expect(body).toHaveProperty('nextCursor');
  });

  test('an API key reaches the inbox of its bound user', async ({ request }) => {
    const res = await request.get(`${BASE}/unread-count`, { headers: { 'X-API-Key': SEEDED_API_KEY } });
    expect(res.status()).toBe(200);
    expect(typeof (await res.json()).unread).toBe('number');
  });

  test('a service account reads the inbox of a clinician it NAMES', async ({ request }) => {
    const res = await request.get(`${BASE}?clinicianUserId=${SEEDED_ARCAAI_DOCTOR_ID}`, { headers: { 'X-Service-Account-Token': svcToken } });
    expect(res.status()).toBe(200);
  });

  test('unread-count answers {unread} and read-all answers {updated} (static paths are not captured by :id)', async ({ request }) => {
    const count = await request.get(`${BASE}/unread-count`, { headers: bearer(doctorJwt) });
    expect(count.status()).toBe(200);
    expect(typeof (await count.json()).unread).toBe('number');

    const all = await request.post(`${BASE}/read-all`, { headers: bearer(doctorJwt), data: {} });
    expect(all.status()).toBe(201);
    expect(typeof (await all.json()).updated).toBe('number');
  });

  // ─── Owner rules ────────────────────────────────────────────────────────────────────────────

  test('a service account that names nobody is 400 CLINICIAN_REQUIRED', async ({ request }) => {
    const res = await request.get(BASE, { headers: { 'X-Service-Account-Token': svcToken } });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('CLINICIAN_REQUIRED');
  });

  test('a human naming another user is 400 CLINICIAN_NOT_ALLOWED — an admin included', async ({ request }) => {
    for (const token of [doctorJwt, adminJwt]) {
      const res = await request.get(`${BASE}?clinicianUserId=${SEEDED_ARCAAI_DOCTOR_ID}`, { headers: bearer(token) });
      expect(res.status()).toBe(400);
      expect((await res.json()).code).toBe('CLINICIAN_NOT_ALLOWED');
    }
  });

  test('an API key naming someone other than its bound user is 400 CLINICIAN_NOT_ALLOWED', async ({ request }) => {
    const res = await request.get(`${BASE}?clinicianUserId=${SEEDED_ARCAAI_DOCTOR_ID}`, { headers: { 'X-API-Key': SEEDED_API_KEY } });
    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('CLINICIAN_NOT_ALLOWED');
  });

  test('cross-tenant: a service account naming a clinician of ANOTHER tenant is 404, never 403', async ({ request }) => {
    // The seeded service account is bound to the ARCAAI tenant; the default-tenant doctor is foreign.
    const res = await request.get(`${BASE}?clinicianUserId=${doctorId}`, { headers: { 'X-Service-Account-Token': svcToken } });
    expect(res.status()).toBe(404);
  });

  test('an unknown notification id is 404 on PATCH (also what a colleague`s or another tenant`s id answers)', async ({ request }) => {
    const res = await request.patch(`${BASE}/${UNKNOWN_ID}`, { headers: bearer(doctorJwt), data: { read: true } });
    expect(res.status()).toBe(404);
  });

  test('PATCH validates its body (read must be a boolean) and the id shape', async ({ request }) => {
    const badBody = await request.patch(`${BASE}/${UNKNOWN_ID}`, { headers: bearer(doctorJwt), data: { read: 'yes' } });
    expect(badBody.status()).toBe(400);
    const badId = await request.patch(`${BASE}/not-a-uuid`, { headers: bearer(doctorJwt), data: { read: true } });
    expect(badId.status()).toBe(400);
  });

  test('a malformed cursor is 400', async ({ request }) => {
    const res = await request.get(`${BASE}?cursor=%%%not-a-cursor`, { headers: bearer(doctorJwt) });
    expect(res.status()).toBe(400);
  });

  test('every route is 401 without a credential', async ({ request }) => {
    for (const [method, path] of [
      ['get', BASE],
      ['get', `${BASE}/unread-count`],
      ['post', `${BASE}/read-all`],
      ['patch', `${BASE}/${UNKNOWN_ID}`],
      ['get', `${BASE}/stream`],
      ['get', `${BASE}/stream/me`],
    ] as const) {
      const res = await request[method](path, { failOnStatusCode: false, timeout: 3000 });
      expect(res.status(), `${method} ${path}`).toBe(401);
    }
  });

  // ─── Streams ────────────────────────────────────────────────────────────────────────────────

  test('stream/:userId — another user is 404; the caller`s own id and `me` open', async ({ request }) => {
    expect(await sseStatus(request, `${BASE}/stream/${SEEDED_ARCAAI_DOCTOR_ID}`, bearer(doctorJwt))).toBe(404);
    expect(await sseStatus(request, `${BASE}/stream/${doctorId}`, bearer(doctorJwt))).toBe(200);
    expect(await sseStatus(request, `${BASE}/stream/me`, bearer(doctorJwt))).toBe(200);
  });

  test('the tenant-wide stream is service-account-only: 403 for a JWT and for an API key', async ({ request }) => {
    expect(await sseStatus(request, `${BASE}/stream`, bearer(doctorJwt))).toBe(403);
    expect(await sseStatus(request, `${BASE}/stream`, { 'X-API-Key': SEEDED_API_KEY })).toBe(403);
    expect(await sseStatus(request, `${BASE}/stream`, { 'X-Service-Account-Token': svcToken })).toBe(200);
  });

  // ─── Stream tickets (AC-9) ──────────────────────────────────────────────────────────────────

  test('a user_notifications ticket mints for the caller`s own id and opens that stream once', async ({ request }) => {
    const mint = await request.post('/api/v1/auth/stream-ticket', { headers: bearer(doctorJwt), data: { scope: `user_notifications:${doctorId}` } });
    expect(mint.status()).toBe(200);
    const { ticket } = await mint.json();
    expect(await sseStatus(request, `${BASE}/stream/${doctorId}?ticket=${ticket}`)).toBe(200);
    // single-use: the second presentation is refused
    expect(await sseStatus(request, `${BASE}/stream/${doctorId}?ticket=${ticket}`)).toBe(401);
  });

  test('a ticket is never minted for a colleague or for `me` — 404', async ({ request }) => {
    for (const suffix of [SEEDED_ARCAAI_DOCTOR_ID, 'me']) {
      const res = await request.post('/api/v1/auth/stream-ticket', { headers: bearer(doctorJwt), data: { scope: `user_notifications:${suffix}` } });
      expect(res.status(), suffix).toBe(404);
    }
  });
});
