/**
 * TASK-1105 T12 — "stop is final" over HTTP (AC-13..AC-15).
 *
 * AUTHORED, NOT EXECUTED by the lane that wrote it. Run (stack up with `pnpm test:up:api`):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test consultation-stop-final
 *
 * `consultation.capture.stopIsFinal` (and `consultation.capture.exclusive`, for the AC-15 matrix)
 * are tenant-scoped and off by default, so the spec owns a throwaway tenant
 * (`helpers/capture-lock.helper.ts`), sets the two flags per case and resets them (and removes the
 * tenant) in `afterAll`. Serial: each case writes the flag combination it needs first.
 *
 * Needs only apps/api + Postgres + Redis: no STT session is bound, so `stop` completes at once.
 *
 * ASSUMPTIONS the orchestrator should verify at run time:
 *   - a second `consultations/open` for the same patient (same doctor, same day) on a STOPPED
 *     consultation answers the SAME consultation with `encounterAppended: true` and stages the next
 *     encounter (TASK-1094), which is what makes `start` legal again under stopIsFinal (AC-14).
 *   - `close` of a STOPPED, unapproved consultation lands CLOSED_INCOMPLETE, and `reopen` brings it
 *     back to OPEN (both If-Match).
 */
import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import {
  CAPTURE_EXCLUSIVE_KEY,
  CAPTURE_STOP_IS_FINAL_KEY,
  LIFECYCLE_V2,
  dropCaptureTenant,
  openConsented,
  provisionCaptureTenant,
  setTenantSetting,
  type CaptureTenant,
} from './helpers/capture-lock.helper';
import { ifMatch } from './helpers/task-1102.helper';

type Body = Record<string, unknown>;

async function bodyOf(res: APIResponse): Promise<Body> {
  return (await res.json().catch(() => ({}))) as Body;
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1105 — stop is final (HTTP)', () => {
  test.setTimeout(60_000);

  let tenant: CaptureTenant;

  test.beforeAll(async ({ request }) => {
    tenant = await provisionCaptureTenant(request, 'final');
  });

  test.afterAll(async ({ request }) => {
    await dropCaptureTenant(request, tenant);
  });

  const h = () => ({ ...tenant.doctor, ...LIFECYCLE_V2 });

  async function flags(request: APIRequestContext, set: { stopIsFinal: boolean; exclusive: boolean }): Promise<void> {
    await setTenantSetting(request, tenant, CAPTURE_STOP_IS_FINAL_KEY, set.stopIsFinal);
    await setTenantSetting(request, tenant, CAPTURE_EXCLUSIVE_KEY, set.exclusive);
  }

  const start = (request: APIRequestContext, id: string) => request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: {} });

  async function startAndStop(request: APIRequestContext, id: string): Promise<void> {
    const started = await start(request, id);
    expect(started.status(), `start: ${await started.text()}`).toBe(200);
    const stopped = await request.post(`/api/v1/consultations/${id}/stop`, { headers: h(), data: {} });
    expect(stopped.status(), `stop: ${await stopped.text()}`).toBe(200);
    expect((await bodyOf(stopped)).status).toBe('STOPPED');
  }

  async function read(request: APIRequestContext, id: string): Promise<Body> {
    const res = await request.get(`/api/v1/consultations/${id}`, { headers: h() });
    expect(res.status(), await res.text()).toBe(200);
    return bodyOf(res);
  }

  async function expectStopFinal(request: APIRequestContext, id: string): Promise<void> {
    const before = await read(request, id);
    const refused = await start(request, id);
    expect(refused.status(), await refused.text()).toBe(409);
    const body = await bodyOf(refused);
    expect(body).toMatchObject({ code: 'CONSULTATION_STOP_FINAL', status: 'STOPPED' });
    expect(String(body.message)).toMatch(/open/i);
    expect(String(body.message)).toMatch(/reopen/i);
    const after = await read(request, id);
    expect(after.status, 'a refused start writes nothing').toBe('STOPPED');
    expect(after.version).toBe(before.version);
  }

  test('defaults off: start after stop continues the encounter (today)', async ({ request }) => {
    const { id } = await openConsented(request, tenant, 'off');
    await startAndStop(request, id);
    const again = await start(request, id);
    expect(again.status(), await again.text()).toBe(200);
    expect((await bodyOf(again)).status).toBe('RECORDING');
  });

  test('AC-13 — stopIsFinal: start on STOPPED with no staged encounter is 409 CONSULTATION_STOP_FINAL', async ({ request }) => {
    await flags(request, { stopIsFinal: true, exclusive: false });
    const { id } = await openConsented(request, tenant, 'final');
    await startAndStop(request, id);
    await expectStopFinal(request, id);
  });

  test('AC-14 — a re-visit open stages the next encounter, and start then begins it', async ({ request }) => {
    await flags(request, { stopIsFinal: true, exclusive: false });
    const { id, patientId } = await openConsented(request, tenant, 'revisit');
    await startAndStop(request, id);
    const stoppedView = await read(request, id);
    const stoppedSeq = stoppedView.currentEncounterSeq ?? stoppedView.encounterSeq;

    // A re-visit is a NEW encounter: it carries a new encounter reference (`metadata.externalRef`).
    // Without one, open answers the existing visit and stages nothing (TASK-1094 / TASK-951 rules).
    const reopened = await request.post('/api/v1/consultations/open', {
      headers: h(),
      data: { patientId, metadata: { externalRef: `revisit-${Date.now()}` } },
    });
    expect([200, 201], `re-visit open: ${await reopened.text()}`).toContain(reopened.status());
    const revisit = await bodyOf(reopened);
    expect(revisit.id, 'the re-visit open answers the same consultation').toBe(id);
    // TASK-1094 OD-4 (final): opening never APPENDS an encounter; it STAGES the next one, and the
    // first recording start appends its row. So `encounterAppended` is false here, and the staging
    // is proven by the start below succeeding although stopIsFinal is on.
    expect(revisit.encounterAppended).toBe(false);

    const started = await start(request, id);
    expect(started.status(), await started.text()).toBe(200);
    const body = await bodyOf(started);
    expect(body.status).toBe('RECORDING');
    if (typeof stoppedSeq === 'number') expect(body.encounterSeq, 'start begins the NEW encounter').toBeGreaterThan(stoppedSeq);
  });

  test('AC-14 — PAUSED and OPEN are unaffected, and reopen stays the way back', async ({ request }) => {
    await flags(request, { stopIsFinal: true, exclusive: false });
    const { id } = await openConsented(request, tenant, 'paused');
    expect((await start(request, id)).status()).toBe(200);
    expect((await request.post(`/api/v1/consultations/${id}/pause`, { headers: h() })).status()).toBe(200);
    const resumed = await start(request, id);
    expect(resumed.status(), await resumed.text()).toBe(200);

    const stopped = await request.post(`/api/v1/consultations/${id}/stop`, { headers: h(), data: {} });
    expect(stopped.status(), await stopped.text()).toBe(200);
    await expectStopFinal(request, id);

    const current = await read(request, id);
    const closed = await request.post(`/api/v1/consultations/${id}/close`, { headers: ifMatch(h(), current.version as number), data: {} });
    expect(closed.status(), await closed.text()).toBe(200);
    const closedBody = await bodyOf(closed);
    const reopened = await request.post(`/api/v1/consultations/${id}/reopen`, {
      headers: ifMatch(h(), closedBody.version as number),
      data: { reason: 'stop was final; reopened on purpose' },
    });
    expect(reopened.status(), await reopened.text()).toBe(200);
    expect((await read(request, id)).status).toBe('OPEN');

    const afterReopen = await start(request, id);
    expect(afterReopen.status(), await afterReopen.text()).toBe(200);
  });

  test('AC-15 — the two flags are independent', async ({ request }) => {
    // Both on: the stop-final refusal still answers (not CONSULTATION_CAPTURE_HELD).
    await flags(request, { stopIsFinal: true, exclusive: true });
    const both = await openConsented(request, tenant, 'both');
    await startAndStop(request, both.id);
    await expectStopFinal(request, both.id);

    // Exclusive only: start after stop is allowed (nothing holds the capture).
    await flags(request, { stopIsFinal: false, exclusive: true });
    const exclusiveOnly = await openConsented(request, tenant, 'excl');
    await startAndStop(request, exclusiveOnly.id);
    const again = await start(request, exclusiveOnly.id);
    expect(again.status(), await again.text()).toBe(200);
    expect(await bodyOf(again)).toMatchObject({ status: 'RECORDING', captureHeld: false });

    // Both off again: today.
    await flags(request, { stopIsFinal: false, exclusive: false });
    const off = await openConsented(request, tenant, 'off2');
    await startAndStop(request, off.id);
    const offAgain = await start(request, off.id);
    expect(offAgain.status(), await offAgain.text()).toBe(200);
    expect('captureHeld' in (await bodyOf(offAgain))).toBe(false);
  });
});
