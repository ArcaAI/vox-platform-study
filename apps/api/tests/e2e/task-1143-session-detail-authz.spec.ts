/**
 * TASK-1143 OD-4, S4 — depth for the session-detail reads: what the manifest-driven sweep cannot say.
 *
 * `task-776-route-authz-matrix.spec.ts` walks these six routes like any other: no credential 401, API
 * key 403, and, once the manifest is regenerated with `forbidServiceAccount`, service account 403.
 * Across tenants is `consultation-history-cross-tenant.spec.ts`. This spec adds the roles and the
 * audit, on a real consultation:
 *
 *  1. the manifest declares the gate on exactly these routes, as the guard reads it;
 *  2. a service account is 403 on each, on a real id too, whatever scope it holds;
 *  3. a doctor holds `read:Consultation` and is still 403 `CONSULTATION_HISTORY_FORBIDDEN`;
 *  4. a tenant admin, and a super admin with that working tenant, are let through;
 *  5. each audited read writes a row with ids and counts only: a phrase known to be in the
 *     consultation's clinical text never reaches a row.
 *
 * Prerequisites: API on the test DB (`pnpm test:up:api`), seeded, manifest regenerated. NOT executed by
 * the lane that wrote it: the orchestrator runs the e2e suite after the merge.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  DEFAULT_TENANT_KEY,
  SEEDED_SERVICE_ACCOUNT_CLIENT_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET,
  SEEDED_USERS,
  loginUser,
} from '../../../../tests/helpers';
import { loadRouteManifest } from './helpers/route-manifest.helper';

const UNKNOWN = '00000000-0000-7000-8000-00000000dcba';
const SESSION_DETAIL_PATHS = [
  '/api/v1/admin/consultations/{id}/recording',
  '/api/v1/admin/consultations/{id}/transcript',
  '/api/v1/admin/consultations/{id}/attachments',
  '/api/v1/admin/consultations/{id}/attachments/{attachmentId}',
  '/api/v1/admin/consultations/{id}/encounters/{seq}/recap',
  '/api/v1/admin/consultations/{id}/notes/{noteId}/provenance',
];
/** An older route of the same controller, which keeps its service-account scope. */
const OLDER_PATH = '/api/v1/admin/consultations/{id}/activity';

const urlOf = (path: string, id: string) =>
  path.replace('{id}', id).replace('{seq}', '1').replace('{attachmentId}', UNKNOWN).replace('{noteId}', UNKNOWN);
const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

/** A phrase that must stay out of every audit row. */
const PHI_PHRASE = `task1143-scrub-${Date.now()}-crushing-chest-pain-radiating-to-jaw`;

function tenantOf(token: string): string {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { tenantId?: string };
  return payload.tenantId ?? '';
}

interface AuditRow {
  data: { action?: string; view?: string } | null;
}

/** The audit write is queued, so a first read can legitimately miss a row. */
async function auditRowsUntil(request: APIRequestContext, token: string, id: string, found: (rows: AuditRow[]) => boolean): Promise<AuditRow[]> {
  let rows: AuditRow[] = [];
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await request.get(`/api/v1/admin/audit-logs/resource/Consultation/${id}?limit=100&page=1`, { headers: bearer(token) });
    expect(response.status(), 'GET /admin/audit-logs/resource/Consultation/:id').toBe(200);
    rows = ((await response.json()) as { data?: AuditRow[] }).data ?? [];
    if (found(rows)) return rows;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return rows;
}

// SERIAL: `beforeAll` writes a consultation that every test reads back by id.
test.describe.configure({ mode: 'serial' });

test.describe('Session detail reads: roles and audit', () => {
  let doctorToken: string;
  let adminToken: string;
  let superAdminToken: string;
  let serviceAccountToken: string;
  let consultationId: string;

  test.beforeAll(async ({ request }) => {
    const doctor = await loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY);
    expect(doctor?.token, 'doctor login failed').toBeTruthy();
    doctorToken = doctor!.token as string;
    const admin = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(admin?.token, 'tenant admin login failed').toBeTruthy();
    adminToken = admin!.token as string;
    const superAdmin = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    expect(superAdmin?.token, 'super admin login failed').toBeTruthy();
    superAdminToken = superAdmin!.token as string;

    const exchanged = await request.post('/api/v1/auth/service-token', {
      data: { clientId: SEEDED_SERVICE_ACCOUNT_CLIENT_ID, clientSecret: SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET },
    });
    expect(exchanged.status(), 'POST /auth/service-token').toBe(200);
    serviceAccountToken = ((await exchanged.json()) as { accessToken: string }).accessToken;

    const opened = await request.post('/api/v1/consultations/open', {
      headers: bearer(doctorToken),
      data: { patientId: `task1143-authz-${Date.now()}` },
    });
    expect([200, 201], 'POST /consultations/open').toContain(opened.status());
    consultationId = ((await opened.json()) as { id: string }).id;

    const note = await request.post(`/api/v1/consultations/${consultationId}/context`, {
      headers: bearer(doctorToken),
      data: { type: 'CASE_NOTE', content: PHI_PHRASE },
    });
    expect([200, 201], 'POST :id/context').toContain(note.status());
  });

  test.afterAll(async ({ request }) => {
    await request.delete(`/api/v1/consultations/${consultationId}`, { headers: bearer(doctorToken) }).catch(() => undefined);
  });

  test('the manifest closes these routes to machines, and no older route of the controller', () => {
    const routes = loadRouteManifest().routes;
    for (const path of SESSION_DETAIL_PATHS) {
      const route = routes.find((candidate) => candidate.method === 'GET' && candidate.path === path);
      expect(route, path).toBeTruthy();
      expect(route?.forbidServiceAccount, path).toBe(true);
      expect(route?.apiKeyForbidden, path).toBe(true);
    }
    const older = routes.find((candidate) => candidate.method === 'GET' && candidate.path === OLDER_PATH);
    expect(older?.forbidServiceAccount, OLDER_PATH).toBeFalsy();
  });

  test('a service account is 403 on each, for a real and an unknown id alike', async ({ request }) => {
    for (const path of SESSION_DETAIL_PATHS) {
      for (const id of [consultationId, UNKNOWN]) {
        const response = await request.get(urlOf(path, id), { headers: { 'X-Service-Account-Token': serviceAccountToken } });
        expect(response.status(), `${path} ${id}`).toBe(403);
      }
    }
  });

  test('a doctor who holds read:Consultation is 403 on each, for a real and an unknown id alike', async ({ request }) => {
    for (const path of SESSION_DETAIL_PATHS) {
      for (const id of [consultationId, UNKNOWN]) {
        const response = await request.get(urlOf(path, id), { headers: bearer(doctorToken) });
        expect(response.status(), `${path} ${id}`).toBe(403);
        expect(JSON.stringify(await response.json()), `${path} ${id}`).toContain('CONSULTATION_HISTORY_FORBIDDEN');
      }
    }
  });

  test('a tenant admin is let through: the answer is the data or its own 404, never a refusal', async ({ request }) => {
    for (const path of SESSION_DETAIL_PATHS) {
      const response = await request.get(urlOf(path, consultationId), { headers: bearer(adminToken) });
      expect([200, 404], path).toContain(response.status());
    }
  });

  test('a super admin with that working tenant is let through', async ({ request }) => {
    const headers = { ...bearer(superAdminToken), 'X-Tenant-Id': tenantOf(adminToken) };
    for (const path of SESSION_DETAIL_PATHS) {
      const response = await request.get(urlOf(path, consultationId), { headers });
      expect([200, 404], path).toContain(response.status());
    }
  });

  test('an audited read writes its row with ids and counts only', async ({ request }) => {
    const headers = bearer(adminToken);
    for (const view of ['transcript', 'attachments']) {
      const response = await request.get(`/api/v1/admin/consultations/${consultationId}/${view}`, { headers });
      expect(response.status(), view).toBe(200);
    }

    const rows = await auditRowsUntil(request, adminToken, consultationId, (found) => {
      const views = found.filter((row) => row.data?.action === 'consultation_session_detail_read').map((row) => row.data?.view);
      return views.includes('transcript') && views.includes('attachments');
    });
    const views = rows.filter((row) => row.data?.action === 'consultation_session_detail_read').map((row) => row.data?.view);
    expect(views).toEqual(expect.arrayContaining(['transcript', 'attachments']));
    expect(JSON.stringify(rows), 'the note text leaked into AuditLog').not.toContain(PHI_PHRASE);
  });

  test('so does opening a live transcript stream', async ({ request }) => {
    const headers = bearer(adminToken);
    const base = process.env.API_URL || 'http://localhost:8968/api/v1';
    // Still OPEN, so the stream says `not_recording` and ends.
    const stream = await fetch(new URL(`/api/v1/admin/consultations/${consultationId}/transcript/live`, base), {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    expect(stream.status).toBe(200);
    expect(await stream.text()).toContain('not_recording');

    const rows = await auditRowsUntil(request, adminToken, consultationId, (found) =>
      found.some((row) => row.data?.action === 'consultation_live_transcript_opened'),
    );
    expect(rows.map((row) => row.data?.action)).toContain('consultation_live_transcript_opened');
    expect(JSON.stringify(rows), 'the note text leaked into AuditLog').not.toContain(PHI_PHRASE);
  });
});
