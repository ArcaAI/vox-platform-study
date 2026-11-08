/**
 * TASK-1150 AC-6 to AC-10, Q-1, A-1 — a tenant's own OpenAI-compatible endpoint on the connection
 * plane: who may hold it, what a save requires, how it resolves, and what is recorded.
 * The real `EgressPolicyService` runs with a stub resolver, so no test here performs DNS.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { AiProviderConnectionFactory, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { AiProviderConnectionDtoMapper } from '../ai-provider-connection.dto.mapper';
import { ProviderCredentialResolver } from '../provider-credential-resolver';
import { SELF_HOST_PLACEHOLDER_API_KEY } from '../built-in-defaults';
import { EgressPolicyService } from '../../../common/egress';
import { INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY } from '../../settings-registry/descriptors/inference-egress.descriptors';
import { TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY } from '../../settings-registry/descriptors/feature-availability.descriptors';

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

function makeService(opts: { existing?: any; rows?: any[]; tenant?: string; settings?: Record<string, unknown>; tenantSettings?: Record<string, unknown>; settingsThrow?: boolean } = {}) {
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
    get: vi.fn((key: string) => (key === 'tenantId' ? tenant : key === 'user' ? { id: 'admin-1', roles: tenant === SYSTEM_TENANT_ID ? ['SUPER_ADMIN'] : ['TENANT_ADMIN'] } : undefined)),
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
  const events = (action: string) => emitter.emit.mock.calls.filter(([, data]: any[]) => data?.data?.action === action).map(([type, data]: any[]) => ({ type, data: data.data }));
  return { svc, repo, secrets, emitter, encrypted, events };
}

const put = (svc: AiProviderConnectionService, dto: Record<string, unknown>, service = 'llm', slug = 'hospital-gpu') =>
  svc.upsertRow(service as any, slug, { provider: ID, ...dto } as any, TENANT);

beforeEach(() => vi.clearAllMocks());

describe('AC-6 — a tenant may hold it, several times, on llm, stt and tts', () => {
  it.each(['llm', 'stt', 'tts'])('%s saves with an https URL and a key', async (service) => {
    const { svc, repo } = makeService();
    const res = await put(svc, { baseUrl: URL_OK, apiKey: 'k', enabled: true }, service);
    expect(repo.create).toHaveBeenCalledTimes(1);
    expect(res.provider).toBe(ID);
  });

  it('a second named connection is a sibling, not a refusal', async () => {
    const current = makeRow({ slug: 'first' });
    const { svc, repo } = makeService();
    repo.findDefaultByTenantServiceProvider.mockResolvedValue(current);
    const res = await put(svc, { baseUrl: URL_OK, apiKey: 'k', enabled: true }, 'llm', 'second');
    expect(res.isDefault).toBe(false);
  });
});

describe('AC-7 — refused elsewhere', () => {
  it.each(['rerank', 'vector', 'model-registry', 'embeddings'])('%s is a 403 for a tenant', async (service) => {
    const { svc, repo } = makeService();
    await expect(put(svc, { baseUrl: URL_OK, apiKey: 'k' }, service)).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  // TASK-1166 (OD-1) — SYSTEM may now hold it on llm/stt/tts with a `providerType`
  // (`ai-provider-connection.system-openai-compatible.task1166.test.ts`). It stays refused on embeddings.
  it('SYSTEM refuses it on embeddings with a named 400, even for a super admin', async () => {
    const { svc, repo } = makeService({ tenant: SYSTEM_TENANT_ID });
    const refusal = svc.upsertRow('embeddings', ID, { baseUrl: URL_OK, enabled: true, providerType: 'custom' } as any, SYSTEM_TENANT_ID);
    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toMatchObject({ response: { code: 'CONNECTION_TENANT_SELF_HOST_ONLY' } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('SYSTEM on llm without a provider type is a named 400', async () => {
    const { svc, repo } = makeService({ tenant: SYSTEM_TENANT_ID });
    const refusal = svc.upsertRow('llm', ID, { baseUrl: URL_OK, enabled: true } as any, SYSTEM_TENANT_ID);
    await expect(refusal).rejects.toMatchObject({ response: { code: 'CONNECTION_PROVIDER_TYPE_REQUIRED' } });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('C-2 — what a save requires', () => {
  it('baseUrl is required, even on a disabled row', async () => {
    const { svc, repo } = makeService();
    await expect(put(svc, { enabled: false })).rejects.toMatchObject({ response: { code: 'CONNECTION_ENDPOINT_REQUIRED' } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('an edit may not clear it', async () => {
    const existing = makeRow();
    const { svc } = makeService({ existing });
    await expect(put(svc, { baseUrl: null, expectedVersion: existing.version })).rejects.toMatchObject({ response: { code: 'CONNECTION_ENDPOINT_REQUIRED' } });
  });

  it('bearer (the default) requires a key when enabled', async () => {
    const { svc, repo } = makeService();
    await expect(put(svc, { baseUrl: URL_OK, enabled: true })).rejects.toBeInstanceOf(ArgumentInvalidException);
    await expect(put(svc, { baseUrl: URL_OK, enabled: true, extraJson: { authMode: 'bearer' } })).rejects.toThrow(/apiKey/);
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('AC-8 — auth mode none', () => {
  it('stores the stand-in on create, and the DTO does not reveal a key', async () => {
    const { svc, encrypted } = makeService();
    const res = await put(svc, { baseUrl: URL_OK, enabled: true, extraJson: { authMode: 'none' } });
    expect(encrypted()).toEqual([SELF_HOST_PLACEHOLDER_API_KEY]);
    expect(res.hasKey).toBe(false);
    expect(res.extraJson).toEqual({ authMode: 'none' });
  });

  it('refuses a key sent alongside it', async () => {
    const { svc, repo } = makeService();
    await expect(put(svc, { baseUrl: URL_OK, apiKey: 'k', enabled: true, extraJson: { authMode: 'none' } })).rejects.toMatchObject({
      response: { code: 'CONNECTION_AUTH_MODE_KEY_CONFLICT' },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('switching bearer to none overwrites the real key, so the old one can never be sent', async () => {
    const existing = makeRow({ extraJson: { authMode: 'bearer' } });
    const { svc, encrypted } = makeService({ existing });
    await put(svc, { extraJson: { authMode: 'none' }, expectedVersion: existing.version });
    expect(encrypted()).toEqual([SELF_HOST_PLACEHOLDER_API_KEY]);
  });

  it('an unrelated edit on a none row does not re-encrypt the stand-in', async () => {
    const existing = makeRow({ extraJson: { authMode: 'none' } });
    const { svc, secrets } = makeService({ existing });
    await put(svc, { name: 'renamed', expectedVersion: existing.version });
    expect(secrets.encrypt).not.toHaveBeenCalled();
  });

  it('switching none to bearer needs a real key: the stand-in does not count', async () => {
    const existing = makeRow({ extraJson: { authMode: 'none' } });
    const { svc } = makeService({ existing });
    await expect(put(svc, { extraJson: { authMode: 'bearer' }, expectedVersion: existing.version })).rejects.toThrow(/apiKey/);
  });

  it('switching none to bearer on a disabled row clears the stand-in', async () => {
    const existing = makeRow({ extraJson: { authMode: 'none' } });
    const { svc, repo } = makeService({ existing });
    await put(svc, { enabled: false, extraJson: { authMode: 'bearer' }, expectedVersion: existing.version });
    expect(repo.updateWithVersion.mock.calls[0][1].encryptedApiKey).toBeNull();
  });

  it('resolves through the credential resolver, by name and by id, and never 503s', async () => {
    const row = makeRow({ extraJson: { authMode: 'none' } });
    const { svc } = makeService({ rows: [row] });
    const resolver = new ProviderCredentialResolver(svc);
    const byName = await resolver.resolve('llm', ID, TENANT);
    const byId = await resolver.resolve('llm', ID, TENANT, { connectionId: row.id });
    expect(byName?.override.api_key).toBe(SELF_HOST_PLACEHOLDER_API_KEY);
    expect(byId?.connectionId).toBe(row.id);
    expect(byId?.fundingTier).toBe('tenant');
  });

  it('the mapper reports the true hasKey for a bearer row', () => {
    expect(AiProviderConnectionDtoMapper.toResponse(makeRow({ extraJson: { authMode: 'bearer' } })).hasKey).toBe(true);
    expect(AiProviderConnectionDtoMapper.toResponse(makeRow()).hasKey).toBe(true);
    expect(AiProviderConnectionDtoMapper.toResponse(makeRow({ provider: 'openai', slug: 'openai', extraJson: { authMode: 'none' } })).hasKey).toBe(true);
  });
});

describe('AC-9 — http, private and vendor hosts', () => {
  const allowList = { tenantSettings: { [INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY]: ['gpu.internal.example.com'] } };

  it('http is refused for a host not on the allow-list', async () => {
    const { svc } = makeService();
    await expect(put(svc, { baseUrl: 'http://inference.hospital.example.com/v1', apiKey: 'k' })).rejects.toBeInstanceOf(ArgumentInvalidException);
  });

  it('a private address is refused without the allow-list', async () => {
    const { svc } = makeService();
    await expect(put(svc, { baseUrl: 'https://gpu.internal.example.com/v1', apiKey: 'k' })).rejects.toBeInstanceOf(ArgumentInvalidException);
  });

  it('a host on THIS tenant’s allow-list may be private and http', async () => {
    const { svc, repo } = makeService(allowList);
    await put(svc, { baseUrl: 'http://gpu.internal.example.com:8000/v1', apiKey: 'k' });
    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it('the allow-list does not widen a cloud row', async () => {
    const { svc } = makeService(allowList);
    await expect(svc.upsertRow('llm', 'openai', { baseUrl: 'https://gpu.internal.example.com/v1', apiKey: 'k' } as any, TENANT)).rejects.toBeInstanceOf(
      ArgumentInvalidException,
    );
  });

  it('an unreadable allow-list fails closed', async () => {
    const { svc } = makeService({ ...allowList, settingsThrow: true });
    await expect(put(svc, { baseUrl: 'https://gpu.internal.example.com/v1', apiKey: 'k' })).rejects.toBeInstanceOf(ArgumentInvalidException);
  });

  it.each(['https://api.openai.com/v1', 'https://API.OPENAI.COM./v1', 'https://contoso.openai.azure.com/openai'])('%s is refused by name', async (url) => {
    const { svc, repo } = makeService();
    const refusal = put(svc, { baseUrl: url, apiKey: 'k' });
    await expect(refusal).rejects.toMatchObject({ response: { code: 'CONNECTION_CLOUD_VENDOR_HOST' } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('a vendor host stays refused even when the allow-list names it', async () => {
    const { svc } = makeService({ tenantSettings: { [INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY]: ['api.openai.com'] } });
    await expect(put(svc, { baseUrl: 'https://api.openai.com/v1', apiKey: 'k' })).rejects.toMatchObject({ response: { code: 'CONNECTION_CLOUD_VENDOR_HOST' } });
  });

  it('a vendor host saves once the admin acknowledges that exact host', async () => {
    const { svc, repo } = makeService();
    await put(svc, { baseUrl: 'https://api.openai.com/v1', apiKey: 'k', extraJson: { acknowledgedCloudVendorHost: 'api.openai.com' } });
    expect(repo.create).toHaveBeenCalledTimes(1);
  });

  it('an acknowledgement of one vendor does not cover another', async () => {
    const { svc } = makeService();
    const refusal = put(svc, { baseUrl: 'https://api.openai.com/v1', apiKey: 'k', extraJson: { acknowledgedCloudVendorHost: 'openrouter.ai' } });
    await expect(refusal).rejects.toMatchObject({ response: { code: 'CONNECTION_CLOUD_VENDOR_HOST' } });
  });

  it('Test connection does not need the acknowledgement: it sends no patient data', async () => {
    const { svc } = makeService();
    await expect(svc.prepareSelfHostProbe(TENANT)).resolves.toEqual([]);
  });

  it('a cloud row may still point at its own vendor', async () => {
    const { svc, repo } = makeService();
    await svc.upsertRow('llm', 'openai', { baseUrl: 'https://api.openai.com/v1', apiKey: 'k' } as any, TENANT);
    expect(repo.create).toHaveBeenCalledTimes(1);
  });
});

describe('Q-1c — the endpoint audit event', () => {
  const secretUrl = 'https://other.hospital.example.com/v1?token=SUPERSECRET';

  it('a create records the host, never the URL', async () => {
    const { svc, events, emitter } = makeService();
    await put(svc, { baseUrl: 'https://inference.hospital.example.com/v1?token=SUPERSECRET', apiKey: 'k' });
    expect(events('connection-endpoint-changed')).toEqual([
      {
        type: SysEventType.ResourceUpdated,
        data: expect.objectContaining({ service: 'llm', provider: ID, slug: 'hospital-gpu', tenantId: TENANT, previousHost: null, newHost: 'inference.hospital.example.com' }),
      },
    ]);
    expect(JSON.stringify(emitter.emit.mock.calls)).not.toContain('SUPERSECRET');
  });

  it('a URL change records old and new', async () => {
    const existing = makeRow();
    const { svc, events, emitter } = makeService({ existing });
    await put(svc, { baseUrl: secretUrl, expectedVersion: existing.version });
    expect(events('connection-endpoint-changed')[0].data).toMatchObject({ previousHost: 'inference.hospital.example.com', newHost: 'other.hospital.example.com' });
    expect(JSON.stringify(emitter.emit.mock.calls)).not.toContain('SUPERSECRET');
  });

  it('an edit that keeps the URL emits none', async () => {
    const existing = makeRow();
    const { svc, events } = makeService({ existing });
    await put(svc, { name: 'renamed', baseUrl: URL_OK, expectedVersion: existing.version });
    expect(events('connection-endpoint-changed')).toEqual([]);
  });

  it('a cloud row emits none', async () => {
    const { svc, events } = makeService();
    await svc.upsertRow('llm', 'openai', { baseUrl: 'https://api.openai.com/v1', apiKey: 'k' } as any, TENANT);
    expect(events('connection-endpoint-changed')).toEqual([]);
  });
});

describe('A-1 — per-tenant availability', () => {
  const off = { tenantSettings: { [TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY]: false } };

  it('is on by default, and an unreadable setting behaves as its default', async () => {
    await expect(put(makeService().svc, { baseUrl: URL_OK, apiKey: 'k' })).resolves.toBeTruthy();
    await expect(put(makeService({ settingsThrow: true }).svc, { baseUrl: URL_OK, apiKey: 'k' })).resolves.toBeTruthy();
  });

  it('off for this tenant is a named 403 on save and on declare', async () => {
    const { svc, repo } = makeService(off);
    const refusal = put(svc, { baseUrl: URL_OK, apiKey: 'k' });
    await expect(refusal).rejects.toBeInstanceOf(ForbiddenException);
    await expect(refusal).rejects.toMatchObject({ response: { code: 'TENANT_SELF_HOSTED_INFERENCE_DISABLED' } });
    expect(repo.create).not.toHaveBeenCalled();

    const declaring = makeService({ ...off, existing: makeRow() });
    (declaring.svc as any).aiModelRepository = {};
    await expect(declaring.svc.declareModels('llm', 'hospital-gpu', { models: [] }, TENANT)).rejects.toMatchObject({
      response: { code: 'TENANT_SELF_HOSTED_INFERENCE_DISABLED' },
    });
  });

  it('a platform-wide off applies when the tenant has no row', async () => {
    const { svc } = makeService({ settings: { [TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY]: false } });
    await expect(put(svc, { baseUrl: URL_OK, apiKey: 'k' })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('a tenant row overrides a platform-wide off', async () => {
    const { svc } = makeService({ settings: { [TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY]: false }, tenantSettings: { [TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY]: true } });
    await expect(put(svc, { baseUrl: URL_OK, apiKey: 'k' })).resolves.toBeTruthy();
  });

  it('off never blocks cleaning up, and never touches a cloud row', async () => {
    const existing = makeRow();
    const { svc, repo } = makeService({ ...off, existing });
    (repo as any).softDelete = vi.fn(async () => undefined);
    (repo as any).findAllByTenantServiceProvider = vi.fn(async () => [existing]);
    await expect(svc.deleteRow('llm', 'hospital-gpu', TENANT)).resolves.toBeUndefined();

    const cloud = makeService(off);
    await expect(cloud.svc.upsertRow('llm', 'openai', { baseUrl: 'https://api.openai.com/v1', apiKey: 'k' } as any, TENANT)).resolves.toBeTruthy();
  });
});

describe('the fold and the resolver', () => {
  it('a tenant default reaches the whole-service fold; a sibling does not', async () => {
    const def = makeRow();
    const sibling = makeRow({ slug: 'second', defaultForProvider: null });
    const { svc } = makeService({ rows: [def, sibling] });
    const { overrides } = await svc.resolveTenantCloudOverrides('llm', TENANT);
    expect(overrides[ID]?.connection_id).toBe(def.id);
    expect(overrides[ID]?.funding).toBe('tenant');
  });

  it('the runtime switch off keeps a saved self-hosted default out of the fold, and no cloud row with it', async () => {
    const def = makeRow();
    const cloud = makeRow({ provider: 'openai', slug: 'openai', baseUrl: null, defaultForProvider: 'openai' });
    const { svc } = makeService({ rows: [def, cloud], tenantSettings: { [TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY]: false } });
    const { overrides } = await svc.resolveTenantCloudOverrides('llm', TENANT);
    expect(overrides[ID]).toBeUndefined();
    expect(overrides.openai?.connection_id).toBe(cloud.id);
  });

  it('the runtime switch off answers the internal credential route as absent, not with the endpoint', async () => {
    const { svc } = makeService({ rows: [makeRow()], settings: { [TENANT_SELF_HOSTED_INFERENCE_ENABLED_KEY]: false } });
    await expect(svc.resolveCredential('llm', ID, TENANT)).resolves.toMatchObject({ outcome: 'absent' });
  });

  it('a DISABLED default does not veto the provider: a sibling bound by id still serves', async () => {
    const def = makeRow({ enabled: false });
    const sibling = makeRow({ slug: 'second', defaultForProvider: null });
    const { svc } = makeService({ rows: [def, sibling] });
    const { vetoed } = await svc.cascadeRows('llm', TENANT, ID);
    expect(vetoed.size).toBe(0);

    const resolver = new ProviderCredentialResolver(svc);
    await expect(resolver.resolve('llm', ID, TENANT)).resolves.toBeNull();
    const bound = await resolver.resolve('llm', ID, TENANT, { connectionId: sibling.id });
    expect(bound?.connectionId).toBe(sibling.id);
    await expect(svc.resolveConnection('llm', ID, TENANT, { connectionId: sibling.id })).resolves.toMatchObject({ baseUrl: URL_OK, source: 'tenant' });
  });

  it('AC-10 — another tenant’s connection id is a 404', async () => {
    const mine = makeRow();
    const foreign = makeRow({ tenantId: '22222222-2222-2222-2222-222222222222' });
    const { svc } = makeService({ rows: [mine, foreign] });
    await expect(new ProviderCredentialResolver(svc).resolve('llm', ID, TENANT, { connectionId: foreign.id })).rejects.toMatchObject({ status: 404 });
  });

  it('a tenant can read its row, and a platform engine stays hidden', async () => {
    const { svc } = makeService({ existing: makeRow() });
    await expect(svc.getRow('llm', 'hospital-gpu', TENANT)).resolves.toMatchObject({ provider: ID });
    const hidden = makeService();
    await expect(hidden.svc.getRow('llm', 'lm-studio', TENANT)).rejects.toMatchObject({ status: 404 });
  });
});

describe('egress_allowed_private_hosts on the override entry', () => {
  const list = ['gpu.internal.example.com', 'gpu2.internal.example.com'];
  const wire = 'gpu.internal.example.com,gpu2.internal.example.com';
  const withList = { tenantSettings: { [INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY]: list } };

  it('a tenant row carries it as ONE comma-separated string when the list is non-empty', async () => {
    // A string because the TTS credential entry is `dict[str, str]`: a list there is a 422.
    const { svc } = makeService(withList);
    const entry = await svc.toOverrideEntry(makeRow(), 'llm');
    expect((entry as any).egress_allowed_private_hosts).toBe(wire);
  });

  it('is absent when the list is empty', async () => {
    const entry = await makeService().svc.toOverrideEntry(makeRow(), 'llm');
    expect(entry).not.toHaveProperty('egress_allowed_private_hosts');
  });

  it('a SYSTEM row never carries it', async () => {
    const { svc } = makeService({ settings: { [INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY]: list } });
    const entry = await svc.toOverrideEntry(makeRow({ tenantId: SYSTEM_TENANT_ID, provider: 'lm-studio', slug: 'lm-studio' }), 'llm');
    expect(entry).not.toHaveProperty('egress_allowed_private_hosts');
  });

  it('a row cannot forge it through extras', async () => {
    const forged = makeRow({ extraJson: { egress_allowed_private_hosts: ['169.254.169.254'] } });
    const empty = await makeService().svc.toOverrideEntry(forged, 'llm');
    expect(empty).not.toHaveProperty('egress_allowed_private_hosts');
    const real = await makeService(withList).svc.toOverrideEntry(forged, 'llm');
    expect((real as any).egress_allowed_private_hosts).toBe(wire);
  });

  it('a write naming it is refused', async () => {
    const { svc } = makeService();
    const { validateProviderExtras } = await import('../provider-extras');
    expect(validateProviderExtras({ egress_allowed_private_hosts: ['x'] }).length).toBe(1);
    expect(validateProviderExtras({ authMode: 'mtls' }).length).toBe(1);
    expect(validateProviderExtras({ authMode: 'none' })).toEqual([]);
    expect(svc).toBeTruthy();
  });
});
