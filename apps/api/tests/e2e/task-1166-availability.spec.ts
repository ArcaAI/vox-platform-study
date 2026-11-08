/**
 * TASK-1166 (C, D-3) — plan-limited availability and the per-tenant switch-off, over real HTTP.
 *
 *   - AC-C2/C6: `PATCH admin/ai-models/:id/availability` limits a built-in model to plans; `dryRun`
 *     returns the impact (plans, tenants, agents that lose it) and writes nothing; the applied limit
 *     shows as `notInPlan` in a tenant's catalogue. If-Match is required (428 / 412).
 *   - AC-C5: a tenant admin cannot set a plan limit; neither can a platform admin with a working
 *     tenant. A plan outside STARTER / PRO / ENTERPRISE is 400 `PLAN_NOT_OFFERED`.
 *   - AC-C3/C4: `PUT admin/ai-models/opt-outs` switches a built-in model, or a built-in self-hosted
 *     provider, off for the caller's OWN tenant only — another tenant's catalogue and switch-off list
 *     are unchanged. A tenant's own models, another tenant's rows and unknown ids are 404; a cloud
 *     provider is 400; a platform admin cannot switch off on a tenant's behalf (403).
 *
 * ENVIRONMENT. The built-in model is registered here, from a SYSTEM `openai-compatible` connection on
 * a `.invalid` host — nothing is ever called. The ArcaAI tenant (plan ENTERPRISE) is the subject; the
 * `__GLOBAL__` tenant admin is the bystander. The ArcaAI tenant endpoint used for the "foreign row"
 * cases resolves `example.com` over real DNS at save time (same as `task-1150-tenant-self-host`).
 *
 * Live-stack requirement: `pnpm test:up:api` against a seeded database (`RESET_DB=false` when seeded).
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const PROVIDERS = '/api/v1/admin/providers';
const MODELS = '/api/v1/admin/ai-models';
const CATALOGUE = `${MODELS}/catalogue`;
const OPT_OUTS = `${MODELS}/opt-outs`;
const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const ARCAAI_TENANT_ID = '50000000-0000-0000-0000-000000000001';
const UNKNOWN_UUID = '0190e6b2-0000-7000-8000-00000000beef';

const SYSTEM_SLUG = 'e2e-1166-avail';
const TENANT_SLUG = 'e2e-1166-avail-own';
const RUN = Date.now().toString(36);
const WIRE_ID = `e2e-1166-avail-model-${RUN}`;
const TENANT_WIRE_ID = `e2e-1166-own-model-${RUN}`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const ifMatch = (token: string, version: number) => ({ ...auth(token), 'If-Match': `"${version}"` });
const system = `?tenantId=${SYSTEM_TENANT_ID}`;

interface ConnectionBody {
  id: string;
  slug: string;
  version: number;
  models?: Array<{ id: string; wireModelId: string }>;
}
interface AvailabilityBody {
  modelId: string;
  slug: string;
  limitedToPlans: string[];
  previousLimitedToPlans: string[];
  losingPlans: string[];
  applied: boolean;
  version: number;
  impact: {
    tenantCount: number;
    agentCount: number;
    tenants: Array<{ id: string; name: string | null; plan: string }>;
    agents: Array<{ tenantId: string; id: string; name: string }>;
  };
}
interface OptOutBody {
  id: string | null;
  tenantId: string;
  modelId: string | null;
  connectionId: string | null;
  optedOut: boolean;
}
interface CatalogueBody {
  models: Array<{ id: string; slug: string; notInPlan: boolean; optedOut: boolean }>;
}

async function login(request: APIRequestContext, username: string, password: string, tenantKey?: string): Promise<string> {
  const session = await loginUser(request, username, password, tenantKey);
  expect(session, `${username} must log in`).not.toBeNull();
  return session!.token;
}

async function catalogueEntry(request: APIRequestContext, token: string, modelId: string) {
  const res = await request.get(CATALOGUE, { headers: auth(token) });
  expect(res.status(), await res.text()).toBe(200);
  return ((await res.json()) as CatalogueBody).models.find((m) => m.id === modelId);
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1166 — plan-limited availability and tenant switch-off', () => {
  let superAdmin: string;
  let owner: string; // ArcaAI tenant admin (plan ENTERPRISE)
  let bystander: string; // __GLOBAL__ tenant admin
  let connectionId: string;
  let modelId: string;
  let modelVersion: number;
  let tenantModelId: string | undefined;

  test.beforeAll(async ({ request }) => {
    superAdmin = await login(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    owner = await login(request, 'arcaai_admin', 'password123', 'ARCAAI');
    bystander = await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);

    // A built-in self-hosted provider, and one built-in model on it, open to every plan.
    const existing = await request.get(`${PROVIDERS}/llm/${SYSTEM_SLUG}${system}`, { headers: auth(superAdmin) });
    const existingRow = existing.status() === 200 ? ((await existing.json()) as ConnectionBody) : null;
    const saved = await request.put(`${PROVIDERS}/llm/${SYSTEM_SLUG}${system}`, {
      headers: ifMatch(superAdmin, existingRow?.version ?? 0),
      data: {
        provider: 'openai-compatible',
        providerType: 'hope-vllm',
        name: 'TASK-1166 availability pool',
        enabled: true,
        baseUrl: 'http://hope-e2e-1166-avail.invalid:8000/v1',
        extraJson: { authMode: 'none' },
      },
    });
    expect([200, 201], await saved.text()).toContain(saved.status());
    connectionId = ((await saved.json()) as ConnectionBody).id;

    const registered = await request.post(`${MODELS}/register-from-provider`, {
      headers: auth(superAdmin),
      data: { connectionId, models: [{ wireModelId: WIRE_ID, name: 'TASK-1166 availability model' }] },
    });
    expect(registered.status(), await registered.text()).toBe(201);
    const model = ((await registered.json()) as { models: Array<{ id: string; version: number }> }).models[0];
    modelId = model.id;
    modelVersion = model.version;

    // A model the ArcaAI tenant owns (for the "not a built-in" and "foreign row" cases).
    // `stt`: the TASK-1150 spec owns ArcaAI's DEFAULT llm `openai-compatible` row and the governance spec its
    // tts one; a second default row for the same (tenant, service, provider) would collide in a parallel run.
    const endpoint = await request.put(`${PROVIDERS}/stt/${TENANT_SLUG}`, {
      headers: ifMatch(owner, 0),
      data: {
        provider: 'openai-compatible',
        name: 'E2E own endpoint',
        enabled: true,
        baseUrl: 'https://example.com/v1',
        extraJson: { authMode: 'none' },
      },
    });
    if (endpoint.status() === 200) {
      const declared = await request.put(`${PROVIDERS}/stt/${TENANT_SLUG}/models`, {
        headers: auth(owner),
        data: { models: [{ wireModelId: TENANT_WIRE_ID, name: 'E2E own model', taskType: 'AUTOMATIC_SPEECH_RECOGNITION' }] },
      });
      if (declared.status() === 200)
        tenantModelId = ((await declared.json()) as ConnectionBody).models?.find((m) => m.wireModelId === TENANT_WIRE_ID)?.id;
    }
  });

  test.afterAll(async ({ request }) => {
    await request.put(OPT_OUTS, { headers: auth(owner), data: { modelId, optedOut: false } }).catch(() => undefined);
    await request.put(OPT_OUTS, { headers: auth(owner), data: { connectionId, optedOut: false } }).catch(() => undefined);
    await request.put(`${PROVIDERS}/stt/${TENANT_SLUG}/models`, { headers: auth(owner), data: { models: [] } }).catch(() => undefined);
    await request.delete(`${PROVIDERS}/stt/${TENANT_SLUG}`, { headers: auth(owner) }).catch(() => undefined);
    if (modelId) await request.delete(`${MODELS}/${modelId}`, { headers: auth(superAdmin) }).catch(() => undefined);
    await request.delete(`${PROVIDERS}/llm/${SYSTEM_SLUG}${system}`, { headers: auth(superAdmin) }).catch(() => undefined);
  });

  test('a new built-in model with no plan limit is available to the tenant', async ({ request }) => {
    const entry = await catalogueEntry(request, owner, modelId);
    expect(entry, 'the built-in model is in the tenant catalogue').toBeTruthy();
    expect(entry!.notInPlan).toBe(false);
    expect(entry!.optedOut).toBe(false);
  });

  test.describe('AC-C5 — who may set a plan limit', () => {
    test('a tenant admin cannot', async ({ request }) => {
      const res = await request.patch(`${MODELS}/${modelId}/availability`, {
        headers: ifMatch(owner, modelVersion),
        data: { limitedToPlans: ['ENTERPRISE'] },
      });
      expect(res.status(), await res.text()).toBe(403);
    });

    test('a platform admin with a working tenant cannot', async ({ request }) => {
      const res = await request.patch(`${MODELS}/${modelId}/availability`, {
        headers: { ...ifMatch(superAdmin, modelVersion), 'X-Tenant-Id': ARCAAI_TENANT_ID },
        data: { limitedToPlans: ['ENTERPRISE'] },
      });
      expect(res.status(), await res.text()).toBe(403);
    });

    test('If-Match is required', async ({ request }) => {
      const res = await request.patch(`${MODELS}/${modelId}/availability`, { headers: auth(superAdmin), data: { limitedToPlans: ['ENTERPRISE'] } });
      expect(res.status(), await res.text()).toBe(428);
    });

    test('a plan outside STARTER / PRO / ENTERPRISE is PLAN_NOT_OFFERED', async ({ request }) => {
      const res = await request.patch(`${MODELS}/${modelId}/availability`, {
        headers: ifMatch(superAdmin, modelVersion),
        data: { limitedToPlans: ['TRIAL'] },
      });
      expect(res.status(), await res.text()).toBe(400);
      expect(await res.text()).toContain('PLAN_NOT_OFFERED');
    });

    test('an unknown id and a tenant-owned model are 404', async ({ request }) => {
      const unknown = await request.patch(`${MODELS}/${UNKNOWN_UUID}/availability`, {
        headers: ifMatch(superAdmin, 1),
        data: { limitedToPlans: [] },
      });
      expect(unknown.status(), await unknown.text()).toBe(404);
      test.skip(!tenantModelId, 'the ArcaAI tenant endpoint could not be saved here (DNS or the self-hosted flag)');
      const own = await request.patch(`${MODELS}/${tenantModelId}/availability`, { headers: ifMatch(superAdmin, 1), data: { limitedToPlans: [] } });
      expect(own.status(), await own.text()).toBe(404);
    });
  });

  test.describe('AC-C2/C6 — limit, with a dry run first', () => {
    test('the dry run states the impact and writes nothing', async ({ request }) => {
      const res = await request.patch(`${MODELS}/${modelId}/availability`, {
        headers: ifMatch(superAdmin, modelVersion),
        data: { limitedToPlans: ['STARTER'], dryRun: true },
      });
      expect(res.status(), await res.text()).toBe(200);
      const body = (await res.json()) as AvailabilityBody;
      expect(body).toMatchObject({ modelId, applied: false, version: modelVersion, limitedToPlans: ['STARTER'], previousLimitedToPlans: [] });
      expect([...body.losingPlans].sort()).toEqual(['ENTERPRISE', 'PRO']);
      const arcaai = body.impact.tenants.find((t) => t.id === ARCAAI_TENANT_ID);
      expect(arcaai, 'the ENTERPRISE tenant is listed as losing the model').toBeTruthy();
      expect(arcaai!.plan).toBe('ENTERPRISE');
      expect(body.impact.tenantCount).toBe(body.impact.tenants.length);
      expect(body.impact.tenants.some((t) => t.id === SYSTEM_TENANT_ID)).toBe(false);
      expect(body.impact.agentCount).toBe(body.impact.agents.length);

      const entry = await catalogueEntry(request, owner, modelId);
      expect(entry?.notInPlan, 'a dry run changes nothing').toBe(false);
    });

    test('applying the limit makes the model notInPlan for the ENTERPRISE tenant', async ({ request }) => {
      const res = await request.patch(`${MODELS}/${modelId}/availability`, {
        headers: ifMatch(superAdmin, modelVersion),
        data: { limitedToPlans: ['STARTER'] },
      });
      expect(res.status(), await res.text()).toBe(200);
      const body = (await res.json()) as AvailabilityBody;
      expect(body.applied).toBe(true);
      expect(body.version).toBeGreaterThan(modelVersion);
      const stale = modelVersion;
      modelVersion = body.version;

      const entry = await catalogueEntry(request, owner, modelId);
      expect(entry, 'a not-in-plan model is listed with its verdict, not hidden').toBeTruthy();
      expect(entry!.notInPlan).toBe(true);

      const drift = await request.patch(`${MODELS}/${modelId}/availability`, { headers: ifMatch(superAdmin, stale), data: { limitedToPlans: [] } });
      expect(drift.status(), await drift.text()).toBe(412);
    });

    test('an empty list opens the model to every plan again', async ({ request }) => {
      const res = await request.patch(`${MODELS}/${modelId}/availability`, {
        headers: ifMatch(superAdmin, modelVersion),
        data: { limitedToPlans: [] },
      });
      expect(res.status(), await res.text()).toBe(200);
      const body = (await res.json()) as AvailabilityBody;
      expect(body.losingPlans).toEqual([]);
      expect(body.impact.tenantCount).toBe(0);
      modelVersion = body.version;
      expect((await catalogueEntry(request, owner, modelId))?.notInPlan).toBe(false);
    });
  });

  test.describe('AC-C3/C4 — the tenant switch-off is per tenant', () => {
    test('switching a built-in model off affects the caller tenant only', async ({ request }) => {
      const res = await request.put(OPT_OUTS, { headers: auth(owner), data: { modelId, optedOut: true } });
      expect(res.status(), await res.text()).toBe(200);
      const body = (await res.json()) as OptOutBody;
      expect(body).toMatchObject({ tenantId: ARCAAI_TENANT_ID, modelId, connectionId: null, optedOut: true });

      expect((await catalogueEntry(request, owner, modelId))?.optedOut).toBe(true);
      const listed = (await (await request.get(OPT_OUTS, { headers: auth(owner) })).json()) as OptOutBody[];
      expect(listed.some((row) => row.modelId === modelId && row.optedOut)).toBe(true);

      // The bystander tenant: its catalogue verdict and its switch-off list are untouched.
      const other = await catalogueEntry(request, bystander, modelId);
      if (other) expect(other.optedOut).toBe(false);
      const otherList = await request.get(OPT_OUTS, { headers: auth(bystander) });
      expect(otherList.status()).toBe(200);
      expect(((await otherList.json()) as OptOutBody[]).some((row) => row.modelId === modelId)).toBe(false);
    });

    test('switching it back on, and the call is idempotent', async ({ request }) => {
      for (let i = 0; i < 2; i += 1) {
        const res = await request.put(OPT_OUTS, { headers: auth(owner), data: { modelId, optedOut: false } });
        expect(res.status(), await res.text()).toBe(200);
        expect(((await res.json()) as OptOutBody).optedOut).toBe(false);
      }
      expect((await catalogueEntry(request, owner, modelId))?.optedOut).toBe(false);
    });

    test('AC-C4: switching the built-in provider off switches its models off', async ({ request }) => {
      const off = await request.put(OPT_OUTS, { headers: auth(owner), data: { connectionId, optedOut: true } });
      expect(off.status(), await off.text()).toBe(200);
      expect(((await off.json()) as OptOutBody).connectionId).toBe(connectionId);
      expect((await catalogueEntry(request, owner, modelId))?.optedOut).toBe(true);

      const other = await catalogueEntry(request, bystander, modelId);
      if (other) expect(other.optedOut).toBe(false);

      const on = await request.put(OPT_OUTS, { headers: auth(owner), data: { connectionId, optedOut: false } });
      expect(on.status(), await on.text()).toBe(200);
      expect((await catalogueEntry(request, owner, modelId))?.optedOut).toBe(false);
    });

    test('exactly one target', async ({ request }) => {
      const none = await request.put(OPT_OUTS, { headers: auth(owner), data: { optedOut: true } });
      expect(none.status(), await none.text()).toBe(400);
      const both = await request.put(OPT_OUTS, { headers: auth(owner), data: { modelId, connectionId, optedOut: true } });
      expect(both.status(), await both.text()).toBe(400);
      expect(await both.text()).toContain('OPT_OUT_TARGET_REQUIRED');
    });

    test('unknown ids, a tenant-owned model and another tenant’s model are 404', async ({ request }) => {
      const unknownModel = await request.put(OPT_OUTS, { headers: auth(owner), data: { modelId: UNKNOWN_UUID, optedOut: true } });
      expect(unknownModel.status(), await unknownModel.text()).toBe(404);
      const unknownConnection = await request.put(OPT_OUTS, { headers: auth(owner), data: { connectionId: UNKNOWN_UUID, optedOut: true } });
      expect(unknownConnection.status(), await unknownConnection.text()).toBe(404);

      test.skip(!tenantModelId, 'the ArcaAI tenant endpoint could not be saved here (DNS or the self-hosted flag)');
      const own = await request.put(OPT_OUTS, { headers: auth(owner), data: { modelId: tenantModelId, optedOut: true } });
      expect(own.status(), 'a tenant’s own model is not a built-in').toBe(404);
      const foreign = await request.put(OPT_OUTS, { headers: auth(bystander), data: { modelId: tenantModelId, optedOut: true } });
      expect(foreign.status(), 'another tenant’s model').toBe(404);
    });

    test('a cloud provider cannot be switched off here', async ({ request }) => {
      const read = await request.get(`${PROVIDERS}/llm/openai${system}`, { headers: auth(superAdmin) });
      const cloud = read.status() === 200 ? ((await read.json()) as ConnectionBody) : null;
      test.skip(!cloud?.id, 'no SYSTEM openai row is seeded in this environment');
      const res = await request.put(OPT_OUTS, { headers: auth(owner), data: { connectionId: cloud!.id, optedOut: true } });
      expect(res.status(), await res.text()).toBe(400);
      expect(await res.text()).toContain('OPT_OUT_TARGET_NOT_SELF_HOSTED');
    });

    test('a platform admin cannot switch off on a tenant’s behalf', async ({ request }) => {
      const onBehalf = await request.put(OPT_OUTS, {
        headers: { ...auth(superAdmin), 'X-Tenant-Id': ARCAAI_TENANT_ID },
        data: { modelId, optedOut: true },
      });
      expect(onBehalf.status(), await onBehalf.text()).toBe(403);
      const tenantless = await request.put(OPT_OUTS, { headers: auth(superAdmin), data: { modelId, optedOut: true } });
      expect(tenantless.status(), 'switch-offs belong to a tenant').toBe(400);
      expect((await catalogueEntry(request, owner, modelId))?.optedOut).toBe(false);
    });
  });
});
