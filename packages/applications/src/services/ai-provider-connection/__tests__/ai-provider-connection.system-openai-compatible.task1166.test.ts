/**
 * TASK-1166 AC-A1, A2, A3, A5 (OD-1) — a platform admin registers any self-hosted OpenAI-compatible
 * provider on the SYSTEM tier. Self-hosted SYSTEM rows are addressed by slug, so one service may hold
 * several; cloud vendors stay one SYSTEM row each. Tenants see them as built-ins, masked.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { AiProviderConnectionFactory, ModelTaskType, ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiProviderConnectionService } from '../ai-provider-connection.service';
import { CONNECTION_ERROR_CODES, providerClassOf } from '../constants';

const TENANT = 'tenant-abc';
const ID = 'openai-compatible';
const POOL_URL = 'http://speech-pool.hope.svc.cluster.local:8000/v1';

function makeRow(over: Record<string, unknown> = {}) {
  const { healthStatus, healthCheckedAt, ...rest } = over as { healthStatus?: string; healthCheckedAt?: Date };
  const row = AiProviderConnectionFactory.CreateAiProviderConnection({
    tenantId: SYSTEM_TENANT_ID,
    service: 'llm',
    provider: ID,
    slug: 'gpu-pool',
    providerType: 'custom',
    baseUrl: POOL_URL,
    enabled: true,
    defaultForProvider: ID,
    ...rest,
  } as any);
  // The factory starts every row at NOT_TESTED; only the probe writes health.
  if (healthStatus) row.healthStatus = healthStatus;
  if (healthCheckedAt) row.healthCheckedAt = healthCheckedAt;
  return row;
}

function makeService(opts: { rows?: any[]; tenant?: string; roles?: string[]; models?: any[] } = {}) {
  const rows: any[] = opts.rows ?? [];
  const live = () => rows.filter((r) => r.deletedAt == null);
  const repo = {
    findByTenantServiceSlug: vi.fn(async (service: string, slug: string, tenantId: string) =>
      live().find((r) => r.service === service && r.slug === slug && r.tenantId === tenantId) ?? null,
    ),
    findDeletedByTenantServiceSlug: vi.fn(async () => null),
    findDefaultByTenantServiceProvider: vi.fn(
      async (service: string, provider: string, tenantId: string) =>
        live().find((r) => r.service === service && r.provider === provider && r.tenantId === tenantId && r.isDefault) ?? null,
    ),
    findAllByTenantServiceProvider: vi.fn(async (service: string, provider: string, tenantId: string) =>
      live().filter((r) => r.service === service && r.provider === provider && r.tenantId === tenantId),
    ),
    findByTenantServiceProvider: vi.fn(async () => null),
    findByTenantIdAndService: vi.fn(async (service: string, tenantId: string) => live().filter((r) => r.service === service && r.tenantId === tenantId)),
    create: vi.fn(async (entity: any) => {
      rows.push(entity);
      return entity;
    }),
    updateWithVersion: vi.fn(async (_id: string, entity: any) => entity),
  };
  const tenant = opts.tenant ?? SYSTEM_TENANT_ID;
  const roles = opts.roles ?? (tenant === SYSTEM_TENANT_ID ? ['SUPER_ADMIN'] : ['TENANT_ADMIN']);
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? tenant : k === 'user' ? { id: 'admin-1', roles } : undefined)) };
  const emitter = { emit: vi.fn() };
  const models = opts.models ?? [];
  const aiModelRepository = {
    findAll: vi.fn(async ({ where }: any) =>
      models.filter((m) => m.tenantId === where.tenantId && where.sourceConnectionId.in.includes(m.sourceConnectionId) && m.resourceStatus === where.resourceStatus),
    ),
  };
  const svc = new AiProviderConnectionService(
    repo as any,
    { baseClient: { $transaction: vi.fn(async (fn: any) => fn({})) } } as any,
    emitter as any,
    cls as any,
    { encrypt: vi.fn(async () => 'vault:v1:x'), decrypt: vi.fn(async () => Buffer.from('k')), supportsTransit: vi.fn(() => true) } as any,
    { isFeatureEnabled: vi.fn(async () => false), assertQuantityQuota: vi.fn() } as any,
    aiModelRepository as any,
    undefined,
    { getValueFromCache: vi.fn(() => null), getTenantValueFromCache: vi.fn(() => null) } as any,
  );
  return { svc, repo, rows, emitter, aiModelRepository };
}

const putSystem = (svc: AiProviderConnectionService, service: string, slug: string, dto: Record<string, unknown>) =>
  svc.upsertRow(service as any, slug, { provider: ID, expectedVersion: 0, ...dto } as any, SYSTEM_TENANT_ID);

beforeEach(() => vi.clearAllMocks());

describe('AC-A1 — a SYSTEM openai-compatible connection is saved', () => {
  it.each(['llm', 'stt', 'tts'])('%s: saved with its type, slug and a private cluster URL (A-2)', async (service) => {
    const { svc, repo } = makeService();
    const res = await putSystem(svc, service, 'gpu-pool', { providerType: 'hope-llama-cpp', baseUrl: POOL_URL, enabled: true, extraJson: { authMode: 'none' } });
    expect(repo.create).toHaveBeenCalledTimes(1);
    expect(repo.create.mock.calls[0][0].providerType).toBe('hope-llama-cpp');
    expect(res).toMatchObject({ provider: ID, slug: 'gpu-pool', providerType: 'hope-llama-cpp', baseUrl: POOL_URL, tenantId: SYSTEM_TENANT_ID });
  });

  it('refuses a SYSTEM row without a provider type (400, named)', async () => {
    const { svc, repo } = makeService();
    const refusal = putSystem(svc, 'llm', 'gpu-pool', { baseUrl: POOL_URL });
    await expect(refusal).rejects.toBeInstanceOf(BadRequestException);
    await expect(refusal).rejects.toMatchObject({ response: { code: CONNECTION_ERROR_CODES.PROVIDER_TYPE_REQUIRED } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('refuses a SYSTEM row without a base URL', async () => {
    const { svc } = makeService();
    await expect(putSystem(svc, 'llm', 'gpu-pool', { providerType: 'custom' })).rejects.toMatchObject({
      response: { code: CONNECTION_ERROR_CODES.ENDPOINT_REQUIRED },
    });
  });

  it('refuses a provider type on a provider that has none (a cloud vendor)', async () => {
    const { svc } = makeService();
    await expect(svc.upsertRow('llm', 'openai', { providerType: 'custom', apiKey: 'k', expectedVersion: 0 } as any, SYSTEM_TENANT_ID)).rejects.toMatchObject({
      response: { code: CONNECTION_ERROR_CODES.PROVIDER_TYPE_NOT_APPLICABLE },
    });
  });

  it('a tenant admin still may not write the SYSTEM tier (403)', async () => {
    const { svc } = makeService({ tenant: TENANT, roles: ['TENANT_ADMIN'] });
    await expect(putSystem(svc, 'llm', 'gpu-pool', { providerType: 'custom', baseUrl: POOL_URL })).rejects.toMatchObject({ status: 403 });
  });

  it('a model registered from it is platform-served (engine-served), not unclassified', () => {
    expect(providerClassOf('llm', ID, { tenantId: SYSTEM_TENANT_ID })).toBe('engine-served');
    expect(providerClassOf('embeddings', ID, { tenantId: SYSTEM_TENANT_ID })).toBeNull();
  });
});

describe('AC-A2 — slug-addressed siblings on SYSTEM (OD-1)', () => {
  it('two rows with different slugs for one service are both saved; the second is a sibling', async () => {
    const { svc, repo } = makeService();
    await putSystem(svc, 'llm', 'gpu-pool', { providerType: 'custom', baseUrl: POOL_URL });
    const second = await putSystem(svc, 'llm', 'ollama-gpu-2', { providerType: 'ollama', baseUrl: 'http://ollama-2.internal:11434/v1' });
    expect(repo.create).toHaveBeenCalledTimes(2);
    expect(second).toMatchObject({ slug: 'ollama-gpu-2', providerType: 'ollama', isDefault: false });
  });

  it('a duplicate slug on create is a 409 with a free suggested slug', async () => {
    const { svc, repo } = makeService({ rows: [makeRow(), makeRow({ slug: 'gpu-pool-2', defaultForProvider: null })] });
    const refusal = putSystem(svc, 'llm', 'gpu-pool', { providerType: 'custom', baseUrl: POOL_URL });
    await expect(refusal).rejects.toBeInstanceOf(ConflictException);
    await expect(refusal).rejects.toMatchObject({ response: { code: CONNECTION_ERROR_CODES.SLUG_TAKEN, slug: 'gpu-pool', suggestedSlug: 'gpu-pool-3' } });
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('an update of an existing sibling with its version is an update, not a conflict', async () => {
    const existing = makeRow({ version: 2 });
    const { svc, repo } = makeService({ rows: [existing] });
    await svc.upsertRow('llm', 'gpu-pool', { enabled: false, expectedVersion: existing.version } as any, SYSTEM_TENANT_ID);
    expect(repo.updateWithVersion).toHaveBeenCalledTimes(1);
  });

  it('a slug that is another provider id stays reserved (does not shadow an engine row)', async () => {
    const { svc } = makeService();
    await expect(putSystem(svc, 'llm', 'vllm', { providerType: 'hope-vllm', baseUrl: POOL_URL })).rejects.toMatchObject({
      response: { code: CONNECTION_ERROR_CODES.SLUG_RESERVED },
    });
  });

  it('cloud vendors stay one SYSTEM row each', async () => {
    const { svc } = makeService();
    await expect(svc.upsertRow('llm', 'openai-research', { provider: 'openai', apiKey: 'k', expectedVersion: 0 } as any, SYSTEM_TENANT_ID)).rejects.toMatchObject({
      response: { code: CONNECTION_ERROR_CODES.PLATFORM_ONE_PER_PROVIDER },
    });
  });
});

describe('AC-A5 — embeddings stay platform engines', () => {
  it.each(['embeddings', 'rerank', 'vector', 'model-registry'])('%s refuses a SYSTEM openai-compatible row', async (service) => {
    const { svc, repo } = makeService();
    await expect(putSystem(svc, service, 'gpu-pool', { providerType: 'custom', baseUrl: POOL_URL })).rejects.toMatchObject({
      response: { code: CONNECTION_ERROR_CODES.TENANT_SELF_HOST_ONLY },
    });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('AC-A3 — a tenant sees it as a built-in, never its URL or key', () => {
  it('lists name, type, kind, service, health and model count, masked', async () => {
    const pool = makeRow({
      name: 'Speech pool',
      encryptedApiKey: Buffer.from('vault:v1:secret'),
      keyVersion: 1,
      healthStatus: 'HEALTHY',
      healthCheckedAt: new Date('2026-11-08T10:00:00Z'),
      extraJson: { authMode: 'bearer' },
    });
    const models = [
      { tenantId: SYSTEM_TENANT_ID, sourceConnectionId: pool.id, resourceStatus: ResourceStatusType.ENABLED },
      { tenantId: SYSTEM_TENANT_ID, sourceConnectionId: pool.id, resourceStatus: ResourceStatusType.ENABLED },
    ];
    const { svc, aiModelRepository } = makeService({ rows: [pool], tenant: TENANT, models });

    const res = await svc.list('llm', TENANT);

    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      managedBy: 'platform',
      provider: ID,
      slug: 'gpu-pool',
      name: 'Speech pool',
      service: 'llm',
      providerType: 'custom',
      kind: 'self-hosted',
      healthStatus: 'HEALTHY',
      healthCheckedAt: '2026-11-08T10:00:00.000Z',
      modelCount: 2,
      baseUrl: null,
      hasKey: false,
      keyVersion: null,
      extraJson: null,
    });
    expect(JSON.stringify(res)).not.toContain('speech-pool.hope.svc');
    expect(JSON.stringify(res)).not.toContain('secret');
    expect(aiModelRepository.findAll).toHaveBeenCalledTimes(1);
  });

  it('presents a legacy engine row with its matching provider type (AC-A7)', async () => {
    const vllm = makeRow({ provider: 'vllm', slug: 'vllm', providerType: null, defaultForProvider: 'vllm' });
    const { svc } = makeService({ rows: [vllm], tenant: TENANT });
    const [entry] = await svc.list('llm', TENANT);
    expect(entry).toMatchObject({ provider: 'vllm', providerType: 'hope-vllm', kind: 'self-hosted' });
  });

  it('the platform view of the same row carries its type and health in full', async () => {
    const { svc } = makeService({ rows: [makeRow({ healthStatus: 'DEGRADED' })] });
    const [entry] = await svc.list('llm', SYSTEM_TENANT_ID);
    expect(entry).toMatchObject({ providerType: 'custom', healthStatus: 'DEGRADED', baseUrl: POOL_URL });
  });
});

describe('a SYSTEM openai-compatible row is reached by id only, never by provider name', () => {
  it('a tenant resolving `openai-compatible` by name does not fall back to a SYSTEM sibling', async () => {
    const { svc } = makeService({ rows: [makeRow()], tenant: TENANT });
    expect(await svc.resolveConnection('llm', ID, TENANT)).toBeNull();
  });

  it('the model that names the SYSTEM row by id resolves it', async () => {
    const pool = makeRow();
    const { svc } = makeService({ rows: [pool], tenant: TENANT });
    expect(await svc.resolveConnection('llm', ID, TENANT, { connectionId: pool.id })).toMatchObject({ baseUrl: POOL_URL, source: 'system' });
  });

  it('the credential override fold never carries a SYSTEM openai-compatible row under the provider name', async () => {
    const pool = makeRow({ encryptedApiKey: Buffer.from('vault:v1:secret'), keyVersion: 1 });
    const { svc } = makeService({ rows: [pool], tenant: TENANT });
    const resolved = await svc.resolveTenantCloudOverrides('llm', TENANT);
    expect(resolved.overrides[ID]).toBeUndefined();
  });
});

describe('AC-B1 support — probing a SYSTEM self-hosted provider', () => {
  it('is not governed by the per-tenant self-hosted switch, and allows in-cluster hosts', async () => {
    const { svc } = makeService();
    (svc as any).appSettingsService = { getValueFromCache: vi.fn(() => false), getTenantValueFromCache: vi.fn(() => false) };
    await expect(svc.prepareSelfHostProbe(SYSTEM_TENANT_ID)).resolves.toEqual([]);
    await expect(svc.prepareSelfHostProbe(TENANT)).rejects.toMatchObject({ status: 403 });
  });

  it('registeredModelsOn reads the connection’s own tier', async () => {
    const pool = makeRow();
    const { svc } = makeService();
    const findBySourceConnection = vi.fn(async () => [{ id: 'm1', wireModelId: 'llama-3', sourceUri: 'x' }]);
    (svc as any).aiModelRepository = { findBySourceConnection };
    expect(await svc.registeredModelsOn(pool)).toEqual([{ id: 'm1', wireModelId: 'llama-3' }]);
    expect(findBySourceConnection.mock.calls[0].slice(0, 2)).toEqual([pool.id, SYSTEM_TENANT_ID]);
  });

  it('N-8: a built-in engine also counts its catalogue models of the same service, once each', async () => {
    const engine = makeRow({ provider: 'lm-studio', slug: 'lm-studio', defaultForProvider: 'lm-studio' });
    const { svc } = makeService();
    const findBySourceConnection = vi.fn(async () => [{ id: 'm1', wireModelId: 'own', sourceUri: 'x' }]);
    const findEngineServed = vi.fn(async () => [
      { id: 'm2', wireModelId: 'gemma', sourceUri: 'y', taskType: ModelTaskType.TEXT_GENERATION },
      { id: 'm3', wireModelId: 'whisper', sourceUri: 'z', taskType: ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION },
    ]);
    (svc as any).aiModelRepository = { findBySourceConnection, findEngineServed };
    expect(await svc.registeredModelsOn(engine)).toEqual([
      { id: 'm1', wireModelId: 'own' },
      { id: 'm2', wireModelId: 'gemma' },
    ]);
    expect(findEngineServed.mock.calls[0].slice(0, 2)).toEqual(['lm-studio', SYSTEM_TENANT_ID]);
  });

  it('N-8: a pool on openai-compatible never reads catalogue rows by provider', async () => {
    const { svc } = makeService();
    const findEngineServed = vi.fn(async () => []);
    (svc as any).aiModelRepository = { findBySourceConnection: vi.fn(async () => []), findEngineServed };
    await svc.registeredModelsOn(makeRow());
    expect(findEngineServed).not.toHaveBeenCalled();
  });
});

describe('W1-P2 contract — the entry a SYSTEM openai-compatible row forwards', () => {
  it('a no-auth row stores the `not-needed` stand-in, so the entry always carries an api_key', async () => {
    const { svc } = makeService();
    const encrypt = vi.fn(async () => 'vault:v1:standin');
    (svc as any).secretsService = { encrypt, decrypt: vi.fn(), supportsTransit: vi.fn(() => true) };
    await putSystem(svc, 'tts', 'voice-pool', { providerType: 'custom', baseUrl: POOL_URL, enabled: true, extraJson: { authMode: 'none' } });
    expect(encrypt.mock.calls.map((call: any[]) => Buffer.from(call[0]).toString('utf8'))).toEqual(['not-needed']);
  });

  it('the forwarded entry is funded `platform` and carries the key, the URL and the connection identity', async () => {
    const pool = makeRow({ encryptedApiKey: Buffer.from('vault:v1:standin'), keyVersion: 1, extraJson: { authMode: 'none' } });
    const { svc } = makeService();
    (svc as any).secretsService = { decrypt: vi.fn(async () => Buffer.from('not-needed')), supportsTransit: vi.fn(() => true) };
    const entry = await svc.toOverrideEntry(pool, 'llm');
    expect(entry).toMatchObject({ api_key: 'not-needed', funding: 'platform', base_url: POOL_URL, connection_id: pool.id, connection_slug: 'gpu-pool' });
  });
});
