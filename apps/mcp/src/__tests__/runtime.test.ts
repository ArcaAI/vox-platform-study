import { describe, expect, it, vi } from 'vitest';

import { ConfigError, DEFAULT_TIMEOUT_MS, loadConfig, type Config } from '../config.js';
import { apiKeyAuthorizer, HopeGateway, ServiceAccountSession } from '../hope/client.js';
import { DEFAULT_DENY_ACTIONS, RESERVED_DENY_ACTIONS, fillPath, invokeAction, InvokeError, listActions, openRuntime, type AuditLine, type Runtime } from '../runtime.js';
import { HOPE_ACTIONS } from '../catalog/actions.js';
import type { HopeAction } from '../catalog/types.js';

const TENANT = '01900000-0000-7000-8000-000000000001';
const SYSTEM = '00000000-0000-0000-0000-000000000000';

function env(values: Record<string, string>): NodeJS.ProcessEnv {
  return values;
}

describe('loadConfig', () => {
  it('reads a service account and rejects a second credential', () => {
    const config = loadConfig(
      env({
        HOPE_AUTH_MODE: 'service-account',
        HOPE_ACTOR_TIER: 'platform-admin',
        HOPE_SVC_CLIENT_ID: 'hope_svc_abc',
        HOPE_SVC_CLIENT_SECRET: 's'.repeat(32),
      }),
    );
    expect(config.credential).toBe('service-account');
    expect(config.serviceAccount?.clientId).toBe('hope_svc_abc');
    expect(config.baseUrl).toBe('http://127.0.0.1:8868');

    expect(() =>
      loadConfig(
        env({
          HOPE_AUTH_MODE: 'service-account',
          HOPE_ACTOR_TIER: 'platform-admin',
          HOPE_SVC_CLIENT_ID: 'hope_svc_abc',
          HOPE_SVC_CLIENT_SECRET: 's'.repeat(32),
          HOPE_API_KEY: 'key',
        }),
      ),
    ).toThrow(ConfigError);
  });

  it('requires declared scopes for an API key', () => {
    const config = loadConfig(
      env({
        HOPE_AUTH_MODE: 'api-key',
        HOPE_ACTOR_TIER: 'tenant-admin',
        HOPE_API_KEY: 'hope_key',
        HOPE_API_KEY_SCOPES: 'consultation:session:write, stt:transcription:write',
        HOPE_TENANT_ID: TENANT,
      }),
    );
    expect(config.apiKey?.scopes).toEqual(['consultation:session:write', 'stt:transcription:write']);
    expect(config.apiKey?.tenantId).toBe(TENANT);
    expect(() =>
      loadConfig(env({ HOPE_AUTH_MODE: 'api-key', HOPE_ACTOR_TIER: 'tenant-admin', HOPE_API_KEY: 'hope_key', HOPE_API_KEY_SCOPES: '  ' })),
    ).toThrow(ConfigError);
  });
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('service-account session', () => {
  it('exchanges the secret and does not echo it when the exchange fails', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(401, { message: 'invalid' }));
    const session = new ServiceAccountSession('http://gateway.test', { clientId: 'hope_svc_abc', clientSecret: 'super-secret' }, fetchImpl);
    await expect(session.authenticate()).rejects.toThrow('HTTP 401');
    expect(String((await session.authenticate().catch((error: Error) => error.message)))).not.toContain('super-secret');
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(String(init.body)).toContain('super-secret');
    expect(String(init.body)).not.toContain('workingTenantId');
  });

  it('sends the working tenant at exchange time', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { accessToken: 'opaque', expiresIn: 900, scopes: ['svc:admin:department:manage'], tenantId: TENANT }));
    const session = new ServiceAccountSession(
      'http://gateway.test',
      { clientId: 'hope_svc_abc', clientSecret: 'super-secret', workingTenantId: TENANT },
      fetchImpl,
    );
    const token = await session.authenticate();
    expect(token.tenantId).toBe(TENANT);
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toMatchObject({ workingTenantId: TENANT });
    const headers = await session.headers();
    expect(headers).toEqual({ headers: { 'X-Service-Account-Token': 'opaque' }, credential: 'opaque' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

const TRANSPORT: Omit<Config, 'baseUrl' | 'actorTier' | 'credential' | 'serviceAccount' | 'apiKey'> = {
  transport: 'stdio',
  host: '127.0.0.1',
  port: 8870,
  allowedHosts: [],
  allowedOrigins: [],
  readOnly: false,
  allowActions: [],
  denyActions: [],
  timeoutMs: DEFAULT_TIMEOUT_MS,
};

const department: HopeAction = {
  id: 'get_admin_departments',
  method: 'GET',
  path: '/api/v1/admin/departments/{id}',
  controller: 'DepartmentController',
  handler: 'get',
  area: 'department',
  tier: 'tenant',
  credential: 'service-account',
  svcScopes: ['svc:admin:department:manage'],
  apiKeyScopes: [],
  requiresIfMatch: false,
  permissions: ['manage:Department'],
  permissionMode: 'AND',
};

describe('gateway calls', () => {
  it('retries once after a 401 by exchanging a fresh token', async () => {
    let dataCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith('/auth/service-token')) {
        return jsonResponse(200, { accessToken: `token-${dataCalls}`, expiresIn: 900, scopes: ['svc:admin:department:manage'], tenantId: SYSTEM });
      }
      dataCalls += 1;
      return jsonResponse(dataCalls === 1 ? 401 : 200, { id: 'dept-1' });
    });
    const runtime = await openRuntime(
      {
        baseUrl: 'http://gateway.test',
        actorTier: 'platform-admin',
        credential: 'service-account',
        serviceAccount: { clientId: 'hope_svc_abc', clientSecret: 'super-secret' },
        ...TRANSPORT,
      },
      [department],
      fetchImpl,
    );
    const result = await invokeAction(runtime, { actionId: department.id, pathParams: { id: 'dept 1' } }, { kind: 'read' });
    expect(result.ok).toBe(true);
    expect(result.body).toEqual({ id: 'dept-1' });
    const dataRequests = fetchImpl.mock.calls.filter((call) => !String(call[0]).endsWith('/auth/service-token'));
    expect(String(dataRequests[0]?.[0])).toBe('http://gateway.test/api/v1/admin/departments/dept%201');
    const firstHeaders = new Headers(dataRequests[0]?.[1]?.headers);
    const secondHeaders = new Headers(dataRequests[1]?.[1]?.headers);
    expect(firstHeaders.get('x-service-account-token')).not.toBe(secondHeaders.get('x-service-account-token'));
    expect(firstHeaders.get('x-tenant-id')).toBeNull();
  });

  it('sends an API key and the tenant header, and refuses an admin action', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { ok: true }));
    const runtime = await openRuntime(
      {
        baseUrl: 'http://gateway.test',
        actorTier: 'tenant-admin',
        credential: 'api-key',
        apiKey: { apiKey: 'hope_key', scopes: ['consultation:session:write'], tenantId: TENANT },
        ...TRANSPORT,
      },
      [
        department,
        {
          ...department,
          id: 'post_consultations_open',
          method: 'POST',
          path: '/api/v1/consultations/open',
          credential: 'api-key',
          svcScopes: [],
          apiKeyScopes: ['consultation:session:write'],
        },
      ],
      fetchImpl,
    );
    await expect(invokeAction(runtime, { actionId: department.id, pathParams: { id: 'x' } }, { kind: 'read' })).rejects.toThrow(/not available/);
    const result = await invokeAction(runtime, { actionId: 'post_consultations_open', body: { patientId: 'p-1' } }, { kind: 'write' });
    expect(result.ok).toBe(true);
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
    expect(headers.get('x-api-key')).toBe('hope_key');
    expect(headers.get('x-tenant-id')).toBe(TENANT);
    expect(headers.get('x-service-account-token')).toBeNull();
  });

  it('refuses tenant-admin mode when the token is bound to SYSTEM', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(200, { accessToken: 'opaque', expiresIn: 900, scopes: ['svc:admin:*'], tenantId: SYSTEM }));
    await expect(
      openRuntime(
        {
          baseUrl: 'http://gateway.test',
          actorTier: 'tenant-admin',
          credential: 'service-account',
          serviceAccount: { clientId: 'hope_svc_abc', clientSecret: 'super-secret' },
          ...TRANSPORT,
        },
        [department],
        fetchImpl,
      ),
    ).rejects.toThrow(/HOPE_WORKING_TENANT_ID/);
  });

  it('requires ifMatch when the route says so', async () => {
    const runtime: Runtime = {
      actor: { tier: 'tenant-admin', credential: 'service-account', scopes: ['svc:admin:department:manage'], tenantId: TENANT },
      actions: [{ ...department, method: 'PATCH', requiresIfMatch: true }],
      gateway: new HopeGateway('http://gateway.test', vi.fn(), apiKeyAuthorizer({})),
      readOnly: false,
    };
    await expect(
      invokeAction(runtime, { actionId: department.id, pathParams: { id: 'x' }, body: { name: 'A' } }, { kind: 'write' }),
    ).rejects.toThrow(/ifMatch/);
  });
});

function stubRuntime(overrides: Partial<Runtime> = {}): { runtime: Runtime; request: ReturnType<typeof vi.fn>; audit: AuditLine[] } {
  const audit: AuditLine[] = [];
  const request = vi.fn(async (input: { path: string; requestId?: string }) => ({
    status: 200,
    body: { path: input.path },
    truncated: false,
    requestId: input.requestId ?? 'generated',
  }));
  const runtime: Runtime = {
    actor: { tier: 'platform-admin', credential: 'service-account', scopes: ['svc:admin:department:manage'], tenantId: SYSTEM },
    actions: [department, { ...department, id: 'delete_admin_departments_id', method: 'DELETE' }],
    gateway: { request },
    readOnly: false,
    audit: (line) => audit.push(line),
    ...overrides,
  };
  return { runtime, request, audit };
}

describe('AC-4 path parameters', () => {
  const template = '/api/v1/admin/departments/{id}';

  it.each([
    '.',
    '..',
    '',
    'a/b',
    'a\\b',
    '%2e%2e',
    '%2E',
    'a%2fb',
    'a%5Cb',
    '%252e%252e',
    '%E0%A4%A',
    '%2e%2e%',
    '%25E0%A4%A%2f',
    `${'%25'.repeat(12)}2f`,
  ])('refuses %j', (value) => {
    expect(() => fillPath(template, { id: value })).toThrow(InvokeError);
  });

  it('substitutes an encoded segment and keeps the template shape', () => {
    expect(fillPath(template, { id: 'dept 1?x#y' })).toBe('/api/v1/admin/departments/dept%201%3Fx%23y');
    expect(fillPath('/a/{x}/b/{y}', { x: '..a', y: 'b.' })).toBe('/a/..a/b/b.');
  });

  it('never reaches the gateway with a traversal', async () => {
    const { runtime, request } = stubRuntime();
    await expect(invokeAction(runtime, { actionId: department.id, pathParams: { id: '..' } }, { kind: 'read' })).rejects.toThrow(InvokeError);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('AC-5 read and write split', () => {
  it('refuses a non-GET action in read-only mode before any gateway call, and hides it from the list', async () => {
    const { runtime, request } = stubRuntime({ readOnly: true });
    await expect(
      invokeAction(runtime, { actionId: 'delete_admin_departments_id', pathParams: { id: 'd' } }, { kind: 'write' }),
    ).rejects.toThrow(/read-only/);
    expect(request).not.toHaveBeenCalled();
    expect(listActions(runtime, {}).actions.map((action) => action.id)).toEqual([department.id]);
  });

  it('refuses a write through the read tool and a read through the write tool', async () => {
    const { runtime, request } = stubRuntime();
    await expect(
      invokeAction(runtime, { actionId: 'delete_admin_departments_id', pathParams: { id: 'd' } }, { kind: 'read' }),
    ).rejects.toThrow(/hope_write/);
    await expect(invokeAction(runtime, { actionId: department.id, pathParams: { id: 'd' } }, { kind: 'write' })).rejects.toThrow(/hope_read/);
    expect(request).not.toHaveBeenCalled();
  });
});

describe('AC-8 default deny list', () => {
  const base = { baseUrl: 'http://gateway.test', actorTier: 'tenant-admin' as const, credential: 'api-key' as const, apiKey: { apiKey: 'k', scopes: ['*'], tenantId: TENANT } };

  it('names secret issuance, rotation and storage credentials, and every id exists in the catalog', () => {
    const ids = new Set(HOPE_ACTIONS.map((action) => action.id));
    for (const id of [
      'post_admin_api_keys',
      'post_admin_api_keys_id_rotate',
      'post_admin_tenants_storage_keys',
      'post_admin_webhooks',
      'post_admin_webhooks_id_rotate_secret',
    ]) {
      expect(DEFAULT_DENY_ACTIONS).toContain(id);
    }
    expect(DEFAULT_DENY_ACTIONS.filter((id) => !ids.has(id))).toEqual([]);
  });

  it('keeps reserved deny ids out of the catalog; one that appears must move to the default list', () => {
    const ids = new Set(HOPE_ACTIONS.map((action) => action.id));
    expect(RESERVED_DENY_ACTIONS.length).toBeGreaterThan(0);
    expect(RESERVED_DENY_ACTIONS.filter((id) => ids.has(id))).toEqual([]);
  });

  it('hides a reserved deny id if the catalog ever gains it', async () => {
    const catalog: HopeAction[] = [{ ...department, id: RESERVED_DENY_ACTIONS[0] ?? 'x', method: 'POST' }, department];
    const runtime = await openRuntime({ ...TRANSPORT, ...base }, catalog, vi.fn<typeof fetch>());
    expect(runtime.actions.map((action) => action.id)).toEqual([department.id]);
  });

  it('hides denied actions unless explicitly allowed; an explicit deny wins', async () => {
    const catalog: HopeAction[] = [
      { ...department, id: 'post_admin_api_keys', method: 'POST' },
      { ...department, id: 'get_admin_departments' },
      { ...department, id: 'get_admin_queues' },
    ];
    const hidden = await openRuntime({ ...TRANSPORT, ...base }, catalog, vi.fn<typeof fetch>());
    expect(hidden.actions.map((action) => action.id)).toEqual(['get_admin_departments', 'get_admin_queues']);

    const allowed = await openRuntime(
      { ...TRANSPORT, ...base, allowActions: ['post_admin_api_keys'], denyActions: ['get_admin_queues'] },
      catalog,
      vi.fn<typeof fetch>(),
    );
    expect(allowed.actions.map((action) => action.id)).toEqual(['post_admin_api_keys', 'get_admin_departments']);

    const both = await openRuntime({ ...TRANSPORT, ...base, allowActions: ['get_admin_queues'], denyActions: ['get_admin_queues'] }, catalog, vi.fn<typeof fetch>());
    expect(both.actions.map((action) => action.id)).not.toContain('get_admin_queues');
  });
});

describe('AC-15 audit and request id', () => {
  it('writes one audit line without bodies and returns the request id', async () => {
    const { runtime, audit } = stubRuntime();
    const result = await invokeAction(runtime, { actionId: department.id, pathParams: { id: 'secret-dept' } }, { kind: 'read' });
    expect(result.requestId).toEqual(expect.any(String));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toEqual({ actionId: department.id, method: 'GET', status: 200, requestId: result.requestId, durationMs: expect.any(Number) });
    expect(JSON.stringify(audit[0])).not.toContain('secret-dept');
  });

  it('audits a failed call with a null status', async () => {
    const { runtime, audit } = stubRuntime({
      gateway: {
        request: async () => {
          throw new Error('down');
        },
      },
    });
    await expect(invokeAction(runtime, { actionId: department.id, pathParams: { id: 'd' } }, { kind: 'read' })).rejects.toThrow();
    expect(audit).toEqual([expect.objectContaining({ actionId: department.id, status: null })]);
  });

  it('passes the abort signal to the gateway', async () => {
    const { runtime, request } = stubRuntime();
    const controller = new AbortController();
    await invokeAction(runtime, { actionId: department.id, pathParams: { id: 'd' } }, { kind: 'read', signal: controller.signal });
    expect(request.mock.calls[0]?.[1]).toBe(controller.signal);
  });
});
