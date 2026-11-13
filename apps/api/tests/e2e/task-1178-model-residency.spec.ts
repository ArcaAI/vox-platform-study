/**
 * TASK-1178 — Model residency workspace read models and the autoscale policy (C-1..C-4, AC-1/2/3/7/10/12).
 * Written against the frozen contracts in `tests/contracts/{model-residency-capacity,model-residency-services,
 * inference-activity-breakdown,vllm-autoscale}.fixture.json`; the test stack has no DCGM/Prometheus, so the capacity
 * test accepts BOTH branches (available / unavailable) and asserts structure, never numbers.
 *
 * Loads no model, calls no engine. The only write is the autoscale policy on a throwaway pool, which is removed in
 * afterAll (and the pool delete removes its policy, TASK-1178 w3). If the pool cannot be created on this stack the happy-path tests skip VISIBLY with the reason.
 *
 * AC-12: every new residency route answers a tenant admin and an API key exactly like the existing residency route
 * (`GET admin/model-residency/vllm`) answers them today — that status is read at run time and compared, and it must
 * not be 2xx. The breakdown sits on the TASK-1166 activity controller and keeps ITS gate (README AC-12 clarification,
 * 2026-11-12): API keys are refused, and a tenant admin reads its OWN tenant only, never the platform view.
 */
import { test, expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_API_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const RESIDENCY = '/api/v1/admin/model-residency';
const EXISTING_ROUTE = `${RESIDENCY}/vllm`;
const BREAKDOWN = '/api/v1/admin/inference-activity/breakdown';
const RUN = Date.now().toString(36);
const POOL = `e2e1178${RUN}`.slice(0, 24);
const UNKNOWN_POOL = 'e2e-1178-no-such-pool';

const GROUP_BYS = ['service', 'model', 'operation', 'tenant'] as const;
const HEALTH = ['healthy', 'degraded', 'unreachable', 'starting', 'stale', 'unknown'];

async function bearer(request: APIRequestContext, who: 'super' | 'tenant'): Promise<Record<string, string>> {
  const login =
    who === 'super'
      ? await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password)
      : await loginUser(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
  expect(login, `the seeded ${who} admin must log in`).not.toBeNull();
  return { Authorization: `Bearer ${login!.token}` };
}

function window24h(): { from: string; to: string } {
  const to = new Date();
  return { from: new Date(to.getTime() - 24 * 3600_000).toISOString(), to: to.toISOString() };
}

const validPolicy = {
  mode: 'autoscale',
  minReplicas: 1,
  maxReplicas: 3,
  signal: 'final_text_p95',
  target: 1,
  scaleUpAfterSeconds: 120,
  scaleDownAfterSeconds: 900,
};

test.describe('TASK-1178 — model residency workspace', () => {
  // One worker: the throwaway pool is shared state. Concurrent `vllm.pools` writers lose each other's pools (a TASK-1165
  // lost update: the OCC version is read at write time, not with the pools), so parallel workers would delete or drop it.
  test.describe.configure({ mode: 'serial' });
  let admin: Record<string, string>;
  let poolCreated = false;
  let poolSkipReason = 'pool was not attempted';

  /** Re-read the `vllm.pools` version and retry while another worker's write wins the race (412). */
  async function withFreshEtag(request: APIRequestContext, write: (etag: string) => Promise<APIResponse>): Promise<APIResponse> {
    let response: APIResponse | undefined;
    for (let attempt = 0; attempt < 8; attempt++) {
      const view = await request.get(EXISTING_ROUTE, { headers: admin });
      response = await write(view.headers()['etag'] ?? '"0"');
      if (response.status() !== 412) return response;
    }
    return response!;
  }

  test.beforeAll(async ({ request }) => {
    admin = await bearer(request, 'super');
    // Create a throwaway pool through the existing route (OCC: If-Match is the `vllm.pools` version; read it from the view).
    // beforeAll runs once PER WORKER, so parallel workers race on the `vllm.pools` version: retry a 412 on a fresh ETag.
    const put = await withFreshEtag(request, (etag) =>
      request.put(`${EXISTING_ROUTE}/pools/${POOL}`, {
        headers: { ...admin, 'If-Match': etag },
        data: { acceptedKinds: ['asr'], vramBudgetGiB: 1, maxResidentEngines: 1 },
      }),
    );
    poolCreated = put.status() === 200;
    poolSkipReason = poolCreated ? '' : `PUT vllm/pools/${POOL} answered ${put.status()} on this stack`;
  });

  test.afterAll(async ({ request }) => {
    if (!poolCreated) return;
    await withFreshEtag(request, (etag) => request.delete(`${EXISTING_ROUTE}/pools/${POOL}`, { headers: { ...admin, 'If-Match': etag } })).catch(
      () => undefined,
    );
  });

  test.describe('capacity (C-1)', () => {
    for (const window of ['1h', '6h', '24h']) {
      test(`GET capacity?window=${window} answers the frozen shape`, async ({ request }) => {
        const response = await request.get(`${RESIDENCY}/capacity?window=${window}`, { headers: admin });
        expect(response.status()).toBe(200);
        const body = await response.json();
        expect(Object.keys(body).sort()).toEqual(['nodes', 'observedAt', 'sources', 'stepSeconds', 'totals', 'window']);
        expect(body.window).toBe(window);
        expect(body.stepSeconds).toBe({ '1h': 60, '6h': 300, '24h': 900 }[window]);
        expect(Number.isNaN(Date.parse(body.observedAt))).toBe(false);
        expect(Object.keys(body.sources).sort()).toEqual(['gpu', 'host', 'reason']);
        expect(['available', 'unavailable']).toContain(body.sources.gpu);
        expect(['available', 'unavailable']).toContain(body.sources.host);
        expect(Object.keys(body.totals).sort()).toEqual([
          'cpuTotalCores',
          'cpuUsedCores',
          'gpuMemTotalMiB',
          'gpuMemUsedMiB',
          'gpuUtilPct',
          'hostMemTotalMiB',
          'hostMemUsedMiB',
        ]);
        for (const value of Object.values<unknown>(body.totals)) expect(value === null || typeof value === 'number').toBe(true);
        if (body.sources.gpu === 'unavailable') {
          expect(typeof body.sources.reason).toBe('string');
          expect(body.sources.reason.length).toBeGreaterThan(0);
          expect(body.totals.gpuMemTotalMiB).toBeNull();
          for (const node of body.nodes) expect(node.cards).toEqual([]);
        }
        for (const node of body.nodes) {
          expect(Object.keys(node).sort()).toEqual(['cards', 'cpu', 'memory', 'node']);
          for (const card of node.cards) {
            expect(Object.keys(card).sort()).toEqual([
              'headroomLineMiB',
              'headroomMiB',
              'index',
              'name',
              'series',
              'temperatureC',
              'totalMiB',
              'usedMiB',
              'utilPct',
              'uuid',
            ]);
            expect(Object.keys(card.series).sort()).toEqual(['usedMiB', 'utilPct']);
            expect(card.headroomMiB).toBe(card.headroomLineMiB - card.usedMiB);
          }
        }
      });
    }

    test('an unknown window is 400', async ({ request }) => {
      expect((await request.get(`${RESIDENCY}/capacity?window=2h`, { headers: admin })).status()).toBe(400);
    });
  });

  test.describe('services (C-2)', () => {
    test('rows have the frozen shape, unique keys, model servers before services', async ({ request }) => {
      const response = await request.get(`${RESIDENCY}/services`, { headers: admin });
      expect(response.status()).toBe(200);
      const body = await response.json();
      expect(Object.keys(body).sort()).toEqual(['data', 'observedAt']);
      expect(Array.isArray(body.data)).toBe(true);
      const keys = body.data.map((row: { key: string }) => row.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const row of body.data) {
        expect(Object.keys(row).sort()).toEqual([
          'concurrency',
          'controls',
          'health',
          'key',
          'kind',
          'lastReportAt',
          'load',
          'models',
          'name',
          'replicas',
          'resources',
          'scaling',
          'uses',
        ]);
        expect(['model-server', 'service']).toContain(row.kind);
        expect(HEALTH).toContain(row.health);
        expect(Object.keys(row.resources).sort()).toEqual(['cards', 'cpuCores', 'vramReservedMiB']);
        expect(['manual', 'autoscale']).toContain(row.scaling.mode);
        // C-2 amendment (wave 2): measured vLLM concurrency, null elsewhere.
        if (row.concurrency !== null) {
          expect(row.key.startsWith('vllm:')).toBe(true);
          expect(Object.keys(row.concurrency).sort()).toEqual(['inflight', 'limit']);
        }
        expect(row.scaling.enforced).toBe(false);
        expect(Array.isArray(row.models)).toBe(true);
        expect(Array.isArray(row.uses)).toBe(true);
        expect(row.key).toMatch(/^(vllm:.+|lmstudio:.+|ollama:.+|tts|stt|stt-worker|nlp|guardrail|text|harness)$/);
      }
      const kinds: string[] = body.data.map((row: { kind: string }) => row.kind);
      const lastServer = kinds.lastIndexOf('model-server');
      const firstService = kinds.indexOf('service');
      if (lastServer >= 0 && firstService >= 0) expect(lastServer).toBeLessThan(firstService);
    });
  });

  test.describe('autoscale (C-4)', () => {
    test('an unknown pool is 404 VLLM_POOL_NOT_FOUND on GET and PUT', async ({ request }) => {
      const get = await request.get(`${EXISTING_ROUTE}/pools/${UNKNOWN_POOL}/autoscale`, { headers: admin });
      expect(get.status()).toBe(404);
      expect(JSON.stringify(await get.json())).toContain('VLLM_POOL_NOT_FOUND');
      const put = await request.put(`${EXISTING_ROUTE}/pools/${UNKNOWN_POOL}/autoscale`, {
        headers: admin,
        data: { ...validPolicy, reason: 'e2e' },
      });
      expect(put.status()).toBe(404);
    });

    test('a PUT without a reason is 400', async ({ request }) => {
      const target = poolCreated ? POOL : UNKNOWN_POOL;
      const response = await request.put(`${EXISTING_ROUTE}/pools/${target}/autoscale`, { headers: admin, data: validPolicy });
      expect(response.status()).toBe(400);
    });

    test('an invalid policy is 400 AUTOSCALE_POLICY_INVALID', async ({ request }) => {
      test.skip(!poolCreated, poolSkipReason);
      const response = await request.put(`${EXISTING_ROUTE}/pools/${POOL}/autoscale`, {
        headers: admin,
        data: { ...validPolicy, minReplicas: 4, maxReplicas: 2, reason: 'e2e invalid' },
      });
      expect(response.status()).toBe(400);
      expect(JSON.stringify(await response.json())).toContain('AUTOSCALE_POLICY_INVALID');
    });

    test('GET with no policy, then PUT and GET back: policy stored, never enforced', async ({ request }) => {
      test.skip(!poolCreated, poolSkipReason);
      const before = await request.get(`${EXISTING_ROUTE}/pools/${POOL}/autoscale`, { headers: admin });
      expect(before.status()).toBe(200);
      const none = await before.json();
      expect(none.pool).toBe(POOL);
      expect(none.policy).toBeNull();
      expect(none.recommendation.action).toBe('none');

      const put = await request.put(`${EXISTING_ROUTE}/pools/${POOL}/autoscale`, {
        headers: admin,
        data: { ...validPolicy, reason: 'e2e TASK-1178 policy' },
      });
      expect(put.status()).toBe(200);
      const saved = await put.json();
      expect(Object.keys(saved).sort()).toEqual(['enforced', 'policy', 'pool', 'recommendation', 'scalerInstalled', 'signal']);
      expect(saved.policy).toEqual(validPolicy);
      expect(saved.enforced).toBe(false);
      expect(saved.scalerInstalled).toBe(false);
      expect(Object.keys(saved.signal).sort()).toEqual(['aboveTargetSeconds', 'name', 'unit', 'value']);
      expect(['scale_up', 'scale_down', 'none']).toContain(saved.recommendation.action);
      expect(Object.keys(saved.recommendation).sort()).toEqual(['action', 'cardHint', 'fitReplicas', 'reason', 'replicas']);

      const after = await (await request.get(`${EXISTING_ROUTE}/pools/${POOL}/autoscale`, { headers: admin })).json();
      expect(after.policy).toEqual(validPolicy);
    });

    test('deleting the pool removes its policy: the same pool created again has none (TASK-1178 w3)', async ({ request }) => {
      test.skip(!poolCreated, poolSkipReason);
      const policy = await request.get(`${EXISTING_ROUTE}/pools/${POOL}/autoscale`, { headers: admin });
      test.skip((await policy.json()).policy === null, 'the policy test above did not save one');
      const removed = await withFreshEtag(request, (etag) =>
        request.delete(`${EXISTING_ROUTE}/pools/${POOL}`, { headers: { ...admin, 'If-Match': etag } }),
      );
      expect(removed.status()).toBe(200);
      poolCreated = false;
      const again = await withFreshEtag(request, (etag) =>
        request.put(`${EXISTING_ROUTE}/pools/${POOL}`, {
          headers: { ...admin, 'If-Match': etag },
          data: { acceptedKinds: ['asr'], vramBudgetGiB: 1, maxResidentEngines: 1 },
        }),
      );
      expect(again.status()).toBe(200);
      poolCreated = true;
      const fresh = await (await request.get(`${EXISTING_ROUTE}/pools/${POOL}/autoscale`, { headers: admin })).json();
      expect(fresh.policy).toBeNull();
    });
  });

  test.describe('workload breakdown (C-3)', () => {
    for (const groupBy of GROUP_BYS) {
      test(`groupBy=${groupBy} answers the frozen shape`, async ({ request }) => {
        const { from, to } = window24h();
        const response = await request.get(`${BREAKDOWN}?groupBy=${groupBy}&from=${from}&to=${to}`, { headers: admin });
        expect(response.status()).toBe(200);
        const body = await response.json();
        expect(Object.keys(body).sort()).toEqual(['bucketSeconds', 'from', 'groupBy', 'groups', 'other', 'to', 'totals']);
        expect(body.groupBy).toBe(groupBy);
        expect(Object.keys(body.totals).sort()).toEqual(['failedRequests', 'failurePct', 'gpuSeconds', 'p95LatencyMs', 'requests']);
        expect(body.groups.length).toBeLessThanOrEqual(8);
        for (const group of body.groups) {
          expect(Object.keys(group).sort()).toEqual([
            'buckets',
            'failedRequests',
            'failurePct',
            'gpuSeconds',
            'gpuSharePct',
            'key',
            'label',
            'p95LatencyMs',
            'remote',
            'requests',
          ]);
          if (group.remote) expect(group.gpuSeconds === null || group.gpuSeconds === 0).toBe(true);
        }
        if (body.other !== null) expect(body.other).not.toHaveProperty('key');
      });
    }

    test('a window over 7 days is 400 WINDOW_TOO_LARGE', async ({ request }) => {
      const to = new Date();
      const from = new Date(to.getTime() - 8 * 24 * 3600_000);
      const response = await request.get(`${BREAKDOWN}?groupBy=service&from=${from.toISOString()}&to=${to.toISOString()}`, { headers: admin });
      expect(response.status()).toBe(400);
      expect(JSON.stringify(await response.json())).toContain('WINDOW_TOO_LARGE');
    });

    test('an unknown groupBy is 400', async ({ request }) => {
      const { from, to } = window24h();
      expect((await request.get(`${BREAKDOWN}?groupBy=colour&from=${from}&to=${to}`, { headers: admin })).status()).toBe(400);
    });
  });

  test.describe('authorization (AC-12)', () => {
    const { from, to } = window24h();
    const routes: Array<{ method: 'GET' | 'PUT'; path: string; data?: object }> = [
      { method: 'GET', path: `${RESIDENCY}/capacity?window=1h` },
      { method: 'GET', path: `${RESIDENCY}/services` },
      { method: 'GET', path: `${EXISTING_ROUTE}/pools/${UNKNOWN_POOL}/autoscale` },
      { method: 'PUT', path: `${EXISTING_ROUTE}/pools/${UNKNOWN_POOL}/autoscale`, data: { ...validPolicy, reason: 'e2e' } },
      { method: 'GET', path: `${BREAKDOWN}?groupBy=service&from=${from}&to=${to}` },
    ];

    function call(request: APIRequestContext, headers: Record<string, string>, route: (typeof routes)[number]) {
      return route.method === 'GET' ? request.get(route.path, { headers }) : request.put(route.path, { headers, data: route.data });
    }

    test('a tenant admin is refused on every new residency route, like the existing residency route', async ({ request }) => {
      const headers = await bearer(request, 'tenant');
      const baseline = (await request.get(EXISTING_ROUTE, { headers })).status();
      expect([401, 403, 404]).toContain(baseline);
      for (const route of routes.filter((r) => !r.path.startsWith(BREAKDOWN))) {
        const status = (await call(request, headers, route)).status();
        expect(status, `${route.method} ${route.path}`).toBe(baseline);
      }
    });

    test('a tenant admin reads the breakdown for its own tenant only, never the platform view', async ({ request }) => {
      const headers = await bearer(request, 'tenant');
      const res = await request.get(`${BREAKDOWN}?groupBy=tenant&from=${from}&to=${to}`, { headers });
      expect(res.status()).toBe(200);
      const body = await res.json();
      // Scoped to the caller's tenant: at most one tenant group, nothing folded into Other.
      expect(body.groups.length).toBeLessThanOrEqual(1);
      expect(body.other).toBeNull();
    });

    test('an API key is refused on every new route, like the existing residency route', async ({ request }) => {
      const headers = { 'X-API-Key': SEEDED_API_KEY };
      const baseline = (await request.get(EXISTING_ROUTE, { headers })).status();
      expect([401, 403, 404]).toContain(baseline);
      for (const route of routes) {
        const status = (await call(request, headers, route)).status();
        expect(status, `${route.method} ${route.path}`).toBe(baseline);
      }
    });

    test('no credential is refused with 401 only when the existing route also says 401', async ({ request }) => {
      const baseline = (await request.get(EXISTING_ROUTE)).status();
      expect(baseline).toBe(401);
      for (const route of routes) expect((await call(request, {}, route)).status(), route.path).toBe(401);
    });
  });
});
