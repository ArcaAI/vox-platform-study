/**
 * TASK-1166 AC-C1 to AC-C4 — the tenant catalogue states, per row, whether the model is in the
 * tenant's plan (`notInPlan`) and whether the tenant switched it, or its provider, off (`optedOut`).
 * A not-in-plan or switched-off model is not bindable (`usable: false` with a named reason). One
 * tenant's opt-out never changes another tenant's catalogue.
 *
 * Also closes the W1 hand-over gap: a built-in model declared on a slug-addressed SYSTEM
 * `openai-compatible` connection is usable when THAT connection is enabled.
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
  isPlatformDefaultFor: [],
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
  );
}

const byId = async () => new Map((await build().getCatalogue()).models.map((m) => [m.id, m]));

beforeEach(() => {
  vi.clearAllMocks();
  clsTenant = TENANT_A;
});

describe('TASK-1166 AiModelService.getCatalogue — plan and opt-out per row', () => {
  it('AC-C1: an unlimited built-in model is available', async () => {
    const m = (await byId()).get('open-model')!;
    expect(m).toMatchObject({ notInPlan: false, optedOut: false, usable: true });
  });

  it('AC-C2: a model outside the tenant plan is listed, notInPlan, and not bindable', async () => {
    const m = (await byId()).get('enterprise-only')!;
    expect(m).toMatchObject({ notInPlan: true, usable: false, unusableReason: 'not-in-plan' });
  });

  it('AC-C3: a model the tenant switched off shows optedOut and is not bindable', async () => {
    const m = (await byId()).get('switched-off')!;
    expect(m).toMatchObject({ optedOut: true, usable: false, unusableReason: 'model-opted-out' });
  });

  it("AC-C5: tenant A's switch-off and plan never change tenant B's catalogue", async () => {
    clsTenant = TENANT_B;
    const models = await byId();
    expect(models.get('switched-off')).toMatchObject({ optedOut: false, usable: true });
    expect(models.get('enterprise-only')).toMatchObject({ notInPlan: false, usable: true });
    expect(optOutRepo.findAll).toHaveBeenCalledWith(expect.objectContaining({ filters: expect.objectContaining({ tenantId: TENANT_B }) }));
  });

  it('W1 gap: a built-in model on an enabled slug-addressed SYSTEM connection is usable', async () => {
    expect((await byId()).get('pool-model')).toMatchObject({ usable: true, unusableReason: null });
  });
});
