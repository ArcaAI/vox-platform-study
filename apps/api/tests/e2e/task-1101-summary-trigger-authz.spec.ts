/**
 * TASK-1101 T13a (AC-12) — the narrow writers.
 *
 * `manage:Agent` and `manage:WorkflowDefinition` holders (no other admin grant) and a DEPARTMENT_ADMIN
 * can read/write the note-generation trigger through its two dedicated routes — and NOTHING else:
 * the generic registry write and the other Department routes stay 403, a body naming a `key` or a
 * `scope` is 400, a department administrator is limited to its own departments, and a plain clinician
 * is refused everywhere.
 *
 * Fixtures are created through the admin API in `beforeAll` and removed in `afterAll`:
 *   - two departments D1, D2 of Global;
 *   - tenant roles carrying exactly one policy (`manage:Agent` / `manage:WorkflowDefinition`), each
 *     held by a throwaway doctor;
 *   - a throwaway doctor granted DEPARTMENT_ADMIN for D1 only (`task-1102.helper.ts`);
 *   - a plain doctor.
 *
 * If a tenant admin cannot author the narrow policy through the RBAC routes in this stack, the agent
 * and workflow legs are SKIPPED with the reason (they are covered at unit level by AZ1/AZ2); the
 * department-administrator and clinician legs still run.
 *
 * Run (stack up and seeded):
 *   RESET_DB=false npx dotenv -e .env.test -- npx playwright test task-1101-summary-trigger-authz
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, createTestPolicy, createTestRole, deleteTestPolicy, deleteTestRole } from '../../../../tests/helpers';
import { SUMMARY_TRIGGER_SETTING, departmentSummaryTrigger, departmentVersion } from './helpers/summary-trigger.helper';
import {
  TEST_PASSWORD,
  bearer,
  codeOf,
  createDepartment,
  createDoctor,
  deleteDepartment,
  deleteUser,
  grantDepartmentAdmin,
  ifMatch,
  login,
  type Headers,
} from './helpers/task-1102.helper';

const REGISTRY = '/api/v1/admin/settings/registry';
const SUMMARY_TRIGGER_KEY = 'consultation.summaryTrigger';
/** Any other tenant-editable key: a narrow writer must be refused on it. */
const OTHER_KEY = 'agentic.context.liveDelta.maxChars';

interface Persona {
  headers: Headers;
  userId: string;
  roleAssignmentId?: string;
  roleId?: string;
  policyId?: string;
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1101 T13a — summary-trigger narrow writers (AC-12)', () => {
  test.setTimeout(180_000);

  let superToken: string;
  let tenantAdmin: Headers;
  let d1: string;
  let d2: string;
  let plain: Persona;
  let deptAdmin: Persona;
  let agentAuthor: Persona | undefined;
  let workflowAuthor: Persona | undefined;
  let narrowSkipReason: string | undefined;
  const personas: Persona[] = [];

  async function narrowAuthor(request: APIRequestContext, subject: 'Agent' | 'WorkflowDefinition'): Promise<Persona | undefined> {
    const role = await createTestRole(request, superToken, { name: `t1101-${subject.toLowerCase()}-${Date.now().toString(36)}` });
    if (!role) {
      narrowSkipReason = `the RBAC role route refused creating a ${subject} author role`;
      return undefined;
    }
    const policy = await createTestPolicy(request, superToken, { rules: [{ action: 'manage', subject }] });
    if (!policy) {
      narrowSkipReason = `the RBAC policy route refused a manage:${subject} policy`;
      await deleteTestRole(request, superToken, role.id);
      return undefined;
    }
    const attach = await request.post(`/api/v1/admin/rbac/roles/${role.id}/policies/${policy.id}`, { headers: bearer(superToken), data: {} });
    if (attach.status() >= 300) {
      narrowSkipReason = `attaching the ${subject} policy to its role answered ${attach.status()}`;
      return undefined;
    }
    const doctor = await createDoctor(request, superToken, d1, `${subject.toLowerCase()}`);
    const assign = await request.post(`/api/v1/admin/users/${doctor.id}/roles`, { headers: bearer(superToken), data: { roleId: role.id } });
    if (assign.status() >= 300) {
      narrowSkipReason = `assigning the ${subject} role answered ${assign.status()}`;
      return undefined;
    }
    const persona: Persona = {
      headers: bearer(await login(request, doctor.username, TEST_PASSWORD)),
      userId: doctor.id,
      roleAssignmentId: ((await assign.json()) as { id: string }).id,
      roleId: role.id,
      policyId: policy.id,
    };
    personas.push(persona);
    return persona;
  }

  test.beforeAll(async ({ request }) => {
    superToken = await login(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, DEFAULT_TENANT_KEY);
    tenantAdmin = bearer(await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY));
    d1 = await createDepartment(request, tenantAdmin, 't1101-d1');
    d2 = await createDepartment(request, tenantAdmin, 't1101-d2');

    const plainDoctor = await createDoctor(request, superToken, d1, 'plain');
    plain = { headers: bearer(await login(request, plainDoctor.username, TEST_PASSWORD)), userId: plainDoctor.id };
    personas.push(plain);

    const adminDoctor = await createDoctor(request, superToken, d1, 'deptadmin');
    const assignmentId = await grantDepartmentAdmin(request, tenantAdmin, adminDoctor.id, [d1]);
    deptAdmin = {
      headers: bearer(await login(request, adminDoctor.username, TEST_PASSWORD)),
      userId: adminDoctor.id,
      roleAssignmentId: assignmentId,
    };
    personas.push(deptAdmin);

    agentAuthor = await narrowAuthor(request, 'Agent');
    workflowAuthor = await narrowAuthor(request, 'WorkflowDefinition');
  });

  test.afterAll(async ({ request }) => {
    for (const persona of personas) {
      await deleteUser(request, tenantAdmin, persona.userId, persona.roleAssignmentId);
      if (persona.policyId) await deleteTestPolicy(request, superToken, persona.policyId);
      if (persona.roleId) await deleteTestRole(request, superToken, persona.roleId);
    }
    await deleteDepartment(request, tenantAdmin, d1);
    await deleteDepartment(request, tenantAdmin, d2);
  });

  async function patchTrigger(request: APIRequestContext, headers: Headers, departmentId: string, summaryTrigger: string | null) {
    const version = await departmentVersion(request, tenantAdmin, departmentId);
    return request.patch(departmentSummaryTrigger(departmentId), { headers: ifMatch(headers, version), data: { summaryTrigger } });
  }

  /** The legs every narrow author (Agent / WorkflowDefinition) must satisfy. */
  function narrowAuthorLegs(label: string, persona: () => Persona | undefined) {
    test.describe(`${label}`, () => {
      test.beforeEach(() => {
        test.skip(!persona(), `${label} fixture unavailable: ${narrowSkipReason ?? 'unknown'} (covered by unit tests AZ1/AZ2)`);
      });

      test('reads and writes the tenant route and any department of its tenant', async ({ request }) => {
        const { headers } = persona()!;
        expect((await request.get(SUMMARY_TRIGGER_SETTING, { headers })).status()).toBe(200);

        const current = (await (await request.get(SUMMARY_TRIGGER_SETTING, { headers })).json()) as { version: number };
        const put = await request.put(SUMMARY_TRIGGER_SETTING, {
          headers: current.version > 0 ? ifMatch(headers, current.version) : headers,
          data: { mode: 'manual' },
        });
        expect(put.status(), await put.text()).toBe(200);
        expect((await request.delete(SUMMARY_TRIGGER_SETTING, { headers })).status()).toBe(200);

        for (const departmentId of [d1, d2]) {
          const set = await patchTrigger(request, headers, departmentId, 'MANUAL');
          expect(set.status(), await set.text()).toBe(200);
          const clear = await patchTrigger(request, headers, departmentId, null);
          expect(clear.status(), await clear.text()).toBe(200);
        }
      });

      test('can write nothing else: the generic registry write and the other Department routes stay 403', async ({ request }) => {
        const { headers } = persona()!;
        for (const key of [SUMMARY_TRIGGER_KEY, OTHER_KEY]) {
          const res = await request.put(`${REGISTRY}/${key}`, { headers, data: { value: key === OTHER_KEY ? 9000 : 'manual', scope: 'tenant' } });
          expect(res.status(), `PUT registry/${key}: ${await res.text()}`).toBe(403);
        }
        const version = await departmentVersion(request, tenantAdmin, d1);
        const rename = await request.patch(`/api/v1/admin/departments/${d1}`, {
          headers: ifMatch(headers, version),
          data: { name: 'renamed-by-an-author' },
        });
        expect(rename.status(), await rename.text()).toBe(403);
        const promptConfig = await request.patch(`/api/v1/admin/departments/${d1}/prompt-config`, {
          headers: ifMatch(headers, version),
          data: { promptConfig: {} },
        });
        expect(promptConfig.status(), await promptConfig.text()).toBe(403);
      });

      test('a body naming a key or a scope is 400 (the routes address one setting at one scope)', async ({ request }) => {
        const { headers } = persona()!;
        for (const extra of [{ scope: 'system' }, { key: OTHER_KEY }]) {
          const res = await request.put(SUMMARY_TRIGGER_SETTING, { headers, data: { mode: 'manual', ...extra } });
          expect(res.status(), `body ${JSON.stringify(extra)}: ${await res.text()}`).toBe(400);
        }
      });
    });
  }

  narrowAuthorLegs('agent author (manage:Agent only)', () => agentAuthor);
  narrowAuthorLegs('workflow author (manage:WorkflowDefinition only)', () => workflowAuthor);

  test.describe('DEPARTMENT_ADMIN of D1', () => {
    test('writes D1, is refused on D2 with DEPARTMENT_ADMIN_SCOPE, and cannot write the tenant row', async ({ request }) => {
      const own = await patchTrigger(request, deptAdmin.headers, d1, 'MANUAL');
      expect(own.status(), await own.text()).toBe(200);
      expect((await patchTrigger(request, deptAdmin.headers, d1, null)).status()).toBe(200);

      const other = await patchTrigger(request, deptAdmin.headers, d2, 'MANUAL');
      expect(other.status(), await other.text()).toBe(403);
      expect(await codeOf(other)).toBe('DEPARTMENT_ADMIN_SCOPE');

      const tenantWrite = await request.put(SUMMARY_TRIGGER_SETTING, { headers: deptAdmin.headers, data: { mode: 'manual' } });
      expect(tenantWrite.status(), await tenantWrite.text()).toBe(403);
      const tenantReset = await request.delete(SUMMARY_TRIGGER_SETTING, { headers: deptAdmin.headers });
      expect(tenantReset.status()).toBe(403);
    });
  });

  test.describe('plain clinician', () => {
    test('is refused on every route', async ({ request }) => {
      expect((await request.get(SUMMARY_TRIGGER_SETTING, { headers: plain.headers })).status()).toBe(403);
      expect((await request.put(SUMMARY_TRIGGER_SETTING, { headers: plain.headers, data: { mode: 'manual' } })).status()).toBe(403);
      expect((await request.delete(SUMMARY_TRIGGER_SETTING, { headers: plain.headers })).status()).toBe(403);
      expect((await patchTrigger(request, plain.headers, d1, 'MANUAL')).status()).toBe(403);
    });
  });
});
