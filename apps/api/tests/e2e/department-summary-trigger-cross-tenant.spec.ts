/**
 * TASK-1101 T13 — `PATCH admin/departments/:id/summary-trigger` and `admin/settings/summary-trigger`
 * across tenants (AC-2, AC-12).
 *
 * Posture under test (rule 05, 404-over-403): another tenant's department is indistinguishable from
 * one that does not exist (404), a refused write leaves the foreign row untouched, the OCC contract
 * holds on an own department (428 without `If-Match`, 412 on drift), and the tenant route can only
 * ever address the CALLER's tenant (no `tenantId`/`scope`/`key` in the body is accepted).
 *
 * The foreign department is created by the ArcaAI service account; Global's tenant admin probes it.
 * The tenant-route leg writes only the default value (`manual`) and resets it, so it cannot change
 * what any parallel spec observes.
 *
 * Run (stack up and seeded):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test department-summary-trigger-cross-tenant
 */
import { test, expect } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS } from '../../../../tests/helpers';
import { SUMMARY_TRIGGER_SETTING, departmentSummaryTrigger, departmentVersion, setDepartmentSummaryTrigger } from './helpers/summary-trigger.helper';
import {
  UNKNOWN_ID,
  bearer,
  createDepartment,
  deleteDepartment,
  ifMatch,
  login,
  serviceAccountToken,
  svc,
  type Headers,
} from './helpers/task-1102.helper';

test.describe.configure({ mode: 'default' });

test.describe('TASK-1101 T13 — summary-trigger cross-tenant (404, never 403) and OCC', () => {
  let svcHeaders: Headers;
  let tenantAdmin: Headers;
  let foreignDept: string;
  let ownDept: string;

  test.beforeAll(async ({ request }) => {
    test.setTimeout(120_000);
    svcHeaders = svc(await serviceAccountToken(request));
    tenantAdmin = bearer(await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY));
    foreignDept = await createDepartment(request, svcHeaders, 't1101-xt');
    ownDept = await createDepartment(request, tenantAdmin, 't1101-own');
  });

  test.afterAll(async ({ request }) => {
    await deleteDepartment(request, svcHeaders, foreignDept);
    await deleteDepartment(request, tenantAdmin, ownDept);
  });

  test('PATCH of another tenant`s department is 404, like an unknown id, and changes nothing', async ({ request }) => {
    const before = await departmentVersion(request, svcHeaders, foreignDept);

    const foreign = await request.patch(departmentSummaryTrigger(foreignDept), {
      headers: ifMatch(tenantAdmin, before),
      data: { summaryTrigger: 'AUTO_ON_STOP' },
    });
    const unknown = await request.patch(departmentSummaryTrigger(UNKNOWN_ID), {
      headers: ifMatch(tenantAdmin, before),
      data: { summaryTrigger: 'AUTO_ON_STOP' },
    });
    expect(foreign.status(), await foreign.text()).toBe(404);
    expect(unknown.status()).toBe(404);

    const read = await request.get(`/api/v1/admin/departments/${foreignDept}`, { headers: svcHeaders });
    const body = (await read.json()) as { version: number; summaryTrigger?: string | null };
    expect(body.version, 'a refused write must not bump the foreign row').toBe(before);
    expect(body.summaryTrigger ?? null).toBeNull();
  });

  test('If-Match is required (428), drift is 412, a fresh version writes and null clears', async ({ request }) => {
    const version = await departmentVersion(request, tenantAdmin, ownDept);

    const missing = await request.patch(departmentSummaryTrigger(ownDept), { headers: tenantAdmin, data: { summaryTrigger: 'AUTO_ON_STOP' } });
    expect(missing.status(), await missing.text()).toBe(428);

    const drifted = await request.patch(departmentSummaryTrigger(ownDept), {
      headers: ifMatch(tenantAdmin, version + 100),
      data: { summaryTrigger: 'AUTO_ON_STOP' },
    });
    expect(drifted.status(), await drifted.text()).toBe(412);

    const written = await setDepartmentSummaryTrigger(request, tenantAdmin, ownDept, 'AUTO_ON_STOP');
    expect(written.status(), await written.text()).toBe(200);
    expect(((await written.json()) as { summaryTrigger: string }).summaryTrigger).toBe('AUTO_ON_STOP');

    const cleared = await setDepartmentSummaryTrigger(request, tenantAdmin, ownDept, null);
    expect(cleared.status(), await cleared.text()).toBe(200);
    expect(((await cleared.json()) as { summaryTrigger: string | null }).summaryTrigger).toBeNull();
  });

  test('the body admits only summaryTrigger: another Department field is 400', async ({ request }) => {
    const version = await departmentVersion(request, tenantAdmin, ownDept);
    const res = await request.patch(departmentSummaryTrigger(ownDept), {
      headers: ifMatch(tenantAdmin, version),
      data: { summaryTrigger: 'MANUAL', name: 'renamed-through-the-narrow-route' },
    });
    expect(res.status(), await res.text()).toBe(400);
    const bad = await request.patch(departmentSummaryTrigger(ownDept), {
      headers: ifMatch(tenantAdmin, version),
      data: { summaryTrigger: 'SOMETIMES' },
    });
    expect(bad.status()).toBe(400);
  });

  test('the tenant route addresses only the caller`s tenant: no tenantId/scope/key is accepted and another tenant is untouched', async ({
    request,
  }) => {
    const arcaaiBefore = await request.get(SUMMARY_TRIGGER_SETTING, { headers: svcHeaders });
    expect(arcaaiBefore.status(), await arcaaiBefore.text()).toBe(200);
    const before = (await arcaaiBefore.json()) as { mode: string; source: string; version: number };

    for (const extra of [{ tenantId: '50000000-0000-0000-0000-000000000001' }, { scope: 'system' }, { key: 'consultation.summaryTrigger' }]) {
      const res = await request.put(SUMMARY_TRIGGER_SETTING, { headers: tenantAdmin, data: { mode: 'manual', ...extra } });
      expect(res.status(), `body ${JSON.stringify(extra)}: ${await res.text()}`).toBe(400);
    }

    // The default value only: this changes nothing any parallel spec can observe.
    const current = await request.get(SUMMARY_TRIGGER_SETTING, { headers: tenantAdmin });
    const currentBody = (await current.json()) as { version: number };
    const put = await request.put(SUMMARY_TRIGGER_SETTING, {
      headers: currentBody.version > 0 ? ifMatch(tenantAdmin, currentBody.version) : tenantAdmin,
      data: { mode: 'manual' },
    });
    expect(put.status(), await put.text()).toBe(200);
    try {
      const arcaaiAfter = (await (await request.get(SUMMARY_TRIGGER_SETTING, { headers: svcHeaders })).json()) as typeof before;
      expect(arcaaiAfter, 'another tenant`s effective value and row version must not move').toEqual(before);
    } finally {
      const reset = await request.delete(SUMMARY_TRIGGER_SETTING, { headers: tenantAdmin });
      expect(reset.status(), await reset.text()).toBe(200);
    }
  });
});
