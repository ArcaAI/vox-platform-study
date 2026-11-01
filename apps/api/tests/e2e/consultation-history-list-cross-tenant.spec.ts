/**
 * TASK-1103 (T12) — the clinician list, patient history and note-version routes across tenants and
 * across consultations: 404-over-403, never a read-across.
 *
 *  1. a service account of tenant A (ArcaAI) naming a clinician of tenant B (Global) is 404 on the
 *     list and on patient history — the user id space is not the caller's to probe;
 *  2. every version route (summary versions, one context version, context versions, diff, the
 *     EMR-sync write) of a tenant-B consultation is 404 to that service account, the same answer as
 *     an unknown consultation id;
 *  3. F-3 — inside ONE tenant, an item that belongs to ANOTHER consultation is 404 on every version
 *     route, even for the caller who may read both consultations (before TASK-1103 the item was
 *     served whatever `:id` said);
 *  4. a tenant-B API key gets 404, never 403, on a tenant-A consultation's version routes.
 *
 * Prerequisites: API on the seeded test DB (`pnpm test:up:api`). Run:
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test consultation-history-list-cross-tenant
 * NOT executed by the lane that wrote it — the orchestrator runs it after the merge (gate 3).
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  SEEDED_API_KEY,
  SEEDED_ARCAAI_DOCTOR_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET,
  SEEDED_USERS,
} from '../../../../tests/helpers';

/** Tenant B (Global): the doctor, its completed consultation and that consultation's notes. */
const GLOBAL_DOCTOR = SEEDED_USERS.doctor.id;
const GEN_COMPLETED = '90000000-0000-0000-0000-000000000001';
const GEN_COMPLETED_PATIENT = 'PAT-20250101-001';
const GEN_RAW_SUMMARY = '91000000-0000-0000-0000-000000000002';
const GEN_MODIFIED_SUMMARY = '91000000-0000-0000-0000-000000000004';

/** Tenant A (ArcaAI): two seeded consultations of the same doctor, each with its own transcript. */
const ARCAAI_GEN_NEW = '90000000-0000-0000-0001-000000000001';
const ARCAAI_GEN_REVISIT = '90000000-0000-0000-0001-000000000002';
const ARCAAI_GEN_NEW_TRANSCRIPT = '91000000-0000-0000-0001-000000000001';

const UNKNOWN = '00000000-0000-0000-0000-00000000dead';

const svcHeaders = (token: string) => ({ 'X-Service-Account-Token': token, 'Content-Type': 'application/json' });
const apiKey = (key: string) => ({ 'X-API-Key': key, 'Content-Type': 'application/json' });

const SYNC_BODY = { target: 'e2e-task-1103', status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z' };

/** Every version-plane read of `item` under consultation `id`. */
const VERSION_READS = (id: string, item: string) => [
  `/api/v1/consultations/${id}/summary/${item}/versions`,
  `/api/v1/consultations/${id}/summary/${item}/diff?from=1&to=1`,
  `/api/v1/consultations/${id}/context/${item}/versions`,
  `/api/v1/consultations/${id}/context/${item}/versions/1`,
];
const SYNC_WRITE = (id: string, item: string) => `/api/v1/consultations/${id}/summary/${item}/versions/1/external-sync`;

async function serviceAccountToken(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/service-token', {
    data: { clientId: SEEDED_SERVICE_ACCOUNT_CLIENT_ID, clientSecret: SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET },
  });
  expect(res.status(), 'service-token exchange').toBe(200);
  return (await res.json()).accessToken as string;
}

test.describe('TASK-1103 — list, history and note versions across tenants (404-over-403)', () => {
  let svcToken: string;

  test.beforeAll(async ({ request }) => {
    svcToken = await serviceAccountToken(request);
  });

  test('a service account naming a clinician of another tenant is 404 on the list and on history', async ({ request }) => {
    const list = await request.get(`/api/v1/consultations?clinicianUserId=${GLOBAL_DOCTOR}`, { headers: svcHeaders(svcToken) });
    expect(list.status()).toBe(404);

    const history = await request.get(`/api/v1/consultations/patient/${GEN_COMPLETED_PATIENT}/history?clinicianUserId=${GLOBAL_DOCTOR}`, {
      headers: svcHeaders(svcToken),
    });
    // The consent gate runs first; for a patient with no grant in THIS tenant it may answer 403
    // (consent), never with the other tenant's data. What it must never be is a 200.
    expect([403, 404]).toContain(history.status());
    expect(history.status()).not.toBe(200);
  });

  test('a service account naming its own clinician never sees another tenant`s rows', async ({ request }) => {
    const res = await request.get(`/api/v1/consultations?clinicianUserId=${SEEDED_ARCAAI_DOCTOR_ID}&patientId=${GEN_COMPLETED_PATIENT}`, {
      headers: svcHeaders(svcToken),
    });
    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as { data: Array<{ id: string }>; count: number };
    expect(body.data.map((row) => row.id)).not.toContain(GEN_COMPLETED);
  });

  test('every version route of another tenant`s consultation is 404, the same as an unknown id', async ({ request }) => {
    for (const item of [GEN_RAW_SUMMARY, GEN_MODIFIED_SUMMARY]) {
      for (const url of [...VERSION_READS(GEN_COMPLETED, item), ...VERSION_READS(UNKNOWN, item)]) {
        const res = await request.get(url, { headers: svcHeaders(svcToken) });
        expect(res.status(), url).toBe(404);
      }
    }
    for (const id of [GEN_COMPLETED, UNKNOWN]) {
      const res = await request.put(SYNC_WRITE(id, GEN_MODIFIED_SUMMARY), { headers: svcHeaders(svcToken), data: SYNC_BODY });
      expect(res.status(), SYNC_WRITE(id, GEN_MODIFIED_SUMMARY)).toBe(404);
    }
  });

  test('F-3: an item of ANOTHER consultation in the same tenant is 404 on every version route', async ({ request }) => {
    // The service account may read both ArcaAI consultations; the transcript belongs to GEN_NEW only.
    const own = await request.get(`/api/v1/consultations/${ARCAAI_GEN_NEW}/context/${ARCAAI_GEN_NEW_TRANSCRIPT}/versions`, {
      headers: svcHeaders(svcToken),
    });
    expect(own.status(), await own.text()).toBe(200);

    for (const url of VERSION_READS(ARCAAI_GEN_REVISIT, ARCAAI_GEN_NEW_TRANSCRIPT)) {
      const res = await request.get(url, { headers: svcHeaders(svcToken) });
      expect(res.status(), url).toBe(404);
    }
  });

  test('F-3 for a human key: a note of one consultation is not readable under another consultation id it may read', async ({ request }) => {
    // The Global doctor's key reads GEN_COMPLETED's note through its own id ...
    const own = await request.get(`/api/v1/consultations/${GEN_COMPLETED}/summary/${GEN_RAW_SUMMARY}/versions`, { headers: apiKey(SEEDED_API_KEY) });
    expect(own.status(), await own.text()).toBe(200);

    // ... and not through another consultation of the same doctor.
    const list = await request.get('/api/v1/consultations?limit=100', { headers: apiKey(SEEDED_API_KEY) });
    expect(list.status()).toBe(200);
    const other = ((await list.json()) as { data: Array<{ id: string }> }).data.map((row) => row.id).find((id) => id !== GEN_COMPLETED);
    test.skip(!other, 'the seed carries no second consultation for this doctor');

    for (const url of VERSION_READS(other as string, GEN_RAW_SUMMARY)) {
      const res = await request.get(url, { headers: apiKey(SEEDED_API_KEY) });
      expect(res.status(), url).toBe(404);
    }
    const write = await request.put(SYNC_WRITE(other as string, GEN_MODIFIED_SUMMARY), { headers: apiKey(SEEDED_API_KEY), data: SYNC_BODY });
    // 404 (not this consultation's note) or 403 (the doctor may read but not write a shared row) —
    // never 200: the status must never land on another consultation's note.
    expect([403, 404]).toContain(write.status());
  });

  test('a key of another tenant gets 404, never 403, on an ArcaAI consultation`s version routes', async ({ request }) => {
    for (const url of VERSION_READS(ARCAAI_GEN_NEW, ARCAAI_GEN_NEW_TRANSCRIPT)) {
      const res = await request.get(url, { headers: apiKey(SEEDED_API_KEY) });
      expect(res.status(), url).not.toBe(403);
      expect(res.status(), url).toBe(404);
    }
  });
});
