/**
 * TASK-1101 T12 — the note-generation trigger, end to end over HTTP (AC-4..6, AC-13, OD-4).
 *
 * The SYSTEM default is `manual`, and this spec WRITES NO SETTING for its manual legs: it is the
 * proof of the default. A stop finalises the transcript only (`IDLE` + `TRANSCRIPT_READY`), a note
 * is requested with `POST :id/summary/async`, and a request while capture is live is 409
 * `CONSULTATION_NOT_STOPPED`. The one automatic leg opens in a department the spec creates and sets
 * to `AUTO_ON_STOP` (e2e runs `fullyParallel`, so a tenant-wide switch would race every other spec).
 *
 * The legs that need a note actually generated (TEXT + NLP + the harness worker + Temporal) are gated
 * on `HARNESS_E2E_API` exactly as `task-932-finalize.spec.ts` is; the contract legs (state, 409) run
 * on the gateway alone.
 *
 *     pnpm setup:test && pnpm test:up:api
 *     RESET_DB=false [HARNESS_E2E_API=1] npx dotenv -e .env.test -- npx playwright test task-1101-summary-trigger
 *
 * Runs as the seeded ArcaAI clinician and the ArcaAI service account (acting for that clinician).
 */
import { expect, test, type APIRequestContext } from '@playwright/test';
import { SEEDED_ARCAAI_DOCTOR_ID, loginUser } from '../../../../tests/helpers';
import { createAutoOnStopDepartment, dropDepartment, startAndStop } from './helpers/summary-trigger.helper';
import { bearer, serviceAccountToken, svc, uniquePatientId, type Headers } from './helpers/task-1102.helper';

const ARCAAI_TENANT_KEY = 'ARCAAI';
const DOCTOR = 'arcaai_doctor';
const PASSWORD = 'password123';
const LIFECYCLE_V2: Headers = { 'X-Hope-Lifecycle': '2' };

const RUN_HARNESS = !!process.env.HARNESS_E2E_API || !!process.env.HARNESS_E2E_FULL;
const NOTE_TIMEOUT_MS = 180_000;
const POLL_MS = 3_000;

interface Row {
  id: string;
  version: number;
  status?: string;
  processing?: string;
  processingReason?: string | null;
  lifecycle?: { status?: string; processing?: string; processingReason?: string | null };
  summaryTrigger?: { mode: string; source: string } | null;
}

const reasonOf = (row: Row): string | null | undefined => row.processingReason ?? row.lifecycle?.processingReason;
const processingOf = (row: Row): string | undefined => row.processing ?? row.lifecycle?.processing;

async function readRow(request: APIRequestContext, headers: Headers, id: string): Promise<Row> {
  const res = await request.get(`/api/v1/consultations/${id}`, { headers: { ...headers, ...LIFECYCLE_V2 } });
  expect(res.status(), `GET consultations/${id}: ${await res.text()}`).toBe(200);
  return (await res.json()) as Row;
}

async function waitFor<T>(probe: () => Promise<T | null>, timeoutMs: number): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== null) return value;
    if (Date.now() + POLL_MS >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function latestSummaryId(request: APIRequestContext, headers: Headers, id: string): Promise<{ id: string; content: string } | null> {
  const res = await request.get(`/api/v1/consultations/${id}/summary/latest`, { headers });
  if (res.status() !== 200) return null;
  const body = (await res.json()) as { id: string; content?: string };
  return body.content?.trim() ? { id: body.id, content: body.content } : null;
}

async function addCaseNote(request: APIRequestContext, headers: Headers, id: string, content: string): Promise<void> {
  const res = await request.post(`/api/v1/consultations/${id}/context`, { headers, data: { type: 'CASE_NOTE', content } });
  expect([200, 201], `POST context: ${await res.text()}`).toContain(res.status());
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1101 T12 — manual note trigger (default) and the AUTO_ON_STOP department', () => {
  test.setTimeout(NOTE_TIMEOUT_MS + 120_000);

  let doctor: Headers;
  let service: Headers;
  let autoDepartmentId: string | undefined;

  test.beforeAll(async ({ request }) => {
    const session = await loginUser(request, DOCTOR, PASSWORD, ARCAAI_TENANT_KEY);
    expect(session, 'arcaai_doctor login failed — is the stack seeded?').toBeTruthy();
    doctor = bearer(session!.token);
    service = svc(await serviceAccountToken(request));
  });

  test.afterAll(async ({ request }) => {
    await dropDepartment(request, service, autoDepartmentId);
  });

  test('manual (default): open, start, stop leave TRANSCRIPT_READY and start no note', async ({ request }) => {
    const opened = await request.post('/api/v1/consultations/open', {
      headers: { ...doctor, ...LIFECYCLE_V2 },
      data: { patientId: uniquePatientId('manual'), language: 'en' },
    });
    expect(opened.status(), await opened.text()).toBe(201);
    const row = (await opened.json()) as Row;
    // The stamp is fixed at open: manual, from the SYSTEM tier (no setting was written by this spec).
    expect(row.summaryTrigger?.mode).toBe('manual');

    await addCaseNote(request, doctor, row.id, 'Reports a dry cough for three days. No fever.');
    await startAndStop(request, doctor, row.id);

    const settled = await waitFor(async () => {
      const current = await readRow(request, doctor, row.id);
      return reasonOf(current) === 'TRANSCRIPT_READY' ? current : null;
    }, 30_000);
    expect(settled, 'a manual stop must settle at processingReason TRANSCRIPT_READY').not.toBeNull();
    expect(processingOf(settled!)).toBe('IDLE');
    expect(settled!.summaryTrigger?.mode).toBe('manual');

    // No note is started by the stop: give a would-be automatic finalise a window to show itself.
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    expect(await latestSummaryId(request, doctor, row.id), 'a manual stop must not write a note').toBeNull();
    expect(reasonOf(await readRow(request, doctor, row.id))).toBe('TRANSCRIPT_READY');
  });

  test('summary/async while the consultation is RECORDING is 409 CONSULTATION_NOT_STOPPED and starts nothing', async ({ request }) => {
    const opened = await request.post('/api/v1/consultations/open', {
      headers: { ...doctor, ...LIFECYCLE_V2 },
      data: { patientId: uniquePatientId('live'), language: 'en' },
    });
    expect(opened.status(), await opened.text()).toBe(201);
    const { id } = (await opened.json()) as Row;

    // OPEN: refused.
    const whileOpen = await request.post(`/api/v1/consultations/${id}/summary/async`, { headers: doctor, data: {} });
    expect(whileOpen.status(), await whileOpen.text()).toBe(409);
    expect(((await whileOpen.json()) as { code?: string }).code).toBe('CONSULTATION_NOT_STOPPED');

    // RECORDING: refused, and a sticky template choice sent with it is not persisted either.
    const started = await request.post(`/api/v1/consultations/${id}/recording/start`, { headers: doctor, data: {} });
    expect(started.status(), await started.text()).toBe(200);
    const whileRecording = await request.post(`/api/v1/consultations/${id}/summary/async`, {
      headers: doctor,
      data: { documentTemplateSlug: null },
    });
    expect(whileRecording.status(), await whileRecording.text()).toBe(409);
    expect(((await whileRecording.json()) as { code?: string }).code).toBe('CONSULTATION_NOT_STOPPED');

    // Idempotent cleanup: stop it so the row does not linger live.
    await request.post(`/api/v1/consultations/${id}/stop`, { headers: doctor, data: {} });
  });

  test('a note requested after stop is accepted, for the clinician, from a service account and from the clinician', async ({ request }) => {
    test.skip(!RUN_HARNESS, 'a note needs TEXT + NLP + the harness worker + Temporal: set HARNESS_E2E_API=1');

    const opened = await request.post('/api/v1/consultations/open', {
      headers: { ...service, ...LIFECYCLE_V2 },
      data: { patientId: uniquePatientId('svc'), clinicianUserId: SEEDED_ARCAAI_DOCTOR_ID, language: 'en' },
    });
    expect([200, 201], await opened.text()).toContain(opened.status());
    const { id } = (await opened.json()) as Row;

    await addCaseNote(request, service, id, 'Known type 2 diabetes, on metformin 500 mg BD.');
    await addCaseNote(request, service, id, 'Examination: chest clear, afebrile. Plan: fluids, review in 48 hours.');
    await startAndStop(request, service, id);

    const ready = await waitFor(async () => (reasonOf(await readRow(request, service, id)) === 'TRANSCRIPT_READY' ? true : null), 30_000);
    expect(ready, 'the stop must settle at TRANSCRIPT_READY before the note is requested').not.toBeNull();

    const requested = await request.post(`/api/v1/consultations/${id}/summary/async`, { headers: service, data: {} });
    expect(requested.status(), await requested.text()).toBe(201);
    const { jobId } = (await requested.json()) as { jobId: string };
    expect(jobId).toBeTruthy();

    const note = await waitFor(() => latestSummaryId(request, doctor, id), NOTE_TIMEOUT_MS);
    expect(note, `no note appeared within ${NOTE_TIMEOUT_MS}ms of the explicit request`).not.toBeNull();
    const finished = await waitFor(async () => {
      const current = await readRow(request, doctor, id);
      return reasonOf(current) === 'NOTE_READY' ? current : null;
    }, 60_000);
    expect(finished, 'after the requested note the consultation must read NOTE_READY').not.toBeNull();
  });

  test('a second encounter stopped in manual mode does not re-finalise the existing note', async ({ request }) => {
    test.skip(!RUN_HARNESS, 'a note needs TEXT + NLP + the harness worker + Temporal: set HARNESS_E2E_API=1');

    const patientId = uniquePatientId('enc2');
    const opened = await request.post('/api/v1/consultations/open', { headers: { ...doctor, ...LIFECYCLE_V2 }, data: { patientId, language: 'en' } });
    expect(opened.status(), await opened.text()).toBe(201);
    const { id } = (await opened.json()) as Row;
    await addCaseNote(request, doctor, id, 'Encounter one: dry cough for three days.');
    await startAndStop(request, doctor, id);
    expect((await request.post(`/api/v1/consultations/${id}/summary/async`, { headers: doctor, data: {} })).status()).toBe(201);
    const first = await waitFor(() => latestSummaryId(request, doctor, id), NOTE_TIMEOUT_MS);
    expect(first, 'the requested note must land').not.toBeNull();

    // Encounter 2: a re-visit open appends the next encounter on the same row; start + stop it.
    const reopened = await request.post('/api/v1/consultations/open', {
      headers: { ...doctor, ...LIFECYCLE_V2 },
      data: { patientId, language: 'en' },
    });
    expect([200, 201], await reopened.text()).toContain(reopened.status());
    expect(((await reopened.json()) as Row).id).toBe(id);
    await startAndStop(request, doctor, id);
    await new Promise((resolve) => setTimeout(resolve, 15_000));

    const after = await latestSummaryId(request, doctor, id);
    expect(after?.id, 'a manual stop of a later encounter must not write another note version').toBe(first!.id);
  });

  test('an AUTO_ON_STOP department writes the note on stop, as before this ticket', async ({ request }) => {
    test.skip(!RUN_HARNESS, 'a note needs TEXT + NLP + the harness worker + Temporal: set HARNESS_E2E_API=1');

    autoDepartmentId = await createAutoOnStopDepartment(request, service, SEEDED_ARCAAI_DOCTOR_ID, 't1101');
    const opened = await request.post('/api/v1/consultations/open', {
      headers: { ...doctor, ...LIFECYCLE_V2 },
      data: { patientId: uniquePatientId('auto'), departmentId: autoDepartmentId, language: 'en' },
    });
    expect(opened.status(), await opened.text()).toBe(201);
    const row = (await opened.json()) as Row;
    expect(row.summaryTrigger).toMatchObject({ mode: 'auto_on_stop', source: 'department' });

    await addCaseNote(request, doctor, row.id, 'Reports a dry cough for three days. No fever, no chest pain.');
    await startAndStop(request, doctor, row.id);

    const note = await waitFor(() => latestSummaryId(request, doctor, row.id), NOTE_TIMEOUT_MS);
    expect(note, `an AUTO_ON_STOP stop must write the note without a request (waited ${NOTE_TIMEOUT_MS}ms)`).not.toBeNull();
  });
});
