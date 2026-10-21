/**
 * TASK-1086 — `GET /api/v1/admin/agents/:slug/runs` and `GET /api/v1/admin/agents/:slug/runs/:runId`:
 * the per-agent run history, 404-over-403 across tenants, PHI masked by default.
 *
 *  1. an unknown slug is 404 on both routes, and an API key is refused (403 — the admin plane is
 *     `@ForbidApiKey()`), whatever its scopes;
 *  2. a run started in tenant A is listed for tenant A's admin (kind `real`, source `run`), its detail
 *     is MASKED by default (the input text never appears) and `reveal=true` returns it unmasked;
 *  3. tenant B's admin — even holding a lineage of the SAME slug (the reference set is cloned into
 *     every tenant) — never lists tenant A's run, and reading it by id is the same 404 as an unknown id;
 *  4. `?runKind=test` on an invocation lands under `kind=test`.
 *
 * Cases 2–4 need a PUBLISHED TEXT_GENERATION agent in the owner tenant. A run row exists from the
 * 202 on, even when no model is reachable (the run then ends FAILED — still a run). When the seed
 * carries no such agent, or the start is refused before the 202, the case SKIPS with that reason.
 *
 * Prerequisites: API on the test DB (`pnpm test:up:api`), seeded. NOT executed by the lane that wrote
 * it (TASK-1086) — the orchestrator runs the e2e suite after the merge.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const UNKNOWN_RUN = '00000000-0000-0000-0000-000000000000';
const PROBE_TEXT = 'TASK-1086 e2e probe — masked by default.';

interface CreatedApiKey {
  id: string;
  rawKey: string;
}

interface HistoryPage {
  data: { runId: string; kind: string; source: string; status: string }[];
  nextCursor: string | null;
  hasMore: boolean;
}

async function createScopedApiKey(request: APIRequestContext, token: string, scopes: string[], namePrefix: string): Promise<CreatedApiKey> {
  const response = await request.post('/api/v1/admin/api-keys', {
    headers: { Authorization: `Bearer ${token}` },
    data: { keyName: `${namePrefix}-${Date.now()}`, keyType: 'SDK', scopes },
  });
  expect(response.status(), `API key creation failed for ${namePrefix}`).toBe(201);
  const body = await response.json();
  return { id: body.apiKey.id, rawKey: body.rawKey };
}

async function findTextAgent(request: APIRequestContext, rawKey: string): Promise<string | null> {
  const response = await request.get('/api/v1/agents?task=TEXT_GENERATION', { headers: { 'X-API-Key': rawKey } });
  if (response.status() !== 200) return null;
  const body = (await response.json()) as unknown;
  const rows = Array.isArray(body) ? body : ((body as { data?: unknown[] }).data ?? []);
  const first = rows.find((row) => typeof (row as { slug?: unknown }).slug === 'string') as { slug: string } | undefined;
  return first?.slug ?? null;
}

test.describe('TASK-1086 — agent run history (admin plane, cross-tenant)', () => {
  let ownerAdminToken: string;
  let foreignAdminToken: string;
  const ownerKeyIds: string[] = [];

  test.beforeAll(async ({ request }) => {
    const owner = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(owner?.token, 'owner-tenant admin login failed').toBeTruthy();
    ownerAdminToken = owner!.token as string;
    // ARCAAI is the super admin's own tenant in the seed — used purely as "a foreign tenant".
    const foreign = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
    expect(foreign?.token, 'foreign-tenant login failed').toBeTruthy();
    foreignAdminToken = foreign!.token as string;
  });

  test.afterAll(async ({ request }) => {
    for (const id of ownerKeyIds) {
      await request.delete(`/api/v1/admin/api-keys/${id}`, { headers: { Authorization: `Bearer ${ownerAdminToken}` } }).catch(() => {});
    }
  });

  test('an unknown slug is 404 on both routes; an API key is refused on the admin plane', async ({ request }) => {
    const auth = { Authorization: `Bearer ${ownerAdminToken}` };
    expect((await request.get('/api/v1/admin/agents/no_such_agent_e2e_1086/runs', { headers: auth })).status()).toBe(404);
    expect((await request.get(`/api/v1/admin/agents/no_such_agent_e2e_1086/runs/${UNKNOWN_RUN}`, { headers: auth })).status()).toBe(404);

    const key = await createScopedApiKey(request, ownerAdminToken, ['agent:definition:read', 'agent:invocation:write'], 'task-1086-history-apikey');
    ownerKeyIds.push(key.id);
    expect((await request.get('/api/v1/admin/agents/any/runs', { headers: { 'X-API-Key': key.rawKey } })).status()).toBe(403);
  });

  test('a malformed cursor or filter is 400', async ({ request }) => {
    const key = await createScopedApiKey(request, ownerAdminToken, ['agent:definition:read'], 'task-1086-history-400');
    ownerKeyIds.push(key.id);
    const slug = await findTextAgent(request, key.rawKey);
    test.skip(slug === null, 'the owner tenant has no published TEXT_GENERATION agent');
    const auth = { Authorization: `Bearer ${ownerAdminToken}` };
    expect((await request.get(`/api/v1/admin/agents/${slug}/runs?cursor=%25%25`, { headers: auth })).status()).toBe(400);
    expect((await request.get(`/api/v1/admin/agents/${slug}/runs?kind=bogus`, { headers: auth })).status()).toBe(400);
    expect((await request.get(`/api/v1/admin/agents/${slug}/runs?limit=1000`, { headers: auth })).status()).toBe(400);
  });

  test('owner lists its run, reads it masked, reveals it; the foreign tenant never sees it', async ({ request }) => {
    const ownerKey = await createScopedApiKey(
      request,
      ownerAdminToken,
      ['agent:definition:read', 'agent:invocation:write'],
      'task-1086-history-owner',
    );
    ownerKeyIds.push(ownerKey.id);
    const slug = await findTextAgent(request, ownerKey.rawKey);
    test.skip(slug === null, 'the owner tenant has no published TEXT_GENERATION agent; an agent run cannot be created here');

    const started = await request.post(`/api/v1/agents/${slug}/runs`, { headers: { 'X-API-Key': ownerKey.rawKey }, data: { message: PROBE_TEXT } });
    test.skip(started.status() !== 202, `the run start was refused before the 202 (${started.status()}); no run row exists`);
    const { runId } = (await started.json()) as { runId: string };

    const owner = { Authorization: `Bearer ${ownerAdminToken}` };
    const list = await request.get(`/api/v1/admin/agents/${slug}/runs?limit=50`, { headers: owner });
    expect(list.status()).toBe(200);
    const page = (await list.json()) as HistoryPage;
    const row = page.data.find((entry) => entry.runId === runId);
    expect(row, 'the owner’s run is in its history').toBeTruthy();
    expect(row).toMatchObject({ kind: 'real', source: 'run' });
    expect(JSON.stringify(page)).not.toContain(PROBE_TEXT);

    const masked = await request.get(`/api/v1/admin/agents/${slug}/runs/${runId}`, { headers: owner });
    expect(masked.status()).toBe(200);
    const maskedBody = await masked.json();
    expect(maskedBody.masked).toBe(true);
    expect(JSON.stringify(maskedBody)).not.toContain(PROBE_TEXT);

    const revealed = await request.get(`/api/v1/admin/agents/${slug}/runs/${runId}?reveal=true`, { headers: owner });
    expect(revealed.status()).toBe(200);
    const revealedBody = await revealed.json();
    expect(revealedBody.masked).toBe(false);
    expect(revealedBody.input).toMatchObject({ message: PROBE_TEXT });

    const foreign = { Authorization: `Bearer ${foreignAdminToken}` };
    const byId = await request.get(`/api/v1/admin/agents/${slug}/runs/${runId}?reveal=true`, { headers: foreign });
    const unknown = await request.get(`/api/v1/admin/agents/${slug}/runs/${UNKNOWN_RUN}`, { headers: foreign });
    expect(byId.status(), 'a foreign tenant must not learn the run exists').toBe(404);
    expect(byId.status(), 'foreign answer is indistinguishable from an unknown id').toBe(unknown.status());
    const foreignList = await request.get(`/api/v1/admin/agents/${slug}/runs?limit=100`, { headers: foreign });
    // 404 when the foreign tenant holds no lineage of this slug; 200 with its OWN runs when it does.
    expect([200, 404]).toContain(foreignList.status());
    if (foreignList.status() === 200) {
      const foreignPage = (await foreignList.json()) as HistoryPage;
      expect(foreignPage.data.some((entry) => entry.runId === runId)).toBe(false);
    }
  });

  test('?runKind=test on an invocation is listed under kind=test', async ({ request }) => {
    const ownerKey = await createScopedApiKey(
      request,
      ownerAdminToken,
      ['agent:definition:read', 'agent:invocation:write'],
      'task-1086-history-test',
    );
    ownerKeyIds.push(ownerKey.id);
    const slug = await findTextAgent(request, ownerKey.rawKey);
    test.skip(slug === null, 'the owner tenant has no published TEXT_GENERATION agent');

    const invoked = await request.post(`/api/v1/agents/${slug}/invocations?runKind=test`, {
      headers: { 'X-API-Key': ownerKey.rawKey },
      data: { message: PROBE_TEXT },
    });
    // A refusal BEFORE the model (400 / 402 / 429) writes no run; a model failure still does.
    test.skip([400, 402, 429].includes(invoked.status()), `the invocation was refused before it ran (${invoked.status()})`);

    const owner = { Authorization: `Bearer ${ownerAdminToken}` };
    await expect
      .poll(async () => {
        const response = await request.get(`/api/v1/admin/agents/${slug}/runs?kind=test&limit=20`, { headers: owner });
        const page = (await response.json()) as HistoryPage;
        return page.data.some((entry) => entry.kind === 'test' && entry.source === 'invocation');
      })
      .toBe(true);
    const real = (await (await request.get(`/api/v1/admin/agents/${slug}/runs?kind=real&limit=100`, { headers: owner })).json()) as HistoryPage;
    expect(real.data.every((entry) => entry.kind === 'real')).toBe(true);
  });
});
