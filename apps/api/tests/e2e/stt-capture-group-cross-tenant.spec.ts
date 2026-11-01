/**
 * TASK-1100 (L8) — capture groups, tenancy and ownership. A capture group or one of its member
 * sessions belonging to another tenant, or to another principal of the same tenant, is a 404 and
 * never an echo of the group. The ONE 403 is a same-tenant peer acting on the owner's CONSULTATION
 * itself: inside a tenant the boundary is privilege, across it existence (task-779-core-business,
 * "a same-tenant peer clinician gets 403, not 404"; 05-nestjs-api.md 404-over-403).
 *
 * AUTHORED, NOT EXECUTED by the lane that wrote it. Run (stack up with `pnpm test:up:api`):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test stt-capture-group-cross-tenant
 *
 * Actors: `doctor` (tenant __GLOBAL__, owns the group), `doctor2` (same tenant, other user),
 * `arcaai_doctor` (a clinician of the foreign tenant ARCAAI, `seed/91-user.ts`) with `arcaai_admin`
 * granting consent for its own patients. The foreign actor is a CLINICIAN, not ARCAAI's super_admin:
 * a super admin cannot open a consultation (404), so the foreign "own consultation" case never ran.
 * Grouped session create needs apps/stt behind
 * the gateway; the live group is created once in beforeAll and the dependent tests skip with an
 * explicit reason on 503.
 *
 * ASSUMPTIONS to verify at run time: foreign / other-principal ids in `start { sessionIds }` are
 * 404 (controller `NotFoundException`); joining another principal's capture group at session create
 * is 400 CAPTURE_GROUP_INVALID or 404 (the spec accepts either, requires the code on 400).
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const SESSION_URL = '/api/v1/audio/transcription-jobs/stream/session';
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const lifecycleV2 = { 'X-Hope-Lifecycle': '2' };
/** ARCAAI-tenant users (`seed/91-user.ts`); SEEDED_USERS surfaces only Global ones. Same seed password. */
const ARCAAI_TENANT_KEY = 'ARCAAI';
const ARCAAI_DOCTOR_USERNAME = 'arcaai_doctor';
const ARCAAI_ADMIN_USERNAME = 'arcaai_admin';
const uniquePatientId = (label: string) => `e2e-1100x-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

async function openConsultation(request: APIRequestContext, token: string, consentAdminToken: string, label: string): Promise<string> {
  const patientId = uniquePatientId(label);
  const res = await request.post('/api/v1/consultations/open', { headers: { ...bearer(token), ...lifecycleV2 }, data: { patientId } });
  expect([200, 201], await res.text()).toContain(res.status());
  const consent = await request.post('/api/v1/admin/consent-grants', {
    headers: bearer(consentAdminToken),
    data: { externalPatientId: patientId, purpose: 'AI_DOCUMENTATION', grantMethod: 'VERBAL_ATTESTED' },
  });
  expect([200, 201]).toContain(consent.status());
  return (await res.json()).id as string;
}

test.describe('TASK-1100 — capture group isolation', () => {
  // SERIAL: every probe below targets the ONE group built in beforeAll, and the last test asserts
  // the owner can still start it afterwards. Under the config's fullyParallel each worker re-ran
  // beforeAll on a fresh group, so "after the probes" ran on a group no probe had touched.
  test.describe.configure({ mode: 'serial' });

  let doctorToken: string;
  let doctor2Token: string;
  let adminToken: string;
  let foreignToken: string;
  let foreignAdminToken: string;

  let consultationId: string;
  const groupId = randomUUID();
  let sessionA: string | undefined;
  let sessionB: string | undefined;
  let setupFailure = '';

  test.beforeAll(async ({ request }) => {
    const doctor = await loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY);
    const doctor2 = await loginUser(request, SEEDED_USERS.doctor2.username, SEEDED_USERS.doctor2.password, DEFAULT_TENANT_KEY);
    const admin = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    const foreign = await loginUser(request, ARCAAI_DOCTOR_USERNAME, SEEDED_USERS.doctor.password, ARCAAI_TENANT_KEY);
    const foreignAdmin = await loginUser(request, ARCAAI_ADMIN_USERNAME, SEEDED_USERS.admin.password, ARCAAI_TENANT_KEY);
    expect(doctor && doctor2 && admin && foreign && foreignAdmin, 'logins').toBeTruthy();
    doctorToken = doctor!.token;
    doctor2Token = doctor2!.token;
    adminToken = admin!.token;
    foreignToken = foreign!.token;
    foreignAdminToken = foreignAdmin!.token;

    consultationId = await openConsultation(request, doctorToken, adminToken, 'owner');
    const make = async (micId: string, speakerRole: string): Promise<string | undefined> => {
      const res = await request.post(SESSION_URL, {
        headers: bearer(doctorToken),
        data: { consultationId, captureGroupId: groupId, micId, speakerRole },
      });
      if (res.status() === 201) return ((await res.json()) as { sessionId: string }).sessionId;
      setupFailure = `POST stream/session -> ${res.status()}: ${(await res.text()).slice(0, 200)}`;
      return undefined;
    };
    sessionA = await make('mic-a', 'CLINICIAN');
    sessionB = sessionA ? await make('mic-b', 'PATIENT') : undefined;
  });

  test.afterAll(async ({ request }) => {
    for (const id of [sessionA, sessionB]) {
      if (id) await request.delete(`${SESSION_URL}/${id}`, { headers: bearer(doctorToken) }).catch(() => undefined);
    }
  });

  const needLive = () => test.skip(!sessionA || !sessionB, `grouped sessions unavailable (is STT running?): ${setupFailure}`);

  test("a foreign tenant's start with the group's session ids on ITS OWN consultation is 404", async ({ request }) => {
    needLive();
    const foreignConsultation = await openConsultation(request, foreignToken, foreignAdminToken, 'foreign-own');
    const res = await request.post(`/api/v1/consultations/${foreignConsultation}/start`, {
      headers: { ...bearer(foreignToken), ...lifecycleV2 },
      data: { sessionIds: [sessionA, sessionB] },
    });
    expect(res.status(), await res.text()).toBe(404);
    expect(await res.text()).not.toContain(groupId);
  });

  test("a foreign tenant's group start on the OWNER's consultation is 404 (the consultation does not exist for it)", async ({ request }) => {
    needLive();
    const res = await request.post(`/api/v1/consultations/${consultationId}/start`, {
      headers: { ...bearer(foreignToken), ...lifecycleV2 },
      data: { sessionIds: [sessionA, sessionB] },
    });
    expect(res.status()).toBe(404);
  });

  test('a colleague (same tenant, other user) cannot start the group, even on their own consultation: 404', async ({ request }) => {
    needLive();
    const colleagueConsultation = await openConsultation(request, doctor2Token, adminToken, 'colleague-own');
    const res = await request.post(`/api/v1/consultations/${colleagueConsultation}/start`, {
      headers: { ...bearer(doctor2Token), ...lifecycleV2 },
      data: { sessionIds: [sessionA, sessionB] },
    });
    expect(res.status(), await res.text()).toBe(404);
  });

  test("a colleague cannot start the owner's consultation with the group (403: same tenant, no privilege)", async ({ request }) => {
    needLive();
    const res = await request.post(`/api/v1/consultations/${consultationId}/start`, {
      headers: { ...bearer(doctor2Token), ...lifecycleV2 },
      data: { sessionIds: [sessionA, sessionB] },
    });
    // The consultation EXISTS for a same-tenant peer, so the house rule is 403, not 404: inside
    // the tenant the boundary is privilege, across it existence (pinned by task-779-core-business
    // "a same-tenant peer clinician gets 403, not 404"). The group is still never echoed.
    expect(res.status(), await res.text()).toBe(403);
    expect(await res.text()).not.toContain(groupId);
  });

  test('a mixed list (one foreign id, one own id) is 404 and starts nothing', async ({ request }) => {
    needLive();
    const own = await openConsultation(request, doctor2Token, adminToken, 'mixed');
    const res = await request.post(`/api/v1/consultations/${own}/start`, {
      headers: { ...bearer(doctor2Token), ...lifecycleV2 },
      data: { sessionIds: [sessionA, randomUUID()] },
    });
    expect([404, 400]).toContain(res.status());
    const read = await request.get(`/api/v1/consultations/${own}`, { headers: { ...bearer(doctor2Token), ...lifecycleV2 } });
    expect((await read.json()).lifecycle?.status).toBe('OPEN');
  });

  test("another principal's session create cannot join the owner's group (400 CAPTURE_GROUP_INVALID or 404)", async ({ request }) => {
    needLive();
    const colleagueConsultation = await openConsultation(request, doctor2Token, adminToken, 'join');
    const res = await request.post(SESSION_URL, {
      headers: bearer(doctor2Token),
      data: { consultationId: colleagueConsultation, captureGroupId: groupId, micId: 'mic-x', speakerRole: 'OTHER' },
    });
    expect([400, 404], await res.text()).toContain(res.status());
    if (res.status() === 400) expect(((await res.json()) as { code?: string }).code).toBe('CAPTURE_GROUP_INVALID');
    // Never a 201: the owner's group must not gain a foreign member.
    expect(res.status()).not.toBe(201);
  });

  test("tenant B cannot read tenant A's group echo: member session endpoints are 404 and carry no group id", async ({ request }) => {
    needLive();
    for (const path of [`${SESSION_URL}/${sessionA}/refresh-ticket`, `${SESSION_URL}/${sessionA}/switch-to-fallback`]) {
      const res = await request.post(path, { headers: bearer(foreignToken) });
      expect(res.status(), path).toBe(404);
      const text = await res.text();
      expect(text).not.toContain(groupId);
      expect(text).not.toContain('mic-a');
    }
    const close = await request.delete(`${SESSION_URL}/${sessionA}`, { headers: bearer(foreignToken) });
    expect(close.status()).toBe(404);

    const mint = await request.post('/api/v1/auth/stream-ticket', { headers: bearer(foreignToken), data: { scope: `stt_session:${sessionA}` } });
    expect(mint.status()).toBe(404);
  });

  test('after the probes the owner still starts the whole group (no collateral damage)', async ({ request }) => {
    needLive();
    const started = await request.post(`/api/v1/consultations/${consultationId}/start`, {
      headers: { ...bearer(doctorToken), ...lifecycleV2 },
      data: { sessionIds: [sessionA, sessionB] },
    });
    expect(started.status(), await started.text()).toBe(200);
    expect(await started.json()).toMatchObject({ captureGroupId: groupId, recording: true });
    // Cleanup stop with waitForFinal:false. These members never streamed audio, so no session
    // final ever arrives and the default stop holds the request for the full
    // consultation.stop.finalTranscriptTimeoutSeconds (30 s) before answering `pending` — longer
    // than this test's 30 s budget. That wait is the documented stop contract, not probe damage.
    const stopped = await request.post(`/api/v1/consultations/${consultationId}/stop`, {
      headers: { ...bearer(doctorToken), ...lifecycleV2 },
      data: { waitForFinal: false },
    });
    expect(stopped.status(), await stopped.text()).toBe(200);
  });
});
