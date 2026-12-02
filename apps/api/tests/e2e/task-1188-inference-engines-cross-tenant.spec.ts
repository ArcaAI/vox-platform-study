/**
 * TASK-1188 C-1 / D3 / B3 — the SYSTEM inference-engine registry is invisible to a tenant.
 *
 * `admin/inference-engines` is SUPER_ADMIN only and every other caller gets 404 — on the list, on a
 * real engine id, and on every write (create, PATCH with If-Match, retire). The probes run against a
 * REAL seeded engine id (P2-OD-2 seeds `lm-studio`), so a 404 is not an artefact of a made-up id, and
 * the engine is re-read afterwards to prove no tenant probe changed it.
 *
 * B3 — the `model-registry` plane: a tenant admin cannot create or update a `model-registry`
 * connection (the documented `assertWriteAllowed` 403 — a tenant acting on its own tier) and cannot
 * read the platform row back (404).
 *
 * Needs the seeded test stack (`pnpm test:up:api`); not run by the lane that wrote it.
 */
import { test, expect } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const BASE = '/api/v1/admin/inference-engines';

interface EngineRow {
  id: string;
  slug: string;
  status: string;
  version: number;
  connectionId: string;
}

test.describe('TASK-1188 — inference engine registry is platform-only (404 for a tenant)', () => {
  let superAdminToken: string;
  let tenantAdminToken: string;
  let engine: EngineRow;

  test.beforeAll(async ({ request }) => {
    const sa = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
    expect(sa, 'super_admin login failed').toBeTruthy();
    superAdminToken = sa!.token;

    const ta = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(ta, 'tenant_admin login (__GLOBAL__) failed').toBeTruthy();
    tenantAdminToken = ta!.token;

    const list = await request.get(BASE, { headers: { Authorization: `Bearer ${superAdminToken}` } });
    expect(list.status(), 'super admin lists the registry').toBe(200);
    const rows = (await list.json()) as EngineRow[];
    const seeded = rows.find((r) => r.slug === 'lm-studio');
    expect(seeded, 'the seed registers the lm-studio engine (P2-OD-2)').toBeTruthy();
    engine = seeded!;
  });

  const asTenant = () => ({ Authorization: `Bearer ${tenantAdminToken}` });

  test('super admin: the list never carries a RETIRED engine and reads one by id', async ({ request }) => {
    const list = (await (await request.get(BASE, { headers: { Authorization: `Bearer ${superAdminToken}` } })).json()) as EngineRow[];
    expect(list.every((r) => r.status !== 'RETIRED')).toBe(true);
    const one = await request.get(`${BASE}/${engine.id}`, { headers: { Authorization: `Bearer ${superAdminToken}` } });
    expect(one.status()).toBe(200);
    expect(((await one.json()) as EngineRow).slug).toBe('lm-studio');
  });

  test('tenant admin: GET list → 404', async ({ request }) => {
    expect((await request.get(BASE, { headers: asTenant() })).status()).toBe(404);
  });

  test('tenant admin: GET a real engine id → 404 (no existence leak)', async ({ request }) => {
    const res = await request.get(`${BASE}/${engine.id}`, { headers: asTenant() });
    expect(res.status()).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain('lm-studio');
  });

  test('tenant admin: POST create → 404, nothing registered', async ({ request }) => {
    const res = await request.post(BASE, {
      headers: asTenant(),
      data: {
        slug: 'tenant-sneaky-engine',
        engineType: 'external-openai-compatible',
        servedTasks: ['llm'],
        acceptedFormats: ['GGUF'],
        mode: 'external',
        connectionId: engine.connectionId,
      },
    });
    expect(res.status()).toBe(404);
    const list = (await (
      await request.get(`${BASE}?includeRetired=true`, { headers: { Authorization: `Bearer ${superAdminToken}` } })
    ).json()) as EngineRow[];
    expect(list.some((r) => r.slug === 'tenant-sneaky-engine')).toBe(false);
  });

  test('tenant admin: PATCH with If-Match → 404', async ({ request }) => {
    const res = await request.patch(`${BASE}/${engine.id}`, {
      headers: { ...asTenant(), 'If-Match': `"${engine.version}"` },
      data: { name: 'owned by a tenant' },
    });
    expect(res.status()).toBe(404);
  });

  test('tenant admin: POST :id/retire → 404', async ({ request }) => {
    expect((await request.post(`${BASE}/${engine.id}/retire`, { headers: asTenant() })).status()).toBe(404);
  });

  test('after every tenant probe the engine is unchanged', async ({ request }) => {
    const res = await request.get(`${BASE}/${engine.id}`, { headers: { Authorization: `Bearer ${superAdminToken}` } });
    const after = (await res.json()) as EngineRow;
    expect(after.status).not.toBe('RETIRED');
    expect(after.version).toBe(engine.version);
  });
});

test.describe('TASK-1188 B3 — a tenant admin cannot write or read the model-registry plane', () => {
  let tenantAdminToken: string;

  test.beforeAll(async ({ request }) => {
    const ta = await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
    expect(ta, 'tenant_admin login (__GLOBAL__) failed').toBeTruthy();
    tenantAdminToken = ta!.token;
  });

  test('PUT model-registry/huggingface (create) is refused and stores nothing', async ({ request }) => {
    const res = await request.put('/api/v1/admin/providers/model-registry/huggingface', {
      headers: { Authorization: `Bearer ${tenantAdminToken}`, 'If-Match': '"0"' },
      data: { apiKey: 'hf_tenant_token', enabled: true },
    });
    // `assertWriteAllowed`: a tenant acting on its own tier is told it may not (403), never served.
    expect(res.status()).toBe(403);
    const read = await request.get('/api/v1/admin/providers/model-registry/huggingface', {
      headers: { Authorization: `Bearer ${tenantAdminToken}` },
    });
    expect(read.status()).toBe(404);
  });

  test('PUT a named model-registry sibling is refused too', async ({ request }) => {
    const res = await request.put('/api/v1/admin/providers/model-registry/my-hub', {
      headers: { Authorization: `Bearer ${tenantAdminToken}`, 'If-Match': '"0"' },
      data: { provider: 'huggingface', apiKey: 'hf_tenant_token', enabled: true },
    });
    expect(res.status()).toBe(403);
  });
});
