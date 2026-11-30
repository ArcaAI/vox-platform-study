/**
 * TASK-1150 Wave 3 — the text chain: selected model, the agent's own fallback, tenant task default,
 * platform task default (OD-4, OD-14). Tiers 2 and 3 keep the tenant's agent (OD-15, AC-21).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { QuotaExceededException } from '@arcaai/exceptions';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { TaskSelectionVetoedError } from '../../ai-routing-policy/task-selection-veto';
import { TextAgentResolverService } from '../text-agent-resolver.service';
import { permissiveAvailabilityFor } from '../../ai-model/__tests__/permissive-model-gate';

const TENANT = '7f3c1a2e-9b45-4c8d-a1e6-2f5b0d7c4a91';

const model = (over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel =>
  ({
    role: 'primary',
    slug: 'tenant-llm',
    sourceUri: 'tenant-llm',
    wireModelId: 'tenant-llm',
    sourceRevision: null,
    localPath: null,
    checksum: null,
    format: 'CLOUD_API',
    computeType: null,
    provider: 'openai-compatible',
    deploymentKind: 'SELF_HOSTED',
    tenantId: TENANT,
    ...over,
  }) as ResolvedAgentModel;

const agent = (over: Partial<ResolvedAgent> & { parameters?: Record<string, unknown> } = {}): ResolvedAgent => {
  const { parameters, ...rest } = over;
  return {
    agentId: 'agent-1',
    agentVersionId: 'agent-1',
    slug: 'clinic-summarizer',
    versionNumber: 3,
    task: 'TEXT_GENERATION',
    tenantId: TENANT,
    source: 'tenant',
    compiledConfig: {
      task: 'TEXT_GENERATION',
      service: 'llm',
      model: { id: 'm1', slug: 'tenant-llm', provider: 'openai-compatible', taskType: 'TEXT_GENERATION' },
      fallbacks: [],
      instruction: { promptTemplateId: 'tmpl-1', promptVersionNumber: 2 },
      resolvedPrompt: { source: 'template', promptTemplateId: 'tmpl-1', promptVersionNumber: 2, content: 'Tenant prompt' },
      parameters: parameters ?? { generation: { temperature: 0.2, maxTokens: 2048, frequencyPenalty: 0.1 } },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object', title: 'tenant schema' },
      tools: [],
    },
    models: [model()],
    ...rest,
  } as ResolvedAgent;
};

/** The two entity shapes `toResolvedModel` reads. */
const row = (over: Record<string, unknown>) => ({
  sourceUri: over.slug,
  wireModelId: over.slug,
  format: 'GGUF',
  resourceStatus: 'ENABLED',
  ...over,
});

const tenantRow = row({ slug: 'tenant-default-llm', provider: 'openai', tenantId: TENANT, deploymentKind: 'CLOUD', sourceConnectionId: 'conn-2' });
const platformRow = row({ slug: 'lms-gemma', provider: 'lm-studio', tenantId: SYSTEM_TENANT_ID, deploymentKind: 'SELF_HOSTED' });
const cloudPlatformRow = row({ slug: 'platform-azure', provider: 'azure', tenantId: SYSTEM_TENANT_ID, deploymentKind: 'CLOUD' });

const routing = { resolveDefault: vi.fn() };
const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn() };
const agents = { resolve: vi.fn() };
const warn = vi.fn();

const make = () => {
  const service = new TextAgentResolverService(agents as never, {} as never, credentials as never, routing as never);
  (service as unknown as { logger: { warn: typeof warn } }).logger = { warn } as never;
  return service;
};

function elections(tenant: unknown, platform: unknown) {
  routing.resolveDefault.mockImplementation(async (_tenantId: string, taskKey: string, options: { noWiden?: boolean; systemOnly?: boolean }) => {
    expect(taskKey).toBe('text.generation');
    if (options.noWiden) return { source: tenant ? 'tenant' : null, model: tenant };
    if (options.systemOnly) return { source: platform ? 'system' : null, model: platform };
    throw new Error('expected an explicit tier read');
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  credentials.resolve.mockImplementation(async (_service: string, provider: string) => ({
    override: { api_key: 'k', funding: provider === 'azure' ? 'platform' : 'tenant', connection_id: `c-${provider}` },
    fundingTier: provider === 'azure' ? 'platform' : 'tenant',
    connectionId: `c-${provider}`,
  }));
  elections(tenantRow, platformRow);
});

describe('TextAgentResolverService — tiers 2 and 3 (TASK-1150)', () => {
  it('orders primary, own fallback, tenant default, platform default (AC-20)', async () => {
    const own = model({ role: 'fallback', priority: 0, slug: 'own-fallback', sourceUri: 'own-fallback', wireModelId: 'own-fallback', sourceConnectionId: 'conn-3' });
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' }), own] }), TENANT);
    expect(spec.fallback.chain.map((c) => [c.kind, c.modelSlug])).toEqual([
      ['fallback-model', 'own-fallback'],
      ['tenant-default', 'tenant-default-llm'],
      ['platform-default', 'lms-gemma'],
    ]);
  });

  it('keeps the agent, its prompt and its schema on both tiers, and reads no SYSTEM agent (AC-21)', async () => {
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    for (const candidate of spec.fallback.chain) {
      expect(candidate.agent).toMatchObject({ slug: 'clinic-summarizer', tenantId: TENANT });
      expect(candidate.resolvedPrompt).toMatchObject({ content: 'Tenant prompt' });
      expect(candidate.outputSchema).toMatchObject({ title: 'tenant schema' });
    }
    expect(agents.resolve).not.toHaveBeenCalled();
  });

  it('a vetoed tenant election drops both tiers and says why (AC-24)', async () => {
    routing.resolveDefault.mockRejectedValue(new TaskSelectionVetoedError(TENANT, 'text.generation'));
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.chain).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'tenant-vetoed-election' }));
  });

  it('autoSwitch false on a tenant-funded primary means no tier read at all (AC-24)', async () => {
    const spec = await make().resolveFromAgent(agent({ parameters: { fallback: { autoSwitch: false } }, models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(spec.fallback.chain).toEqual([]);
    expect(routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('a cloud platform default the tenant is not entitled to is left out and logged (AC-25)', async () => {
    elections(null, cloudPlatformRow);
    credentials.resolve.mockImplementation(async (_service: string, provider: string) => {
      if (provider === 'azure') throw new QuotaExceededException('not entitled', { capability: 'featurePlatformDefaultCredential', limit: 0, used: 0, requested: 1 });
      return { override: { api_key: 'k', funding: 'tenant' }, fundingTier: 'tenant', connectionId: 'c1' };
    });
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.chain).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ kind: 'platform-default', reason: 'platform-default-not-entitled' }));
  });

  it('a self-hosted platform default from a tenant-funded primary is on by default and crosses funding (OD-7)', async () => {
    elections(null, platformRow);
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.primary.fundingTier).toBe('tenant');
    expect(spec.fallback.chain[0]).toMatchObject({ kind: 'platform-default', fundingTier: 'platform', provider: 'lm-studio' });
  });

  it('dedupes a tier that dispatches to the endpoint already in the chain', async () => {
    elections(null, row({ slug: 'tenant-llm', provider: 'openai-compatible', tenantId: TENANT, deploymentKind: 'SELF_HOSTED' }));
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.chain).toEqual([]);
  });

  it('every candidate carries its own deploymentKind, so a cloud tier after a local primary is pseudonymized (AC-17)', async () => {
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.primary.deploymentKind).toBe('SELF_HOSTED');
    expect(spec.fallback.chain.map((c) => c.deploymentKind)).toEqual(['CLOUD', 'SELF_HOSTED']);
  });
});

describe('TextAgentResolverService — who funds a SYSTEM engine under a cloned agent (AC-24)', () => {
  const systemEngine = model({ slug: 'lms-gemma', sourceUri: 'lms-gemma', wireModelId: 'lms-gemma', provider: 'lm-studio', tenantId: SYSTEM_TENANT_ID, sourceConnectionId: null });

  it('the model row funds it, and autoSwitch false still turns the chain off (TASK-1168 OD-3, AC-7)', async () => {
    const spec = await make().resolveFromAgent(agent({ parameters: { fallback: { autoSwitch: false } }, models: [systemEngine] }), TENANT);
    expect(spec.primary.fundingTier).toBe('platform');
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(spec.fallback.chain).toEqual([]);
    expect(routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('a tenant-owned self-hosted row stays tenant-funded, and autoSwitch false still holds', async () => {
    const own = model({ slug: 'own-lms', provider: 'lm-studio', tenantId: TENANT, sourceConnectionId: null });
    const spec = await make().resolveFromAgent(agent({ parameters: { fallback: { autoSwitch: false } }, models: [own] }), TENANT);
    expect(spec.primary.fundingTier).toBe('tenant');
    expect(spec.fallback.autoSwitch).toBe(false);
  });

  it('a cloud SYSTEM row keeps the funding of the credential that serves it', async () => {
    const azure = model({ slug: 'platform-azure', sourceUri: 'gpt', wireModelId: 'gpt', provider: 'openai', tenantId: SYSTEM_TENANT_ID, sourceConnectionId: null });
    const spec = await make().resolveFromAgent(agent({ parameters: { fallback: { autoSwitch: false } }, models: [azure] }), TENANT);
    expect(spec.primary.fundingTier).toBe('tenant');
    expect(spec.fallback.autoSwitch).toBe(false);
  });

  it('a cloud SYSTEM row with no credential anywhere keeps the agent row, as it did', async () => {
    credentials.resolve.mockResolvedValue(null);
    const azure = model({ slug: 'platform-azure', sourceUri: 'gpt', wireModelId: 'gpt', provider: 'openai', tenantId: SYSTEM_TENANT_ID, sourceConnectionId: null });
    const spec = await make().resolveFromAgent(agent({ parameters: { fallback: { autoSwitch: false } }, models: [azure] }), TENANT);
    expect(spec.primary.fundingTier).toBe('tenant');
  });
});

describe('TextAgentResolverService — capability skip (AC-26)', () => {
  const declared = (capabilities: Record<string, unknown>) =>
    row({ slug: 'declared', provider: 'lm-studio', tenantId: SYSTEM_TENANT_ID, deploymentKind: 'SELF_HOSTED', metaData: { capabilities } });

  it('skips a candidate whose context is smaller than the tokens asked for, and logs reason and slug', async () => {
    elections(null, declared({ contextLength: 1024 }));
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.chain).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ modelSlug: 'declared', reason: 'context-too-small' }));
  });

  it('skips a candidate that declares no structured output when the agent has an output schema', async () => {
    elections(null, declared({ structuredOutput: 'none' }));
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.chain).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'no-structured-output' }));
  });

  it('an undeclared capability is unknown, which is allowed', async () => {
    elections(null, declared({}));
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.chain.map((c) => c.modelSlug)).toEqual(['declared']);
  });

  it('drops generation params the model does not list, and keeps the reasoning posture', async () => {
    elections(null, declared({ supportedGenerationParams: ['temperature', 'maxTokens'] }));
    const parameters = { generation: { temperature: 0.2, maxTokens: 2048, frequencyPenalty: 0.1, reasoning: { effort: 'low' } } };
    const spec = await make().resolveFromAgent(agent({ parameters, models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.chain[0]?.parameters).toEqual({ generation: { temperature: 0.2, maxTokens: 2048, reasoning: { effort: 'low' } } });
    expect(spec.primary.parameters).toEqual(parameters);
  });
});

describe('TextAgentResolverService — a primary whose named connection cannot serve (TASK-1150 7c)', () => {
  it('the chain walks on: the next candidate serves instead of a 409', async () => {
    credentials.resolve.mockImplementation(async (_service: string, provider: string) =>
      provider === 'openai-compatible' ? null : { override: { api_key: 'k', funding: 'tenant' }, fundingTier: 'tenant', connectionId: 'c1' },
    );
    const spec = await make().resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.primary).toMatchObject({ kind: 'tenant-default', modelSlug: 'tenant-default-llm' });
    expect(spec.fallback.chain.map((c) => c.kind)).toEqual(['platform-default']);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ modelSlug: 'tenant-llm', reason: 'primary-connection-unavailable' }));
  });
});

describe('TextAgentResolverService — retry policy on the spec (OD-5, OD-6)', () => {
  it('states the four settings, read for the request tenant', async () => {
    const values: Record<string, number> = {
      'inference.retry.maxRetries': 3,
      'inference.retry.totalBudgetMs': 600000,
      'inference.retry.live.maxRetries': 1,
      'inference.retry.live.totalBudgetMs': 8000,
    };
    const settings = { resolveEffective: vi.fn(async (key: string) => ({ value: values[key] })) };
    const service = new TextAgentResolverService(agents as never, {} as never, credentials as never, routing as never, settings as never);
    const spec = await service.resolveFromAgent(agent({ models: [model({ sourceConnectionId: 'conn-1' })] }), TENANT);
    expect(spec.fallback.retry).toEqual({ batch: { maxRetries: 3, totalBudgetMs: 600000 }, live: { maxRetries: 1, totalBudgetMs: 8000 } });
    expect(settings.resolveEffective).toHaveBeenCalledWith('inference.retry.live.maxRetries', { tenantId: TENANT });
  });
});
