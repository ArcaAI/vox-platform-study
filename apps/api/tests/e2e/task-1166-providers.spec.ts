/**
 * TASK-1166 (A, B) — platform self-hosted providers and register-from-provider, over real HTTP.
 *
 * Pins what only a live gateway plus a seeded database can show:
 *   - AC-A1/A2: a platform admin creates SYSTEM `openai-compatible` connections on llm / stt / tts as
 *     slug-addressed SIBLINGS, each with a provider type; re-creating a taken slug is a 409 naming a
 *     free slug; embeddings stays refused (AC-A5).
 *   - AC-A3: a tenant lists the built-in provider with type, kind, health and model count, and never
 *     its URL, key or extras; a tenant cannot read it singly.
 *   - AC-B1: discover on the stored connection, as the platform; a tenant cannot reach a SYSTEM row.
 *   - AC-B2..B5: register-from-provider — batch create, 409 per id, context length required for the
 *     Ollama / LM Studio types, a plan outside STARTER / PRO / ENTERPRISE refused, platform-only and
 *     tenant-less, engine rows not registrable, `discovery/register` still 410.
 *
 * ENVIRONMENT. Nothing here reaches an inference server. The SYSTEM base URLs use the reserved
 * `.invalid` TLD, so the discover probe answers `ok: false` with no listed models; that is the
 * point — the route still answers 200 and lists the REGISTERED ids (`listed: false`).
 *
 * Fixtures: `super_admin` logged in with NO tenant key (home = SYSTEM, no working tenant: the only
 * caller who may manage the registry); `arcaai_admin` is the tenant admin. Serial: the cases share
 * the connections created in `beforeAll`.
 *
 * Live-stack requirement: `pnpm test:up:api` against a seeded database (`RESET_DB=false` when seeded).
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const PROVIDERS = '/api/v1/admin/providers';
const MODELS = '/api/v1/admin/ai-models';
const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const ARCAAI_TENANT_ID = '50000000-0000-0000-0000-000000000001';
const UNKNOWN_UUID = '0190e6b2-0000-7000-8000-00000000dead';

const SLUG = 'e2e-1166-pool';
const SIBLING = 'e2e-1166-pool-b';
const OLLAMA_SLUG = 'e2e-1166-ollama';
const BASE_URL = 'http://hope-e2e-1166.invalid:8000/v1';
/** Unique per run: a deleted model keeps its slug, and slugs derive from the wire id. */
const RUN = Date.now().toString(36);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const ifMatch = (token: string, version = 0) => ({ ...auth(token), 'If-Match': `"${version}"` });
const system = `?tenantId=${SYSTEM_TENANT_ID}`;

interface ConnectionBody {
  id: string;
  tenantId: string;
  service: string;
  provider: string;
  slug: string;
  version: number;
  baseUrl: string | null;
  hasKey: boolean;
  extraJson: unknown;
  enabled: boolean;
  managedBy?: string;
  providerType: string | null;
  kind?: string;
  healthStatus: string;
  modelCount?: number;
}
interface DiscoverBody {
  ok: boolean;
  message: string;
  connectionId: string;
  service: string;
  slug: string;
  provider: string;
  providerType: string | null;
  models: Array<{ id: string; status: 'registered' | 'discovered'; listed: boolean; modelId?: string }>;
}
interface ModelBody {
  id: string;
  slug: string;
  provider?: string | null;
  wireModelId?: string | null;
  availability: string;
  deploymentKind: string;
  version: number;
}

async function login(request: APIRequestContext, username: string, password: string, tenantKey?: string): Promise<string> {
  const session = await loginUser(request, username, password, tenantKey);
  expect(session, `${username} must log in`).not.toBeNull();
  return session!.token;
}

function createBody(providerType: string | undefined, extra: Record<string, unknown> = {}) {
  return {
    provider: 'openai-compatible',
    name: 'TASK-1166 e2e pool',
    enabled: true,
    baseUrl: BASE_URL,
    extraJson: { authMode: 'none' },
    ...(providerType ? { providerType } : {}),
    ...extra,
  };
}

/** Best effort: models first (a connection's models name it), then the connection. */
async function removeSystemConnection(request: APIRequestContext, token: string, service: string, slug: string): Promise<void> {
  const read = await request.get(`${PROVIDERS}/${service}/${slug}${system}`, { headers: auth(token) });
  if (read.status() !== 200) return;
  const row = (await read.json()) as ConnectionBody;
  if (row.version === 0) return;
  const discovered = await request.get(`${PROVIDERS}/${service}/${slug}/discover${system}`, { headers: auth(token) });
  if (discovered.status() === 200) {
    for (const model of ((await discovered.json()) as DiscoverBody).models) {
      if (model.modelId) await request.delete(`${MODELS}/${model.modelId}`, { headers: auth(token) });
    }
  }
  await request.delete(`${PROVIDERS}/${service}/${slug}${system}`, { headers: auth(token) });
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1166 — platform self-hosted providers', () => {
  let superAdmin: string;
  let tenantAdmin: string;
  let connection: ConnectionBody;

  test.beforeAll(async ({ request }) => {
    superAdmin = await login(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    tenantAdmin = await login(request, 'arcaai_admin', 'password123', 'ARCAAI');
    for (const slug of [SLUG, SIBLING, OLLAMA_SLUG]) await removeSystemConnection(request, superAdmin, 'llm', slug);
  });

  test.afterAll(async ({ request }) => {
    for (const slug of [SLUG, SIBLING, OLLAMA_SLUG]) await removeSystemConnection(request, superAdmin, 'llm', slug);
    for (const service of ['stt', 'tts']) await removeSystemConnection(request, superAdmin, service, `${SLUG}-${service}`);
  });

  test.describe('AC-A1/A2/A5 — SYSTEM openai-compatible connections', () => {
    test('a platform self-hosted provider must name its type', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/llm/${SLUG}${system}`, { headers: ifMatch(superAdmin), data: createBody(undefined) });
      expect(res.status(), await res.text()).toBe(400);
      expect(await res.text()).toContain('CONNECTION_PROVIDER_TYPE_REQUIRED');
    });

    test('a value outside the provider types is a 400', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/llm/${SLUG}${system}`, { headers: ifMatch(superAdmin), data: createBody('not-a-type') });
      expect(res.status(), await res.text()).toBe(400);
    });

    test('creates the SYSTEM connection with its provider type', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/llm/${SLUG}${system}`, { headers: ifMatch(superAdmin), data: createBody('custom') });
      expect([200, 201], await res.text()).toContain(res.status());
      connection = (await res.json()) as ConnectionBody;
      expect(connection).toMatchObject({
        tenantId: SYSTEM_TENANT_ID,
        service: 'llm',
        provider: 'openai-compatible',
        slug: SLUG,
        providerType: 'custom',
      });
      expect(connection.id).toBeTruthy();
      expect(connection.version).toBeGreaterThan(0);
      expect(connection.hasKey, 'authMode none stores no key the console could see').toBe(false);
    });

    test('a second SYSTEM openai-compatible connection is a sibling, by name', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/llm/${SIBLING}${system}`, { headers: ifMatch(superAdmin), data: createBody('hope-vllm') });
      expect([200, 201], await res.text()).toContain(res.status());
      const row = (await res.json()) as ConnectionBody;
      expect(row.slug).toBe(SIBLING);
      expect(row.id).not.toBe(connection.id);

      const list = (await (await request.get(`${PROVIDERS}/llm${system}`, { headers: auth(superAdmin) })).json()) as ConnectionBody[];
      const ours = list.filter((r) => r.slug === SLUG || r.slug === SIBLING);
      expect(ours.map((r) => r.slug).sort()).toEqual([SLUG, SIBLING].sort());
      expect(
        ours.every((r) => r.baseUrl === BASE_URL),
        'the platform tier lists its own rows unmasked',
      ).toBe(true);
    });

    test('re-creating a taken SYSTEM slug is a 409 naming a free slug', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/llm/${SLUG}${system}`, { headers: ifMatch(superAdmin, 0), data: createBody('custom') });
      expect(res.status(), await res.text()).toBe(409);
      const body = (await res.json()) as { code?: string; suggestedSlug?: string; slug?: string };
      expect(body.code).toBe('CONNECTION_SLUG_TAKEN');
      expect(body.suggestedSlug).toBeTruthy();
      expect(body.suggestedSlug).not.toBe(SLUG);
      expect(body.suggestedSlug).not.toBe(SIBLING);
    });

    test('an update with the real version still works (only CREATE is a 409)', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/llm/${SLUG}${system}`, {
        headers: ifMatch(superAdmin, connection.version),
        data: { name: 'TASK-1166 e2e pool (renamed)' },
      });
      expect(res.status(), await res.text()).toBe(200);
      connection = (await res.json()) as ConnectionBody;
      expect(connection.providerType, 'the stored type is kept').toBe('custom');
    });

    test('stt and tts accept SYSTEM openai-compatible too', async ({ request }) => {
      for (const service of ['stt', 'tts']) {
        const slug = `${SLUG}-${service}`;
        const res = await request.put(`${PROVIDERS}/${service}/${slug}${system}`, {
          headers: ifMatch(superAdmin),
          data: createBody('custom', { enabled: false }),
        });
        expect([200, 201], `${service}: ${await res.text()}`).toContain(res.status());
        expect(((await res.json()) as ConnectionBody).providerType).toBe('custom');
        const deleted = await request.delete(`${PROVIDERS}/${service}/${slug}${system}`, { headers: auth(superAdmin) });
        expect([200, 204], `${service}: ${await deleted.text()}`).toContain(deleted.status());
      }
    });

    test('AC-A5: embeddings never takes openai-compatible', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/embeddings/${SLUG}${system}`, { headers: ifMatch(superAdmin), data: createBody('custom') });
      expect(res.status(), await res.text()).toBe(400);
    });

    test('a tenant admin cannot write a SYSTEM connection', async ({ request }) => {
      const res = await request.put(`${PROVIDERS}/llm/${SLUG}${system}`, { headers: ifMatch(tenantAdmin, connection.version), data: { name: 'x' } });
      expect([403, 404], await res.text()).toContain(res.status());
    });
  });

  test.describe('AC-A3 — the tenant view of a built-in provider', () => {
    test('the tenant list shows type, kind, health and model count, and no URL, key or extras', async ({ request }) => {
      const res = await request.get(`${PROVIDERS}/llm`, { headers: auth(tenantAdmin) });
      expect(res.status(), await res.text()).toBe(200);
      const list = (await res.json()) as ConnectionBody[];
      const builtIn = list.find((r) => r.slug === SLUG);
      expect(builtIn, 'the enabled SYSTEM provider is listed for a tenant').toBeTruthy();
      expect(builtIn).toMatchObject({ managedBy: 'platform', provider: 'openai-compatible', providerType: 'custom', kind: 'self-hosted' });
      expect(typeof builtIn!.healthStatus).toBe('string');
      expect(typeof builtIn!.modelCount).toBe('number');
      expect(builtIn!.baseUrl).toBeNull();
      expect(builtIn!.hasKey).toBe(false);
      expect(builtIn!.extraJson).toBeNull();
      expect(builtIn!.id, 'not a row the tenant can address').toBe('');
      expect(JSON.stringify(list)).not.toContain(BASE_URL);
    });

    test('a tenant cannot read the built-in provider singly', async ({ request }) => {
      const own = await request.get(`${PROVIDERS}/llm/${SLUG}`, { headers: auth(tenantAdmin) });
      // The tenant reads its OWN tier: no row by that name there, so a placeholder or a 404 — never the SYSTEM row.
      if (own.status() === 200) {
        const body = (await own.json()) as ConnectionBody;
        expect(body.version).toBe(0);
        expect(body.baseUrl).toBeNull();
      } else {
        expect(own.status()).toBe(404);
      }
      const scoped = await request.get(`${PROVIDERS}/llm/${SLUG}${system}`, { headers: auth(tenantAdmin) });
      expect(scoped.status(), 'a tenant admin scoping SYSTEM').toBe(403);
    });
  });

  test.describe('AC-B1 — discover', () => {
    test('the platform discovers a SYSTEM connection without returning its URL', async ({ request }) => {
      const res = await request.get(`${PROVIDERS}/llm/${SLUG}/discover${system}`, { headers: auth(superAdmin) });
      expect(res.status(), await res.text()).toBe(200);
      const body = (await res.json()) as DiscoverBody;
      expect(body).toMatchObject({ connectionId: connection.id, service: 'llm', slug: SLUG, provider: 'openai-compatible', providerType: 'custom' });
      expect(typeof body.ok).toBe('boolean');
      expect(Array.isArray(body.models)).toBe(true);
      expect(JSON.stringify(body)).not.toContain(BASE_URL);
    });

    test('a tenant admin cannot discover a SYSTEM connection', async ({ request }) => {
      const pinned = await request.get(`${PROVIDERS}/llm/${SLUG}/discover`, { headers: auth(tenantAdmin) });
      expect(pinned.status(), 'its own tier holds no such connection').toBe(404);
      const scoped = await request.get(`${PROVIDERS}/llm/${SLUG}/discover${system}`, { headers: auth(tenantAdmin) });
      expect(scoped.status()).toBe(403);
    });

    test('an unknown slug and an unknown service', async ({ request }) => {
      const unknown = await request.get(`${PROVIDERS}/llm/e2e-1166-nope/discover${system}`, { headers: auth(superAdmin) });
      expect(unknown.status()).toBe(404);
      const badService = await request.get(`${PROVIDERS}/nope/${SLUG}/discover${system}`, { headers: auth(superAdmin) });
      expect(badService.status()).toBe(400);
    });
  });

  test.describe('AC-B2..B5 — register-from-provider', () => {
    const IDS = [`e2e-1166-llama-8b-${RUN}`, `e2e-1166-qwen-7b-${RUN}`];
    let registered: ModelBody[] = [];

    test('a tenant admin, and a platform admin with a working tenant, are refused', async ({ request }) => {
      const data = { connectionId: connection.id, models: [{ wireModelId: IDS[0] }] };
      const tenant = await request.post(`${MODELS}/register-from-provider`, { headers: auth(tenantAdmin), data });
      expect(tenant.status(), await tenant.text()).toBe(403);
      const working = await request.post(`${MODELS}/register-from-provider`, {
        headers: { ...auth(superAdmin), 'X-Tenant-Id': ARCAAI_TENANT_ID },
        data,
      });
      expect(working.status(), await working.text()).toBe(403);
    });

    test('a plan outside STARTER / PRO / ENTERPRISE is refused and nothing is written', async ({ request }) => {
      const res = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: { connectionId: connection.id, models: [{ wireModelId: IDS[0], limitedToPlans: ['TRIAL'] }] },
      });
      expect(res.status(), await res.text()).toBe(400);
      const discovered = (await (
        await request.get(`${PROVIDERS}/llm/${SLUG}/discover${system}`, { headers: auth(superAdmin) })
      ).json()) as DiscoverBody;
      expect(discovered.models.some((m) => m.id === IDS[0])).toBe(false);
    });

    test('an unknown connection is a 404; a body without models is a 400', async ({ request }) => {
      const unknown = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: { connectionId: UNKNOWN_UUID, models: [{ wireModelId: IDS[0] }] },
      });
      expect(unknown.status(), await unknown.text()).toBe(404);
      const empty = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: { connectionId: connection.id, models: [] },
      });
      expect(empty.status(), await empty.text()).toBe(400);
    });

    test('registers a batch: one platform model per id, served by the connection, no weights', async ({ request }) => {
      const res = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: {
          connectionId: connection.id,
          models: [{ wireModelId: IDS[0], name: 'E2E Llama 8B', limitedToPlans: ['PRO', 'ENTERPRISE'] }, { wireModelId: IDS[1] }],
        },
      });
      expect(res.status(), await res.text()).toBe(201);
      const body = (await res.json()) as { connectionId: string; models: ModelBody[] };
      expect(body.connectionId).toBe(connection.id);
      registered = body.models;
      expect(registered.map((m) => m.wireModelId)).toEqual(IDS);
      for (const model of registered) {
        expect(model.provider).toBe('openai-compatible');
        expect(model.availability).toBe('NOT_APPLICABLE');
        expect(model.deploymentKind).toBe('SELF_HOSTED');
      }
      expect(registered[0].slug.startsWith(SLUG), 'the default slug is named after the connection').toBe(true);
    });

    test('discover now flags the ids registered, with their model ids', async ({ request }) => {
      const body = (await (await request.get(`${PROVIDERS}/llm/${SLUG}/discover${system}`, { headers: auth(superAdmin) })).json()) as DiscoverBody;
      for (const model of registered) {
        const entry = body.models.find((m) => m.id === model.wireModelId);
        expect(entry, `${model.wireModelId} listed`).toBeTruthy();
        expect(entry!.status).toBe('registered');
        expect(entry!.modelId).toBe(model.id);
      }
    });

    test('the tenant view counts the models', async ({ request }) => {
      const list = (await (await request.get(`${PROVIDERS}/llm`, { headers: auth(tenantAdmin) })).json()) as ConnectionBody[];
      expect(list.find((r) => r.slug === SLUG)?.modelCount).toBe(registered.length);
    });

    test('re-registering is a 409 listing every conflicting id, and writes nothing', async ({ request }) => {
      const res = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: { connectionId: connection.id, models: [{ wireModelId: IDS[0] }, { wireModelId: IDS[1] }, { wireModelId: `e2e-1166-fresh-${RUN}` }] },
      });
      expect(res.status(), await res.text()).toBe(409);
      const body = (await res.json()) as { code?: string; conflicts?: Array<{ wireModelId?: string; reason?: string; modelId?: string }> };
      expect(body.code).toBe('MODEL_ALREADY_REGISTERED');
      const conflicting = (body.conflicts ?? []).map((c) => c.wireModelId).sort();
      expect(conflicting).toEqual([...IDS].sort());
      const after = (await (await request.get(`${PROVIDERS}/llm/${SLUG}/discover${system}`, { headers: auth(superAdmin) })).json()) as DiscoverBody;
      expect(
        after.models.some((m) => m.id === `e2e-1166-fresh-${RUN}`),
        'the batch is all-or-nothing',
      ).toBe(false);
    });

    test('AC-B4: the Ollama type requires a context length', async ({ request }) => {
      const created = await request.put(`${PROVIDERS}/llm/${OLLAMA_SLUG}${system}`, { headers: ifMatch(superAdmin), data: createBody('ollama') });
      expect([200, 201], await created.text()).toContain(created.status());
      const ollama = (await created.json()) as ConnectionBody;

      const missing = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: { connectionId: ollama.id, models: [{ wireModelId: `e2e-1166-llama3-${RUN}` }] },
      });
      expect(missing.status(), await missing.text()).toBe(400);
      expect(await missing.text()).toContain('MODEL_CONTEXT_LENGTH_REQUIRED');

      const withLength = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: { connectionId: ollama.id, models: [{ wireModelId: `e2e-1166-llama3-${RUN}`, contextLength: 8192 }] },
      });
      expect(withLength.status(), await withLength.text()).toBe(201);
    });

    // F-3 (owner, 2026-11-09, 78822c9da): the built-in engines ARE registrable — "From a provider" lists
    // every SYSTEM self-hosted provider. This case used to assert the opposite and was not updated with
    // that change. The refusal now belongs to a cloud vendor row, whose models are registered with
    // POST admin/ai-models instead.
    test('a cloud vendor row is not registrable here', async ({ request }) => {
      const list = (await (await request.get(`${PROVIDERS}/llm${system}`, { headers: auth(superAdmin) })).json()) as ConnectionBody[];
      const vendor = list.find((r) => ['openai', 'anthropic', 'azure', 'bedrock', 'vertex'].includes(r.provider) && r.id);
      test.skip(!vendor, 'no SYSTEM cloud vendor row is seeded in this environment');
      const res = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: { connectionId: vendor!.id, models: [{ wireModelId: `e2e-1166-vendor-model-${RUN}`, contextLength: 4096 }] },
      });
      expect(res.status(), await res.text()).toBe(400);
      expect(await res.text()).toContain('PROVIDER_NOT_REGISTRABLE');
    });

    test('F-3: a built-in engine row is registrable, and the model names that engine', async ({ request }) => {
      const list = (await (await request.get(`${PROVIDERS}/llm${system}`, { headers: auth(superAdmin) })).json()) as ConnectionBody[];
      const engine = list.find((r) => ['vllm', 'lm-studio', 'lmstudio', 'ollama', 'llama-cpp'].includes(r.provider) && r.id);
      test.skip(!engine, 'no SYSTEM engine row is seeded in this environment');
      const res = await request.post(`${MODELS}/register-from-provider`, {
        headers: auth(superAdmin),
        data: { connectionId: engine!.id, models: [{ wireModelId: `e2e-1166-engine-model-${RUN}`, contextLength: 4096 }] },
      });
      const body = (await res.json()) as { connectionId: string; models: Array<{ id: string }> };
      try {
        expect(res.status(), JSON.stringify(body)).toBe(201);
        expect(body.connectionId).toBe(engine!.id);
        expect(body.models).toHaveLength(1);
      } finally {
        // The engine row is seed data: remove what this case registered on it.
        for (const model of body.models ?? []) await request.delete(`${MODELS}/${model.id}`, { headers: auth(superAdmin) });
      }
    });

    test('AC-B5: discovery/register stays 410', async ({ request }) => {
      // A body the (deprecated) DTO accepts, so the request reaches the handler that answers 410.
      const res = await request.post(`${MODELS}/discovery/register`, {
        headers: auth(superAdmin),
        data: { provider: 'vllm', modelName: `e2e-1166-gone-${RUN}` },
      });
      expect(res.status(), await res.text()).toBe(410);
    });
  });
});
