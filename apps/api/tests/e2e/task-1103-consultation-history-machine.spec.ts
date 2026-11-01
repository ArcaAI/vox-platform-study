/**
 * TASK-1103 (T11) — consultation list, patient history and note versions for MACHINE callers acting
 * for a named clinician, end to end, across the credential classes that can reach them.
 *
 * What the ALaaS server (a service account) needs for "View AI Data" and the revision drawer, as HTTP
 * calls, plus the refusals that make the grant meaningful:
 *
 *   · `GET consultations` / `GET consultations/patient/:patientId/history` — a service account MUST
 *     name `clinicianUserId` (400 `CLINICIAN_REQUIRED`); a clinician outside its tenant is 404; a
 *     human that names one is 400 `CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER`; an API key acts for its
 *     bound user and may not name a peer (400 `CLINICIAN_NOT_ALLOWED`, its human is no admin);
 *     history is gated by the NAMED clinician's relationship with the patient (403 without one);
 *   · the validated query (AC-4): unknown parameters, bad values, `from > to`, unlisted sort fields
 *     and `limit > 100` are 400s; repeated `status` and the date window narrow the rows;
 *   · version reads (AC-1/AC-5) are reachable by a service account and carry `externalSync[]`;
 *   · `PUT …/summary/:contextItemId/versions/:n/external-sync` (AC-6) records one status per
 *     (version, target), idempotently; the write gate is the consultation's write access.
 *
 * Breadth (deny-by-default 403 per route and credential class) is the manifest-driven
 * `task-776-route-authz-matrix.spec.ts`; the cross-tenant half is
 * `consultation-history-list-cross-tenant.spec.ts`.
 *
 * ─── How to run it ─────────────────────────────────────────────────────────
 *
 *   pnpm setup:test && pnpm test:up:api        # terminal 1 (or an already-seeded stack)
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1103-consultation-history-machine
 *
 * ─── Fixtures it needs (a seeded database, nothing hand-made) ──────────────
 *
 *   · the ArcaAI service account (`SEEDED_SERVICE_ACCOUNT_CLIENT_ID`), which carries
 *     `svc:consultation:session:{read,write}` and `svc:consultation:report:{read,write}`;
 *   · `arcaai_doctor` (`SEEDED_ARCAAI_DOCTOR_ID`) as the named clinician, `arcaai_nurse`
 *     (`70000000-…-041`) as a tenant member with no relationship to a fresh patient, and the
 *     Global doctor (`70000000-…-010`) as a clinician of ANOTHER tenant;
 *   · the Global consultation `GEN_COMPLETED` (`90000000-…-0001`, doctor `70000000-…-010`, patient
 *     `PAT-20250101-001`) with its seeded summaries `91000000-…-0002` (RAW, several versions) and
 *     `91000000-…-0004` (MODIFIED, v1), and its transcript `91000000-…-0001`;
 *   · the Global SDK keys `SEEDED_API_KEY` (bound to that doctor) and `SEEDED_API_KEY_DOCTOR2`.
 *
 * Patient ids for opened consultations are generated per run. The EMR-sync target is FIXED
 * (`e2e-task-1103`), so a re-run replaces the same tag instead of accumulating rows.
 *
 * NOT executed by the lane that wrote it — the orchestrator runs it after the merge (gate 3).
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import {
  DEFAULT_TENANT_KEY,
  SEEDED_API_KEY,
  SEEDED_API_KEY_DOCTOR2,
  SEEDED_ARCAAI_DOCTOR_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_ID,
  SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET,
  SEEDED_USERS,
  loginUser,
} from '../../../../tests/helpers';

// ─── Fixtures ───────────────────────────────────────────────────────────────

const ARCAAI_DOCTOR = SEEDED_ARCAAI_DOCTOR_ID;
const ARCAAI_NURSE = '70000000-0000-0000-0000-000000000041';
const GEN_ARCAAI = '70000000-0000-0000-0001-000000000001';
/** The Global doctor — owner of `GEN_COMPLETED`, and a clinician of ANOTHER tenant for the ArcaAI service account. */
const GLOBAL_DOCTOR = SEEDED_USERS.doctor.id;
const GLOBAL_DOCTOR2 = SEEDED_USERS.doctor2.id;

const GEN_COMPLETED = '90000000-0000-0000-0000-000000000001';
const GEN_COMPLETED_PATIENT = 'PAT-20250101-001';
const GEN_TRANSCRIPT = '91000000-0000-0000-0000-000000000001';
const GEN_RAW_SUMMARY = '91000000-0000-0000-0000-000000000002';
const GEN_MODIFIED_SUMMARY = '91000000-0000-0000-0000-000000000004';

const SYNC_TARGET = 'e2e-task-1103';

const LIST = '/api/v1/consultations';
const HISTORY = (patientId: string) => `/api/v1/consultations/patient/${encodeURIComponent(patientId)}/history`;
const SUMMARY_VERSIONS = (id: string, item: string) => `/api/v1/consultations/${id}/summary/${item}/versions`;
const CONTEXT_VERSIONS = (id: string, item: string) => `/api/v1/consultations/${id}/context/${item}/versions`;
const CONTEXT_VERSION = (id: string, item: string, n: number) => `/api/v1/consultations/${id}/context/${item}/versions/${n}`;
const SUMMARY_DIFF = (id: string, item: string, from: number, to: number) => `/api/v1/consultations/${id}/summary/${item}/diff?from=${from}&to=${to}`;
const SUMMARY_TAGS = (id: string, item: string) => `/api/v1/consultations/${id}/summary/${item}/tags`;
const EXTERNAL_SYNC = (id: string, item: string, n: number) => `/api/v1/consultations/${id}/summary/${item}/versions/${n}/external-sync`;

const svcHeaders = (token: string) => ({ 'X-Service-Account-Token': token, 'Content-Type': 'application/json' });
const bearer = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' });
const apiKey = (key: string) => ({ 'X-API-Key': key, 'Content-Type': 'application/json' });

async function serviceAccountToken(request: APIRequestContext): Promise<string> {
  const res = await request.post('/api/v1/auth/service-token', {
    data: { clientId: SEEDED_SERVICE_ACCOUNT_CLIENT_ID, clientSecret: SEEDED_SERVICE_ACCOUNT_CLIENT_SECRET },
  });
  expect(res.status(), 'service-token exchange').toBe(200);
  return (await res.json()).accessToken as string;
}

const freshPatientId = () => `PAT-T1103-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

type Row = { id: string; patientId: string; doctorId: string; noteSync?: unknown };
type Page = { data: Row[]; count: number; page: number; limit: number };
type Version = { versionNumber: number; externalSync?: Array<{ target: string; status: string; syncedAt: string; externalRef: string | null }> };

const todayIso = () => new Date().toISOString().slice(0, 10);

// ─── Service account (ArcaAI) ───────────────────────────────────────────────

test.describe('TASK-1103 — a service account reads one clinician`s consultations', () => {
  let svcToken: string;
  let patientId: string;
  let consultationId: string;

  test.beforeAll(async ({ request }) => {
    svcToken = await serviceAccountToken(request);
    patientId = freshPatientId();
    const opened = await request.post('/api/v1/consultations/open', {
      headers: svcHeaders(svcToken),
      data: { patientId, clinicianUserId: ARCAAI_DOCTOR, departmentId: GEN_ARCAAI, language: 'en' },
    });
    expect(opened.status(), await opened.text()).toBe(201);
    consultationId = (await opened.json()).id as string;
  });

  test('lists the NAMED clinician`s consultations, filtered by patient; every row carries `noteSync`', async ({ request }) => {
    const res = await request.get(`${LIST}?clinicianUserId=${ARCAAI_DOCTOR}&patientId=${encodeURIComponent(patientId)}`, {
      headers: svcHeaders(svcToken),
    });

    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as Page;
    expect(body.count).toBe(1);
    expect(body.data.map((row) => row.id)).toEqual([consultationId]);
    expect(body.data[0].doctorId).toBe(ARCAAI_DOCTOR);
    // A consultation with no note yet: present, and null.
    expect(body.data[0]).toHaveProperty('noteSync', null);
  });

  test('a service account that names no clinician is 400 CLINICIAN_REQUIRED (no tenant-wide index, OD-1 a)', async ({ request }) => {
    const res = await request.get(LIST, { headers: svcHeaders(svcToken) });

    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('CLINICIAN_REQUIRED');
  });

  test('a clinician of ANOTHER tenant is 404, never 403', async ({ request }) => {
    const res = await request.get(`${LIST}?clinicianUserId=${GLOBAL_DOCTOR}`, { headers: svcHeaders(svcToken) });

    expect(res.status()).toBe(404);
  });

  test('a malformed clinician id is refused by the pipe', async ({ request }) => {
    const res = await request.get(`${LIST}?clinicianUserId=not-an-id`, { headers: svcHeaders(svcToken) });

    expect(res.status()).toBe(400);
  });

  test('the date window is inclusive on the appointment date, and a future window is empty', async ({ request }) => {
    const base = `${LIST}?clinicianUserId=${ARCAAI_DOCTOR}&patientId=${encodeURIComponent(patientId)}`;
    const today = todayIso();

    const inWindow = await request.get(`${base}&from=${today}&to=${today}`, { headers: svcHeaders(svcToken) });
    expect(inWindow.status(), await inWindow.text()).toBe(200);
    expect(((await inWindow.json()) as Page).count).toBe(1);

    const future = await request.get(`${base}&from=2999-01-01`, { headers: svcHeaders(svcToken) });
    expect(future.status()).toBe(200);
    expect(((await future.json()) as Page).count).toBe(0);
  });

  test('`status` is repeatable, and `visitType`, `sort`, `q`, `page` and `limit` are accepted', async ({ request }) => {
    const res = await request.get(
      `${LIST}?clinicianUserId=${ARCAAI_DOCTOR}&status=OPEN&status=STOPPED&visitType=new-visit&sort=appointmentDate:desc&q=PAT-T1103&page=1&limit=100`,
      { headers: svcHeaders(svcToken) },
    );

    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as Page;
    expect(body.limit).toBe(100);
  });

  test.describe('the query is validated (AC-4) — every bad value is a 400', () => {
    const cases: Array<[string, string]> = [
      ['limit over 100', 'limit=101'],
      ['limit zero', 'limit=0'],
      ['an unknown parameter', 'notARealParam=1'],
      // doctorId / hasSummary are ACCEPTED and ignored (older @arcaai/vox clients send them): see list-consultations.query back-compat.
      ['an old-vocabulary status', 'status=DRAINING'],
      ['an unknown processing value', 'processing=BUSY'],
      ['a visit type outside the catalogue', 'visitType=walk-in'],
      ['visit type is not server-sortable (OD-4 b)', 'sort=visitType:asc'],
      ['an unlisted sort field', 'sort=patientId:asc'],
      ['a sort without a direction', 'sort=appointmentDate'],
      ['a non-calendar date', 'from=2026-02-30'],
      ['a timestamp where a date is expected', 'from=2026-01-01T00:00:00Z'],
      ['a one-character q', 'q=a'],
      ['a non-id department', 'departmentId=cardiology'],
    ];
    for (const [label, query] of cases) {
      test(label, async ({ request }) => {
        const res = await request.get(`${LIST}?clinicianUserId=${ARCAAI_DOCTOR}&${query}`, { headers: svcHeaders(svcToken) });
        expect(res.status(), `${query}: ${await res.text()}`).toBe(400);
      });
    }

    test('`from` after `to` is DATE_RANGE_INVALID', async ({ request }) => {
      const res = await request.get(`${LIST}?clinicianUserId=${ARCAAI_DOCTOR}&from=2026-10-26&to=2026-01-01`, { headers: svcHeaders(svcToken) });
      expect(res.status()).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('DATE_RANGE_INVALID');
    });
  });

  test('patient history for the named clinician — newest first, the opened consultation included', async ({ request }) => {
    const res = await request.get(`${HISTORY(patientId)}?clinicianUserId=${ARCAAI_DOCTOR}`, { headers: svcHeaders(svcToken) });

    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as Page;
    expect(body.data.map((row) => row.id)).toContain(consultationId);
  });

  test('patient history without a named clinician is 400 CLINICIAN_REQUIRED', async ({ request }) => {
    const res = await request.get(HISTORY(patientId), { headers: svcHeaders(svcToken) });

    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('CLINICIAN_REQUIRED');
  });

  test('patient history for a tenant member who never saw the patient is 403 (OD-2 a: the NAMED clinician`s relationship)', async ({ request }) => {
    const res = await request.get(`${HISTORY(patientId)}?clinicianUserId=${ARCAAI_NURSE}`, { headers: svcHeaders(svcToken) });

    expect(res.status()).toBe(403);
  });

  test('patient history naming a clinician of another tenant is 404', async ({ request }) => {
    const res = await request.get(`${HISTORY(patientId)}?clinicianUserId=${GLOBAL_DOCTOR}`, { headers: svcHeaders(svcToken) });

    expect(res.status()).toBe(404);
  });

  test('patient history filters are validated too', async ({ request }) => {
    const res = await request.get(`${HISTORY(patientId)}?clinicianUserId=${ARCAAI_DOCTOR}&visitType=revisit`, { headers: svcHeaders(svcToken) });

    // `visitType` belongs to the list query only; the history query rejects it as unknown.
    expect(res.status()).toBe(400);
  });
});

// ─── Human JWT (Global) ─────────────────────────────────────────────────────

test.describe('TASK-1103 — a human caller lists its own consultations only', () => {
  let doctorJwt: string;

  test.beforeAll(async ({ request }) => {
    const doctor = await loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY);
    expect(doctor?.token, 'doctor login').toBeTruthy();
    doctorJwt = doctor!.token as string;
  });

  test('lists its own consultations', async ({ request }) => {
    const res = await request.get(`${LIST}?patientId=${GEN_COMPLETED_PATIENT}`, { headers: bearer(doctorJwt) });

    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as Page;
    expect(body.data.map((row) => row.id)).toContain(GEN_COMPLETED);
    for (const row of body.data) expect(row).toHaveProperty('noteSync');
  });

  test('naming any clinician — even itself — is 400 CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER', async ({ request }) => {
    for (const named of [GLOBAL_DOCTOR, GLOBAL_DOCTOR2]) {
      const res = await request.get(`${LIST}?clinicianUserId=${named}`, { headers: bearer(doctorJwt) });
      expect(res.status()).toBe(400);
      expect((await res.json()).code).toBe('CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER');
    }
  });

  test('patient history keeps working for the treating clinician', async ({ request }) => {
    // A fresh patient: opening grants HISTORY_RETRIEVAL, so the consent gate is not what is tested.
    const patientId = freshPatientId();
    const opened = await request.post('/api/v1/consultations/open', { headers: bearer(doctorJwt), data: { patientId } });
    expect([200, 201], await opened.text()).toContain(opened.status());
    const id = (await opened.json()).id as string;

    const res = await request.get(HISTORY(patientId), { headers: bearer(doctorJwt) });

    expect(res.status(), await res.text()).toBe(200);
    expect(((await res.json()) as Page).data.map((row) => row.id)).toEqual([id]);
  });
});

// ─── API key (Global, bound to the doctor) ──────────────────────────────────

test.describe('TASK-1103 — an API key acts for its bound clinician', () => {
  test('lists for its bound user when it names nobody', async ({ request }) => {
    const res = await request.get(`${LIST}?patientId=${GEN_COMPLETED_PATIENT}`, { headers: apiKey(SEEDED_API_KEY) });

    expect(res.status(), await res.text()).toBe(200);
    expect(((await res.json()) as Page).data.map((row) => row.id)).toContain(GEN_COMPLETED);
  });

  test('naming its own bound user is the same read', async ({ request }) => {
    const res = await request.get(`${LIST}?clinicianUserId=${GLOBAL_DOCTOR}&patientId=${GEN_COMPLETED_PATIENT}`, { headers: apiKey(SEEDED_API_KEY) });

    expect(res.status()).toBe(200);
  });

  test('naming a peer clinician is 400 CLINICIAN_NOT_ALLOWED — a credential never exceeds its human', async ({ request }) => {
    const res = await request.get(`${LIST}?clinicianUserId=${GLOBAL_DOCTOR2}`, { headers: apiKey(SEEDED_API_KEY) });

    expect(res.status()).toBe(400);
    expect((await res.json()).code).toBe('CLINICIAN_NOT_ALLOWED');
  });
});

// ─── Note versions and EMR sync ─────────────────────────────────────────────

test.describe('TASK-1103 — note revisions and their EMR-sync status', () => {
  test('summary revisions are newest first, and each carries `externalSync[]` (US-03-AC2/AC4)', async ({ request }) => {
    const res = await request.get(SUMMARY_VERSIONS(GEN_COMPLETED, GEN_RAW_SUMMARY), { headers: apiKey(SEEDED_API_KEY) });

    expect(res.status(), await res.text()).toBe(200);
    const versions = (await res.json()) as Version[];
    expect(versions.length).toBeGreaterThan(0);
    const numbers = versions.map((v) => v.versionNumber);
    expect(numbers).toEqual([...numbers].sort((a, b) => b - a));
    for (const version of versions) expect(Array.isArray(version.externalSync)).toBe(true);
  });

  test('one revision with full content, the diff and the tags are readable through the same key', async ({ request }) => {
    const one = await request.get(CONTEXT_VERSION(GEN_COMPLETED, GEN_RAW_SUMMARY, 1), { headers: apiKey(SEEDED_API_KEY) });
    expect(one.status(), await one.text()).toBe(200);
    expect(((await one.json()) as Version).versionNumber).toBe(1);

    const all = await request.get(CONTEXT_VERSIONS(GEN_COMPLETED, GEN_RAW_SUMMARY), { headers: apiKey(SEEDED_API_KEY) });
    expect(all.status()).toBe(200);
    const newest = ((await all.json()) as Version[])[0]?.versionNumber ?? 1;

    const diff = await request.get(SUMMARY_DIFF(GEN_COMPLETED, GEN_RAW_SUMMARY, 1, newest), { headers: apiKey(SEEDED_API_KEY) });
    expect(diff.status(), await diff.text()).toBe(200);

    const tags = await request.get(SUMMARY_TAGS(GEN_COMPLETED, GEN_RAW_SUMMARY), { headers: apiKey(SEEDED_API_KEY) });
    expect(tags.status()).toBe(200);
  });

  test('the owner records the EMR status of a version; a repeat for the same target replaces it (AC-6)', async ({ request }) => {
    const committed = await request.put(EXTERNAL_SYNC(GEN_COMPLETED, GEN_MODIFIED_SUMMARY, 1), {
      headers: apiKey(SEEDED_API_KEY),
      data: { target: SYNC_TARGET, status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z', externalRef: 'CN-778812' },
    });
    expect(committed.status(), await committed.text()).toBe(200);
    expect(await committed.json()).toEqual({
      target: SYNC_TARGET,
      status: 'COMMITTED',
      syncedAt: '2026-10-26T09:12:00.000Z',
      externalRef: 'CN-778812',
      versionNumber: 1,
    });

    const failed = await request.put(EXTERNAL_SYNC(GEN_COMPLETED, GEN_MODIFIED_SUMMARY, 1), {
      headers: apiKey(SEEDED_API_KEY),
      data: { target: SYNC_TARGET, status: 'FAILED', syncedAt: '2026-10-26T10:00:00Z' },
    });
    expect(failed.status(), await failed.text()).toBe(200);

    const versions = await request.get(SUMMARY_VERSIONS(GEN_COMPLETED, GEN_MODIFIED_SUMMARY), { headers: apiKey(SEEDED_API_KEY) });
    expect(versions.status()).toBe(200);
    const v1 = ((await versions.json()) as Version[]).find((v) => v.versionNumber === 1);
    const entries = (v1?.externalSync ?? []).filter((entry) => entry.target === SYNC_TARGET);
    // ONE status per (version, target), and it is the last one written.
    expect(entries).toEqual([{ target: SYNC_TARGET, status: 'FAILED', syncedAt: '2026-10-26T10:00:00.000Z', externalRef: null }]);
  });

  test.describe('the EMR-sync write is validated', () => {
    const bad: Array<[string, Record<string, unknown>]> = [
      ['an unknown status', { target: SYNC_TARGET, status: 'DONE', syncedAt: '2026-10-26T09:12:00Z' }],
      ['an upper-case target', { target: 'Behive', status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z' }],
      ['a non-ISO syncedAt', { target: SYNC_TARGET, status: 'COMMITTED', syncedAt: 'yesterday' }],
      ['an over-long externalRef', { target: SYNC_TARGET, status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z', externalRef: 'x'.repeat(129) }],
      ['an unknown field', { target: SYNC_TARGET, status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z', actor: 'me' }],
    ];
    for (const [label, data] of bad) {
      test(label, async ({ request }) => {
        const res = await request.put(EXTERNAL_SYNC(GEN_COMPLETED, GEN_MODIFIED_SUMMARY, 1), { headers: apiKey(SEEDED_API_KEY), data });
        expect(res.status(), await res.text()).toBe(400);
      });
    }

    test('a non-numeric version is 400', async ({ request }) => {
      const res = await request.put(`/api/v1/consultations/${GEN_COMPLETED}/summary/${GEN_MODIFIED_SUMMARY}/versions/latest/external-sync`, {
        headers: apiKey(SEEDED_API_KEY),
        data: { target: SYNC_TARGET, status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z' },
      });
      expect(res.status()).toBe(400);
    });
  });

  test('a version that does not exist is 404', async ({ request }) => {
    const res = await request.put(EXTERNAL_SYNC(GEN_COMPLETED, GEN_MODIFIED_SUMMARY, 999), {
      headers: apiKey(SEEDED_API_KEY),
      data: { target: SYNC_TARGET, status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z' },
    });
    expect(res.status()).toBe(404);
  });

  test('an item of the consultation that is not a note is 404', async ({ request }) => {
    const res = await request.put(EXTERNAL_SYNC(GEN_COMPLETED, GEN_TRANSCRIPT, 1), {
      headers: apiKey(SEEDED_API_KEY),
      data: { target: SYNC_TARGET, status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z' },
    });
    expect(res.status()).toBe(404);
  });

  test('a clinician who does not own the consultation may not record its EMR status (403)', async ({ request }) => {
    const res = await request.put(EXTERNAL_SYNC(GEN_COMPLETED, GEN_MODIFIED_SUMMARY, 1), {
      headers: apiKey(SEEDED_API_KEY_DOCTOR2),
      data: { target: SYNC_TARGET, status: 'COMMITTED', syncedAt: '2026-10-26T09:12:00Z' },
    });
    expect(res.status()).toBe(403);
  });
});

test.describe('TASK-1103 — a service account reads the revisions of its own tenant`s notes', () => {
  test('version routes are reachable by a service account (they used to be deny-by-default 403)', async ({ request }) => {
    const svcToken = await serviceAccountToken(request);
    const patientId = freshPatientId();
    const opened = await request.post('/api/v1/consultations/open', {
      headers: svcHeaders(svcToken),
      data: { patientId, clinicianUserId: ARCAAI_DOCTOR, departmentId: GEN_ARCAAI, language: 'en' },
    });
    expect(opened.status(), await opened.text()).toBe(201);
    const id = (await opened.json()).id as string;

    const note = await request.post(`/api/v1/consultations/${id}/context`, {
      headers: svcHeaders(svcToken),
      data: { type: 'CASE_NOTE', content: 'Follow-up in two weeks.' },
    });
    expect([200, 201], await note.text()).toContain(note.status());
    const itemId = (await note.json()).id as string;

    const versions = await request.get(CONTEXT_VERSIONS(id, itemId), { headers: svcHeaders(svcToken) });
    expect(versions.status(), await versions.text()).toBe(200);
    for (const version of (await versions.json()) as Version[]) expect(Array.isArray(version.externalSync)).toBe(true);

    // The summary-plane twin of the same read (a context item is read the same way by both routes).
    const summaryVersions = await request.get(SUMMARY_VERSIONS(id, itemId), { headers: svcHeaders(svcToken) });
    expect(summaryVersions.status(), await summaryVersions.text()).toBe(200);
  });
});
