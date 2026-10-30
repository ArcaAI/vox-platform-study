/**
 * TASK-1102 T13 — cross-tenant probes on every new by-id / by-scope route (AC-13, AC-14).
 *
 * Posture under test (rule 05, 404-over-403): another tenant's assignment, house style, workflow
 * assignment, department, doctor or consultation is indistinguishable from one that does not
 * exist — 404, never 403 — and a refused write leaves the foreign row untouched.
 *
 * ─── Shape (mirrors tenant-bucket-cross-tenant.spec.ts) ────────────────────
 *   · The ArcaAI service account (tenant ArcaAI, bound at exchange) creates the FOREIGN rows on a
 *     fresh ArcaAI department, so no seeded ArcaAI configuration is touched.
 *   · Global callers probe them: the tenant-admin JWT for the admin plane, the super-admin JWT
 *     with Global as its working tenant, and the seeded Global doctor for the self-service plane.
 *   · The reverse direction: the service account probes Global's seeded consultation and doctor.
 *   · Each probe is paired with a probe of an UNKNOWN id where that makes the parity explicit.
 *
 * Fixtures removed in afterAll through the same service account (API only).
 *
 * Run (stack up and seeded):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1102-personalization-cross-tenant
 */
import { test, expect } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS } from '../../../../tests/helpers';
import {
  ARCAAI_DOCTOR,
  CONSULTATION_ARCAAI,
  CONSULTATION_GLOBAL,
  CORE_PALETTE,
  TENANT_ARCAAI,
  UNKNOWN_ID,
  bearer,
  codeOf,
  coreWorkflowAssignments,
  createDepartment,
  deleteDepartment,
  deleteVersioned,
  ifMatch,
  login,
  servableSlugs,
  serviceAccountToken,
  svc,
  type Headers,
} from './helpers/task-1102.helper';

const ASSIGNMENTS = '/api/v1/admin/document-template-assignments';
const MY_BINDINGS = '/api/v1/users/me/document-template-assignments';
const HOUSE_STYLES = '/api/v1/admin/dna-writing-styles/house-styles';
const WORKFLOW_ASSIGNMENTS = '/api/v1/admin/workflow-assignments';
const CONSULTATION_READS = ['document-template', 'document-templates/selectable', 'writing-style'] as const;

interface Versioned {
  id: string;
  version: number;
}

test.describe.configure({ mode: 'default' });

test.describe('TASK-1102 T13 — personalization cross-tenant (404, never 403)', () => {
  let svcHeaders: Headers;
  let tenantAdmin: Headers;
  let superAdmin: Headers;
  let globalDoctor: Headers;

  // Foreign (ArcaAI) fixtures
  let foreignDept: string;
  let foreignAssignment: Versioned;
  let foreignHouseStyle: Versioned;
  let foreignWorkflowAssignment: Versioned | undefined;
  let globalSlug: string;

  test.beforeAll(async ({ request }) => {
    test.setTimeout(120_000);
    svcHeaders = svc(await serviceAccountToken(request));
    tenantAdmin = bearer(await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password));
    superAdmin = bearer(await login(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, DEFAULT_TENANT_KEY));
    globalDoctor = bearer(await login(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password));

    foreignDept = await createDepartment(request, svcHeaders, 't1102-xt');
    const arcaaiSlugs = await servableSlugs(request, svcHeaders);
    expect(arcaaiSlugs.length, 'ArcaAI must serve a document template').toBeGreaterThan(0);
    globalSlug = (await servableSlugs(request, tenantAdmin))[0];
    expect(globalSlug, 'Global must serve a document template').toBeTruthy();

    const assignment = await request.post(ASSIGNMENTS, {
      headers: svcHeaders,
      data: { scope: 'DEPARTMENT', scopeId: foreignDept, visitTypeKey: 'new-visit', documentTemplateSlug: arcaaiSlugs[0] },
    });
    expect(assignment.status(), `foreign assignment: ${await assignment.text()}`).toBe(201);
    foreignAssignment = await assignment.json();

    const style = await request.post(HOUSE_STYLES, {
      headers: svcHeaders,
      data: {
        scope: 'DEPARTMENT',
        departmentId: foreignDept,
        name: 'T1102 foreign house style',
        styleText: 'ArcaAI-only text, never readable from Global.',
      },
    });
    expect(style.status(), `foreign house style: ${await style.text()}`).toBe(201);
    foreignHouseStyle = await style.json();

    // A workflow slug ArcaAI publishes on the core palette: the one its tenant row names.
    const tenantRow = (await coreWorkflowAssignments(request, svcHeaders)).find((row) => row.scope === 'TENANT');
    if (tenantRow) {
      const wf = await request.post(WORKFLOW_ASSIGNMENTS, {
        headers: svcHeaders,
        data: {
          scope: 'DEPARTMENT',
          scopeId: foreignDept,
          paletteKey: CORE_PALETTE,
          workflowDefinitionSlug: tenantRow.workflowDefinitionSlug,
          reason: 'TASK-1102 e2e',
        },
      });
      expect(wf.status(), `foreign workflow assignment: ${await wf.text()}`).toBe(201);
      foreignWorkflowAssignment = await wf.json();
    }
  });

  test.afterAll(async ({ request }) => {
    if (foreignWorkflowAssignment) await deleteVersioned(request, svcHeaders, `${WORKFLOW_ASSIGNMENTS}/${foreignWorkflowAssignment.id}`);
    if (foreignHouseStyle) await deleteVersioned(request, svcHeaders, `${HOUSE_STYLES}/${foreignHouseStyle.id}`);
    if (foreignAssignment) await deleteVersioned(request, svcHeaders, `${ASSIGNMENTS}/${foreignAssignment.id}`);
    await deleteDepartment(request, svcHeaders, foreignDept);
  });

  // ─── admin/document-template-assignments ──────────────────────────────────

  test.describe('document-template assignments', () => {
    test('GET, PATCH and DELETE of a foreign assignment are 404 for a Global tenant admin, like an unknown id', async ({ request }) => {
      const url = `${ASSIGNMENTS}/${foreignAssignment.id}`;
      expect((await request.get(url, { headers: tenantAdmin })).status()).toBe(404);
      expect((await request.get(`${ASSIGNMENTS}/${UNKNOWN_ID}`, { headers: tenantAdmin })).status()).toBe(404);

      const patch = await request.patch(url, {
        headers: ifMatch(tenantAdmin, foreignAssignment.version),
        data: { documentTemplateSlug: globalSlug },
      });
      expect(patch.status()).toBe(404);

      const del = await request.delete(url, { headers: ifMatch(tenantAdmin, foreignAssignment.version) });
      expect(del.status()).toBe(404);

      // The refused writes changed nothing on the owner's side.
      const owner = await request.get(url, { headers: svcHeaders });
      expect(owner.status()).toBe(200);
      expect((await owner.json()) as Versioned).toMatchObject({ id: foreignAssignment.id, version: foreignAssignment.version });
    });

    test('a super admin whose working tenant is Global gets 404 too', async ({ request }) => {
      expect((await request.get(`${ASSIGNMENTS}/${foreignAssignment.id}`, { headers: superAdmin })).status()).toBe(404);
    });

    test('the foreign row never appears in a Global list', async ({ request }) => {
      const res = await request.get(ASSIGNMENTS, { headers: tenantAdmin });
      expect(res.status()).toBe(200);
      const rows = (await res.json()) as Array<{ id: string; tenantId: string }>;
      expect(rows.map((row) => row.id)).not.toContain(foreignAssignment.id);
      expect(rows.every((row) => row.tenantId !== TENANT_ARCAAI)).toBe(true);
    });

    test('resolve with a foreign department or a foreign doctor is 404', async ({ request }) => {
      const byDept = await request.get(`${ASSIGNMENTS}/resolve?departmentId=${foreignDept}&visitTypeKey=new-visit`, { headers: tenantAdmin });
      expect(byDept.status()).toBe(404);
      const byDoctor = await request.get(`${ASSIGNMENTS}/resolve?doctorId=${ARCAAI_DOCTOR}`, { headers: tenantAdmin });
      expect(byDoctor.status()).toBe(404);
    });

    test('creating a row for a foreign department or a foreign doctor is 404', async ({ request }) => {
      const dept = await request.post(ASSIGNMENTS, {
        headers: tenantAdmin,
        data: { scope: 'DEPARTMENT', scopeId: foreignDept, documentTemplateSlug: globalSlug },
      });
      expect(dept.status()).toBe(404);
      const doctor = await request.post(ASSIGNMENTS, {
        headers: tenantAdmin,
        data: { scope: 'DOCTOR', scopeId: ARCAAI_DOCTOR, documentTemplateSlug: globalSlug },
      });
      expect(doctor.status()).toBe(404);
    });
  });

  // ─── admin/dna-writing-styles/house-styles ────────────────────────────────

  test.describe('house styles', () => {
    test('GET (with and without content), PATCH, activate and DELETE of a foreign house style are 404', async ({ request }) => {
      const url = `${HOUSE_STYLES}/${foreignHouseStyle.id}`;
      expect((await request.get(url, { headers: tenantAdmin })).status()).toBe(404);
      const content = await request.get(`${url}?include=content`, { headers: tenantAdmin });
      expect(content.status()).toBe(404);
      expect(await content.text()).not.toContain('ArcaAI-only text');
      expect((await request.get(`${HOUSE_STYLES}/${UNKNOWN_ID}`, { headers: tenantAdmin })).status()).toBe(404);

      const patch = await request.patch(url, { headers: ifMatch(tenantAdmin, foreignHouseStyle.version), data: { name: 'hijacked' } });
      expect(patch.status()).toBe(404);
      const activate = await request.post(`${url}/activate`, { headers: ifMatch(tenantAdmin, foreignHouseStyle.version) });
      expect(activate.status()).toBe(404);
      const del = await request.delete(url, { headers: ifMatch(tenantAdmin, foreignHouseStyle.version) });
      expect(del.status()).toBe(404);

      const owner = await request.get(url, { headers: svcHeaders });
      expect(owner.status()).toBe(200);
      expect((await owner.json()) as Record<string, unknown>).toMatchObject({
        version: foreignHouseStyle.version,
        isActive: false,
        name: 'T1102 foreign house style',
      });
    });

    test('creating a house style for a foreign department is 404', async ({ request }) => {
      const res = await request.post(HOUSE_STYLES, {
        headers: tenantAdmin,
        data: { scope: 'DEPARTMENT', departmentId: foreignDept, name: 'T1102 refused' },
      });
      expect(res.status()).toBe(404);
    });
  });

  // ─── admin/workflow-assignments ───────────────────────────────────────────

  test.describe('workflow assignments', () => {
    test('a default swap, GET and DELETE on a foreign workflow assignment are 404', async ({ request }) => {
      test.skip(!foreignWorkflowAssignment, 'ArcaAI has no tenant-tier core workflow to build the foreign row from');
      const url = `${WORKFLOW_ASSIGNMENTS}/${foreignWorkflowAssignment!.id}`;
      expect((await request.patch(`${url}/default`, { headers: ifMatch(tenantAdmin, foreignWorkflowAssignment!.version) })).status()).toBe(404);
      expect((await request.patch(`${WORKFLOW_ASSIGNMENTS}/${UNKNOWN_ID}/default`, { headers: ifMatch(tenantAdmin, 1) })).status()).toBe(404);
      expect((await request.get(url, { headers: tenantAdmin })).status()).toBe(404);
      expect((await request.delete(url, { headers: ifMatch(tenantAdmin, foreignWorkflowAssignment!.version) })).status()).toBe(404);

      const owner = await request.get(url, { headers: svcHeaders });
      expect(owner.status()).toBe(200);
      expect((await owner.json()) as Record<string, unknown>).toMatchObject({ version: foreignWorkflowAssignment!.version, isDefault: true });
    });

    test('adding a workflow to a foreign department’s set is 404', async ({ request }) => {
      const res = await request.post(WORKFLOW_ASSIGNMENTS, {
        headers: tenantAdmin,
        data: {
          scope: 'DEPARTMENT',
          scopeId: foreignDept,
          paletteKey: CORE_PALETTE,
          workflowDefinitionSlug: 'general-medicine-consultation',
          reason: 'TASK-1102 e2e',
        },
      });
      expect(res.status()).toBe(404);
    });
  });

  // ─── users/me/document-template-assignments ───────────────────────────────

  test.describe('self-service bindings', () => {
    test('a foreign departmentId answers exactly like an unknown one, never 403', async ({ request }) => {
      // The membership check runs on the caller's OWN departments, so a foreign department and a
      // department that does not exist are the same refusal (today 400 DEPARTMENT_NOT_ASSIGNED);
      // what must hold is that the answer discloses nothing about the other tenant.
      const foreign = await request.get(`${MY_BINDINGS}?departmentId=${foreignDept}`, { headers: globalDoctor });
      const unknown = await request.get(`${MY_BINDINGS}?departmentId=${UNKNOWN_ID}`, { headers: globalDoctor });
      expect(foreign.status()).not.toBe(403);
      expect(foreign.status()).toBeGreaterThanOrEqual(400);
      expect(foreign.status()).toBe(unknown.status());
      expect(await codeOf(foreign)).toBe(await codeOf(unknown));
    });

    test('a service account naming a clinician of another tenant is 404', async ({ request }) => {
      const res = await request.get(`${MY_BINDINGS}?clinicianUserId=${SEEDED_USERS.doctor.id}`, { headers: svcHeaders });
      expect(res.status()).toBe(404);
      const write = await request.put(`${MY_BINDINGS}/new-visit?clinicianUserId=${SEEDED_USERS.doctor.id}`, {
        headers: svcHeaders,
        data: { documentTemplateSlug: globalSlug },
      });
      expect(write.status()).toBe(404);
    });
  });

  // ─── consultation personalization reads ──────────────────────────────────

  test.describe('consultation reads', () => {
    for (const path of CONSULTATION_READS) {
      test(`GET consultations/:id/${path} on a foreign consultation is 404 (Global tenant admin, Global doctor, service account)`, async ({
        request,
      }) => {
        expect((await request.get(`/api/v1/consultations/${CONSULTATION_ARCAAI}/${path}`, { headers: tenantAdmin })).status()).toBe(404);
        expect((await request.get(`/api/v1/consultations/${CONSULTATION_ARCAAI}/${path}`, { headers: globalDoctor })).status()).toBe(404);
        expect((await request.get(`/api/v1/consultations/${CONSULTATION_GLOBAL}/${path}`, { headers: svcHeaders })).status()).toBe(404);
        expect((await request.get(`/api/v1/consultations/${UNKNOWN_ID}/${path}`, { headers: tenantAdmin })).status()).toBe(404);
      });
    }

    test('summary/async with a template choice on a foreign consultation is 404', async ({ request }) => {
      const res = await request.post(`/api/v1/consultations/${CONSULTATION_ARCAAI}/summary/async`, {
        headers: globalDoctor,
        data: { documentTemplateSlug: globalSlug },
      });
      expect(res.status()).toBe(404);
    });
  });
});
