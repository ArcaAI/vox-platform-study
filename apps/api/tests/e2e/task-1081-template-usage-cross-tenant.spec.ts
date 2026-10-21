/**
 * TASK-1081 — cross-tenant probes against the "where used" lookups:
 *
 *   - `GET /admin/prompt-templates/:id/usage`
 *   - `GET /admin/document-templates/:id/usage`
 *
 * The answer names the agents, workflows and departments that depend on a template, so for a
 * template another tenant owns it would leak that tenant's configuration. Both routes must answer
 * 404 (never 403, never 200) for a foreign id, indistinguishable from an id nobody holds, and must
 * stay off the API-key surface like every `/admin/*` route.
 *
 * Genuine probe: the template REALLY EXISTS in `__GLOBAL__` and is probed from ARCAAI by the SAME
 * human, so the tenant is the only variable.
 *
 * Live-stack requirement: the test API on 8968 plus the seeded test database. NOT run by the lane
 * that wrote it (lane rules: no e2e before the full merge).
 */
import { expect, test } from '@playwright/test';

import { DEFAULT_TENANT_KEY, SEEDED_API_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

/** uuidv7-shaped id no tenant has ever held — the 404 SHAPE baseline. */
const SYNTHETIC_ID = '018f0000-0000-7000-8000-000000001081';

const promptUsage = (id: string): string => `/api/v1/admin/prompt-templates/${id}/usage`;
const documentUsage = (id: string): string => `/api/v1/admin/document-templates/${id}/usage`;

test.describe('TASK-1081 — template where-used cross-tenant probe', () => {
  let globalToken: string;
  let arcaaiToken: string;
  let promptTemplateId: string;
  let documentTemplateId: string;

  test.beforeAll(async ({ request }) => {
    const globalLogin = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, DEFAULT_TENANT_KEY);
    expect(globalLogin, 'super_admin login (__GLOBAL__) failed').toBeTruthy();
    globalToken = globalLogin!.token;

    const arcaaiLogin = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
    expect(arcaaiLogin, 'super_admin login (ARCAAI) failed').toBeTruthy();
    arcaaiToken = arcaaiLogin!.token;

    const headers = { Authorization: `Bearer ${globalToken}` };

    const prompts = await request.get('/api/v1/admin/prompt-templates?limit=1', { headers });
    expect(prompts.status(), 'list __GLOBAL__ prompt templates').toBe(200);
    const promptRows = ((await prompts.json()) as { data: Array<{ id: string }> }).data;
    expect(promptRows.length, '__GLOBAL__ should ship at least one prompt template').toBeGreaterThan(0);
    promptTemplateId = promptRows[0].id;

    const documents = await request.get('/api/v1/admin/document-templates', { headers });
    expect(documents.status(), 'list __GLOBAL__ document templates').toBe(200);
    const documentRows = (await documents.json()) as Array<{ id: string }>;
    if (documentRows.length > 0) {
      documentTemplateId = documentRows[0].id;
    } else {
      const created = await request.post('/api/v1/admin/document-templates', {
        headers,
        data: { slug: `task-1081-probe-${Date.now()}`, name: 'TASK-1081 probe' },
      });
      expect(created.status(), `create a probe document template — body: ${await created.text()}`).toBe(201);
      documentTemplateId = ((await created.json()) as { id: string }).id;
    }
  });

  test('prompt template: the owning tenant gets the where-used shape', async ({ request }) => {
    const response = await request.get(promptUsage(promptTemplateId), { headers: { Authorization: `Bearer ${globalToken}` } });

    expect(response.status(), await response.text()).toBe(200);
    const body = await response.json();
    expect(typeof body.count).toBe('number');
    expect(Array.isArray(body.agents)).toBe(true);
    expect(Array.isArray(body.workflows)).toBe(true);
    expect(Array.isArray(body.departments)).toBe(true);
    // The run statistics the route always answered stay in the same response.
    expect(typeof body.totalUsages).toBe('number');
  });

  test('prompt template: another tenant`s template is 404 — never 403, never 200', async ({ request }) => {
    const response = await request.get(promptUsage(promptTemplateId), { headers: { Authorization: `Bearer ${arcaaiToken}` } });

    expect(response.status()).toBe(404);
  });

  test('prompt template: an unknown id is the SAME 404', async ({ request }) => {
    const response = await request.get(promptUsage(SYNTHETIC_ID), { headers: { Authorization: `Bearer ${arcaaiToken}` } });

    expect(response.status()).toBe(404);
  });

  test('prompt template: an API key is refused (admin plane)', async ({ request }) => {
    const response = await request.get(promptUsage(promptTemplateId), { headers: { 'X-API-Key': SEEDED_API_KEY } });

    expect(response.status()).toBe(403);
  });

  test('document template: the owning tenant gets the where-used shape', async ({ request }) => {
    const response = await request.get(documentUsage(documentTemplateId), { headers: { Authorization: `Bearer ${globalToken}` } });

    expect(response.status(), await response.text()).toBe(200);
    const body = await response.json();
    expect(typeof body.count).toBe('number');
    expect(typeof body.isTenantDefault).toBe('boolean');
    expect(Array.isArray(body.agents)).toBe(true);
    expect(Array.isArray(body.workflows)).toBe(true);
  });

  test('document template: another tenant`s template is 404 — never 403, never 200', async ({ request }) => {
    const response = await request.get(documentUsage(documentTemplateId), { headers: { Authorization: `Bearer ${arcaaiToken}` } });

    expect(response.status()).toBe(404);
  });

  test('document template: an unknown id is the SAME 404', async ({ request }) => {
    const response = await request.get(documentUsage(SYNTHETIC_ID), { headers: { Authorization: `Bearer ${arcaaiToken}` } });

    expect(response.status()).toBe(404);
  });

  test('document template: an API key is refused (admin plane)', async ({ request }) => {
    const response = await request.get(documentUsage(documentTemplateId), { headers: { 'X-API-Key': SEEDED_API_KEY } });

    expect(response.status()).toBe(403);
  });
});
