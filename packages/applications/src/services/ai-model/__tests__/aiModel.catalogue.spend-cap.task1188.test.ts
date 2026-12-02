/**
 * TASK-1188 C-4 / J3 — a model whose platform spend cap is reached for the tenant is GREYED in the
 * tenant catalogue (listed, `usable: false`, `unusableReason: 'spend-cap-reached'`), never hidden; the
 * tenant's own (BYO) models are never capped; another tenant's catalogue is unaffected.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AiModelService } from '../aiModel.service';

const SYSTEM = '00000000-0000-0000-0000-000000000000';
const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  name: id,
  description: null,
  tenantId: SYSTEM,
  provider: 'lm-studio',
  taskType: 'TEXT_GENERATION',
  deploymentKind: 'SELF_HOSTED',
  availability: 'NOT_APPLICABLE',
  resourceStatus: 'ENABLED',
  tags: [],
  metaData: null,
  limitedToPlans: [],
  sourceConnectionId: null,
  wireModelId: id,
  format: 'GGUF',
  libraryName: 'llama.cpp',
  ...over,
});

const ROWS = [
  row('open-model'),
  row('enterprise-only', { limitedToPlans: ['ENTERPRISE'] }),
  row('switched-off'),
  row('pool-model', { provider: 'openai-compatible', sourceConnectionId: 'sys-pool' }),
];

let clsTenant = TENANT_A;
const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? clsTenant : k === 'user' ? { id: 'u', roles: ['TENANT_ADMIN'] } : null)), set: vi.fn() };
const modelRepo = { findAll: vi.fn(async () => ROWS) };
const tenantRepo = { findById: vi.fn(async (id: string) => ({ id, plan: id === TENANT_A ? 'STARTER' : 'ENTERPRISE' })) };
const connections = {
  list: vi.fn(async () => []),
  findDefaultRow: vi.fn(async (service: string, provider: string, tenantId: string) =>
    tenantId === SYSTEM ? { id: `sys-${provider}`, tenantId, service, provider, enabled: true, encryptedApiKey: null } : null,
  ),
  resolveConnection: vi.fn(async (service: string, provider: string) => (provider === 'lm-studio' ? { service, provider, source: 'system', encryptedApiKey: null } : null)),
};
const connectionRepo = {
  findAll: vi.fn(async ({ filters }: { filters: Record<string, unknown> }) => {
    if (filters.resourceStatus === 'SUSPENDED') return [];
    return [{ id: 'sys-pool', tenantId: SYSTEM, service: 'llm', provider: 'openai-compatible', defaultForProvider: null, enabled: true, resourceStatus: 'ENABLED' }];
  }),
};
const optOutRepo = {
  findAll: vi.fn(async ({ filters }: { filters: { tenantId: string } }) =>
    filters.tenantId === TENANT_A ? [{ tenantId: TENANT_A, modelId: 'switched-off', connectionId: null, optedOut: true }] : [],
  ),
};

const spendMeter = {
  reachedFor: vi.fn(async (tenantId: string) => ({
    cappedConnectionIds: new Set(tenantId === TENANT_A ? ['sys-pool'] : []),
    cappedProviderKeys: new Set<string>(),
  })),
};

function build(): AiModelService {
  return new (AiModelService as unknown as new (...args: unknown[]) => AiModelService)(
    modelRepo,
    { baseClient: {} },
    { emit: vi.fn() },
    cls,
    connections,
    tenantRepo,
    undefined,
    undefined,
    undefined,
    connectionRepo,
    optOutRepo,
    undefined,
    undefined,
    spendMeter,
  );
}

const byId = async () => new Map((await build().getCatalogue()).models.map((m) => [m.id, m]));

beforeEach(() => {
  vi.clearAllMocks();
  clsTenant = TENANT_A;
});

describe('TASK-1188 C-4 AiModelService.getCatalogue — SPEND_CAP_REACHED is greyed, not hidden', () => {
  it('a model on a capped platform connection is listed and not bindable', async () => {
    const models = await byId();
    expect(models.get('pool-model')).toMatchObject({ usable: false, unusableReason: 'spend-cap-reached' });
    expect(spendMeter.reachedFor).toHaveBeenCalledWith(TENANT_A);
  });

  it('uncapped models stay usable', async () => {
    expect((await byId()).get('open-model')).toMatchObject({ usable: true });
  });

  it("another tenant's catalogue is unaffected by tenant A's cap", async () => {
    clsTenant = TENANT_B;
    expect((await byId()).get('pool-model')).toMatchObject({ usable: true, unusableReason: null });
  });
});
