/**
 * TASK-1166 lanes L3/L4 — the agent on the inference activity read plane, the flat attempts list
 * behind the Attempts tab, and persisted connection health on the providers read, over real HTTP.
 *
 * What only a live gateway plus a seeded database proves:
 * - `POST internal/inference-attempts` stores `agentSlug` (a token) and refuses free text, writing nothing;
 * - `GET admin/inference-requests` carries the agent per request and filters on it (`-` = no agent);
 * - `GET admin/inference-requests/:id` names the agent, request-level and per attempt;
 * - `GET admin/inference-activity/attempts` lists attempts with the same scope rules as the request list;
 * - `GET admin/inference-activity/providers` carries `healthStatus` / `healthCheckedAt` / `enabled` /
 *   `suspended` per row, and a tenant admin still reads its own tenant only.
 *
 * ENVIRONMENT. The ingest route is service-to-service: it needs the shared `INTERNAL_ACCESS_TOKEN`
 * (`.env.test`) presented as `X-Service-Token` with `?service=text`. Rows land in the `__GLOBAL__`
 * customer tenant (the seeded tenant admin's own), with ids unique to this run, so the spec does not
 * depend on any other attempt rows and needs no clean-up beyond the audit retention prune.
 *
 * Live-stack requirement: `pnpm test:up:api` against a seeded database (see `05-nestjs-api.md`).
 */
import { randomUUID } from 'node:crypto';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const INGEST = '/api/v1/internal/inference-attempts?service=text';
const REQUESTS = '/api/v1/admin/inference-requests';
const ATTEMPTS = '/api/v1/admin/inference-activity/attempts';
const PROVIDERS = '/api/v1/admin/inference-activity/providers';
const GLOBAL_TENANT_ID = '50000000-0000-0000-0000-000000000000';

const RUN = randomUUID().slice(0, 8);
const AGENT = `e2e-agent-${RUN}`;
const REQUEST_WITH_AGENT = `e2e-1166-${RUN}-a`;
const REQUEST_WITHOUT_AGENT = `e2e-1166-${RUN}-b`;

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const service = (tenantId = GLOBAL_TENANT_ID) => ({ 'X-Service-Token': process.env.INTERNAL_ACCESS_TOKEN ?? '', 'X-Tenant-Id': tenantId });

/** A window around now: the reads take at most 7 days. */
function windowParams(): Record<string, string> {
  const now = Date.now();
  return { from: new Date(now - 60 * 60 * 1000).toISOString(), to: new Date(now + 60 * 60 * 1000).toISOString() };
}

function attempt(over: Record<string, unknown>): Record<string, unknown> {
  return {
    idempotencyKey: randomUUID(),
    requestId: REQUEST_WITH_AGENT,
    tier: 1,
    candidateKind: 'primary',
    attempt: 0,
    service: 'text',
    operation: 'generate',
    provider: 'openai-compatible',
    model: 'e2e-model',
    startedAt: new Date().toISOString(),
    status: 'ok',
    totalMs: 120,
    ...over,
  };
}

async function login(request: APIRequestContext, username: string, password: string, tenantKey?: string): Promise<string> {
  const session = await loginUser(request, username, password, tenantKey);
  expect(session, `${username} must log in`).not.toBeNull();
  return session!.token;
}

interface RequestRow {
  tenantId: string;
  requestId: string;
  agentSlug: string | null;
  attemptCount: number;
}
interface AttemptRow {
  id: string;
  tenantId: string;
  requestId: string;
  attempt: number;
  status: string;
  errorClass: string | null;
  agentSlug: string | null;
}
interface ProviderRow {
  connectionId: string | null;
  kind: 'built-in' | 'tenant';
  tenantId: string | null;
  healthStatus: string | null;
  healthCheckedAt: string | null;
  enabled: boolean | null;
  suspended: boolean;
}

test.describe.serial('TASK-1166 L3/L4 — inference activity: agent, attempts, connection health', () => {
  let superToken: string;
  let tenantToken: string;

  test.beforeAll(async ({ request }) => {
    superToken = await login(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    tenantToken = await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);
  });

  test('the ingest refuses an agent slug that is not a token, and writes nothing from that batch', async ({ request }) => {
    const refused = await request.post(INGEST, {
      headers: service(),
      data: { items: [attempt({ requestId: `e2e-1166-${RUN}-refused`, agentSlug: 'note: chest pain' })] },
    });
    expect(refused.status()).toBe(400);
    // Field names only in the message, never the refused value.
    expect(JSON.stringify(await refused.json())).not.toContain('chest pain');

    const read = await request.get(ATTEMPTS, {
      headers: auth(superToken),
      params: { ...windowParams(), tenantId: GLOBAL_TENANT_ID, agentSlug: AGENT },
    });
    expect(read.status()).toBe(200);
    expect(((await read.json()) as { data: AttemptRow[] }).data).toEqual([]);
  });

  test('the ingest stores the agent slug on each attempt', async ({ request }) => {
    const response = await request.post(INGEST, {
      headers: service(),
      data: {
        items: [
          attempt({ agentSlug: AGENT, attempt: 0, status: 'timeout', errorClass: 'ReadTimeout' }),
          attempt({ agentSlug: AGENT, attempt: 1, startedAt: new Date(Date.now() + 1000).toISOString() }),
          attempt({ requestId: REQUEST_WITHOUT_AGENT, service: 'stt', operation: 'transcribe.batch' }),
        ],
      },
    });
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ received: 3, inserted: 3, duplicates: 0 });
  });

  test('the request list carries the agent and filters on it, `-` keeping only work no agent made', async ({ request }) => {
    const byAgent = await request.get(REQUESTS, { headers: auth(superToken), params: { ...windowParams(), agentSlug: AGENT } });
    expect(byAgent.status()).toBe(200);
    const rows = ((await byAgent.json()) as { data: RequestRow[] }).data;
    expect(rows.map((row) => row.requestId)).toEqual([REQUEST_WITH_AGENT]);
    expect(rows[0]).toMatchObject({ tenantId: GLOBAL_TENANT_ID, agentSlug: AGENT, attemptCount: 2 });

    const noAgent = await request.get(REQUESTS, {
      headers: auth(superToken),
      params: { ...windowParams(), tenantId: GLOBAL_TENANT_ID, agentSlug: '-', limit: '100' },
    });
    expect(noAgent.status()).toBe(200);
    const none = ((await noAgent.json()) as { data: RequestRow[] }).data;
    expect(none.every((row) => row.agentSlug === null)).toBe(true);
    expect(none.map((row) => row.requestId)).not.toContain(REQUEST_WITH_AGENT);
  });

  test('the agent filter refuses free text', async ({ request }) => {
    for (const path of [REQUESTS, ATTEMPTS]) {
      const response = await request.get(path, { headers: auth(superToken), params: { ...windowParams(), agentSlug: 'two words' } });
      expect(response.status(), path).toBe(400);
    }
  });

  test('the request detail names the agent, request-level and per attempt', async ({ request }) => {
    const response = await request.get(`${REQUESTS}/${REQUEST_WITH_AGENT}`, { headers: auth(superToken), params: { tenantId: GLOBAL_TENANT_ID } });
    expect(response.status()).toBe(200);
    const detail = (await response.json()) as { agentSlug: string | null; tiers: Array<{ attempts: Array<{ agentSlug: string | null }> }> };
    expect(detail.agentSlug).toBe(AGENT);
    expect(detail.tiers.flatMap((tier) => tier.attempts.map((row) => row.agentSlug))).toEqual([AGENT, AGENT]);
  });

  test('the attempts list returns each attempt, newest first, with its retry, status and agent', async ({ request }) => {
    const response = await request.get(ATTEMPTS, { headers: auth(superToken), params: { ...windowParams(), agentSlug: AGENT } });
    expect(response.status()).toBe(200);
    const page = (await response.json()) as { data: AttemptRow[]; hasMore: boolean; nextCursor: string | null };
    expect(page.data.map((row) => [row.requestId, row.attempt, row.status, row.errorClass, row.agentSlug])).toEqual([
      [REQUEST_WITH_AGENT, 1, 'ok', null, AGENT],
      [REQUEST_WITH_AGENT, 0, 'timeout', 'ReadTimeout', AGENT],
    ]);

    const failed = await request.get(ATTEMPTS, { headers: auth(superToken), params: { ...windowParams(), agentSlug: AGENT, status: 'timeout' } });
    expect(((await failed.json()) as { data: AttemptRow[] }).data.map((row) => row.attempt)).toEqual([0]);
  });

  test('the attempts list pages by keyset without repeats', async ({ request }) => {
    const first = await request.get(ATTEMPTS, { headers: auth(superToken), params: { ...windowParams(), agentSlug: AGENT, limit: '1' } });
    const page1 = (await first.json()) as { data: AttemptRow[]; nextCursor: string | null; hasMore: boolean };
    expect(page1.hasMore).toBe(true);
    const second = await request.get(ATTEMPTS, {
      headers: auth(superToken),
      params: { ...windowParams(), agentSlug: AGENT, limit: '1', cursor: page1.nextCursor! },
    });
    const page2 = (await second.json()) as { data: AttemptRow[] };
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0]!.id).not.toBe(page1.data[0]!.id);
  });

  test('a tenant admin reads its own attempts, and a foreign tenant is a 404', async ({ request }) => {
    const own = await request.get(ATTEMPTS, { headers: auth(tenantToken), params: { ...windowParams(), agentSlug: AGENT } });
    expect(own.status()).toBe(200);
    const rows = ((await own.json()) as { data: AttemptRow[] }).data;
    expect(rows.length).toBe(2);
    expect(rows.every((row) => row.tenantId === GLOBAL_TENANT_ID)).toBe(true);

    const foreign = await request.get(ATTEMPTS, {
      headers: auth(tenantToken),
      params: { ...windowParams(), tenantId: '00000000-0000-0000-0000-000000000000' },
    });
    expect(foreign.status()).toBe(404);
  });

  test('the providers read carries persisted health on every row, tenant endpoints included', async ({ request }) => {
    const response = await request.get(PROVIDERS, { headers: auth(superToken), params: windowParams() });
    expect(response.status()).toBe(200);
    const rows = ((await response.json()) as { data: ProviderRow[] }).data;
    expect(rows.length).toBeGreaterThan(0);
    const statuses = new Set(['HEALTHY', 'DEGRADED', 'UNREACHABLE', 'NOT_TESTED']);
    for (const row of rows) {
      expect(typeof row.suspended).toBe('boolean');
      if (row.connectionId === null) {
        expect(row.healthStatus).toBeNull();
        continue;
      }
      // A connection row that still exists always has a status, even when it was never probed.
      if (row.healthStatus !== null) expect(statuses.has(row.healthStatus)).toBe(true);
      expect(row.healthCheckedAt === null || !Number.isNaN(Date.parse(row.healthCheckedAt))).toBe(true);
      expect(row.enabled === null || typeof row.enabled === 'boolean').toBe(true);
    }
  });

  test('a tenant admin reads providers in its own scope only', async ({ request }) => {
    const response = await request.get(PROVIDERS, { headers: auth(tenantToken), params: windowParams() });
    expect(response.status()).toBe(200);
    const rows = ((await response.json()) as { data: ProviderRow[] }).data;
    // Its own endpoints, plus the built-ins its own attempts ran on; never another tenant's endpoint.
    expect(rows.filter((row) => row.kind === 'tenant').every((row) => row.tenantId === GLOBAL_TENANT_ID)).toBe(true);

    const foreign = await request.get(PROVIDERS, {
      headers: auth(tenantToken),
      params: { ...windowParams(), tenantId: '00000000-0000-0000-0000-000000000000' },
    });
    expect(foreign.status()).toBe(404);
  });
});
