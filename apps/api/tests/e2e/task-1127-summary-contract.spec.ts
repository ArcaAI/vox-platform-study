/**
 * TASK-1127 — the summary request contract, end to end over HTTP (AC-1, AC-3, AC-4, AC-7, AC-8).
 *
 *   - `summary/async {transcription}` is a 400 `SUMMARY_TRANSCRIPTION_NOT_ACCEPTED` naming `POST :id/context`.
 *   - `stop` on an OPEN consultation stays 409 `CONSULTATION_TRANSITION_ILLEGAL` (from OPEN to STOPPED), with a message that says start first.
 *   - `summary/async` on an OPEN consultation (manual mode, the SYSTEM default) is 409 `CONSULTATION_NOT_STOPPED`, and says capture was never started.
 *   - A STOPPED consultation with nothing for its current encounter is 409 `CONSULTATION_NO_ENCOUNTER_INPUT`.
 *   - The text-only sequence is accepted: open, start, TRANSCRIPT context item, stop, summary/async.
 *
 * No setting is written: the SYSTEM default trigger is `manual`. The gateway alone is enough (a 201 is the job being accepted;
 * 503 is accepted where the harness is not up, as `task-779-core-business.spec.ts` does).
 *
 *     pnpm setup:test && pnpm test:up:api
 *     RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1127-summary-contract
 */
import { expect, test, type APIRequestContext } from '@playwright/test';
import { loginUser } from '../../../../tests/helpers';
import { bearer, uniquePatientId, type Headers } from './helpers/task-1102.helper';

const ARCAAI_TENANT_KEY = 'ARCAAI';
const DOCTOR = 'arcaai_doctor';
const PASSWORD = 'password123';
const LIFECYCLE_V2: Headers = { 'X-Hope-Lifecycle': '2' };

interface ErrorBody {
  code?: string;
  message?: string;
  from?: string;
  to?: string;
  status?: string;
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1127 — summary request contract', () => {
  let doctor: Headers;

  test.beforeAll(async ({ request }) => {
    const session = await loginUser(request, DOCTOR, PASSWORD, ARCAAI_TENANT_KEY);
    expect(session, 'arcaai_doctor login failed — is the stack seeded?').toBeTruthy();
    doctor = bearer(session!.token);
  });

  async function openConsultation(request: APIRequestContext, tag: string): Promise<string> {
    const opened = await request.post('/api/v1/consultations/open', {
      headers: { ...doctor, ...LIFECYCLE_V2 },
      data: { patientId: uniquePatientId(tag), language: 'en' },
    });
    expect(opened.status(), await opened.text()).toBe(201);
    return ((await opened.json()) as { id: string }).id;
  }

  async function post(request: APIRequestContext, id: string, route: string, data: unknown = {}) {
    return request.post(`/api/v1/consultations/${id}/${route}`, { headers: doctor, data });
  }

  test('AC-1: summary/async with `transcription` is a 400 that names the context route, on any state', async ({ request }) => {
    const id = await openConsultation(request, 'tx-refused');
    const res = await post(request, id, 'summary/async', { transcription: 'Burning pain in both feet for three weeks.' });
    expect(res.status(), await res.text()).toBe(400);
    const body = (await res.json()) as ErrorBody;
    expect(body.code).toBe('SUMMARY_TRANSCRIPTION_NOT_ACCEPTED');
    expect(body.message).toContain('/context');
    expect(body.message).toContain('TRANSCRIPT');
  });

  test('AC-4: stop on an OPEN consultation stays 409 CONSULTATION_TRANSITION_ILLEGAL and says start first', async ({ request }) => {
    const id = await openConsultation(request, 'stop-before-start');
    const res = await post(request, id, 'stop');
    expect(res.status(), await res.text()).toBe(409);
    const body = (await res.json()) as ErrorBody;
    expect(body).toMatchObject({ code: 'CONSULTATION_TRANSITION_ILLEGAL', from: 'OPEN', to: 'STOPPED' });
    expect(body.message).toMatch(/never started/i);
  });

  test('AC-3: summary/async on an OPEN consultation is 409 CONSULTATION_NOT_STOPPED and says capture was never started', async ({ request }) => {
    const id = await openConsultation(request, 'open-note');
    const res = await post(request, id, 'summary/async');
    expect(res.status(), await res.text()).toBe(409);
    const body = (await res.json()) as ErrorBody;
    expect(body.code).toBe('CONSULTATION_NOT_STOPPED');
    expect(body.status).toBe('OPEN');
    expect(body.message).toMatch(/never started/i);
  });

  test('AC-8: a STOPPED consultation with nothing for its encounter is 409 CONSULTATION_NO_ENCOUNTER_INPUT', async ({ request }) => {
    const id = await openConsultation(request, 'no-input');
    expect((await post(request, id, 'start')).status()).toBe(200);
    expect((await post(request, id, 'stop')).status()).toBe(200);

    // STOPPED, manual, and nothing was said, written or attached for this encounter.
    const res = await post(request, id, 'summary/async');
    expect(res.status(), await res.text()).toBe(409);
    const body = (await res.json()) as ErrorBody;
    expect(body.code).toBe('CONSULTATION_NO_ENCOUNTER_INPUT');
    expect(body.message).toContain('/context');
  });

  test('AC-7: the text-only sequence (open, start, TRANSCRIPT context item, stop, summary/async) is accepted', async ({ request }) => {
    const id = await openConsultation(request, 'text-only');
    const started = await post(request, id, 'start');
    expect(started.status(), await started.text()).toBe(200);

    // The encounter text goes in as a TRANSCRIPT context item (a TEXT kind takes `content`, never `payload`).
    const added = await post(request, id, 'context', {
      type: 'TRANSCRIPT',
      kindKey: 'transcript',
      content: 'Doctor: What brings you in? Patient: Burning pain in both feet for three weeks, worse at night.',
    });
    expect([200, 201], await added.text()).toContain(added.status());

    const stopped = await post(request, id, 'stop');
    expect(stopped.status(), await stopped.text()).toBe(200);

    const requested = await post(request, id, 'summary/async');
    expect([201, 202, 503], `summary/async after the transcript was added: ${await requested.text()}`).toContain(requested.status());
  });
});
