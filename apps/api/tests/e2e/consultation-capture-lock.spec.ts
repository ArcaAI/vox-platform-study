/**
 * TASK-1105 T10 — the exclusive capture lock over HTTP (AC-1..AC-9).
 *
 * AUTHORED, NOT EXECUTED by the lane that wrote it. Run (stack up with `pnpm test:up:api`):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test consultation-capture-lock.spec
 * (`pnpm test:e2e -- <filter>` does NOT filter; see 01-development-workflow.md.)
 *
 * The setting `consultation.capture.exclusive` is tenant-scoped and off by default, so the spec owns
 * a throwaway tenant (`helpers/capture-lock.helper.ts`), switches it on there and resets it (and
 * removes the tenant) in `afterAll`. Serial: the first case is the proof of the default (nothing
 * written yet), the rest run with the setting on.
 *
 * Needs apps/api + Postgres + Redis. The cases that hold a lease need REAL streaming sessions, so
 * apps/stt behind the gateway; they skip with an explicit reason when a session cannot be created
 * (a transport fact, not the contract). The WS takeover close needs the session's socket to open.
 *
 * ASSUMPTIONS the orchestrator should verify at run time:
 *   - a freshly created (not yet connected) stream session is "live" for `start` (TASK-1100 relies
 *     on the same), and `isStale` (apps/stt says no member active) does not steal its lease.
 *   - a takeover closes the previous session's socket 4409 `CAPTURE_TAKEN_OVER` (lane L2) within 10 s.
 *   - stop releases the lease, so `GET :id` reads `capture.held: false` right after it.
 */
import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import WebSocket from 'ws';
import {
  closeStreamSession,
  createStreamSession,
  openStreamSocket,
  type StreamSessionInfo,
  type StreamSocket,
  type StreamWsCtor,
} from '../../../../tests/helpers/streaming.helper';
import {
  CAPTURE_EXCLUSIVE_KEY,
  CAPTURE_HELD_HOLDER_KEYS,
  LIFECYCLE_V2,
  dropCaptureTenant,
  openConsented,
  provisionCaptureTenant,
  setTenantSetting,
  type CaptureTenant,
} from './helpers/capture-lock.helper';

const TAKEN_OVER_CODE = 4409;
const TAKEN_OVER_REASON = 'CAPTURE_TAKEN_OVER';

type Body = Record<string, unknown>;

async function bodyOf(res: APIResponse): Promise<Body> {
  return (await res.json().catch(() => ({}))) as Body;
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1105 — exclusive capture lock (HTTP)', () => {
  test.setTimeout(90_000);

  let tenant: CaptureTenant;
  const sessions: string[] = [];
  const sockets: StreamSocket[] = [];

  test.beforeAll(async ({ request }) => {
    tenant = await provisionCaptureTenant(request, 'lock');
  });

  test.afterAll(async ({ request }) => {
    for (const socket of sockets) socket.raw.close?.();
    const token = tenant?.doctor.Authorization?.replace(/^Bearer /, '');
    if (token) for (const id of sessions) await closeStreamSession(request, token, id).catch(() => undefined);
    await dropCaptureTenant(request, tenant);
  });

  const h = () => ({ ...tenant.doctor, ...LIFECYCLE_V2 });
  const doctorToken = () => tenant.doctor.Authorization.replace(/^Bearer /, '');

  /** A real stream session bound to the consultation, or skip the test (apps/stt not behind the gateway). */
  async function liveSession(request: APIRequestContext, consultationId: string): Promise<StreamSessionInfo> {
    const created = await createStreamSession(request, { token: doctorToken(), consultationId });
    if ('reason' in created) {
      test.skip(true, `a live stream session is required: ${created.reason}`);
      throw new Error('unreachable: test.skip(true) aborts the test');
    }
    sessions.push(created.session.sessionId);
    return created.session;
  }

  const read = async (request: APIRequestContext, id: string): Promise<Body> => {
    const res = await request.get(`/api/v1/consultations/${id}`, { headers: h() });
    expect(res.status(), await res.text()).toBe(200);
    return bodyOf(res);
  };

  test('AC-1 — with the setting off (the default) nothing changes: no captureHeld, no capture, last start wins', async ({ request }) => {
    const { id } = await openConsented(request, tenant, 'off');

    const started = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: {} });
    expect(started.status(), await started.text()).toBe(200);
    const startBody = await bodyOf(started);
    expect(startBody.status).toBe('RECORDING');
    expect('captureHeld' in startBody, 'captureHeld is absent while exclusive is off').toBe(false);
    expect('capture' in (await read(request, id)), 'GET :id carries no capture block while exclusive is off').toBe(false);

    // A `takeover` sent while the setting is off is accepted and changes nothing.
    const again = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: { takeover: true } });
    expect(again.status(), await again.text()).toBe(200);
  });

  test('a non-boolean takeover is 400 (body validation)', async ({ request }) => {
    const { id } = await openConsented(request, tenant, 'bad-body');
    const res = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: { takeover: 'yes' } });
    expect(res.status(), await res.text()).toBe(400);
  });

  test('exclusive on: a start with no session holds nothing; GET :id reads capture.held false', async ({ request }) => {
    await setTenantSetting(request, tenant, CAPTURE_EXCLUSIVE_KEY, true);
    const { id } = await openConsented(request, tenant, 'free');

    expect(await read(request, id)).toMatchObject({ capture: { held: false } });
    const started = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: {} });
    expect(started.status(), await started.text()).toBe(200);
    expect(await bodyOf(started)).toMatchObject({ status: 'RECORDING', captureHeld: false });
  });

  test('AC-2..AC-8 — held → 409 with an allow-listed holder; same principal resumes; takeover; stop releases', async ({ request }) => {
    const { id, patientId } = await openConsented(request, tenant, 'held');
    const sessionA = await liveSession(request, id);
    const a = sessionA.sessionId;
    const b = (await liveSession(request, id)).sessionId;

    // A claims.
    const startA = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: { sessionId: a } });
    expect(startA.status(), await startA.text()).toBe(200);
    expect(await bodyOf(startA)).toMatchObject({ status: 'RECORDING', sessionId: a, captureHeld: true });
    const heldView = await read(request, id);
    expect(heldView.capture).toMatchObject({ held: true, heldByCaller: true, heldSince: expect.any(String), leaseExpiresAt: expect.any(String) });
    const versionBefore = heldView.version;

    // AC-2 / AC-3 — B is refused, and nothing is written.
    const refused = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: { sessionId: b } });
    expect(refused.status(), await refused.text()).toBe(409);
    const refusal = await bodyOf(refused);
    expect(refusal.code).toBe('CONSULTATION_CAPTURE_HELD');
    const holder = refusal.holder as Body;
    expect(Object.keys(holder).sort()).toEqual([...CAPTURE_HELD_HOLDER_KEYS].sort());
    expect(holder).toMatchObject({ credentialClass: 'jwt', heldByCaller: true, status: 'RECORDING' });
    const wire = JSON.stringify(refusal);
    for (const secret of [a, b, tenant.doctorId, tenant.doctorUsername, patientId]) {
      expect(wire, `the 409 body must not carry ${secret}`).not.toContain(secret);
    }
    expect((await read(request, id)).version, 'a refused start writes nothing').toBe(versionBefore);

    // AC-5 / AC-6 — the holder's own principal: A again, and a start with no session, are never refused.
    const resumeA = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: { sessionId: a } });
    expect(resumeA.status(), await resumeA.text()).toBe(200);
    const resumeBare = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: {} });
    expect(resumeBare.status(), await resumeBare.text()).toBe(200);

    // AC-4 — takeover by B: 200, and A's socket closes 4409 CAPTURE_TAKEN_OVER (when A's socket opens here).
    const socketA = await openStreamSocket(WebSocket as unknown as StreamWsCtor, {
      sessionId: a,
      ticket: sessionA.ticket,
      wsFullUrl: sessionA.wsFullUrl,
    }).catch(() => undefined);
    if (socketA) sockets.push(socketA);
    const takeover = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: { sessionId: b, takeover: true } });
    expect(takeover.status(), await takeover.text()).toBe(200);
    expect(await bodyOf(takeover)).toMatchObject({ status: 'RECORDING', sessionId: b, captureHeld: true });
    if (socketA) {
      await expect
        .poll(() => socketA?.closeInfo, { timeout: 10_000, message: 'the superseded session closes as taken over' })
        .toEqual({ code: TAKEN_OVER_CODE, reason: TAKEN_OVER_REASON });
    } else {
      test.info().annotations.push({ type: 'not-covered', description: "A's socket could not be opened here; the 4409 close was not observed" });
    }

    // AC-8 — stop releases: the capture reads free, and a fresh session starts without takeover.
    const stopped = await request.post(`/api/v1/consultations/${id}/stop`, { headers: h(), data: { waitForFinal: false } });
    expect(stopped.status(), await stopped.text()).toBe(200);
    expect(await bodyOf(stopped)).toMatchObject({ status: 'STOPPED', captureHeld: false });
    expect((await read(request, id)).capture).toMatchObject({ held: false });

    const c = (await liveSession(request, id)).sessionId;
    const startC = await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: { sessionId: c } });
    expect(startC.status(), await startC.text()).toBe(200);
    expect(await bodyOf(startC)).toMatchObject({ status: 'RECORDING', sessionId: c, captureHeld: true });
  });

  test('pause and stop are never gated by the lock (OD-3)', async ({ request }) => {
    const { id } = await openConsented(request, tenant, 'ungated');
    const a = (await liveSession(request, id)).sessionId;
    expect((await request.post(`/api/v1/consultations/${id}/start`, { headers: h(), data: { sessionId: a } })).status()).toBe(200);

    const paused = await request.post(`/api/v1/consultations/${id}/pause`, { headers: h() });
    expect(paused.status(), await paused.text()).toBe(200);
    const stopped = await request.post(`/api/v1/consultations/${id}/stop`, { headers: h(), data: { waitForFinal: false } });
    expect(stopped.status(), await stopped.text()).toBe(200);
  });
});
