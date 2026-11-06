/**
 * TASK-1163 — DEPTH coverage for `GET admin/guardrail/metrics/posture`. The route-authorization matrix covers the
 * breadth once the route is in a regenerated manifest. This spec pins what it cannot express:
 *   - a TENANT admin is 403 even when it names its own tenant (OD-36: the gate is imperative, the decorator says AiModel);
 *   - the SAME super admin with a customer working tenant is 403; with none it is served, cross-tenant;
 *   - an unknown tenant reads as a tenant with no row, as the sibling metrics routes answer, and a malformed id is 400;
 *   - the body carries configuration only.
 *
 * Read-only: it writes nothing, so it needs no cleanup.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const POSTURE = '/api/v1/admin/guardrail/metrics/posture';
const GLOBAL_TENANT_ID = '50000000-0000-0000-0000-000000000000';
const UNKNOWN_TENANT_ID = 'dddddddd-0000-4000-8000-000000000004';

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

test.describe('TASK-1163 — guardrail posture', () => {
  test('a tenant admin is 403, with or without a tenant named', async ({ request }) => {
    const headers = await tenantAdmin(request);
    expect((await request.get(POSTURE, { headers })).status()).toBe(403);
    expect((await request.get(`${POSTURE}?tenantId=${GLOBAL_TENANT_ID}`, { headers })).status()).toBe(403);
  });

  test('a super admin with a customer working tenant is 403', async ({ request }) => {
    const headers = await platformAdmin(request);
    expect((await request.get(POSTURE, { headers: { ...headers, 'X-Tenant-Id': GLOBAL_TENANT_ID } })).status()).toBe(403);
  });

  test('the platform view answers the frozen shape, content-free', async ({ request }) => {
    const response = await request.get(POSTURE, { headers: await platformAdmin(request) });
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(['at', 'checks', 'directions', 'summary', 'tenantId']);
    expect(Object.keys(body.directions).sort()).toEqual(['inbound', 'outbound']);
    expect(body.tenantId).toBeNull();
    expect(body.summary.tenants).toBeGreaterThan(0);
    expect(body.summary.tenantsWithOverrides).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(body.summary.checksOff)).toBe(true);
    expect(body.checks.length).toBeGreaterThan(0);
    for (const check of body.checks) {
      expect(Object.keys(check).sort()).toEqual(['action', 'checkId', 'dataRegionAction', 'directions', 'enabled', 'label', 'locked', 'source']);
      expect(['inherited', 'override', 'catalogue']).toContain(check.source);
    }
    expect(JSON.stringify(body)).not.toContain('encryptedWithheldContent');
    const medical = body.checks.find((check: { checkId: string }) => check.checkId === 'medical_validation');
    expect(medical).toMatchObject({ enabled: true, action: 'block', locked: true, source: 'catalogue' });
  });

  test('a chosen tenant narrows the checks and leaves the summary platform-wide', async ({ request }) => {
    const headers = await platformAdmin(request);
    const platform = await (await request.get(POSTURE, { headers })).json();
    const chosen = await request.get(`${POSTURE}?tenantId=${GLOBAL_TENANT_ID}`, { headers });
    expect(chosen.status()).toBe(200);
    const body = await chosen.json();
    expect(body.tenantId).toBe(GLOBAL_TENANT_ID);
    expect(body.summary).toEqual(platform.summary);
  });

  test('an unknown tenant reads as a tenant with no row; a malformed id is 400', async ({ request }) => {
    const headers = await platformAdmin(request);
    const unknown = await request.get(`${POSTURE}?tenantId=${UNKNOWN_TENANT_ID}`, { headers });
    expect(unknown.status()).toBe(200);
    const body = await unknown.json();
    expect(body.tenantId).toBe(UNKNOWN_TENANT_ID);
    expect(body.checks.every((check: { source: string }) => check.source !== 'override')).toBe(true);
    expect((await request.get(`${POSTURE}?tenantId=not-a-uuid`, { headers })).status()).toBe(400);
  });
});
