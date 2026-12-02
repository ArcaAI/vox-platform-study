/**
 * TASK-1187 — platform MCP server (`apps/mcp`) hardening, end to end.
 *
 * Spawns the BUILT server (`node apps/mcp/dist/index.js`, run `pnpm --filter @arcaai/mcp build`
 * first) in HTTP mode against the live gateway and speaks JSON-RPC to `POST /mcp`. Credentials are
 * real: a platform service account, a tenant-bound service account and an API key issued by the
 * seeded super admin, all deleted in `afterAll`.
 */
import { test, expect, type APIRequestContext } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';

import { SEEDED_USERS, loginUser } from '../../../../tests/helpers';

const SYSTEM_TENANT_ID = '00000000-0000-0000-0000-000000000000';
const ENTRY = path.resolve(__dirname, '../../../mcp/dist/index.js');
const SA_BASE = '/api/v1/admin/service-accounts';
const KEY_BASE = '/api/v1/admin/api-keys';
const API_KEY_SCOPES = ['consultation:session:read'];

interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
}

interface McpProc {
  child: ChildProcess;
  port: number;
  token: string;
  stderr: string[];
  call: (name: string, args?: Record<string, unknown>) => Promise<{ result: ToolResult; json: any }>;
  listTools: () => Promise<{ name: string; annotations?: Record<string, unknown> }[]>;
  stop: () => Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

/** Raw POST so the test controls `Host`, which `fetch` forbids. */
function rawPost(port: number, headers: Record<string, string>, body: unknown): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      { host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-length': Buffer.byteLength(payload), ...headers } },
      (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

/** `enableJsonResponse` returns plain JSON; tolerate an SSE `data:` frame too. */
function parseRpc(text: string): any {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return JSON.parse(trimmed);
  const line = trimmed.split('\n').find((l) => l.startsWith('data:'));
  return JSON.parse((line ?? '').slice(5).trim());
}

async function startMcp(env: Record<string, string>, gatewayOrigin: string): Promise<McpProc> {
  const port = await freePort();
  const token = randomBytes(20).toString('hex'); // 40 chars
  const stderr: string[] = [];
  const child = spawn('node', [ENTRY], {
    env: {
      PATH: process.env.PATH ?? '',
      MCP_TRANSPORT: 'http',
      MCP_HOST: '127.0.0.1',
      MCP_PORT: String(port),
      MCP_HTTP_TOKEN: token,
      HOPE_API_BASE_URL: gatewayOrigin,
      ...env,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr!.on('data', (chunk: Buffer) => stderr.push(...chunk.toString().split('\n').filter(Boolean)));

  const deadline = Date.now() + 20_000;
  let up = false;
  while (Date.now() < deadline && !up) {
    if (child.exitCode !== null) throw new Error(`mcp exited early (${child.exitCode}): ${stderr.join(' | ')}`);
    try {
      up = (await fetch(`http://127.0.0.1:${port}/health`)).status === 200;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  if (!up) {
    child.kill();
    throw new Error(`mcp did not become healthy: ${stderr.join(' | ')}`);
  }

  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  let id = 0;
  const rpc = async (method: string, params?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    expect(res.status, `${method} over /mcp`).toBe(200);
    return parseRpc(await res.text());
  };
  await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'task-1187-e2e', version: '0' } });

  return {
    child,
    port,
    token,
    stderr,
    listTools: async () => (await rpc('tools/list', {})).result.tools,
    call: async (name, args = {}) => {
      const response = await rpc('tools/call', { name, arguments: args });
      expect(response.error, JSON.stringify(response.error)).toBeUndefined();
      const result = response.result as ToolResult;
      let json: any;
      try {
        json = JSON.parse(result.content[0]!.text);
      } catch {
        json = undefined;
      }
      return { result, json };
    },
    stop: async () => {
      if (child.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
        setTimeout(() => child.kill('SIGKILL'), 3000).unref();
      });
    },
  };
}

async function createServiceAccount(request: APIRequestContext, token: string, data: Record<string, unknown>) {
  const resp = await request.post(SA_BASE, { headers: { Authorization: `Bearer ${token}` }, data });
  expect(resp.status(), `service account create: ${await resp.text()}`).toBe(201);
  return (await resp.json()) as { id: string; clientId: string; clientSecret: string; tenantId: string };
}

test.describe('TASK-1187 platform MCP server', () => {
  test.describe.configure({ mode: 'serial' });

  let superAdminToken: string;
  let tenantId: string;
  const accountIds: string[] = [];
  const keyIds: string[] = [];
  const procs: McpProc[] = [];

  let platform: McpProc;
  let readonly: McpProc;
  let tenantSa: McpProc;
  let apiKeyProc: McpProc;
  let platformSecret: string;
  let rawApiKey: string;

  test.beforeAll(async ({ request }, testInfo) => {
    test.setTimeout(120_000);
    const baseURL = testInfo.project.use.baseURL ?? process.env.API_URL ?? 'http://localhost:8968/api/v1';
    const origin = new URL(baseURL).origin;

    const sa = await loginUser(request, SEEDED_USERS.superAdmin.username, SEEDED_USERS.superAdmin.password, 'ARCAAI');
    expect(sa, 'super admin login failed').toBeTruthy();
    superAdminToken = sa!.token;
    // Tenant-bound accounts live in the issuing admin's working tenant (the seeded Global id is not an
    // RFC UUID, so it cannot be passed as `tenantId`).
    tenantId = sa!.user.tenantId;

    // (a) platform service account: home tenant SYSTEM, SUPER_ADMIN.
    const platformAccount = await createServiceAccount(request, superAdminToken, {
      displayName: 'e2e task-1187 platform',
      scopes: ['svc:admin:department:manage', 'svc:admin:ai-model:manage', 'svc:admin:entitlement:manage'],
      tenantId: SYSTEM_TENANT_ID,
      superAdmin: true,
    });
    accountIds.push(platformAccount.id);
    platformSecret = platformAccount.clientSecret;

    // (b) tenant-bound service account. It also holds a platform-tier scope, so any platform action
    // missing from its catalog is hidden by the actor tier, not by a missing scope.
    const tenantAccount = await createServiceAccount(request, superAdminToken, {
      displayName: 'e2e task-1187 tenant',
      scopes: ['svc:admin:department:manage', 'svc:admin:ai-model:manage'],
    });
    accountIds.push(tenantAccount.id);

    // (c) API key.
    const keyResp = await request.post(KEY_BASE, {
      headers: { Authorization: `Bearer ${superAdminToken}` },
      data: { keyName: `e2e-task-1187-${Date.now()}`, keyType: 'SDK', scopes: API_KEY_SCOPES },
    });
    expect(keyResp.status(), `api key create: ${await keyResp.text()}`).toBe(201);
    const key = await keyResp.json();
    keyIds.push(key.apiKey.id);
    rawApiKey = key.rawKey;

    const svcEnv = (account: { clientId: string; clientSecret: string }, tier: string, extra: Record<string, string> = {}) => ({
      HOPE_AUTH_MODE: 'service-account',
      HOPE_ACTOR_TIER: tier,
      HOPE_SVC_CLIENT_ID: account.clientId,
      HOPE_SVC_CLIENT_SECRET: account.clientSecret,
      ...extra,
    });

    platform = await startMcp(svcEnv(platformAccount, 'platform-admin'), origin);
    procs.push(platform);
    readonly = await startMcp(svcEnv(platformAccount, 'platform-admin', { HOPE_MCP_READONLY: 'true' }), origin);
    procs.push(readonly);
    tenantSa = await startMcp(svcEnv(tenantAccount, 'tenant-admin', { HOPE_WORKING_TENANT_ID: tenantId }), origin);
    procs.push(tenantSa);
    apiKeyProc = await startMcp(
      { HOPE_AUTH_MODE: 'api-key', HOPE_ACTOR_TIER: 'tenant-admin', HOPE_API_KEY: rawApiKey, HOPE_API_KEY_SCOPES: API_KEY_SCOPES.join(',') },
      origin,
    );
    procs.push(apiKeyProc);
  });

  test.afterAll(async ({ request }) => {
    await Promise.all(procs.map((p) => p.stop().catch(() => undefined)));
    const headers = { Authorization: `Bearer ${superAdminToken}` };
    for (const id of accountIds) await request.delete(`${SA_BASE}/${id}`, { headers }).catch(() => undefined);
    for (const id of keyIds) {
      await request.post(`${KEY_BASE}/${id}/revoke`, { headers }).catch(() => undefined);
      await request.delete(`${KEY_BASE}/${id}`, { headers }).catch(() => undefined);
    }
  });

  test('AC-1: /mcp without a bearer is 401, and a wrong bearer is 401', async () => {
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
    const base = { host: `127.0.0.1:${platform.port}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    expect((await rawPost(platform.port, base, body)).status).toBe(401);
    expect((await rawPost(platform.port, { ...base, authorization: 'Bearer wrong' }, body)).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${platform.port}/health`)).status, '/health stays open').toBe(200);
  });

  test('AC-2: a Host header outside the allow list is rejected', async () => {
    const res = await rawPost(
      platform.port,
      {
        host: 'evil.example.com',
        authorization: `Bearer ${platform.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
    );
    expect([400, 403]).toContain(res.status);
    expect(res.text).not.toContain('hope_read');
  });

  test('hope_whoami reports tier, credential and tenant for each session', async () => {
    const p = (await platform.call('hope_whoami')).json;
    expect(p).toMatchObject({ actorTier: 'platform-admin', credential: 'service-account', readOnly: false });
    expect(p.tenantId).toBe(SYSTEM_TENANT_ID);
    expect(p.platformActionCount).toBeGreaterThan(0);

    const t = (await tenantSa.call('hope_whoami')).json;
    expect(t).toMatchObject({ actorTier: 'tenant-admin', credential: 'service-account', tenantId, platformActionCount: 0 });

    const k = (await apiKeyProc.call('hope_whoami')).json;
    expect(k).toMatchObject({ actorTier: 'tenant-admin', credential: 'api-key', scopes: API_KEY_SCOPES });
  });

  test('a platform service account reads a GET admin list: ok, 200, requestId, audit line', async () => {
    const { result, json } = await platform.call('hope_read', { actionId: 'get_admin_entitlements_plans' });
    expect(result.isError, JSON.stringify(json)).toBeFalsy();
    expect(json).toMatchObject({ ok: true, status: 200, actionId: 'get_admin_entitlements_plans' });
    expect(json.requestId).toMatch(/^[0-9a-f-]{36}$/);
    const audit = platform.stderr
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .find((l) => l?.requestId === json.requestId);
    expect(audit, 'one stderr audit line per call').toMatchObject({
      event: 'hope_mcp_call',
      actionId: 'get_admin_entitlements_plans',
      method: 'GET',
      status: 200,
    });
    expect(JSON.stringify(audit)).not.toContain(platformSecret);
  });

  // PRODUCT DEFECT (reported, not fixed): `AiModelService` reads `this.requestUser`, which the guard never
  // sets for a service account (`unified-auth.guard.ts:599` sets CLS `serviceAccount` only), so a
  // SUPER_ADMIN service account is 403 "Only platform administrators..." on the model registry.
  test.fail('KNOWN DEFECT: a SUPER_ADMIN service account can read get_admin_ai_models', async () => {
    const { result, json } = await platform.call('hope_read', { actionId: 'get_admin_ai_models' });
    expect(result.isError, JSON.stringify(json)).toBeFalsy();
  });

  test('AC-4: pathParams ".." is refused as a tool error and makes no gateway call', async () => {
    const before = platform.stderr.filter((l) => l.includes('"hope_mcp_call"')).length;
    for (const bad of ['..', '.', '', 'a/b', '%2e%2e', '..%2fusers']) {
      const { result } = await platform.call('hope_read', { actionId: 'get_admin_departments_id', pathParams: { id: bad } });
      expect(result.isError, `pathParams id=${JSON.stringify(bad)}`).toBe(true);
    }
    const after = platform.stderr.filter((l) => l.includes('"hope_mcp_call"')).length;
    expect(after, 'a refused path must not reach the gateway').toBe(before);
  });

  test('AC-5/6: read-only mode has no hope_write; annotations are present', async () => {
    const roTools = (await readonly.listTools()).map((t) => t.name);
    expect(roTools).toEqual(expect.arrayContaining(['hope_whoami', 'hope_list_actions', 'hope_read']));
    expect(roTools).not.toContain('hope_write');
    expect((await readonly.call('hope_whoami')).json.readOnly).toBe(true);
    const roGets = (await readonly.call('hope_list_actions', { limit: 100 })).json;
    expect(roGets.actions.every((a: { method: string }) => a.method === 'GET')).toBe(true);

    const tools = await platform.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t.annotations ?? {}]));
    expect(byName.hope_read).toMatchObject({ readOnlyHint: true });
    expect(byName.hope_write).toMatchObject({ destructiveHint: true, idempotentHint: false });
    expect(byName.hope_whoami).toMatchObject({ readOnlyHint: true });
    expect(byName.hope_list_actions).toMatchObject({ readOnlyHint: true });
  });

  test('hope_read refuses a write action and hope_write refuses a GET', async () => {
    expect((await platform.call('hope_read', { actionId: 'post_admin_departments' })).result.isError).toBe(true);
    expect((await platform.call('hope_write', { actionId: 'get_admin_departments' })).result.isError).toBe(true);
  });

  test('hope_write creates, patches (ifMatch honoured) and deletes a disposable department', async () => {
    const code = `T${randomBytes(3).toString('hex')}`.toUpperCase();
    const created = await tenantSa.call('hope_write', { actionId: 'post_admin_departments', body: { code, name: `e2e 1187 ${code}` } });
    expect(created.result.isError, JSON.stringify(created.json)).toBeFalsy();
    expect(created.json.status).toBe(201);
    const row = created.json.body;
    const id: string = row.id;
    expect(id).toBeTruthy();

    try {
      // requiresIfMatch with no ifMatch: refused locally, before the gateway.
      const before = tenantSa.stderr.filter((l) => l.includes('"hope_mcp_call"')).length;
      const missing = await tenantSa.call('hope_write', {
        actionId: 'patch_admin_departments_id',
        pathParams: { id },
        body: { description: 'x', expectedVersion: 1 },
      });
      expect(missing.result.isError).toBe(true);
      expect(tenantSa.stderr.filter((l) => l.includes('"hope_mcp_call"')).length).toBe(before);

      const version = `"${row._version ?? row.version}"`;
      const patched = await tenantSa.call('hope_write', {
        actionId: 'patch_admin_departments_id',
        pathParams: { id },
        body: { description: 'patched by task-1187 e2e', expectedVersion: Number(row._version ?? row.version) },
        ifMatch: version,
      });
      expect(patched.result.isError, JSON.stringify(patched.json)).toBeFalsy();
      expect(patched.json.status).toBe(200);

      // The old version is now stale: the gateway answers 412/409 and the result carries it.
      const stale = await tenantSa.call('hope_write', {
        actionId: 'patch_admin_departments_id',
        pathParams: { id },
        body: { description: 'stale', expectedVersion: Number(row._version ?? row.version) },
        ifMatch: version,
      });
      expect(stale.result.isError).toBe(true);
      expect([409, 412, 428]).toContain(stale.json.status);
    } finally {
      const deleted = await tenantSa.call('hope_write', { actionId: 'delete_admin_departments_id', pathParams: { id } });
      expect(deleted.result.isError, JSON.stringify(deleted.json)).toBeFalsy();
      expect([200, 204]).toContain(deleted.json.status);
    }
  });

  test('AC-8: the denied action post_admin_api_keys is absent and not callable', async () => {
    const listed = (await platform.call('hope_list_actions', { search: 'api-keys', limit: 100 })).json;
    const ids: string[] = listed.actions.map((a: { id: string }) => a.id);
    expect(ids).not.toContain('post_admin_api_keys');
    expect(ids).not.toContain('post_admin_api_keys_id_rotate');
    const call = await platform.call('hope_write', {
      actionId: 'post_admin_api_keys',
      body: { keyName: 'x', keyType: 'SDK', scopes: API_KEY_SCOPES },
    });
    expect(call.result.isError).toBe(true);
  });

  test('a tenant-admin service account sees no platform-tier action', async () => {
    const all: { tier: string; id: string }[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = (await tenantSa.call('hope_list_actions', { limit: 100, offset })).json;
      all.push(...page.actions);
      if (offset + 100 >= page.total) break;
    }
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((a) => a.tier === 'platform')).toEqual([]);
    expect(all.map((a) => a.id)).not.toContain('get_admin_ai_models');
    const call = await tenantSa.call('hope_read', { actionId: 'get_admin_ai_models' });
    expect(call.result.isError).toBe(true);
  });

  test('an API-key session sees no /admin action and cannot call one', async () => {
    const all: { path: string }[] = [];
    for (let offset = 0; ; offset += 100) {
      const page = (await apiKeyProc.call('hope_list_actions', { limit: 100, offset })).json;
      all.push(...page.actions);
      if (offset + 100 >= page.total) break;
    }
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((a) => a.path.startsWith('/api/v1/admin'))).toEqual([]);
    expect((await apiKeyProc.call('hope_read', { actionId: 'get_admin_departments' })).result.isError).toBe(true);
  });
});
