/**
 * TASK-1188 (scope addition, lane 3d-ledger) — a tenant-owned connection always reaches the services
 * stamped `funding: "tenant"`, a KEYLESS self-hosted endpoint included.
 *
 * The services read "who paid" off the override entry for the provider; an ABSENT entry means "the
 * platform's own credential" (`text/routing/usage.py::_credential_attribution`). A keyless tenant
 * `openai-compatible` row (`authMode: none`) whose stand-in was never stored — written before the
 * stand-in existed — was dropped by the fold (no key, no entry), so its calls arrived reading
 * `platform` and were not recognised as BYO (H5/H6). Such a row now yields an entry with the
 * non-secret stand-in and `funding: "tenant"`; a row that needs a real key and has none still yields
 * nothing (an incomplete setup is not a credential).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { SELF_HOST_PLACEHOLDER_API_KEY } from '../built-in-defaults';
import { EgressPolicyService } from '../../../common/egress';

const TENANT = '11111111-1111-1111-1111-111111111111';
const ID = 'openai-compatible';
const URL_OK = 'https://inference.hospital.example.com/v1';

const DNS: Record<string, string[]> = {
  'inference.hospital.example.com': ['203.0.113.30'],
  'other.hospital.example.com': ['203.0.113.31'],
  'gpu.internal.example.com': ['10.20.0.5'],
  'api.openai.com': ['203.0.113.40'],
  'contoso.openai.azure.com': ['203.0.113.41'],
};

function makeRow(over: Record<string, unknown> = {}) {
  return AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: TENANT,
    service: 'llm',
    provider: ID,
    slug: 'hospital-gpu',
    baseUrl: URL_OK,
    enabled: true,
    encryptedApiKey: Buffer.from('vault:v3:cipher', 'utf8'),
    keyVersion: 3,
    extraJson: null,
    defaultForProvider: ID,
    ...over,
  } as any);
}

function makeService(
  opts: {
    existing?: any;
    rows?: any[];
    tenant?: string;
    settings?: Record<string, unknown>;
    tenantSettings?: Record<string, unknown>;
    settingsThrow?: boolean;
  } = {},
) {
  const repo = {
    findByTenantServiceSlug: vi.fn(async () => opts.existing ?? null),
    findDeletedByTenantServiceSlug: vi.fn(async () => null),
    findDefaultByTenantServiceProvider: vi.fn(async () => opts.existing ?? null),
    findAllByTenantServiceProvider: vi.fn(async (_s: string, provider: string, tenantId: string) =>
      (opts.rows ?? []).filter((r) => r.provider === provider && r.tenantId === tenantId),
    ),
    findByTenantIdAndService: vi.fn(async (_s: string, tenantId: string) => (opts.rows ?? []).filter((r) => r.tenantId === tenantId)),
    create: vi.fn(async (entity: any) => entity),
    updateWithVersion: vi.fn(async (_id: string, entity: any) => entity),
  };
  const db = { baseClient: { $transaction: vi.fn(async (fn: any) => fn({})) } };
  const emitter = { emit: vi.fn() };
  const tenant = opts.tenant ?? TENANT;
  const cls = {
    get: vi.fn((key: string) =>
      key === 'tenantId'
        ? tenant
        : key === 'user'
          ? { id: 'admin-1', roles: tenant === SYSTEM_TENANT_ID ? ['SUPER_ADMIN'] : ['TENANT_ADMIN'] }
          : undefined,
    ),
  };
  const secrets = {
    encrypt: vi.fn(async () => 'vault:v3:cipher'),
    decrypt: vi.fn(async () => Buffer.from(SELF_HOST_PLACEHOLDER_API_KEY, 'utf8')),
    supportsTransit: vi.fn(() => true),
  };
  const entitlements = { isFeatureEnabled: vi.fn(async () => false), assertQuantityQuota: vi.fn() };
  const appSettings = {
    getValueFromCache: vi.fn((key: string) => {
      if (opts.settingsThrow) throw new Error('cold cache');
      return opts.settings?.[key] ?? null;
    }),
    getTenantValueFromCache: vi.fn((_tenant: string, key: string) => {
      if (opts.settingsThrow) throw new Error('cold cache');
      return opts.tenantSettings?.[key] ?? null;
    }),
  };
  const policy = new EgressPolicyService({ getValueFromCache: vi.fn(() => null) } as any);
  (policy as any).resolveHost = vi.fn(async (host: string) => DNS[host] ?? []);
  const svc = new AiProviderConnectionService(
    repo as any,
    db as any,
    emitter as any,
    cls as any,
    secrets as any,
    entitlements as any,
    undefined,
    undefined,
    appSettings as any,
    policy,
  );
  const encrypted = () => secrets.encrypt.mock.calls.map((call: any[]) => call[0].toString('utf8'));
  const events = (action: string) =>
    emitter.emit.mock.calls.filter(([, data]: any[]) => data?.data?.action === action).map(([type, data]: any[]) => ({ type, data: data.data }));
  return { svc, repo, secrets, emitter, encrypted, events };
}

beforeEach(() => vi.clearAllMocks());

describe('tenant-owned connections are stamped funding: "tenant" (TASK-1188)', () => {
  it('a keyless (authMode none) tenant endpoint with its stand-in stored', async () => {
    const { svc } = makeService({ rows: [makeRow({ extraJson: { authMode: 'none' } })] });
    const { overrides } = await svc.resolveTenantCloudOverrides('llm', TENANT);
    expect(overrides[ID]).toMatchObject({ funding: 'tenant', api_key: SELF_HOST_PLACEHOLDER_API_KEY });
  });

  it('a keyless tenant endpoint with NO stored stand-in still reaches the services, as tenant-funded', async () => {
    const row = makeRow({ extraJson: { authMode: 'none' }, encryptedApiKey: null, keyVersion: null });
    const { svc, secrets } = makeService({ rows: [row] });
    const { overrides } = await svc.resolveTenantCloudOverrides('llm', TENANT);
    expect(overrides[ID]).toMatchObject({ funding: 'tenant', api_key: SELF_HOST_PLACEHOLDER_API_KEY, connection_id: row.id, base_url: URL_OK });
    expect(secrets.decrypt).not.toHaveBeenCalled();
  });

  it('a tenant endpoint that needs a key and has none is still no credential', async () => {
    const { svc } = makeService({ rows: [makeRow({ extraJson: { authMode: 'bearer' }, encryptedApiKey: null, keyVersion: null })] });
    const { overrides } = await svc.resolveTenantCloudOverrides('llm', TENANT);
    expect(overrides[ID]).toBeUndefined();
  });

  it('a SYSTEM row stays platform-funded', async () => {
    const row = makeRow({ tenantId: SYSTEM_TENANT_ID, slug: 'openai', provider: 'openai', baseUrl: null, defaultForProvider: 'openai' });
    const { svc } = makeService({ rows: [row], tenant: SYSTEM_TENANT_ID });
    const entry = await svc.toOverrideEntry(row, 'llm');
    expect(entry?.funding).toBe('platform');
  });
});
