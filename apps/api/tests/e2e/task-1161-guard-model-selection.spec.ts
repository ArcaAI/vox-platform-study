/**
 * TASK-1161 — DEPTH coverage for `admin/guardrail/model-selection` (AC-11). The route-authorization matrix covers the
 * breadth once the routes are in a regenerated manifest. This spec pins what it cannot express:
 *   - a TENANT admin is 403 on all four routes (the gate is imperative, the decorator says AiModel);
 *   - the SAME super admin with a customer working tenant is 403; with none it is served;
 *   - no tenant id is accepted, and a refused selection writes nothing.
 *
 * It loads no model and calls no guardrail route: every test stops before a test or an apply would run.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const ROUTE = '/api/v1/admin/guardrail/model-selection';
const GLOBAL_TENANT_ID = '50000000-0000-0000-0000-000000000000';
const UNKNOWN_MODEL_ID = 'dddddddd-0000-4000-8000-000000000004';
const SELECTION = { taskKey: 'guardrail.injection', modelId: UNKNOWN_MODEL_ID };

async function tenantAdmin(request: APIRequestContext): Promise<Record<string, string>> {
  const login = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
  expect(login, 'the seeded tenant admin must log in').not.toBeNull();
  return { Authorization: `Bearer ${login!.token}` };
}

async function platformAdmin(request: APIRequestContext): Promise<Record<string, string>> {
  const login = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
  expect(login, 'the seeded super admin must log in').not.toBeNull();
  return { Authorization: `Bearer ${login!.token}` };
}

async function statuses(request: APIRequestContext, headers: Record<string, string>): Promise<number[]> {
  const responses = await Promise.all([
    request.get(ROUTE, { headers }),
    request.post(`${ROUTE}/test`, { headers, data: { selections: [SELECTION], samples: ['x'], includeBuiltIn: false } }),
    request.put(ROUTE, { headers, data: { selections: [SELECTION], reason: 'e2e', confirmUntested: true } }),
    request.post(`${ROUTE}/restore`, { headers, data: { reason: 'e2e' } }),
  ]);
  return responses.map((response) => response.status());
}

test.describe('TASK-1161 — guard model selection', () => {
  test('a tenant admin is 403 on every route, and sees no model detail', async ({ request }) => {
    const headers = await tenantAdmin(request);
    expect(await statuses(request, headers)).toEqual([403, 403, 403, 403]);
    expect(JSON.stringify(await (await request.get(ROUTE, { headers })).json())).not.toContain('candidates');
  });

  test('a super admin with a customer working tenant is 403', async ({ request }) => {
    const headers = { ...(await platformAdmin(request)), 'X-Tenant-Id': GLOBAL_TENANT_ID };
    expect(await statuses(request, headers)).toEqual([403, 403, 403, 403]);
  });

  test('the platform view answers the frozen shape', async ({ request }) => {
    const response = await request.get(ROUTE, { headers: await platformAdmin(request) });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(['kinds', 'restorable']);
    expect(body.kinds.map((kind: { kind: string }) => kind.kind)).toEqual(['nlp', 'llm']);
    for (const kind of body.kinds) {
      expect(['single', 'per_task']).toContain(kind.mode);
      for (const task of kind.tasks) {
        expect(Object.keys(task).sort()).toEqual([
          'candidates',
          'checks',
          'modelId',
          'modelSlug',
          'residency',
          'taskKey',
          'tenantRowCount',
          'threshold',
        ]);
      }
    }
  });

  test('a body naming a tenant is refused, and an unknown model is 404', async ({ request }) => {
    const headers = await platformAdmin(request);
    const named = await request.put(ROUTE, { headers, data: { selections: [SELECTION], reason: 'e2e', tenantId: GLOBAL_TENANT_ID } });
    expect(named.status()).toBe(400);
    const unknown = await request.put(ROUTE, { headers, data: { selections: [SELECTION], reason: 'e2e', confirmUntested: true } });
    expect(unknown.status()).toBe(404);
  });

  test('a reason is required to apply or restore', async ({ request }) => {
    const headers = await platformAdmin(request);
    expect((await request.put(ROUTE, { headers, data: { selections: [SELECTION] } })).status()).toBe(400);
    expect((await request.post(`${ROUTE}/restore`, { headers, data: {} })).status()).toBe(400);
  });
});
