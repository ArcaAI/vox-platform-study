/**
 * TASK-1150 — a tenant's own OpenAI-compatible endpoint, over real HTTP.
 *
 * Proves what only a live gateway plus a seeded database can: the save-time egress check (AC-1),
 * the tenant write surface for `openai-compatible` (AC-6/7/9), keyless endpoints (AC-8), a model
 * registered on the endpoint reaching the catalogue as `tenant-self-host` (AC-12), tenant isolation
 * (AC-10), the three task defaults a tenant admin may elect (AC-38) and the tenant-scoped attempt
 * read (AC-29 read plane).
 *
 * ENVIRONMENT. Saving a tenant endpoint resolves its host over real DNS, so the happy path uses
 * `https://example.com/v1`: a stable public name (IANA-reserved, never an inference server, not on
 * the cloud-vendor list). NOTHING here calls the endpoint: no Test connection, no generate, and no
 * model is loaded. The feature flag `tenantSelfHostedInference.enabled` ships ON; if an operator
 * turned it off for the e2e tenant the create step reports 403 `TENANT_SELF_HOSTED_INFERENCE_DISABLED`.
 *
 * Fixtures: `arcaai_admin` (ARCAAI tenant) owns the endpoint; the `__GLOBAL__` tenant admin is the
 * stranger. Serial, because both share the one connection slug below.
 *
 * Live-stack requirement: `pnpm test:up:api` against a seeded database.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const PROVIDERS = '/api/v1/admin/providers';
const CATALOGUE = '/api/v1/admin/ai-models/catalogue';
const ROUTING = '/api/v1/admin/routing-policies';
const ATTEMPTS = '/api/v1/admin/inference-attempts';
const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const PUBLIC_URL = 'https://example.com/v1';

const SLUG = 'e2e-selfhost-1150';
const MODEL = { wireModelId: 'task1150-e2e-model', name: 'TASK-1150 e2e model', taskType: 'TEXT_GENERATION' };

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const put = (token: string, version = 0) => ({ ...auth(token), 'If-Match': `"${version}"` });

interface ConnectionBody {
  id: string;
  tenantId: string;
  provider: string;
  slug: string;
  version: number;
  baseUrl: string | null;
  hasKey: boolean;
}
interface CatalogueBody {
  models: Array<{ id: string; slug: string; providerId: string; providerClass: string }>;
}

async function login(request: APIRequestContext, username: string, tenantKey: string, password = 'password123'): Promise<string> {
  const session = await loginUser(request, username, password, tenantKey);
  expect(session, `${username} must log in`).not.toBeNull();
  return session!.token;
}

async function removeIfPresent(request: APIRequestContext, token: string): Promise<void> {
  const read = await request.get(`${PROVIDERS}/llm/${SLUG}`, { headers: auth(token) });
  if (read.status() !== 200 || ((await read.json()) as ConnectionBody).version === 0) return;
  await request.put(`${PROVIDERS}/llm/${SLUG}/models`, { headers: auth(token), data: { models: [] } });
  await request.delete(`${PROVIDERS}/llm/${SLUG}`, { headers: auth(token) });
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1150 — tenant self-hosted endpoint', () => {
  let owner: string;
  let stranger: string;
  let superAdmin: string;

  test.beforeAll(async ({ request }) => {
    owner = await login(request, 'arcaai_admin', 'ARCAAI');
    stranger = await login(request, SEEDED_USERS.admin.username, DEFAULT_TENANT_KEY, SEEDED_USERS.admin.password);
    superAdmin = await login(request, SEEDED_USERS.superAdmin.username, 'ARCAAI', SEEDED_USERS.superAdmin.password);
    await removeIfPresent(request, owner);
  });

  test.afterAll(async ({ request }) => {
    await removeIfPresent(request, owner);
  });

  async function create(request: APIRequestContext, extra: Record<string, unknown> = {}) {
    return request.put(`${PROVIDERS}/llm/${SLUG}`, {
      headers: put(owner),
      data: {
        provider: 'openai-compatible',
        name: 'E2E lab endpoint',
        enabled: true,
        baseUrl: PUBLIC_URL,
        extraJson: { authMode: 'none' },
        ...extra,
      },
    });
  }

  test('AC-6/8/12: create keyless, register a model, see it as tenant-self-host, then delete', async ({ request }) => {
    const created = await create(request);
    expect(created.status(), await created.text()).toBe(200);
    const row = (await created.json()) as ConnectionBody;
    expect(row.provider).toBe('openai-compatible');
    expect(row.baseUrl).toBe(PUBLIC_URL);
    expect(row.hasKey, 'authMode none stores no key').toBe(false);

    const declared = await request.put(`${PROVIDERS}/llm/${SLUG}/models`, { headers: auth(owner), data: { models: [MODEL] } });
    expect(declared.status(), await declared.text()).toBe(200);

    const catalogue = (await (await request.get(CATALOGUE, { headers: auth(owner) })).json()) as CatalogueBody;
    const entry = catalogue.models.find((m) => m.slug.includes('task1150-e2e-model'));
    expect(entry, 'the registered model must be pickable').toBeTruthy();
    expect(entry!.providerClass).toBe('tenant-self-host');

    // The tenant list shows its own endpoint unmasked.
    const list = (await (await request.get(`${PROVIDERS}/llm`, { headers: auth(owner) })).json()) as ConnectionBody[];
    expect(list.some((r) => r.slug === SLUG && r.baseUrl === PUBLIC_URL)).toBe(true);

    expect((await request.put(`${PROVIDERS}/llm/${SLUG}/models`, { headers: auth(owner), data: { models: [] } })).status()).toBe(200);
    const deleted = await request.delete(`${PROVIDERS}/llm/${SLUG}`, { headers: auth(owner) });
    expect([200, 204], await deleted.text()).toContain(deleted.status());

    const gone = (await (await request.get(CATALOGUE, { headers: auth(owner) })).json()) as CatalogueBody;
    expect(gone.models.some((m) => m.slug.includes('task1150-e2e-model'))).toBe(false);
  });

  test('AC-6: stt and tts accept the provider too', async ({ request }) => {
    for (const service of ['stt', 'tts']) {
      const slug = `e2e-selfhost-1150-${service}`;
      const saved = await request.put(`${PROVIDERS}/${service}/${slug}`, {
        headers: put(owner),
        data: { provider: 'openai-compatible', enabled: false, baseUrl: PUBLIC_URL, extraJson: { authMode: 'none' } },
      });
      expect(saved.status(), `${service}: ${await saved.text()}`).toBe(200);
      const deleted = await request.delete(`${PROVIDERS}/${service}/${slug}`, { headers: auth(owner) });
      expect([200, 204]).toContain(deleted.status());
    }
  });

  test.describe('refusals', () => {
    test('AC-9: http:// is a 400', async ({ request }) => {
      const res = await create(request, { baseUrl: 'http://example.com/v1' });
      expect(res.status(), await res.text()).toBe(400);
    });

    test('AC-1: private, loopback and metadata addresses are a 400', async ({ request }) => {
      for (const baseUrl of ['https://10.0.0.5/v1', 'https://127.0.0.1/v1', 'https://169.254.169.254/v1', 'https://localhost/v1']) {
        const res = await create(request, { baseUrl });
        expect(res.status(), `${baseUrl}: ${await res.text()}`).toBe(400);
      }
    });

    test('AC-9: a cloud vendor host is a 400 naming CLOUD_VENDOR_HOST', async ({ request }) => {
      const res = await create(request, { baseUrl: 'https://api.openai.com/v1' });
      expect(res.status()).toBe(400);
      expect(await res.text()).toContain('CLOUD_VENDOR_HOST');
    });

    test('AC-8: a keyless endpoint that also sends a key is a 400', async ({ request }) => {
      const res = await create(request, { apiKey: 'sk-not-needed' });
      expect(res.status(), await res.text()).toBe(400);
    });

    test('AC-7: the integration planes refuse openai-compatible for a tenant', async ({ request }) => {
      for (const service of ['embeddings', 'rerank', 'vector', 'model-registry']) {
        const res = await request.put(`${PROVIDERS}/${service}/openai-compatible`, {
          headers: put(owner),
          data: { provider: 'openai-compatible', enabled: false, baseUrl: PUBLIC_URL, extraJson: { authMode: 'none' } },
        });
        expect([400, 403, 404], `${service} -> ${res.status()}`).toContain(res.status());
      }
    });

    // TASK-1166 OD-1 reversed the TASK-1150 refusal: the SYSTEM tier MAY hold `openai-compatible` (a
    // built-in self-hosted provider), but only with a `providerType`. Without one it is still a 400.
    test('a SYSTEM openai-compatible row needs a providerType (CONNECTION_PROVIDER_TYPE_REQUIRED)', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/llm/openai-compatible?tenantId=${SYSTEM_TENANT_ID}`, {
        headers: put(superAdmin),
        data: { enabled: false, baseUrl: PUBLIC_URL, extraJson: { authMode: 'none' } },
      });
      expect(res.status(), await res.text()).toBe(400);
      expect(await res.text()).toContain('CONNECTION_PROVIDER_TYPE_REQUIRED');
    });
  });

  test.describe('tenant isolation (AC-10)', () => {
    let connectionId: string;
    let ownerTenantId: string;
    let modelId: string;

    test.beforeAll(async ({ request }) => {
      const created = await create(request);
      expect(created.status(), await created.text()).toBe(200);
      const row = (await created.json()) as ConnectionBody;
      connectionId = row.id;
      ownerTenantId = row.tenantId;
      const declared = await request.put(`${PROVIDERS}/llm/${SLUG}/models`, { headers: auth(owner), data: { models: [MODEL] } });
      expect(declared.status(), await declared.text()).toBe(200);
      const catalogue = (await (await request.get(CATALOGUE, { headers: auth(owner) })).json()) as CatalogueBody;
      modelId = catalogue.models.find((m) => m.slug.includes('task1150-e2e-model'))!.id;
    });

    test.afterAll(async ({ request }) => {
      await removeIfPresent(request, owner);
    });

    test('the stranger neither lists nor reads the connection, and does not see the model', async ({ request }) => {
      const read = await request.get(`${PROVIDERS}/llm/${SLUG}`, { headers: auth(stranger) });
      expect(read.status()).toBe(404);
      const list = (await (await request.get(`${PROVIDERS}/llm`, { headers: auth(stranger) })).json()) as ConnectionBody[];
      expect(list.some((r) => r.slug === SLUG)).toBe(false);
      const catalogue = (await (await request.get(CATALOGUE, { headers: auth(stranger) })).json()) as CatalogueBody;
      expect(catalogue.models.some((m) => m.id === modelId)).toBe(false);
    });

    test('a routing default naming the foreign connection id or model id is a 404', async ({ request }) => {
      const byConnection = await request.post(ROUTING, {
        headers: auth(stranger),
        data: { taskKey: 'text.generation', providerConnectionId: connectionId, modelRef: undefined },
      });
      // No `modelId` yet: the binding check on the connection runs before the "names a model" check,
      // or the model-less body is a 400. Either way nothing about the foreign row is confirmed.
      expect([400, 404], await byConnection.text()).toContain(byConnection.status());

      const byModel = await request.post(ROUTING, { headers: auth(stranger), data: { taskKey: 'text.generation', modelId } });
      expect(byModel.status(), await byModel.text()).toBe(404);

      const both = await request.post(ROUTING, {
        headers: auth(stranger),
        data: { taskKey: 'text.generation', modelId, providerConnectionId: connectionId },
      });
      expect(both.status(), await both.text()).toBe(404);
    });

    test('AC-38: a tenant admin reads the three electable keys only, and only on its own tenant', async ({ request }) => {
      for (const taskKey of ['text.generation', 'stt.transcribe', 'tts.synthesize']) {
        const res = await request.get(`${ROUTING}/effective?taskKey=${taskKey}`, { headers: auth(owner) });
        expect(res.status(), `${taskKey}: ${await res.text()}`).toBe(200);
      }
      const closed = await request.get(`${ROUTING}/effective?taskKey=guardrail.validate`, { headers: auth(owner) });
      expect(closed.status()).toBe(403);

      const foreign = await request.get(`${ROUTING}?tenantId=${ownerTenantId}`, { headers: auth(stranger) });
      expect([403, 404]).toContain(foreign.status());

      const closedWrite = await request.post(ROUTING, { headers: auth(owner), data: { taskKey: 'guardrail.validate', modelId } });
      expect(closedWrite.status()).toBe(403);
    });

    test('a tenant admin may not name a SYSTEM connection in a routing default', async ({ request }) => {
      const system = await request.get(`${PROVIDERS}/llm/openai?tenantId=${SYSTEM_TENANT_ID}`, { headers: auth(superAdmin) });
      expect(system.status()).toBe(200);
      const systemId = ((await system.json()) as ConnectionBody).id;
      const res = await request.post(ROUTING, {
        headers: auth(owner),
        data: { taskKey: 'text.generation', modelId, providerConnectionId: systemId },
      });
      expect(res.status(), await res.text()).toBe(403);
    });

    test('inference attempts: a tenant reads only its own rows; a foreign tenantId is a 404', async ({ request }) => {
      const own = await request.get(`${ATTEMPTS}?limit=50`, { headers: auth(owner) });
      expect(own.status(), await own.text()).toBe(200);
      const page = (await own.json()) as { data: Array<{ tenantId: string }> };
      for (const attempt of page.data) expect(attempt.tenantId).toBe(ownerTenantId);

      const foreign = await request.get(`${ATTEMPTS}?tenantId=${ownerTenantId}`, { headers: auth(stranger) });
      expect(foreign.status()).toBe(404);
      const platform = await request.get(`${ATTEMPTS}?tenantId=${SYSTEM_TENANT_ID}`, { headers: auth(stranger) });
      expect(platform.status()).toBe(404);

      // The platform admin may address any tenant.
      const asPlatform = await request.get(`${ATTEMPTS}?tenantId=${ownerTenantId}&limit=5`, { headers: auth(superAdmin) });
      expect(asPlatform.status()).toBe(200);
    });
  });

  test('AC-35: a tenant list of admin/providers/llm shows built-ins with no URL and no key state', async ({ request }) => {
    const rows = (await (await request.get(`${PROVIDERS}/llm`, { headers: auth(owner) })).json()) as Array<
      ConnectionBody & { managedBy?: string; extraJson: unknown }
    >;
    const builtIns = rows.filter((r) => r.managedBy === 'platform');
    for (const row of builtIns) {
      expect(row.baseUrl).toBeNull();
      expect(row.hasKey).toBe(false);
      expect(row.extraJson).toBeNull();
      // By SLUG, not provider: since TASK-1166 OD-1 several built-ins share `openai-compatible`, and
      // `…/llm/openai-compatible` names the tenant's OWN default row of that provider (200 is right there).
      expect((await request.get(`${PROVIDERS}/llm/${row.slug ?? row.provider}`, { headers: auth(owner) })).status()).toBe(404);
    }
  });
});
