/**
 * TASK-1105 T11 — the exclusive capture lock never crosses a tenant (AC-11, 404-over-403).
 *
 * AUTHORED, NOT EXECUTED by the lane that wrote it. Run (stack up with `pnpm test:up:api`):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test consultation-capture-lock-cross-tenant
 *
 * A throwaway tenant (`helpers/capture-lock.helper.ts`) with `consultation.capture.exclusive` on
 * owns the consultation; when apps/stt is up its capture is HELD by a live session, so a leak of the
 * holder would be visible. Four credential classes from OTHER tenants then try `start` (with and
 * without `takeover`) and `GET :id`: every answer is 404, and no body carries `holder` or `capture`.
 *
 * Credentials (all seeded, `tests/helpers`): the super admin logged into ARCAAI (a JWT of another
 * tenant, as `consultation-lifecycle-task1045.spec.ts` uses it), the Global tenant admin JWT, the
 * seeded API key (Global) and the ArcaAI service account.
 *
 * NOT COVERED here: "a service account holding the lease for clinician X and X's own JWT are
 * different holders (`heldByCaller`)". The only seeded service account is bound to ARCAAI, where a
 * tenant-wide exclusive switch would race every other spec; the principal split is pinned in
 * `consultation.controller.start-takeover.test.ts` and the lifecycle's capture-exclusive unit tests.
 */
import { test, expect, type APIResponse } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_API_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';
import { closeStreamSession, createStreamSession } from '../../../../tests/helpers/streaming.helper';
import {
  CAPTURE_EXCLUSIVE_KEY,
  LIFECYCLE_V2,
  dropCaptureTenant,
  openConsented,
  provisionCaptureTenant,
  setTenantSetting,
  type CaptureTenant,
} from './helpers/capture-lock.helper';
import { apiKey, bearer, serviceAccountToken, svc, type Headers } from './helpers/task-1102.helper';

async function textOf(res: APIResponse): Promise<string> {
  return res.text().catch(() => '');
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1105 — capture lock across tenants: 404, never a holder', () => {
  test.setTimeout(90_000);

  let tenant: CaptureTenant;
  let consultationId: string;
  let heldSessionId: string | undefined;
  const foreign: Array<{ name: string; headers: Headers }> = [];

  test.beforeAll(async ({ request }) => {
    tenant = await provisionCaptureTenant(request, 'xt');
    await setTenantSetting(request, tenant, CAPTURE_EXCLUSIVE_KEY, true);
    ({ id: consultationId } = await openConsented(request, tenant, 'xt'));

    // Hold the capture when apps/stt can give us a live session; the 404s hold either way.
    const token = tenant.doctor.Authorization.replace(/^Bearer /, '');
    const created = await createStreamSession(request, { token, consultationId });
    if (created.ok) {
      heldSessionId = created.session.sessionId;
      const started = await request.post(`/api/v1/consultations/${consultationId}/start`, {
        headers: { ...tenant.doctor, ...LIFECYCLE_V2 },
        data: { sessionId: heldSessionId },
      });
      expect(started.status(), await started.text()).toBe(200);
    }

    const superAdmin = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
    const tenantAdmin = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(superAdmin && tenantAdmin, 'foreign logins').toBeTruthy();
    const saToken = await serviceAccountToken(request);

    foreign.push(
      { name: 'super-admin JWT (ARCAAI)', headers: bearer(superAdmin!.token) },
      { name: 'tenant-admin JWT (Global)', headers: bearer(tenantAdmin!.token) },
      { name: 'API key (Global)', headers: apiKey(SEEDED_API_KEY) },
      { name: 'service account (ARCAAI)', headers: svc(saToken) },
    );
  });

  test.afterAll(async ({ request }) => {
    const token = tenant?.doctor.Authorization?.replace(/^Bearer /, '');
    if (token && heldSessionId) await closeStreamSession(request, token, heldSessionId);
    await dropCaptureTenant(request, tenant);
  });

  test('start, start { takeover }, and GET :id from every foreign credential class are 404 with no holder', async ({ request }) => {
    if (!heldSessionId) {
      test.info().annotations.push({ type: 'not-covered', description: 'apps/stt unavailable: the capture was not held during the foreign calls' });
    }
    for (const { name, headers } of foreign) {
      for (const data of [{}, { takeover: true }, ...(heldSessionId ? [{ sessionId: heldSessionId, takeover: true }] : [])]) {
        const res = await request.post(`/api/v1/consultations/${consultationId}/start`, { headers: { ...headers, ...LIFECYCLE_V2 }, data });
        const body = await textOf(res);
        expect(res.status(), `${name} start ${JSON.stringify(data)}: ${body}`).toBe(404);
        expect(body, `${name}: a foreign caller never learns the holder`).not.toContain('holder');
        expect(body).not.toContain('CONSULTATION_CAPTURE_HELD');
      }
      const read = await request.get(`/api/v1/consultations/${consultationId}`, { headers: { ...headers, ...LIFECYCLE_V2 } });
      const readBody = await textOf(read);
      expect(read.status(), `${name} GET :id: ${readBody}`).toBe(404);
      expect(readBody).not.toContain('heldSince');
    }
  });

  test('the owner still holds (or may still take) the capture after the foreign attempts', async ({ request }) => {
    const res = await request.get(`/api/v1/consultations/${consultationId}`, { headers: { ...tenant.doctor, ...LIFECYCLE_V2 } });
    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as { capture?: { held: boolean; heldByCaller?: boolean } };
    expect(body.capture).toMatchObject(heldSessionId ? { held: true, heldByCaller: true } : { held: false });
  });
});
