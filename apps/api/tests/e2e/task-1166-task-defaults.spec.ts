/**
 * TASK-1166 (Round 3 follow-ups) — ordered task defaults over real HTTP.
 *
 * Covers the three routes the Task defaults console screen now stands on:
 *   - `GET` / `PUT admin/routing-policies/tasks/:taskKey/defaults` — read one tier with its version,
 *     and replace the tier's ordered rows in ONE transaction under If-Match (428 / 412);
 *   - `GET admin/routing-policies/platform-defaults` — the platform defaults by NAME, readable by a
 *     tenant admin, carrying no connection id, endpoint or key;
 *   - `GET admin/routing-policies/tenant-overrides` — the per-task count of tenants with their own
 *     default, platform admins only.
 *
 * The atomicity of the replace (a failure mid-transaction leaves the old rows) is proven in the
 * service suite with a transactional fake; over HTTP this spec proves the contract around it.
 *
 * The platform (SYSTEM) tier is only ever replaced with its OWN current list here, which the route
 * answers without writing, so the spec never changes what other tenants inherit.
 *
 * Fixtures: `arcaai_admin` (ARCAAI tenant admin) edits its own tier; the seeded super admin reads
 * the SYSTEM tier and the count. Serial, because the tests share the ARCAAI text.generation tier.
 *
 * Live-stack requirement: `pnpm test:up:api` against a seeded database.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { SEEDED_API_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const ROUTING = '/api/v1/admin/routing-policies';
const CATALOGUE = '/api/v1/admin/ai-models/catalogue';
const KEY = 'text.generation';
const TIER = (taskKey: string) => `${ROUTING}/tasks/${taskKey}/defaults`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const ifMatch = (token: string, version: number) => ({ ...auth(token), 'If-Match': `"${version}"` });

interface RoutingRow {
  id: string;
  tenantId: string;
  modelId: string | null;
  providerConnectionId: string | null;
  isDefault: boolean;
  priority: number;
  status: string;
}
interface TaskDefaults {
  tenantId: string;
  taskKey: string;
  tier: 'tenant' | 'system';
  version: number;
  candidates: RoutingRow[];
}
interface CatalogueBody {
  models: Array<{ id: string; slug: string; taskType: string; usable: boolean; providerClass: string }>;
}

async function login(request: APIRequestContext, username: string, tenantKey: string, password = 'password123'): Promise<string> {
  const session = await loginUser(request, username, password, tenantKey);
  expect(session, `${username} must log in`).not.toBeNull();
  return session!.token;
}

async function readTier(request: APIRequestContext, token: string, tier: 'tenant' | 'system', taskKey = KEY): Promise<TaskDefaults> {
  const res = await request.get(`${TIER(taskKey)}?tier=${tier}`, { headers: auth(token) });
  expect(res.status(), await res.text()).toBe(200);
  const body = (await res.json()) as TaskDefaults;
  expect(res.headers()['etag'], 'the tier version is the ETag').toBe(`"${body.version}"`);
  return body;
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1166 — ordered task defaults', () => {
  let owner: string;
  let superAdmin: string;
  let ownerTenantId: string;
  let models: string[] = [];
  let original: TaskDefaults;

  test.beforeAll(async ({ request }) => {
    owner = await login(request, 'arcaai_admin', 'ARCAAI');
    superAdmin = await login(request, SEEDED_USERS.superAdmin.username, 'ARCAAI', SEEDED_USERS.superAdmin.password);
    const catalogue = (await (await request.get(CATALOGUE, { headers: auth(owner) })).json()) as CatalogueBody;
    // Platform text models the tenant's plan shows it; a tenant endpoint's model is not needed here.
    models = catalogue.models.filter((m) => m.taskType === 'TEXT_GENERATION' && m.usable && m.providerClass !== 'tenant-self-host').map((m) => m.id);
    original = await readTier(request, owner, 'tenant');
    ownerTenantId = original.tenantId;
  });

  test.afterAll(async ({ request }) => {
    // Put the ARCAAI tier back as it was: the original list, or no live rows at all.
    const now = await readTier(request, owner, 'tenant');
    if (original.candidates.length > 0) {
      const candidates = original.candidates.map((row) => ({
        modelId: row.modelId!,
        ...(row.providerConnectionId ? { providerConnectionId: row.providerConnectionId } : {}),
      }));
      await request.put(TIER(KEY), { headers: ifMatch(owner, now.version), data: { tier: 'tenant', candidates } });
    } else {
      for (const row of now.candidates) await request.delete(`${ROUTING}/${row.id}`, { headers: auth(owner) });
    }
  });

  test('a tenant admin replaces its own tier in one call: ordered, first elected, version moves on', async ({ request }) => {
    test.skip(models.length < 2, 'needs two usable platform text models in the catalogue');
    const before = await readTier(request, owner, 'tenant');
    const res = await request.put(TIER(KEY), {
      headers: ifMatch(owner, before.version),
      data: { tier: 'tenant', candidates: [{ modelId: models[0] }, { modelId: models[1], displayName: 'e2e fallback' }] },
    });
    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as TaskDefaults;
    expect(body.tenantId).toBe(ownerTenantId);
    expect(body.candidates.map((row) => [row.modelId, row.priority, row.isDefault, row.status])).toEqual([
      [models[0], 0, true, 'ACTIVE'],
      [models[1], 1, false, 'ACTIVE'],
    ]);
    expect(body.version).toBeGreaterThan(before.version);
    expect(res.headers()['etag']).toBe(`"${body.version}"`);

    // The GET agrees, and the rows that were replaced are archived, never deleted.
    const after = await readTier(request, owner, 'tenant');
    expect(after.version).toBe(body.version);
    const all = (await (await request.get(`${ROUTING}?taskKey=${KEY}`, { headers: auth(owner) })).json()) as RoutingRow[];
    for (const old of before.candidates) expect(all.find((row) => row.id === old.id)?.status).toBe('ARCHIVED');
    expect(all.filter((row) => row.isDefault && row.status === 'ACTIVE')).toHaveLength(1);
  });

  test('replacing with the same list writes nothing and keeps the version', async ({ request }) => {
    const now = await readTier(request, owner, 'tenant');
    test.skip(now.candidates.length === 0, 'needs a tenant tier with rows');
    const candidates = now.candidates.map((row) => ({
      modelId: row.modelId!,
      ...(row.providerConnectionId ? { providerConnectionId: row.providerConnectionId } : {}),
    }));
    const res = await request.put(TIER(KEY), { headers: ifMatch(owner, now.version), data: { tier: 'tenant', candidates } });
    expect(res.status(), await res.text()).toBe(200);
    expect(((await res.json()) as TaskDefaults).version).toBe(now.version);
  });

  test('OCC: a missing If-Match is 428, a stale one is 412 and changes nothing', async ({ request }) => {
    test.skip(models.length < 1, 'needs a usable platform text model');
    const now = await readTier(request, owner, 'tenant');
    const data = { tier: 'tenant', candidates: [{ modelId: models[0] }] };
    expect((await request.put(TIER(KEY), { headers: auth(owner), data })).status()).toBe(428);
    const stale = await request.put(TIER(KEY), { headers: ifMatch(owner, now.version - 1), data });
    expect(stale.status(), await stale.text()).toBe(412);
    expect((await readTier(request, owner, 'tenant')).version).toBe(now.version);
  });

  test('validation: no candidates, more than three, the same model twice, an unknown tier or task are 400', async ({ request }) => {
    test.skip(models.length < 1, 'needs a usable platform text model');
    const now = await readTier(request, owner, 'tenant');
    const m = models[0]!;
    const bodies = [
      { tier: 'tenant', candidates: [] },
      { tier: 'tenant', candidates: [m, m, m, m].map((modelId, i) => ({ modelId: `${modelId}${i ? `-${i}` : ''}` })) },
      { tier: 'tenant', candidates: [{ modelId: m }, { modelId: m }] },
      { tier: 'global', candidates: [{ modelId: m }] },
      { tier: 'tenant', candidates: [{ modelId: m, unexpected: true }] },
    ];
    for (const data of bodies) {
      const res = await request.put(TIER(KEY), { headers: ifMatch(owner, now.version), data });
      expect(res.status(), `${JSON.stringify(data)} → ${await res.text()}`).toBe(400);
    }
    expect((await request.get(`${TIER('not.a.task')}?tier=tenant`, { headers: auth(owner) })).status()).toBe(400);
    expect((await request.get(`${TIER(KEY)}?tier=global`, { headers: auth(owner) })).status()).toBe(400);
  });

  test('a tenant admin: the SYSTEM tier is 403, a closed key is 403, a foreign tenant is 404', async ({ request }) => {
    expect((await request.get(`${TIER(KEY)}?tier=system`, { headers: auth(owner) })).status()).toBe(403);
    const systemWrite = await request.put(TIER(KEY), {
      headers: ifMatch(owner, 1),
      data: { tier: 'system', candidates: [{ modelId: models[0] ?? 'x' }] },
    });
    expect(systemWrite.status(), await systemWrite.text()).toBe(403);
    expect((await request.get(`${TIER('guardrail.validate')}?tier=tenant`, { headers: auth(owner) })).status()).toBe(403);
    const foreign = await request.get(`${TIER(KEY)}?tier=tenant&tenantId=50000000-0000-0000-0000-000000000000`, { headers: auth(owner) });
    expect(foreign.status()).toBe(404);
  });

  test('an API key is refused on the admin plane', async ({ request }) => {
    const res = await request.put(TIER(KEY), {
      headers: { 'X-API-Key': SEEDED_API_KEY, 'If-Match': '"1"' },
      data: { tier: 'tenant', candidates: [{ modelId: 'x' }] },
    });
    expect(res.status()).toBe(403);
  });

  test('a super admin reads the SYSTEM tier and a same-list replace leaves it untouched', async ({ request }) => {
    const system = await readTier(request, superAdmin, 'system');
    expect(system.tenantId).toBe('00000000-0000-0000-0000-000000000000');
    test.skip(system.candidates.length === 0, 'no platform text default seeded');
    const candidates = system.candidates.map((row) => ({
      modelId: row.modelId!,
      ...(row.providerConnectionId ? { providerConnectionId: row.providerConnectionId } : {}),
    }));
    const res = await request.put(TIER(KEY), { headers: ifMatch(superAdmin, system.version), data: { tier: 'system', candidates } });
    expect(res.status(), await res.text()).toBe(200);
    expect(((await res.json()) as TaskDefaults).version).toBe(system.version);
  });

  test('platform-defaults: a tenant admin sees names in order and nothing secret', async ({ request }) => {
    const res = await request.get(`${ROUTING}/platform-defaults`, { headers: auth(owner) });
    expect(res.status(), await res.text()).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as Array<{
      taskKey: string;
      models: Array<{ position: number; modelId: string; modelSlug: string; providerName: string | null }>;
    }>;
    expect(body.map((entry) => entry.taskKey)).toEqual(['text.generation', 'stt.transcribe', 'tts.synthesize']);
    for (const entry of body) {
      expect(entry.models.length).toBeLessThanOrEqual(3);
      entry.models.forEach((model, index) => expect(model.position).toBe(index));
    }
    expect(text).not.toMatch(/providerConnectionId|baseUrl|endpoint|apiKey|secret|credential/i);

    // It agrees with the SYSTEM tier the platform admin reads.
    const system = await readTier(request, superAdmin, 'system');
    const firstSystemModel = system.candidates[0]?.modelId;
    if (firstSystemModel && body[0]!.models[0]) expect(body[0]!.models[0].modelId).toBe(firstSystemModel);
  });

  test('tenant-overrides: platform admins only, one entry per task, counting this tenant once it has a default', async ({ request }) => {
    expect((await request.get(`${ROUTING}/tenant-overrides`, { headers: auth(owner) })).status()).toBe(403);
    const res = await request.get(`${ROUTING}/tenant-overrides`, { headers: auth(superAdmin) });
    expect(res.status(), await res.text()).toBe(200);
    const body = (await res.json()) as Array<{ taskKey: string; tenantCount: number; tenantIds: string[] }>;
    const text = body.find((entry) => entry.taskKey === KEY);
    expect(text).toBeTruthy();
    for (const entry of body) {
      expect(entry.tenantCount).toBe(entry.tenantIds.length);
      expect(entry.tenantIds).not.toContain('00000000-0000-0000-0000-000000000000');
    }
    const ownNow = await readTier(request, owner, 'tenant');
    if (ownNow.candidates.length > 0) expect(text!.tenantIds).toContain(ownerTenantId);
  });
});
