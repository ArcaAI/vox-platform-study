/**
 * TASK-1102 T12 — tiered personalization, DEPTH (AC-7, AC-10, AC-11, AC-12, AC-13, AC-14).
 *
 * The route-level authorization breadth of every new route comes from the generated matrix
 * (`task-776-route-authz-matrix.spec.ts`). This spec covers what the matrix cannot express: the
 * coded refusals, the If-Match chain, the department-admin split gate, the effective department
 * at open, workflow sets with one default, and the provenance-only reads.
 *
 * ─── Credential classes ────────────────────────────────────────────────────
 *   super-admin JWT  — `super_admin` logged into `__GLOBAL__` (working tenant Global)
 *   tenant-admin JWT — `tenant_admin`, Global
 *   API key          — `SEEDED_API_KEY` (bound to the Global `doctor`, day-one SDK scopes)
 *   service account  — the seeded ArcaAI account (tenant ArcaAI, bound at exchange)
 *
 * ─── Fixtures created at runtime (removed in afterAll, API only) ──────────
 *   D1, D2      — two fresh Global departments, so nothing here changes a seeded department;
 *   doctor      — a fresh Global DOCTOR, primary D1, also a member of D2;
 *   deptAdmin   — a fresh Global DOCTOR in D1 holding DEPARTMENT_ADMIN for D1 only
 *                 (`scopeOverrides.departmentIds`): the seed ships the role and its policy but no
 *                 user holding it, and a throwaway user keeps the seeded doctors' abilities intact
 *                 for the specs running beside this one;
 *   ArcaAI D    — one fresh ArcaAI department, for the service account's write round trip.
 * Every row a test writes is removed by that test (try/finally).
 *
 * Tests run in the file's default order within one worker (`mode: 'default'`): each test is
 * self-contained, so a failure re-runs `beforeAll` on a fresh worker rather than skipping the rest.
 *
 * Run (stack up and seeded):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1102-personalization
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_API_KEY, SEEDED_USERS } from '../../../../tests/helpers';
import {
  ARCAAI_DOCTOR,
  ARCAAI_DOCTOR_SURG,
  ARCAAI_GEN,
  ARCAAI_ORTH,
  ARCAAI_SURG,
  CORE_PALETTE,
  GLOBAL_OPD,
  RESOLVED_FROM,
  RESOLVED_VIA,
  TENANT_ARCAAI,
  TEST_PASSWORD,
  UNKNOWN_ID,
  UNSERVABLE_SLUG,
  WRITING_STYLE_KEYS,
  addDepartmentMembership,
  apiKey,
  bearer,
  codeOf,
  coreWorkflowAssignments,
  createDepartment,
  createDoctor,
  deleteDepartment,
  deleteUser,
  deleteVersioned,
  grantDepartmentAdmin,
  ifMatch,
  login,
  openConsultation,
  publishedCoreWorkflowSlugs,
  servableSlugs,
  serviceAccountToken,
  svc,
  uniquePatientId,
  type Headers,
} from './helpers/task-1102.helper';
import { addCaseNote, startAndStop } from './helpers/summary-trigger.helper';

const ASSIGNMENTS = '/api/v1/admin/document-template-assignments';
const MY_BINDINGS = '/api/v1/users/me/document-template-assignments';
const HOUSE_STYLES = '/api/v1/admin/dna-writing-styles/house-styles';
const WORKFLOW_ASSIGNMENTS = '/api/v1/admin/workflow-assignments';
const OPEN = '/api/v1/consultations/open';
const CONSULTATION = (id: string) => `/api/v1/consultations/${id}`;

interface AssignmentBody {
  id: string;
  tenantId: string;
  scope: string;
  scopeId: string | null;
  departmentId: string | null;
  visitTypeKey: string;
  documentTemplateSlug: string;
  version: number;
}

test.describe.configure({ mode: 'default' });

test.describe('TASK-1102 T12 — personalization depth', () => {
  // Credentials
  let superAdmin: Headers;
  let tenantAdmin: Headers;
  let svcHeaders: Headers;
  let doctor: Headers;
  let deptAdmin: Headers;
  let nurse: Headers;
  let seededDoctor: Headers;
  const key = apiKey(SEEDED_API_KEY);

  // Fixtures
  let d1: string;
  let d2: string;
  let doctorId: string;
  let deptAdminId: string;
  let deptAdminRoleAssignmentId: string;
  let arcaaiDept: string;
  let globalSlugs: string[];
  let arcaaiSlugs: string[];

  test.beforeAll(async ({ request }) => {
    test.setTimeout(120_000);
    const saToken = await login(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, DEFAULT_TENANT_KEY);
    superAdmin = bearer(saToken);
    tenantAdmin = bearer(await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password));
    nurse = bearer(await login(request, SEEDED_USERS.nurse.username, SEEDED_USERS.nurse.password));
    seededDoctor = bearer(await login(request, SEEDED_USERS.doctor.username, SEEDED_USERS.doctor.password));
    svcHeaders = svc(await serviceAccountToken(request));

    d1 = await createDepartment(request, tenantAdmin, 't1102-d1');
    d2 = await createDepartment(request, tenantAdmin, 't1102-d2');

    const doc = await createDoctor(request, saToken, d1, 'doc');
    doctorId = doc.id;
    await addDepartmentMembership(request, superAdmin, doctorId, d2);
    doctor = bearer(await login(request, doc.username, TEST_PASSWORD));

    const admin = await createDoctor(request, saToken, d1, 'dadm');
    deptAdminId = admin.id;
    deptAdminRoleAssignmentId = await grantDepartmentAdmin(request, superAdmin, deptAdminId, [d1]);
    // Logged in AFTER the grant, so the session is built from the final role set.
    deptAdmin = bearer(await login(request, admin.username, TEST_PASSWORD));

    arcaaiDept = await createDepartment(request, svcHeaders, 't1102-svc');

    globalSlugs = await servableSlugs(request, tenantAdmin);
    arcaaiSlugs = await servableSlugs(request, svcHeaders);
    expect(globalSlugs.length, 'Global must serve at least one document template').toBeGreaterThan(0);
    expect(arcaaiSlugs.length, 'ArcaAI must serve at least one document template').toBeGreaterThan(0);
  });

  test.afterAll(async ({ request }) => {
    await deleteUser(request, superAdmin, deptAdminId, deptAdminRoleAssignmentId);
    await deleteUser(request, superAdmin, doctorId);
    await deleteDepartment(request, tenantAdmin, d1);
    await deleteDepartment(request, tenantAdmin, d2);
    await deleteDepartment(request, svcHeaders, arcaaiDept);
  });

  const slugA = () => globalSlugs[0];
  const slugB = () => globalSlugs[1] ?? globalSlugs[0];

  async function createAssignment(request: APIRequestContext, headers: Headers, data: Record<string, unknown>) {
    return request.post(ASSIGNMENTS, { headers, data });
  }

  // ═══ 1. admin/document-template-assignments ═══════════════════════════════════════════════

  test.describe('admin/document-template-assignments', () => {
    test('tenant admin: CRUD round trip with ETag/If-Match (428 without, 412 when stale) and 409 on a duplicate', async ({ request }) => {
      let created: AssignmentBody | undefined;
      try {
        await test.step('create a DEPARTMENT row', async () => {
          const res = await createAssignment(request, tenantAdmin, {
            scope: 'DEPARTMENT',
            scopeId: d1,
            visitTypeKey: 'new-visit',
            documentTemplateSlug: slugA(),
          });
          expect(res.status(), await res.text()).toBe(201);
          created = (await res.json()) as AssignmentBody;
          expect(created).toMatchObject({
            scope: 'DEPARTMENT',
            scopeId: d1,
            departmentId: null,
            visitTypeKey: 'new-visit',
            documentTemplateSlug: slugA(),
          });
          expect(typeof created.id).toBe('string');
          expect(created.version).toBeGreaterThanOrEqual(1);
        });

        await test.step('a second live row for the same key is 409', async () => {
          const res = await createAssignment(request, tenantAdmin, {
            scope: 'DEPARTMENT',
            scopeId: d1,
            visitTypeKey: 'new-visit',
            documentTemplateSlug: slugA(),
          });
          expect(res.status()).toBe(409);
          expect(await codeOf(res)).toBe('DOCUMENT_TEMPLATE_ASSIGNMENT_EXISTS');
        });

        await test.step('GET by id and in the filtered list', async () => {
          const one = await request.get(`${ASSIGNMENTS}/${created!.id}`, { headers: tenantAdmin });
          expect(one.status()).toBe(200);
          expect(((await one.json()) as AssignmentBody).id).toBe(created!.id);

          const list = await request.get(`${ASSIGNMENTS}?scope=DEPARTMENT&scopeId=${d1}`, { headers: tenantAdmin });
          expect(list.status()).toBe(200);
          const rows = (await list.json()) as AssignmentBody[];
          expect(rows.map((row) => row.id)).toContain(created!.id);
          expect(rows.every((row) => row.scopeId === d1)).toBe(true);
        });

        await test.step('PATCH without If-Match is 428', async () => {
          const res = await request.patch(`${ASSIGNMENTS}/${created!.id}`, { headers: tenantAdmin, data: { documentTemplateSlug: slugB() } });
          expect(res.status()).toBe(428);
          expect(await codeOf(res)).toBe('HTTP.PRECONDITION_REQUIRED');
        });

        const original = created!.version;
        await test.step('PATCH with the current version succeeds and bumps the version', async () => {
          // Re-point at a DIFFERENT slug when the tenant serves two; with one, the same-slug PATCH
          // is a no-op 200, and the stale check below still holds (it runs before the no-op).
          const res = await request.patch(`${ASSIGNMENTS}/${created!.id}`, {
            headers: ifMatch(tenantAdmin, original),
            data: { documentTemplateSlug: slugB() },
          });
          expect(res.status(), await res.text()).toBe(200);
          const body = (await res.json()) as AssignmentBody;
          expect(body.documentTemplateSlug).toBe(slugB());
          if (slugB() !== slugA()) expect(body.version).toBeGreaterThan(original);
          created = body;
        });

        await test.step('PATCH with a stale version is 412', async () => {
          const stale = slugB() !== slugA() ? original : created!.version + 1;
          const res = await request.patch(`${ASSIGNMENTS}/${created!.id}`, {
            headers: ifMatch(tenantAdmin, stale),
            data: { documentTemplateSlug: slugA() },
          });
          expect(res.status()).toBe(412);
          expect(await codeOf(res)).toBe('PERSISTENCE.CONCURRENCY_CONFLICT');
        });

        await test.step('DELETE without If-Match is 428, with it 200, then GET is 404', async () => {
          const bare = await request.delete(`${ASSIGNMENTS}/${created!.id}`, { headers: tenantAdmin });
          expect(bare.status()).toBe(428);

          const res = await request.delete(`${ASSIGNMENTS}/${created!.id}`, { headers: ifMatch(tenantAdmin, created!.version) });
          expect(res.status(), await res.text()).toBe(200);

          const gone = await request.get(`${ASSIGNMENTS}/${created!.id}`, { headers: tenantAdmin });
          expect(gone.status()).toBe(404);
          created = undefined;
        });
      } finally {
        if (created) await deleteVersioned(request, tenantAdmin, `${ASSIGNMENTS}/${created.id}`);
      }
    });

    test('validation: 400 DOCUMENT_TEMPLATE_NOT_SERVABLE, VISIT_TYPE_INVALID, ASSIGNMENT_KEY_INVALID and a whitelist violation', async ({
      request,
    }) => {
      const notServable = await createAssignment(request, tenantAdmin, {
        scope: 'DEPARTMENT',
        scopeId: d1,
        visitTypeKey: 'revisit',
        documentTemplateSlug: UNSERVABLE_SLUG,
      });
      expect(notServable.status()).toBe(400);
      expect(await codeOf(notServable)).toBe('DOCUMENT_TEMPLATE_NOT_SERVABLE');

      const badVisit = await createAssignment(request, tenantAdmin, {
        scope: 'DEPARTMENT',
        scopeId: d1,
        visitTypeKey: 'bogus-visit',
        documentTemplateSlug: slugA(),
      });
      expect(badVisit.status()).toBe(400);
      expect(await codeOf(badVisit)).toBe('VISIT_TYPE_INVALID');

      const badShape = await createAssignment(request, tenantAdmin, { scope: 'TENANT', scopeId: d1, documentTemplateSlug: slugA() });
      expect(badShape.status()).toBe(400);
      expect(await codeOf(badShape)).toBe('ASSIGNMENT_KEY_INVALID');

      const unknownField = await createAssignment(request, tenantAdmin, {
        scope: 'DEPARTMENT',
        scopeId: d1,
        documentTemplateSlug: slugA(),
        sneaky: true,
      });
      expect(unknownField.status()).toBe(400);

      const doctorOutsideDepartment = await createAssignment(request, tenantAdmin, {
        scope: 'DOCTOR',
        scopeId: doctorId,
        departmentId: GLOBAL_OPD,
        documentTemplateSlug: slugA(),
      });
      expect(doctorOutsideDepartment.status()).toBe(400);
      expect(await codeOf(doctorOutsideDepartment)).toBe('DEPARTMENT_NOT_ASSIGNED');
    });

    test('GET resolve returns resolvedFrom, resolvedVia and matchedDepartmentId for the matched tier', async ({ request }) => {
      const res = await createAssignment(request, tenantAdmin, {
        scope: 'DEPARTMENT',
        scopeId: d2,
        visitTypeKey: 'revisit',
        documentTemplateSlug: slugA(),
      });
      expect(res.status(), await res.text()).toBe(201);
      const row = (await res.json()) as AssignmentBody;
      try {
        const resolved = await request.get(`${ASSIGNMENTS}/resolve?departmentId=${d2}&visitTypeKey=revisit`, { headers: tenantAdmin });
        expect(resolved.status(), await resolved.text()).toBe(200);
        const body = (await resolved.json()) as Record<string, unknown>;
        expect(body).toMatchObject({
          slug: slugA(),
          resolvedFrom: 'department',
          resolvedVia: 'binding',
          matchedVisitTypeKey: 'revisit',
          matchedDepartmentId: d2,
          visitTypeKey: 'revisit',
        });
        expect(typeof body.enforced).toBe('boolean');

        // The same dry run as the super admin (working tenant Global) answers identically.
        const asSuper = await request.get(`${ASSIGNMENTS}/resolve?departmentId=${d2}&visitTypeKey=revisit`, { headers: superAdmin });
        expect(asSuper.status()).toBe(200);
        expect((await asSuper.json()) as Record<string, unknown>).toMatchObject({ resolvedFrom: 'department', matchedDepartmentId: d2 });

        // A department with no row falls through to a lower tier — never 'department'.
        const fallthrough = await request.get(`${ASSIGNMENTS}/resolve?departmentId=${d1}&visitTypeKey=revisit`, { headers: tenantAdmin });
        expect(fallthrough.status()).toBe(200);
        const lower = (await fallthrough.json()) as { resolvedFrom: string; resolvedVia: string };
        expect(RESOLVED_FROM).toContain(lower.resolvedFrom);
        expect(RESOLVED_VIA).toContain(lower.resolvedVia);
        expect(['explicit', 'doctor', 'department']).not.toContain(lower.resolvedFrom);

        const badVisit = await request.get(`${ASSIGNMENTS}/resolve?visitTypeKey=bogus-visit`, { headers: tenantAdmin });
        expect(badVisit.status()).toBe(400);
        expect(await codeOf(badVisit)).toBe('VISIT_TYPE_INVALID');
      } finally {
        await deleteVersioned(request, tenantAdmin, `${ASSIGNMENTS}/${row.id}`);
      }
    });

    test('super-admin JWT (working tenant Global) lists only Global assignments', async ({ request }) => {
      const res = await request.get(ASSIGNMENTS, { headers: superAdmin });
      expect(res.status()).toBe(200);
      const rows = (await res.json()) as AssignmentBody[];
      expect(Array.isArray(rows)).toBe(true);
      for (const row of rows) expect(row.tenantId).not.toBe(TENANT_ARCAAI);
    });

    test('an API key is 403 (@ForbidApiKey), whatever its scopes', async ({ request }) => {
      expect((await request.get(ASSIGNMENTS, { headers: key })).status()).toBe(403);
      expect((await request.get(`${ASSIGNMENTS}/resolve`, { headers: key })).status()).toBe(403);
      const write = await createAssignment(request, key, { scope: 'DEPARTMENT', scopeId: d1, documentTemplateSlug: slugA() });
      expect(write.status()).toBe(403);
    });

    test('a service account with svc:admin:document-template:manage gets 2xx (list, resolve, create, delete)', async ({ request }) => {
      const list = await request.get(ASSIGNMENTS, { headers: svcHeaders });
      expect(list.status()).toBe(200);

      const resolved = await request.get(`${ASSIGNMENTS}/resolve?departmentId=${ARCAAI_GEN}&visitTypeKey=new-visit`, { headers: svcHeaders });
      expect(resolved.status(), await resolved.text()).toBe(200);

      const created = await createAssignment(request, svcHeaders, {
        scope: 'DEPARTMENT',
        scopeId: arcaaiDept,
        visitTypeKey: 'new-visit',
        documentTemplateSlug: arcaaiSlugs[0],
      });
      expect(created.status(), await created.text()).toBe(201);
      const row = (await created.json()) as AssignmentBody;
      expect(row.tenantId).toBe(TENANT_ARCAAI);
      const removed = await request.delete(`${ASSIGNMENTS}/${row.id}`, { headers: ifMatch(svcHeaders, row.version) });
      expect(removed.status(), await removed.text()).toBe(200);
    });

    test('a doctor JWT (no manage ability) is 403', async ({ request }) => {
      expect((await request.get(ASSIGNMENTS, { headers: doctor })).status()).toBe(403);
    });
  });

  // ═══ 2. users/me/document-template-assignments ═══════════════════════════════════════════

  test.describe('users/me/document-template-assignments', () => {
    test('a doctor JWT sets, reads and clears its own general binding (If-Match on replace and delete)', async ({ request }) => {
      let version: number | undefined;
      try {
        await test.step('PUT creates without a precondition', async () => {
          const res = await request.put(`${MY_BINDINGS}/new-visit`, { headers: doctor, data: { documentTemplateSlug: slugA() } });
          expect(res.status(), await res.text()).toBe(200);
          const body = (await res.json()) as Record<string, unknown>;
          expect(body).toMatchObject({ clinicianUserId: doctorId, departmentId: null, visitTypeKey: 'new-visit', documentTemplateSlug: slugA() });
          version = body.version as number;
        });

        await test.step('GET one and GET the list', async () => {
          const one = await request.get(`${MY_BINDINGS}/new-visit`, { headers: doctor });
          expect(one.status()).toBe(200);
          expect(((await one.json()) as { documentTemplateSlug: string }).documentTemplateSlug).toBe(slugA());

          const list = await request.get(MY_BINDINGS, { headers: doctor });
          expect(list.status()).toBe(200);
          const rows = (await list.json()) as Array<{ clinicianUserId: string; visitTypeKey: string }>;
          expect(rows.some((row) => row.visitTypeKey === 'new-visit')).toBe(true);
          expect(rows.every((row) => row.clinicianUserId === doctorId)).toBe(true);
        });

        await test.step('replacing an existing binding without If-Match is 428', async () => {
          const res = await request.put(`${MY_BINDINGS}/new-visit`, { headers: doctor, data: { documentTemplateSlug: slugB() } });
          expect(res.status()).toBe(428);
        });

        await test.step('DELETE with If-Match clears it; the binding is then 404', async () => {
          const res = await request.delete(`${MY_BINDINGS}/new-visit`, { headers: ifMatch(doctor, version!) });
          expect(res.status(), await res.text()).toBe(200);
          version = undefined;
          expect((await request.get(`${MY_BINDINGS}/new-visit`, { headers: doctor })).status()).toBe(404);
        });
      } finally {
        if (version !== undefined) await request.delete(`${MY_BINDINGS}/new-visit`, { headers: ifMatch(doctor, version) }).catch(() => undefined);
      }
    });

    test('a doctor JWT may bind per department it belongs to, and gets 400 DEPARTMENT_NOT_ASSIGNED elsewhere', async ({ request }) => {
      const own = await request.put(`${MY_BINDINGS}/revisit?departmentId=${d2}`, { headers: doctor, data: { documentTemplateSlug: slugA() } });
      expect(own.status(), await own.text()).toBe(200);
      const body = (await own.json()) as { departmentId: string; version: number };
      expect(body.departmentId).toBe(d2);
      await request.delete(`${MY_BINDINGS}/revisit?departmentId=${d2}`, { headers: ifMatch(doctor, body.version) });

      const elsewhere = await request.get(`${MY_BINDINGS}?departmentId=${GLOBAL_OPD}`, { headers: doctor });
      expect(elsewhere.status()).toBe(400);
      expect(await codeOf(elsewhere)).toBe('DEPARTMENT_NOT_ASSIGNED');
    });

    test('validation: VISIT_TYPE_INVALID, DOCUMENT_TEMPLATE_NOT_SERVABLE, a person naming clinicianUserId', async ({ request }) => {
      const badVisit = await request.get(`${MY_BINDINGS}/bogus-visit`, { headers: doctor });
      expect(badVisit.status()).toBe(400);
      expect(await codeOf(badVisit)).toBe('VISIT_TYPE_INVALID');

      const notServable = await request.put(`${MY_BINDINGS}/revisit`, { headers: doctor, data: { documentTemplateSlug: UNSERVABLE_SLUG } });
      expect(notServable.status()).toBe(400);
      expect(await codeOf(notServable)).toBe('DOCUMENT_TEMPLATE_NOT_SERVABLE');

      const personNaming = await request.get(`${MY_BINDINGS}?clinicianUserId=${SEEDED_USERS.doctor.id}`, { headers: doctor });
      expect(personNaming.status()).toBe(400);
      expect(await codeOf(personNaming)).toBe('CLINICIAN_NOT_ALLOWED_FOR_USER_CALLER');
    });

    test('a service account must name clinicianUserId (400 CLINICIAN_REQUIRED) and gets 2xx when it does', async ({ request }) => {
      const unnamed = await request.get(MY_BINDINGS, { headers: svcHeaders });
      expect(unnamed.status()).toBe(400);
      expect(await codeOf(unnamed)).toBe('CLINICIAN_REQUIRED');

      const named = await request.get(`${MY_BINDINGS}?clinicianUserId=${ARCAAI_DOCTOR}`, { headers: svcHeaders });
      expect(named.status(), await named.text()).toBe(200);
      const rows = (await named.json()) as Array<{ clinicianUserId: string }>;
      expect(Array.isArray(rows)).toBe(true);
      expect(rows.every((row) => row.clinicianUserId === ARCAAI_DOCTOR)).toBe(true);
    });

    test('a nurse cannot hold a binding (403)', async ({ request }) => {
      const res = await request.put(`${MY_BINDINGS}/new-visit`, { headers: nurse, data: { documentTemplateSlug: slugA() } });
      expect(res.status()).toBe(403);
    });
  });

  // ═══ 3. admin/workflow-assignments — sets with one default (AC-11) ═══════════════════════

  test.describe('admin/workflow-assignments sets', () => {
    test('add a second workflow to a department key, swap the default (If-Match), refuse deleting the in-use default', async ({ request }) => {
      const published = await publishedCoreWorkflowSlugs(request, tenantAdmin);
      test.skip(published.length < 2, `needs two PUBLISHED core workflows in Global, found ${published.length}`);
      const [first, second] = published;
      try {
        let a: { id: string; isDefault: boolean; version: number; workflowDefinitionSlug: string };
        let b: { id: string; isDefault: boolean; version: number; workflowDefinitionSlug: string };

        await test.step('the first row of an empty key is its default', async () => {
          const res = await request.post(WORKFLOW_ASSIGNMENTS, {
            headers: tenantAdmin,
            data: { scope: 'DEPARTMENT', scopeId: d2, paletteKey: CORE_PALETTE, workflowDefinitionSlug: first, reason: 'TASK-1102 e2e' },
          });
          expect(res.status(), await res.text()).toBe(201);
          a = await res.json();
          expect(a).toMatchObject({ scope: 'DEPARTMENT', scopeId: d2, workflowDefinitionSlug: first, isDefault: true });
        });

        await test.step('POST of another slug on the same key adds a non-default sibling', async () => {
          const res = await request.post(WORKFLOW_ASSIGNMENTS, {
            headers: tenantAdmin,
            data: { scope: 'DEPARTMENT', scopeId: d2, paletteKey: CORE_PALETTE, workflowDefinitionSlug: second, reason: 'TASK-1102 e2e' },
          });
          expect(res.status(), await res.text()).toBe(201);
          b = await res.json();
          expect(b.id).not.toBe(a.id);
          expect(b).toMatchObject({ workflowDefinitionSlug: second, isDefault: false });
        });

        await test.step('PATCH :id/default without If-Match is 428', async () => {
          const res = await request.patch(`${WORKFLOW_ASSIGNMENTS}/${b.id}/default`, { headers: tenantAdmin });
          expect(res.status()).toBe(428);
        });

        await test.step('PATCH :id/default with a stale version is 412', async () => {
          const res = await request.patch(`${WORKFLOW_ASSIGNMENTS}/${b.id}/default`, { headers: ifMatch(tenantAdmin, b.version + 5) });
          expect(res.status()).toBe(412);
        });

        await test.step('PATCH :id/default swaps the default to the sibling', async () => {
          const res = await request.patch(`${WORKFLOW_ASSIGNMENTS}/${b.id}/default`, { headers: ifMatch(tenantAdmin, b.version) });
          expect(res.status(), await res.text()).toBe(200);
          b = await res.json();
          expect(b.isDefault).toBe(true);

          const former = await request.get(`${WORKFLOW_ASSIGNMENTS}/${a.id}`, { headers: tenantAdmin });
          expect(former.status()).toBe(200);
          a = await former.json();
          expect(a.isDefault).toBe(false);
        });

        await test.step('deleting the default while another row remains is 409 WORKFLOW_DEFAULT_IN_USE', async () => {
          const res = await request.delete(`${WORKFLOW_ASSIGNMENTS}/${b.id}`, { headers: ifMatch(tenantAdmin, b.version) });
          expect(res.status()).toBe(409);
          expect(await codeOf(res)).toBe('WORKFLOW_DEFAULT_IN_USE');
        });
      } finally {
        // Restore: the non-default row first, then the last row of the key (always deletable).
        const rows = (await coreWorkflowAssignments(request, tenantAdmin)).filter((row) => row.scopeId === d2);
        for (const row of [...rows].sort((x, y) => Number(x.isDefault) - Number(y.isDefault))) {
          await deleteVersioned(request, tenantAdmin, `${WORKFLOW_ASSIGNMENTS}/${row.id}`);
        }
      }
    });

    test('an API key is 403; a service account with the workflow admin scope lists (200)', async ({ request }) => {
      expect((await request.get(`${WORKFLOW_ASSIGNMENTS}?paletteKey=${CORE_PALETTE}`, { headers: key })).status()).toBe(403);
      const res = await request.get(`${WORKFLOW_ASSIGNMENTS}?paletteKey=${CORE_PALETTE}`, { headers: svcHeaders });
      expect(res.status(), await res.text()).toBe(200);
    });
  });

  // ═══ 4. admin/dna-writing-styles/house-styles ═══════════════════════════════════════════

  test.describe('admin/dna-writing-styles/house-styles', () => {
    test('create, read without text, read ?include=content, activate (If-Match), soft delete', async ({ request }) => {
      const styleText = `TASK-1102 house style ${Date.now()}: short declarative sentences.`;
      let row: { id: string; version: number; isActive: boolean } | undefined;
      try {
        await test.step('create a DEPARTMENT house style (inactive, text never echoed)', async () => {
          const res = await request.post(HOUSE_STYLES, {
            headers: tenantAdmin,
            data: { scope: 'DEPARTMENT', departmentId: d1, name: 'T1102 house style', styleText, redactionRules: { rules: [] } },
          });
          expect(res.status(), await res.text()).toBe(201);
          const body = (await res.json()) as Record<string, unknown>;
          expect(body).toMatchObject({ scope: 'DEPARTMENT', departmentId: d1, isActive: false, hasStyleText: true });
          expect(typeof body.hasRedactionRules).toBe('boolean');
          expect(body).not.toHaveProperty('styleText');
          expect(body).not.toHaveProperty('redactionRules');
          row = body as unknown as { id: string; version: number; isActive: boolean };
        });

        await test.step('GET :id returns no text', async () => {
          const res = await request.get(`${HOUSE_STYLES}/${row!.id}`, { headers: tenantAdmin });
          expect(res.status()).toBe(200);
          const body = (await res.json()) as Record<string, unknown>;
          expect(body).not.toHaveProperty('styleText');
          expect(body).not.toHaveProperty('redactionRules');
          expect(JSON.stringify(body)).not.toContain(styleText);
        });

        await test.step('GET :id?include=content returns the decrypted text', async () => {
          const res = await request.get(`${HOUSE_STYLES}/${row!.id}?include=content`, { headers: tenantAdmin });
          expect(res.status()).toBe(200);
          const body = (await res.json()) as { styleText: string; redactionRules: { rules?: unknown[] } | null };
          expect(body.styleText).toBe(styleText);
          expect(Array.isArray(body.redactionRules?.rules)).toBe(true);
        });

        await test.step('activate: 428 without If-Match, 200 with it', async () => {
          const bare = await request.post(`${HOUSE_STYLES}/${row!.id}/activate`, { headers: tenantAdmin });
          expect(bare.status()).toBe(428);
          const res = await request.post(`${HOUSE_STYLES}/${row!.id}/activate`, { headers: ifMatch(tenantAdmin, row!.version) });
          expect(res.status(), await res.text()).toBe(200);
          row = await res.json();
          expect(row!.isActive).toBe(true);
        });

        await test.step('soft delete (If-Match), then 404', async () => {
          const stale = await request.delete(`${HOUSE_STYLES}/${row!.id}`, { headers: ifMatch(tenantAdmin, row!.version + 5) });
          expect(stale.status()).toBe(412);
          const res = await request.delete(`${HOUSE_STYLES}/${row!.id}`, { headers: ifMatch(tenantAdmin, row!.version) });
          expect(res.status(), await res.text()).toBe(200);
          expect((await request.get(`${HOUSE_STYLES}/${row!.id}`, { headers: tenantAdmin })).status()).toBe(404);
          row = undefined;
        });
      } finally {
        if (row) await deleteVersioned(request, tenantAdmin, `${HOUSE_STYLES}/${row.id}`);
      }
    });

    test('validation: a DOCTOR scope, a DEPARTMENT style without a department, malformed rules', async ({ request }) => {
      expect((await request.post(HOUSE_STYLES, { headers: tenantAdmin, data: { scope: 'DOCTOR', name: 'x' } })).status()).toBe(400);
      expect((await request.post(HOUSE_STYLES, { headers: tenantAdmin, data: { scope: 'DEPARTMENT', name: 'x' } })).status()).toBe(400);
      const badRules = await request.post(HOUSE_STYLES, {
        headers: tenantAdmin,
        data: { scope: 'DEPARTMENT', departmentId: d1, name: 'x', redactionRules: { rules: [{ id: 'r1' }] } },
      });
      expect(badRules.status()).toBe(400);
    });

    test('super admin and service account list (200); an API key is 403', async ({ request }) => {
      expect((await request.get(HOUSE_STYLES, { headers: superAdmin })).status()).toBe(200);
      expect((await request.get(HOUSE_STYLES, { headers: svcHeaders })).status()).toBe(200);
      expect((await request.get(HOUSE_STYLES, { headers: key })).status()).toBe(403);
    });
  });

  // ═══ 5. DEPARTMENT_ADMIN (AC-12) ════════════════════════════════════════════════════════

  test.describe('department admin (AC-12)', () => {
    test('writes its own department’s template row, a doctor binding in it, and its house style', async ({ request }) => {
      const row = await createAssignment(request, deptAdmin, {
        scope: 'DEPARTMENT',
        scopeId: d1,
        visitTypeKey: 'revisit',
        documentTemplateSlug: slugA(),
      });
      expect(row.status(), await row.text()).toBe(201);
      const assignment = (await row.json()) as AssignmentBody;
      const removed = await request.delete(`${ASSIGNMENTS}/${assignment.id}`, { headers: ifMatch(deptAdmin, assignment.version) });
      expect(removed.status(), await removed.text()).toBe(200);

      const binding = await createAssignment(request, deptAdmin, {
        scope: 'DOCTOR',
        scopeId: doctorId,
        departmentId: d1,
        visitTypeKey: 'revisit',
        documentTemplateSlug: slugA(),
      });
      expect(binding.status(), await binding.text()).toBe(201);
      const bound = (await binding.json()) as AssignmentBody;
      expect((await request.delete(`${ASSIGNMENTS}/${bound.id}`, { headers: ifMatch(deptAdmin, bound.version) })).status()).toBe(200);

      const style = await request.post(HOUSE_STYLES, {
        headers: deptAdmin,
        data: { scope: 'DEPARTMENT', departmentId: d1, name: 'T1102 dept-admin style' },
      });
      expect(style.status(), await style.text()).toBe(201);
      const created = (await style.json()) as { id: string; version: number };
      expect((await request.delete(`${HOUSE_STYLES}/${created.id}`, { headers: ifMatch(deptAdmin, created.version) })).status()).toBe(200);
    });

    test('403 DEPARTMENT_ADMIN_SCOPE for a sibling department, a TENANT row and a doctor’s general row', async ({ request }) => {
      // Any row these refusals fail to refuse is removed at once, so a regression cannot leave a
      // TENANT-tier binding serving every Global consultation.
      const cleanupIfCreated = async (res: Awaited<ReturnType<typeof createAssignment>>) => {
        if (res.status() === 201) {
          const row = (await res.json()) as AssignmentBody;
          await request.delete(`${ASSIGNMENTS}/${row.id}`, { headers: ifMatch(tenantAdmin, row.version) });
        }
      };

      const sibling = await createAssignment(request, deptAdmin, {
        scope: 'DEPARTMENT',
        scopeId: d2,
        visitTypeKey: 'revisit',
        documentTemplateSlug: slugA(),
      });
      await cleanupIfCreated(sibling);
      expect(sibling.status()).toBe(403);
      expect(await codeOf(sibling)).toBe('DEPARTMENT_ADMIN_SCOPE');

      const tenantRow = await createAssignment(request, deptAdmin, { scope: 'TENANT', visitTypeKey: 'revisit', documentTemplateSlug: slugA() });
      await cleanupIfCreated(tenantRow);
      expect(tenantRow.status()).toBe(403);
      expect(await codeOf(tenantRow)).toBe('DEPARTMENT_ADMIN_SCOPE');

      const general = await createAssignment(request, deptAdmin, {
        scope: 'DOCTOR',
        scopeId: doctorId,
        visitTypeKey: 'revisit',
        documentTemplateSlug: slugA(),
      });
      await cleanupIfCreated(general);
      expect(general.status()).toBe(403);
      expect(await codeOf(general)).toBe('DEPARTMENT_ADMIN_SCOPE');

      const siblingStyle = await request.post(HOUSE_STYLES, {
        headers: deptAdmin,
        data: { scope: 'DEPARTMENT', departmentId: d2, name: 'T1102 refused' },
      });
      expect(siblingStyle.status()).toBe(403);
      expect(await codeOf(siblingStyle)).toBe('DEPARTMENT_ADMIN_SCOPE');

      const hospitalStyle = await request.post(HOUSE_STYLES, { headers: deptAdmin, data: { scope: 'TENANT', name: 'T1102 refused' } });
      expect(hospitalStyle.status()).toBe(403);
      expect(await codeOf(hospitalStyle)).toBe('DEPARTMENT_ADMIN_SCOPE');
    });

    test('an EXISTING sibling-department row is 403 after the lookup (existence not hidden inside the tenant)', async ({ request }) => {
      const res = await createAssignment(request, tenantAdmin, {
        scope: 'DEPARTMENT',
        scopeId: d2,
        visitTypeKey: 'new-visit',
        documentTemplateSlug: slugA(),
      });
      expect(res.status(), await res.text()).toBe(201);
      const row = (await res.json()) as AssignmentBody;
      try {
        const patch = await request.patch(`${ASSIGNMENTS}/${row.id}`, {
          headers: ifMatch(deptAdmin, row.version),
          data: { documentTemplateSlug: slugA() },
        });
        expect(patch.status()).toBe(403);
        expect(await codeOf(patch)).toBe('DEPARTMENT_ADMIN_SCOPE');

        const del = await request.delete(`${ASSIGNMENTS}/${row.id}`, { headers: ifMatch(deptAdmin, row.version) });
        expect(del.status()).toBe(403);

        // An unknown id is still 404 for the same caller: privilege is decided after existence.
        const unknown = await request.patch(`${ASSIGNMENTS}/${UNKNOWN_ID}`, {
          headers: ifMatch(deptAdmin, 1),
          data: { documentTemplateSlug: slugA() },
        });
        expect(unknown.status()).toBe(404);
      } finally {
        await deleteVersioned(request, tenantAdmin, `${ASSIGNMENTS}/${row.id}`);
      }
    });
  });

  // ═══ 6–7. Consultation open and department change (AC-10, AC-11) ═════════════════════════

  test.describe('consultation open (AC-10) and department change', () => {
    test('a doctor opening in a department it is not a member of is 400 DEPARTMENT_NOT_ASSIGNED', async ({ request }) => {
      const res = await request.post(OPEN, { headers: doctor, data: { patientId: uniquePatientId('notin'), departmentId: GLOBAL_OPD } });
      expect(res.status()).toBe(400);
      expect(await codeOf(res)).toBe('DEPARTMENT_NOT_ASSIGNED');
    });

    test('without a department the consultation opens in the doctor’s default department', async ({ request }) => {
      const opened = await openConsultation(request, doctor, { patientId: uniquePatientId('default') });
      expect(opened.departmentId).toBe(d1);
      expect(opened.doctorId).toBe(doctorId);

      const read = await request.get(CONSULTATION(opened.id), { headers: doctor });
      expect(read.status()).toBe(200);
      expect(((await read.json()) as { departmentId: string }).departmentId).toBe(d1);
    });

    test('an explicit document template outside the allowed set is 400 TEMPLATE_NOT_SELECTABLE at open', async ({ request }) => {
      const res = await request.post(OPEN, { headers: doctor, data: { patientId: uniquePatientId('tpl'), documentTemplateSlug: UNSERVABLE_SLUG } });
      expect(res.status()).toBe(400);
      expect(await codeOf(res)).toBe('TEMPLATE_NOT_SELECTABLE');
    });

    test('a workflow slug outside the department and tenant sets is 400 WORKFLOW_NOT_IN_DEPARTMENT', async ({ request }) => {
      // ArcaAI ships one workflow per department plus a tenant default (seed phase 29), so another
      // department's workflow is selectable in the tenant yet in neither set of SURG.
      const rows = await coreWorkflowAssignments(request, svcHeaders);
      const orth = rows.find((row) => row.scope === 'DEPARTMENT' && row.scopeId === ARCAAI_ORTH);
      const inSurgSets = new Set(
        rows.filter((row) => row.scope === 'TENANT' || row.scopeId === ARCAAI_SURG).map((row) => row.workflowDefinitionSlug),
      );
      test.skip(
        !orth || inSurgSets.has(orth.workflowDefinitionSlug),
        'needs the seeded ArcaAI ORTH department workflow outside the SURG and tenant sets',
      );

      const res = await request.post(OPEN, {
        headers: svcHeaders,
        data: {
          patientId: uniquePatientId('wf'),
          clinicianUserId: ARCAAI_DOCTOR_SURG,
          departmentId: ARCAAI_SURG,
          workflowDefinitionSlug: orth!.workflowDefinitionSlug,
        },
      });
      expect(res.status(), await res.text()).toBe(400);
      expect(await codeOf(res)).toBe('WORKFLOW_NOT_IN_DEPARTMENT');
    });

    test('PATCH changes the department while OPEN; once capture starts it is 409 DEPARTMENT_FIXED_AT_OPEN', async ({ request }) => {
      const opened = await openConsultation(request, doctor, { patientId: uniquePatientId('patch'), departmentId: d1 });

      const currentVersion = async (): Promise<number> => {
        const current = await request.get(CONSULTATION(opened.id), { headers: doctor });
        expect(current.status()).toBe(200);
        return ((await current.json()) as { version: number }).version;
      };

      await test.step('a department the doctor is not in is refused', async () => {
        const res = await request.patch(CONSULTATION(opened.id), {
          headers: ifMatch(doctor, await currentVersion()),
          data: { departmentId: GLOBAL_OPD },
        });
        expect(res.status()).toBe(400);
        expect(await codeOf(res)).toBe('DEPARTMENT_NOT_ASSIGNED');
      });

      await test.step('a member department is accepted while OPEN', async () => {
        const res = await request.patch(CONSULTATION(opened.id), { headers: ifMatch(doctor, await currentVersion()), data: { departmentId: d2 } });
        expect(res.status(), await res.text()).toBe(200);
        expect(((await res.json()) as { departmentId: string }).departmentId).toBe(d2);
      });

      await test.step('after start, a department change is 409', async () => {
        const started = await request.post(`${CONSULTATION(opened.id)}/start`, { headers: doctor, data: {} });
        test.skip(started.status() !== 200, `start answered ${started.status()} on this stack; the post-OPEN half needs a startable live lane`);
        try {
          const res = await request.patch(CONSULTATION(opened.id), { headers: ifMatch(doctor, await currentVersion()), data: { departmentId: d1 } });
          expect(res.status()).toBe(409);
          expect(await codeOf(res)).toBe('DEPARTMENT_FIXED_AT_OPEN');
        } finally {
          await request.post(`${CONSULTATION(opened.id)}/stop`, { headers: doctor, data: { waitForFinal: false } }).catch(() => undefined);
        }
      });
    });
  });

  // ═══ 8. Consultation read routes (AC-14) and the picker (AC-11) ═══════════════════════════

  test.describe('consultation personalization reads', () => {
    const assertDocumentTemplate = (body: Record<string, unknown>) => {
      expect(typeof body.slug).toBe('string');
      expect(RESOLVED_FROM).toContain(body.resolvedFrom);
      expect(RESOLVED_VIA).toContain(body.resolvedVia);
      expect(typeof body.visitTypeKey).toBe('string');
      expect(typeof body.enforced).toBe('boolean');
      expect(body).toHaveProperty('overrideSlug');
      expect(body).toHaveProperty('matchedVisitTypeKey');
    };
    const assertWritingStyle = (body: Record<string, unknown>) => {
      // Provenance ONLY: the exact key set, so a text field added later fails here (AC-14).
      expect(Object.keys(body).sort()).toEqual(WRITING_STYLE_KEYS);
      expect(RESOLVED_FROM).toContain(body.resolvedFrom);
      expect(typeof body.styleApplied).toBe('boolean');
      expect(typeof body.rulesApplied).toBe('boolean');
      expect(body).not.toHaveProperty('styleText');
      expect(body).not.toHaveProperty('rulesText');
    };

    test('doctor JWT: document-template, selectable set and writing-style provenance', async ({ request }) => {
      const opened = await openConsultation(request, doctor, { patientId: uniquePatientId('read'), departmentId: d1 });

      const template = await request.get(`${CONSULTATION(opened.id)}/document-template`, { headers: doctor });
      expect(template.status(), await template.text()).toBe(200);
      assertDocumentTemplate((await template.json()) as Record<string, unknown>);

      const selectable = await request.get(`${CONSULTATION(opened.id)}/document-templates/selectable`, { headers: doctor });
      expect(selectable.status(), await selectable.text()).toBe(200);
      const list = (await selectable.json()) as {
        data: Array<{ slug: string; tier: string; visitTypeKeys: string[] }>;
        departmentId: string | null;
        overrideSlug: string | null;
      };
      expect(list.departmentId).toBe(d1);
      expect(list.data.length).toBeGreaterThan(0);
      for (const entry of list.data) expect(['department', 'tenant', 'catalog', 'default']).toContain(entry.tier);
      expect(list.data.some((entry) => entry.tier === 'default')).toBe(true);

      const style = await request.get(`${CONSULTATION(opened.id)}/writing-style`, { headers: doctor });
      expect(style.status(), await style.text()).toBe(200);
      assertWritingStyle((await style.json()) as Record<string, unknown>);
    });

    test('API key (bound to the Global doctor) reads the same three routes on that doctor’s consultation', async ({ request }) => {
      const opened = await openConsultation(request, seededDoctor, { patientId: uniquePatientId('key') });
      for (const path of ['document-template', 'document-templates/selectable', 'writing-style']) {
        const res = await request.get(`${CONSULTATION(opened.id)}/${path}`, { headers: key });
        expect(res.status(), `${path}: ${await res.text()}`).toBe(200);
      }
      assertWritingStyle((await (await request.get(`${CONSULTATION(opened.id)}/writing-style`, { headers: key })).json()) as Record<string, unknown>);
    });

    test('service account reads the three routes on a consultation it opened for a named clinician', async ({ request }) => {
      const opened = await openConsultation(request, svcHeaders, {
        patientId: uniquePatientId('svc'),
        clinicianUserId: ARCAAI_DOCTOR,
        departmentId: ARCAAI_GEN,
      });
      const template = await request.get(`${CONSULTATION(opened.id)}/document-template`, { headers: svcHeaders });
      expect(template.status(), await template.text()).toBe(200);
      assertDocumentTemplate((await template.json()) as Record<string, unknown>);
      expect((await request.get(`${CONSULTATION(opened.id)}/document-templates/selectable`, { headers: svcHeaders })).status()).toBe(200);
      const style = await request.get(`${CONSULTATION(opened.id)}/writing-style`, { headers: svcHeaders });
      expect(style.status()).toBe(200);
      assertWritingStyle((await style.json()) as Record<string, unknown>);
    });

    test('GET consultations/workflows?departmentId= returns tier and isDefault (doctor JWT and service account)', async ({ request }) => {
      const asDoctor = await request.get(`/api/v1/consultations/workflows?departmentId=${d1}`, { headers: doctor });
      expect(asDoctor.status(), await asDoctor.text()).toBe(200);
      for (const entry of ((await asDoctor.json()) as { data: Array<Record<string, unknown>> }).data) {
        expect(['department', 'tenant']).toContain(entry.tier);
        expect(typeof entry.isDefault).toBe('boolean');
        expect(typeof entry.isTenantDefault).toBe('boolean');
      }

      // svc:consultation:session:write admits the machine class (W3 gap 1).
      const asSvc = await request.get(`/api/v1/consultations/workflows?departmentId=${ARCAAI_GEN}`, { headers: svcHeaders });
      expect(asSvc.status(), await asSvc.text()).toBe(200);
      const data = ((await asSvc.json()) as { data: Array<{ tier: string; isDefault: boolean }> }).data;
      expect(data.length).toBeGreaterThan(0);
      for (const entry of data) {
        expect(['department', 'tenant']).toContain(entry.tier);
        expect(typeof entry.isDefault).toBe('boolean');
      }
      expect(data.some((entry) => entry.isDefault)).toBe(true);
    });
  });

  // ═══ 9. summary/async with documentTemplateSlug (AC-7) ═══════════════════════════════════

  test.describe('summary/async explicit choice', () => {
    test('a slug outside the allowed set is 400 TEMPLATE_NOT_SELECTABLE (nothing is generated)', async ({ request }) => {
      const opened = await openConsultation(request, doctor, { patientId: uniquePatientId('sum') });
      // TASK-1101 — the trigger defaults to `manual`, where a live row is 409 before the template is
      // looked at; stop it first so the 400 under test is the one reached. A STOPPED row with no encounter
      // input is 409 CONSULTATION_NO_ENCOUNTER_INPUT (TASK-1127), also ahead of the template, so add a note.
      await addCaseNote(request, doctor, opened.id);
      await startAndStop(request, doctor, opened.id);
      const res = await request.post(`${CONSULTATION(opened.id)}/summary/async`, {
        headers: doctor,
        data: { documentTemplateSlug: UNSERVABLE_SLUG },
      });
      expect(res.status(), await res.text()).toBe(400);
      expect(await codeOf(res)).toBe('TEMPLATE_NOT_SELECTABLE');

      const after = await request.get(`${CONSULTATION(opened.id)}/document-template`, { headers: doctor });
      expect(after.status()).toBe(200);
      expect(((await after.json()) as { overrideSlug: string | null }).overrideSlug).toBeNull();
    });
  });
});
