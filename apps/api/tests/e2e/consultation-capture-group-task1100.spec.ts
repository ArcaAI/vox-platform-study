/**
 * TASK-1100 (L8) — capture groups, HTTP surface: N unmixed per-microphone STT sessions of ONE
 * consultation, declared at session create (`captureGroupId` + `micId` + `speakerRole`) and
 * started together with `POST consultations/:id/start { sessionIds }`.
 *
 * AUTHORED, NOT EXECUTED by the lane that wrote it. Run (stack up with `pnpm test:up:api`):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test consultation-capture-group-task1100
 * (`pnpm test:e2e -- <filter>` does NOT filter; see 01-development-workflow.md.)
 *
 * Needs apps/api + Postgres + Redis. Cases that create real streaming sessions also need apps/stt
 * behind the gateway; they skip with an explicit reason on 503 (a transport fact, not an authz one).
 * The pure request-validation cases (400s) do not need a live session and assert strictly.
 *
 * ASSUMPTIONS the orchestrator should verify at run time (codes read from branch task-1100/*):
 *   - session create with micId XOR captureGroupId, or a group without consultationId, or a group
 *     with workflowSlug: 400 `CAPTURE_GROUP_INVALID` (body `code`).
 *   - a duplicate micId in a live group: 400 `CAPTURE_GROUP_INVALID` at start (docs: "repeat a micId"),
 *     and possibly already at create; the spec accepts either point but requires the code.
 *   - > stt.captureGroup.maxMicrophones (default 3): 400 `CAPTURE_GROUP_TOO_LARGE` at session create
 *     (verified live 2026-11-01: the 4th member's create is refused; it never reaches start).
 *   - start { sessionIds, sessionId }: 400 `START_SESSION_TARGET_CONFLICT`.
 *   - start with a foreign / unknown id: 404 (controller throws NotFoundException).
 *   - stop of a group with no transcript audio completes (`finalTranscript.state` complete|pending);
 *     the "full transcript has both roles in order" journey needs a stubbed STT and is NOT covered.
 */
import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const SESSION_URL = '/api/v1/audio/transcription-jobs/stream/session';
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const lifecycleV2 = { 'X-Hope-Lifecycle': '2' };

const uniquePatientId = (label: string) => `e2e-1100-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
/** A platform-id-shaped group id (8-4-4-4-12 hex); never rely on RFC UUID version bits. */
const newGroupId = () => randomUUID();

async function grantConsent(request: APIRequestContext, adminToken: string, externalPatientId: string): Promise<void> {
  const res = await request.post('/api/v1/admin/consent-grants', {
    headers: bearer(adminToken),
    data: { externalPatientId, purpose: 'AI_DOCUMENTATION', grantMethod: 'VERBAL_ATTESTED' },
  });
  expect([200, 201], 'POST /admin/consent-grants').toContain(res.status());
}

async function openConsultation(request: APIRequestContext, token: string, adminToken: string, label: string): Promise<string> {
  const patientId = uniquePatientId(label);
  const res = await request.post('/api/v1/consultations/open', { headers: { ...bearer(token), ...lifecycleV2 }, data: { patientId } });
  expect([200, 201], await res.text()).toContain(res.status());
  await grantConsent(request, adminToken, patientId);
  return (await res.json()).id as string;
}

const createSession = (request: APIRequestContext, token: string, data: Record<string, unknown>): Promise<APIResponse> =>
  request.post(SESSION_URL, { headers: bearer(token), data });

const codeOf = async (res: APIResponse): Promise<string | undefined> => ((await res.json().catch(() => ({}))) as { code?: string }).code;

test.describe('TASK-1100 — capture groups (session declare + group start)', () => {
  let doctorToken: string;
  let adminToken: string;
  const openSessions: string[] = [];

  test.beforeAll(async ({ request }) => {
    const doctor = await loginUser(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password, DEFAULT_TENANT_KEY);
    const admin = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(doctor && admin, 'logins').toBeTruthy();
    doctorToken = doctor!.token;
    adminToken = admin!.token;
  });

  test.afterAll(async ({ request }) => {
    for (const id of openSessions) {
      await request.delete(`${SESSION_URL}/${id}`, { headers: bearer(doctorToken) }).catch(() => undefined);
    }
  });

  /** Create a grouped session, or skip the test when apps/stt is not behind the gateway. */
  async function groupedSession(
    request: APIRequestContext,
    consultationId: string,
    captureGroupId: string,
    micId: string,
    speakerRole: string,
  ): Promise<{ sessionId: string; body: Record<string, unknown> }> {
    const res = await createSession(request, doctorToken, { consultationId, captureGroupId, micId, speakerRole });
    test.skip(res.status() === 503, 'apps/stt is not running — grouped session create needs it');
    expect(res.status(), await res.text()).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    openSessions.push(body.sessionId as string);
    return { sessionId: body.sessionId as string, body };
  }

  // ── Session create: declare and validate ────────────────────────────────────

  test('session create echoes captureGroupId, micId and speakerRole', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'echo');
    const groupId = newGroupId();
    const { body } = await groupedSession(request, consultationId, groupId, 'clinician-mic', 'CLINICIAN');
    expect(body).toMatchObject({ captureGroupId: groupId, micId: 'clinician-mic', speakerRole: 'CLINICIAN' });
  });

  test('an ungrouped session is unchanged: no group fields on the response', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'plain');
    const res = await createSession(request, doctorToken, { consultationId });
    test.skip(res.status() === 503, 'apps/stt is not running');
    expect(res.status(), await res.text()).toBe(201);
    const body = await res.json();
    openSessions.push(body.sessionId);
    expect(body.captureGroupId).toBeUndefined();
    expect(body.micId).toBeUndefined();
  });

  test('micId without captureGroupId is 400 CAPTURE_GROUP_INVALID', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'mic-only');
    const res = await createSession(request, doctorToken, { consultationId, micId: 'mic-1' });
    expect(res.status()).toBe(400);
    expect(await codeOf(res)).toBe('CAPTURE_GROUP_INVALID');
  });

  test('captureGroupId without micId is 400 CAPTURE_GROUP_INVALID', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'group-only');
    const res = await createSession(request, doctorToken, { consultationId, captureGroupId: newGroupId() });
    expect(res.status()).toBe(400);
    expect(await codeOf(res)).toBe('CAPTURE_GROUP_INVALID');
  });

  test('a capture group without a consultationId is 400 CAPTURE_GROUP_INVALID', async ({ request }) => {
    const res = await createSession(request, doctorToken, { captureGroupId: newGroupId(), micId: 'mic-1' });
    expect(res.status()).toBe(400);
    expect(await codeOf(res)).toBe('CAPTURE_GROUP_INVALID');
  });

  test('a malformed captureGroupId or micId is refused at the edge (400)', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'shape');
    const badGroup = await createSession(request, doctorToken, { consultationId, captureGroupId: 'not-an-id', micId: 'mic-1' });
    expect(badGroup.status()).toBe(400);
    const badMic = await createSession(request, doctorToken, { consultationId, captureGroupId: newGroupId(), micId: 'has spaces!' });
    expect(badMic.status()).toBe(400);
    const badRole = await createSession(request, doctorToken, { consultationId, captureGroupId: newGroupId(), micId: 'm', speakerRole: 'NURSE' });
    expect(badRole.status()).toBe(400);
  });

  test('a duplicate micId in a live group is 400 CAPTURE_GROUP_INVALID (at create or at start)', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'dup');
    const groupId = newGroupId();
    const first = await groupedSession(request, consultationId, groupId, 'mic-a', 'CLINICIAN');
    const second = await createSession(request, doctorToken, { consultationId, captureGroupId: groupId, micId: 'mic-a', speakerRole: 'PATIENT' });
    if (second.status() === 201) {
      const secondId = (await second.json()).sessionId as string;
      openSessions.push(secondId);
      const start = await request.post(`/api/v1/consultations/${consultationId}/start`, {
        headers: { ...bearer(doctorToken), ...lifecycleV2 },
        data: { sessionIds: [first.sessionId, secondId] },
      });
      expect(start.status(), await start.text()).toBe(400);
      expect(await codeOf(start)).toBe('CAPTURE_GROUP_INVALID');
    } else {
      expect(second.status()).toBe(400);
      expect(await codeOf(second)).toBe('CAPTURE_GROUP_INVALID');
    }
  });

  // ── Start: sessionIds ───────────────────────────────────────────────────────

  test('start { sessionIds } binds the group, echoes it, and pause/start/stop fan out', async ({ request }) => {
    test.setTimeout(120_000);
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'group-start');
    const groupId = newGroupId();
    const a = await groupedSession(request, consultationId, groupId, 'mic-a', 'CLINICIAN');
    const b = await groupedSession(request, consultationId, groupId, 'mic-b', 'PATIENT');
    const h = { ...bearer(doctorToken), ...lifecycleV2 };

    const started = await request.post(`/api/v1/consultations/${consultationId}/start`, {
      headers: h,
      data: { sessionIds: [a.sessionId, b.sessionId] },
    });
    expect(started.status(), await started.text()).toBe(200);
    const startBody = await started.json();
    expect(startBody).toMatchObject({ consultationId, status: 'RECORDING', recording: true, captureGroupId: groupId });
    expect([...(startBody.sessionIds as string[])].sort()).toEqual([a.sessionId, b.sessionId].sort());

    const paused = await request.post(`/api/v1/consultations/${consultationId}/pause`, { headers: h });
    expect(paused.status(), await paused.text()).toBe(200);
    expect(await paused.json()).toMatchObject({ status: 'PAUSED', paused: true });

    const resumed = await request.post(`/api/v1/consultations/${consultationId}/start`, {
      headers: h,
      data: { sessionIds: [a.sessionId, b.sessionId] },
    });
    expect(resumed.status(), await resumed.text()).toBe(200);

    const stopped = await request.post(`/api/v1/consultations/${consultationId}/stop`, { headers: h, data: {} });
    expect(stopped.status(), await stopped.text()).toBe(200);
    const stopBody = await stopped.json();
    expect(stopBody.status).toBe('STOPPED');
    expect(['complete', 'pending']).toContain(stopBody.finalTranscript.state);
  });

  test('start { sessionIds, sessionId } is 400 START_SESSION_TARGET_CONFLICT', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'conflict');
    const res = await request.post(`/api/v1/consultations/${consultationId}/start`, {
      headers: { ...bearer(doctorToken), ...lifecycleV2 },
      data: { sessionIds: [newGroupId()], sessionId: newGroupId() },
    });
    expect(res.status()).toBe(400);
    expect(await codeOf(res)).toBe('START_SESSION_TARGET_CONFLICT');
  });

  test('sessionIds shape: empty, over 4, or duplicated ids are 400', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'shape-ids');
    const h = { ...bearer(doctorToken), ...lifecycleV2 };
    const empty = await request.post(`/api/v1/consultations/${consultationId}/start`, { headers: h, data: { sessionIds: [] } });
    expect(empty.status()).toBe(400);
    const five = await request.post(`/api/v1/consultations/${consultationId}/start`, {
      headers: h,
      data: { sessionIds: Array.from({ length: 5 }, () => randomUUID()) },
    });
    expect(five.status()).toBe(400);
    const dupId = randomUUID();
    const dup = await request.post(`/api/v1/consultations/${consultationId}/start`, { headers: h, data: { sessionIds: [dupId, dupId] } });
    expect(dup.status()).toBe(400);
  });

  test('an id that is no live session of this tenant + consultation is refused (404), nothing starts', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'unknown-id');
    const h = { ...bearer(doctorToken), ...lifecycleV2 };
    const res = await request.post(`/api/v1/consultations/${consultationId}/start`, {
      headers: h,
      data: { sessionIds: [randomUUID(), randomUUID()] },
    });
    expect([404, 400]).toContain(res.status());
    if (res.status() === 400) expect(await codeOf(res)).toBe('CAPTURE_GROUP_INVALID');

    const read = await request.get(`/api/v1/consultations/${consultationId}`, { headers: h });
    expect((await read.json()).lifecycle?.status, 'a refused start must not begin capture').toBe('OPEN');
  });

  test('a session of ANOTHER consultation of the same user is not a member (404 or CAPTURE_GROUP_INVALID)', async ({ request }) => {
    const consultationA = await openConsultation(request, doctorToken, adminToken, 'own-a');
    const consultationB = await openConsultation(request, doctorToken, adminToken, 'own-b');
    const groupId = newGroupId();
    const inA = await groupedSession(request, consultationA, groupId, 'mic-a', 'CLINICIAN');
    const res = await request.post(`/api/v1/consultations/${consultationB}/start`, {
      headers: { ...bearer(doctorToken), ...lifecycleV2 },
      data: { sessionIds: [inA.sessionId] },
    });
    expect([404, 400]).toContain(res.status());
    if (res.status() === 400) expect(await codeOf(res)).toBe('CAPTURE_GROUP_INVALID');
  });

  test('more members than stt.captureGroup.maxMicrophones (default 3) is 400 CAPTURE_GROUP_TOO_LARGE', async ({ request }) => {
    test.setTimeout(90_000);
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'too-large');
    const groupId = newGroupId();
    // The cap is enforced at session CREATE (the 4th member is refused before it exists), not
    // deferred to start: three members are admitted, the fourth is 400 CAPTURE_GROUP_TOO_LARGE.
    for (const mic of ['mic-1', 'mic-2', 'mic-3']) {
      await groupedSession(request, consultationId, groupId, mic, 'OTHER');
    }
    const fourth = await createSession(request, doctorToken, { consultationId, captureGroupId: groupId, micId: 'mic-4', speakerRole: 'OTHER' });
    if (fourth.status() === 201) openSessions.push(((await fourth.json()) as { sessionId: string }).sessionId);
    expect(fourth.status(), await fourth.text()).toBe(400);
    expect(await codeOf(fourth)).toBe('CAPTURE_GROUP_TOO_LARGE');
  });

  test('a single-session start behaves exactly as before (no group fields)', async ({ request }) => {
    const consultationId = await openConsultation(request, doctorToken, adminToken, 'single');
    const h = { ...bearer(doctorToken), ...lifecycleV2 };
    const started = await request.post(`/api/v1/consultations/${consultationId}/start`, { headers: h, data: {} });
    expect(started.status(), await started.text()).toBe(200);
    const body = await started.json();
    expect(body).toMatchObject({ consultationId, status: 'RECORDING', recording: true });
    expect(body.captureGroupId).toBeUndefined();
    const stopped = await request.post(`/api/v1/consultations/${consultationId}/stop`, { headers: h, data: {} });
    expect(stopped.status()).toBe(200);
  });
});
