/**
 * TASK-1166 (E, D-2) — the platform's control of a TENANT's own endpoint, over real HTTP.
 *
 *   - AC-E1/E6: suspend / restore are platform-only (403 for a tenant admin, its own row or another
 *     tenant's, and for an API key) and need a 10–500 character reason (400
 *     `GOVERNANCE_REASON_REQUIRED`). A second suspend changes nothing.
 *   - AC-E1: a tenant cannot turn on an endpoint the platform suspended (409 `CONNECTION_SUSPENDED`)
 *     but may still edit it; it stays suspended. Its GET carries `suspended` and `governance`.
 *   - AC-E2: a platform PUT or DELETE of another tenant's endpoint needs a reason; the tenant's own
 *     edits do not.
 *   - AC-E3/E5: every platform action is in the history (`GET …/actions`), newest first, and the
 *     history outlives the endpoint's deletion. A tenant reads its own history; another tenant's is 404.
 *
 * ENVIRONMENT. The endpoint is the ArcaAI tenant's own `openai-compatible` connection on
 * `https://example.com/v1` (resolved over real DNS at save time, never called — see
 * `task-1150-tenant-self-host`). The slug is unique per run because the history is keyed by
 * (tenant, service, slug) and survives deletes.
 *
 * Fixtures: `arcaai_admin` owns the endpoint; `super_admin` acts with NO tenant key (home = SYSTEM),
 * so every write on ArcaAI is cross-tenant; the `__GLOBAL__` tenant admin is the stranger.
 *
 * Live-stack requirement: `pnpm test:up:api` against a seeded database (`RESET_DB=false` when seeded).
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { DEFAULT_TENANT_KEY, SEEDED_API_KEY, SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const PROVIDERS = '/api/v1/admin/providers';
const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const ARCAAI_TENANT_ID = '50000000-0000-0000-0000-000000000001';
const GLOBAL_TENANT_ID = '50000000-0000-0000-0000-000000000000';

const SLUG = `e2e-1166-gov-${Date.now().toString(36)}`;
// `tts`, not `llm`: the TASK-1150 spec owns the ARCAAI tenant's DEFAULT llm `openai-compatible` row, and two
// specs creating a default row for the same (tenant, service, provider) in parallel collide (409).
const ROW = `${PROVIDERS}/tts/${SLUG}`;
const REASON = 'TASK-1166 e2e: endpoint returned unsafe output in review';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const ifMatch = (token: string, version: number) => ({ ...auth(token), 'If-Match': `"${version}"` });
const arcaai = `?tenantId=${ARCAAI_TENANT_ID}`;

interface ConnectionBody {
  id: string;
  tenantId: string;
  slug: string;
  version: number;
  enabled: boolean;
  name: string | null;
  suspended: boolean;
  governance?: { state: 'SUSPENDED' | 'ACTIVE'; action: string; reason: string; actorName: string; at: string } | null;
}
interface ActionBody {
  id: string;
  tenantId: string;
  connectionId: string;
  connectionSlug: string;
  service: string;
  action: 'SUSPEND' | 'RESTORE' | 'EDIT' | 'DELETE';
  reason: string;
  actorName: string;
  changedFields: string[];
  createdAt: string;
}
interface GovernanceBody {
  service: string;
  slug: string;
  tenantId: string;
  status: 'SUSPENDED' | 'ENABLED';
  changed: boolean;
  action: ActionBody | null;
}

async function login(request: APIRequestContext, username: string, password: string, tenantKey?: string): Promise<string> {
  const session = await loginUser(request, username, password, tenantKey);
  expect(session, `${username} must log in`).not.toBeNull();
  return session!.token;
}

test.describe.configure({ mode: 'serial' });

test.describe('TASK-1166 — platform governance of tenant endpoints', () => {
  let superAdmin: string;
  let owner: string;
  let stranger: string;

  async function ownerRow(request: APIRequestContext): Promise<ConnectionBody> {
    const res = await request.get(ROW, { headers: auth(owner) });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as ConnectionBody;
  }

  async function history(request: APIRequestContext, token: string, query = ''): Promise<ActionBody[]> {
    const res = await request.get(`${ROW}/actions${query}`, { headers: auth(token) });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()) as ActionBody[];
  }

  test.beforeAll(async ({ request }) => {
    superAdmin = await login(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password);
    owner = await login(request, 'arcaai_admin', 'password123', 'ARCAAI');
    stranger = await login(request, SEEDED_USERS.admin.username, SEEDED_USERS.admin.password, DEFAULT_TENANT_KEY);

    // Created OFF, so the "tenant cannot turn on a suspended endpoint" case is a real off → on.
    const created = await request.put(ROW, {
      headers: ifMatch(owner, 0),
      data: {
        provider: 'openai-compatible',
        name: 'E2E governed endpoint',
        enabled: false,
        baseUrl: 'https://example.com/v1',
        extraJson: { authMode: 'none' },
      },
    });
    expect(created.status(), await created.text()).toBe(200);
  });

  test.afterAll(async ({ request }) => {
    const read = await request.get(`${ROW}${arcaai}`, { headers: auth(superAdmin) });
    if (read.status() === 200 && ((await read.json()) as ConnectionBody).version > 0) {
      await request.delete(`${ROW}${arcaai}&reason=${encodeURIComponent('TASK-1166 e2e cleanup of a test endpoint')}`, { headers: auth(superAdmin) });
    }
  });

  test.describe('AC-E1/E6 — suspend and restore are platform-only', () => {
    test('a tenant admin is refused on its own endpoint and on another tenant’s', async ({ request }) => {
      for (const path of [`${ROW}/suspend`, `${ROW}/restore`]) {
        const own = await request.post(path, { headers: auth(owner), data: { reason: REASON } });
        expect(own.status(), `${path} own: ${await own.text()}`).toBe(403);
        const foreign = await request.post(`${path}${arcaai}`, { headers: auth(stranger), data: { reason: REASON } });
        expect(foreign.status(), `${path} foreign: ${await foreign.text()}`).toBe(403);
      }
      expect((await ownerRow(request)).suspended).toBe(false);
    });

    test('an API key is refused', async ({ request }) => {
      const suspend = await request.post(`${ROW}/suspend${arcaai}`, { headers: { 'X-API-Key': SEEDED_API_KEY }, data: { reason: REASON } });
      expect(suspend.status()).toBe(403);
      const actions = await request.get(`${ROW}/actions${arcaai}`, { headers: { 'X-API-Key': SEEDED_API_KEY } });
      expect(actions.status()).toBe(403);
    });

    test('a reason of 10 to 500 characters is required', async ({ request }) => {
      for (const data of [{}, { reason: 'too short' }, { reason: '          ' }, { reason: 'x'.repeat(501) }]) {
        const res = await request.post(`${ROW}/suspend${arcaai}`, { headers: auth(superAdmin), data });
        expect(res.status(), `${JSON.stringify(data).slice(0, 40)}: ${await res.text()}`).toBe(400);
        expect(await res.text()).toContain('GOVERNANCE_REASON_REQUIRED');
      }
      expect((await ownerRow(request)).suspended).toBe(false);
    });

    test('unknown endpoint is 404; a SYSTEM target is refused', async ({ request }) => {
      const unknown = await request.post(`${PROVIDERS}/llm/e2e-1166-gov-nope/suspend${arcaai}`, {
        headers: auth(superAdmin),
        data: { reason: REASON },
      });
      expect(unknown.status(), await unknown.text()).toBe(404);
      const systemTarget = await request.post(`${PROVIDERS}/llm/openai/suspend?tenantId=${SYSTEM_TENANT_ID}`, {
        headers: auth(superAdmin),
        data: { reason: REASON },
      });
      expect([400, 404], await systemTarget.text()).toContain(systemTarget.status());
    });

    test('the platform suspends with a reason; a second suspend changes nothing', async ({ request }) => {
      const res = await request.post(`${ROW}/suspend${arcaai}`, { headers: auth(superAdmin), data: { reason: REASON } });
      expect(res.status(), await res.text()).toBe(200);
      const body = (await res.json()) as GovernanceBody;
      expect(body).toMatchObject({ service: 'tts', slug: SLUG, tenantId: ARCAAI_TENANT_ID, status: 'SUSPENDED', changed: true });
      expect(body.action).toMatchObject({ action: 'SUSPEND', reason: REASON, connectionSlug: SLUG, tenantId: ARCAAI_TENANT_ID });
      expect(body.action!.actorName).toBeTruthy();

      const again = await request.post(`${ROW}/suspend${arcaai}`, { headers: auth(superAdmin), data: { reason: REASON } });
      expect(again.status(), await again.text()).toBe(200);
      expect(((await again.json()) as GovernanceBody).changed).toBe(false);
    });

    test('the tenant sees the suspension and who did it', async ({ request }) => {
      const row = await ownerRow(request);
      expect(row.suspended).toBe(true);
      expect(row.governance).toMatchObject({ state: 'SUSPENDED', action: 'SUSPEND', reason: REASON });
    });

    test('the tenant cannot turn a suspended endpoint on, but may edit it', async ({ request }) => {
      let row = await ownerRow(request);
      const enable = await request.put(ROW, { headers: ifMatch(owner, row.version), data: { enabled: true } });
      expect(enable.status(), await enable.text()).toBe(409);
      expect(await enable.text()).toContain('CONNECTION_SUSPENDED');

      row = await ownerRow(request);
      const edit = await request.put(ROW, { headers: ifMatch(owner, row.version), data: { name: 'E2E governed endpoint (renamed)' } });
      expect(edit.status(), 'the tenant’s own edit needs no reason').toBe(200);
      const after = (await edit.json()) as ConnectionBody;
      expect(after.name).toBe('E2E governed endpoint (renamed)');
      expect(after.suspended, 'an edit does not lift a suspension').toBe(true);
    });

    test('restore needs a reason, and returns the endpoint as the tenant left it', async ({ request }) => {
      const missing = await request.post(`${ROW}/restore${arcaai}`, { headers: auth(superAdmin), data: {} });
      expect(missing.status(), await missing.text()).toBe(400);
      expect(await missing.text()).toContain('GOVERNANCE_REASON_REQUIRED');

      const res = await request.post(`${ROW}/restore${arcaai}`, {
        headers: auth(superAdmin),
        data: { reason: 'TASK-1166 e2e: review closed, endpoint is safe' },
      });
      expect(res.status(), await res.text()).toBe(200);
      const body = (await res.json()) as GovernanceBody;
      expect(body).toMatchObject({ status: 'ENABLED', changed: true });
      expect(body.action?.action).toBe('RESTORE');

      const row = await ownerRow(request);
      expect(row.suspended).toBe(false);
      expect(row.governance?.state).toBe('ACTIVE');

      const again = await request.post(`${ROW}/restore${arcaai}`, { headers: auth(superAdmin), data: { reason: 'TASK-1166 e2e: restore twice' } });
      expect(again.status()).toBe(200);
      expect(((await again.json()) as GovernanceBody).changed).toBe(false);
    });
  });

  test.describe('AC-E2 — a platform edit of a tenant endpoint needs a reason', () => {
    test('PUT without a reason is 400; with one it is recorded as EDIT with its fields', async ({ request }) => {
      const read = await request.get(`${ROW}${arcaai}`, { headers: auth(superAdmin) });
      expect(read.status(), await read.text()).toBe(200);
      const version = ((await read.json()) as ConnectionBody).version;

      const missing = await request.put(`${ROW}${arcaai}`, { headers: ifMatch(superAdmin, version), data: { name: 'Edited by the platform' } });
      expect(missing.status(), await missing.text()).toBe(400);
      expect(await missing.text()).toContain('GOVERNANCE_REASON_REQUIRED');

      const edited = await request.put(`${ROW}${arcaai}`, {
        headers: ifMatch(superAdmin, version),
        data: { name: 'Edited by the platform', reason: 'TASK-1166 e2e: rename for the audit trail' },
      });
      expect(edited.status(), await edited.text()).toBe(200);

      const [latest] = await history(request, superAdmin, arcaai);
      expect(latest).toMatchObject({ action: 'EDIT', reason: 'TASK-1166 e2e: rename for the audit trail' });
      expect(latest.changedFields).toContain('name');
    });

    test('the tenant’s own edits need no reason and add nothing to the history', async ({ request }) => {
      const before = await history(request, owner);
      const row = await ownerRow(request);
      const res = await request.put(ROW, { headers: ifMatch(owner, row.version), data: { name: 'E2E governed endpoint' } });
      expect(res.status(), await res.text()).toBe(200);
      expect((await history(request, owner)).length).toBe(before.length);
    });
  });

  test.describe('AC-E3/E5 — the history', () => {
    test('the tenant reads its own history, newest first', async ({ request }) => {
      const rows = await history(request, owner);
      expect(rows.map((r) => r.action)).toEqual(['EDIT', 'RESTORE', 'SUSPEND']);
      expect(rows.every((r) => r.tenantId === ARCAAI_TENANT_ID && r.connectionSlug === SLUG && r.service === 'tts')).toBe(true);
      const times = rows.map((r) => Date.parse(r.createdAt));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
    });

    test('another tenant’s history is a 404', async ({ request }) => {
      const foreign = await request.get(`${ROW}/actions${arcaai}`, { headers: auth(stranger) });
      expect(foreign.status(), await foreign.text()).toBe(404);
      const ownerScopingGlobal = await request.get(`${ROW}/actions?tenantId=${GLOBAL_TENANT_ID}`, { headers: auth(owner) });
      expect(ownerScopingGlobal.status()).toBe(404);
      // The stranger's own tier holds nothing under this slug.
      expect(await history(request, stranger)).toEqual([]);
    });

    test('DELETE needs a reason, and the history survives the delete', async ({ request }) => {
      const missing = await request.delete(`${ROW}${arcaai}`, { headers: auth(superAdmin) });
      expect(missing.status(), await missing.text()).toBe(400);
      expect(await missing.text()).toContain('GOVERNANCE_REASON_REQUIRED');
      const short = await request.delete(`${ROW}${arcaai}&reason=short`, { headers: auth(superAdmin) });
      expect(short.status(), await short.text()).toBe(400);

      const reason = 'TASK-1166 e2e: endpoint retired by the platform';
      const deleted = await request.delete(`${ROW}${arcaai}&reason=${encodeURIComponent(reason)}`, { headers: auth(superAdmin) });
      expect([200, 204], await deleted.text()).toContain(deleted.status());

      const gone = await request.get(ROW, { headers: auth(owner) });
      if (gone.status() === 200) expect(((await gone.json()) as ConnectionBody).version).toBe(0);
      else expect(gone.status()).toBe(404);

      const platformView = await history(request, superAdmin, arcaai);
      expect(platformView[0]).toMatchObject({ action: 'DELETE', reason });
      const tenantView = await history(request, owner);
      expect(tenantView.map((r) => r.action)).toEqual(['DELETE', 'EDIT', 'RESTORE', 'SUSPEND']);
    });
  });
});
