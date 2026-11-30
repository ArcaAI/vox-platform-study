/**
 * TASK-1166 AC-C2/C3, OD-13 — the text chain skips a model the tenant may not use at EVERY tier
 * (selected, agent fallback, tenant default, platform default). A selected model it may not use
 * falls through only when the agent's autoSwitch allows; otherwise MODEL_VETOED / MODEL_NOT_IN_PLAN.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { ModelUnavailableException } from '../../ai-model/model-availability';
import { TextAgentResolverService } from '../text-agent-resolver.service';

const TENANT = 'tenant-1';

const model = (slug: string, over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel =>
  ({
    role: 'primary',
    slug,
    sourceUri: slug,
    wireModelId: slug,
    sourceRevision: null,
    localPath: null,
    checksum: null,
    format: 'GGUF',
    computeType: null,
    provider: 'lm-studio',
    deploymentKind: 'SELF_HOSTED',
    tenantId: SYSTEM_TENANT_ID,
    ...over,
  }) as ResolvedAgentModel;

const agent = (models: ResolvedAgentModel[], autoSwitch = true): ResolvedAgent =>
  ({
    agentId: 'a1',
    agentVersionId: 'a1',
    slug: 'clinic-summarizer',
    versionNumber: 1,
    task: 'TEXT_GENERATION',
    tenantId: TENANT,
    source: 'tenant',
    compiledConfig: {
      task: 'TEXT_GENERATION',
      service: 'llm',
      model: { id: 'm', slug: models[0].slug, provider: 'lm-studio', taskType: 'TEXT_GENERATION' },
      fallbacks: [],
      instruction: {},
      resolvedPrompt: { source: 'inline', content: 'p' },
      parameters: { generation: { temperature: 0.2 }, fallback: { autoSwitch } },
      inputSchema: { type: 'object' },
      outputSchema: null,
      tools: [],
    },
    models,
  }) as unknown as ResolvedAgent;

const ent = (slug: string) => ({ id: slug, slug, sourceUri: slug, wireModelId: slug, format: 'GGUF', provider: 'lm-studio', tenantId: SYSTEM_TENANT_ID, limitedToPlans: [], resourceStatus: 'ENABLED' });

/** Slug → refusal reason; anything absent is available. */
let refused: Record<string, string> = {};
const gate = { prefetch: vi.fn(), check: vi.fn(async (m: { slug: string }) => (refused[m.slug] ? { available: false, reason: refused[m.slug] } : { available: true })) };
const credentials = { resolve: vi.fn(), availabilityFor: vi.fn(async () => gate) };
const routing = {
  resolveDefault: vi.fn(),
  resolveOrderedDefaults: vi.fn(async (_t: string, _k: string, { tier }: { tier: string }) =>
    tier === 'tenant' ? { source: null, models: [] } : { source: 'system', models: [ent('platform-a'), ent('platform-b')] },
  ),
};
const make = () => {
  const svc = new TextAgentResolverService({} as never, {} as never, credentials as never, routing as never);
  (svc as unknown as { logger: unknown }).logger = { warn: vi.fn() };
  return svc;
};

beforeEach(() => {
  vi.clearAllMocks();
  refused = {};
});

describe('TASK-1166 TextAgentResolverService — availability at every tier', () => {
  it('all available: primary, own fallback, then every platform default in order', async () => {
    const spec = await make().resolveFromAgent(agent([model('primary'), model('own-fb', { role: 'fallback', priority: 0 })]), TENANT);
    expect(spec.primary.modelSlug).toBe('primary');
    expect(spec.fallback.chain.map((c) => [c.kind, c.modelSlug])).toEqual([
      ['fallback-model', 'own-fb'],
      ['platform-default', 'platform-a'],
      ['platform-default', 'platform-b'],
    ]);
    expect(credentials.availabilityFor).toHaveBeenCalledWith(TENANT);
  });

  it('vetoed selected model, autoSwitch ON: skipped, the next candidate serves', async () => {
    refused = { primary: 'MODEL_OPTED_OUT' };
    const spec = await make().resolveFromAgent(agent([model('primary'), model('own-fb', { role: 'fallback', priority: 0 })]), TENANT);
    expect(spec.primary.modelSlug).toBe('own-fb');
    expect(spec.fallback.chain.map((c) => c.modelSlug)).not.toContain('primary');
  });

  it('vetoed selected model, autoSwitch OFF: MODEL_VETOED (409), nothing else serves', async () => {
    refused = { primary: 'MODEL_OPTED_OUT' };
    const error = await make()
      .resolveFromAgent(agent([model('primary')], false), TENANT)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelUnavailableException);
    expect((error as ModelUnavailableException).getResponse()).toMatchObject({ code: 'MODEL_VETOED' });
  });

  // TASK-1188 Phase 0 finding 7 — the primary-only admission the invocation path calls first.
  it('admitPrimary: available primary is admitted', async () => {
    await expect(make().admitPrimary(agent([model('primary')]), TENANT)).resolves.toEqual({ available: true });
  });

  it('admitPrimary: refused primary, autoSwitch ON, returns the refusal reason (no throw)', async () => {
    refused = { primary: 'NOT_IN_PLAN' };
    await expect(make().admitPrimary(agent([model('primary')], true), TENANT)).resolves.toEqual({ available: false, reason: 'NOT_IN_PLAN' });
  });

  it('admitPrimary: refused primary, autoSwitch OFF, throws the same 409 resolveFromAgent throws', async () => {
    refused = { primary: 'MODEL_OPTED_OUT' };
    const error = await make()
      .admitPrimary(agent([model('primary')], false), TENANT)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelUnavailableException);
    expect((error as ModelUnavailableException).getResponse()).toMatchObject({ code: 'MODEL_VETOED' });
  });

  it('selected model not in plan, autoSwitch OFF: MODEL_NOT_IN_PLAN', async () => {
    refused = { primary: 'NOT_IN_PLAN' };
    await expect(make().resolveFromAgent(agent([model('primary')], false), TENANT)).rejects.toMatchObject({ response: { code: 'MODEL_NOT_IN_PLAN' } });
  });

  it('an agent fallback and the first platform default the tenant may not use are skipped', async () => {
    refused = { 'own-fb': 'PROVIDER_OPTED_OUT', 'platform-a': 'NOT_IN_PLAN' };
    const spec = await make().resolveFromAgent(agent([model('primary'), model('own-fb', { role: 'fallback', priority: 0 })]), TENANT);
    expect(spec.fallback.chain.map((c) => c.modelSlug)).toEqual(['platform-b']);
  });

  it('OD-13: a selected model on a SUSPENDED connection is skipped when autoSwitch allows', async () => {
    refused = { primary: 'CONNECTION_SUSPENDED' };
    const spec = await make().resolveFromAgent(agent([model('primary')]), TENANT);
    expect(spec.primary.modelSlug).toBe('platform-a');
  });

  it('a task default that repeats the selected model is not listed twice', async () => {
    const spec = await make().resolveFromAgent(agent([model('platform-a')]), TENANT);
    expect(spec.primary.modelSlug).toBe('platform-a');
    expect(spec.fallback.chain.map((c) => c.modelSlug)).toEqual(['platform-b']);
  });

  // TASK-1188 Phase 2 follow-up — an unwired gate used to admit every model (`if (!gate) return { available: true }`).
  describe.each([
    ['no availabilityFor on the credential resolver', () => ({ resolve: vi.fn() })],
    ['availabilityFor answers null (repositories unwired)', () => ({ resolve: vi.fn(), availabilityFor: vi.fn(async () => null) })],
  ])('an unwired gate (%s)', (_label, unwired) => {
    const makeUnwired = () => {
      const svc = new TextAgentResolverService({} as never, {} as never, unwired() as never, routing as never);
      (svc as unknown as { logger: unknown }).logger = { warn: vi.fn() };
      return svc;
    };
    const expectUnwired = (error: unknown) => {
      expect((error as { getStatus(): number }).getStatus()).toBe(503);
      expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'ELIGIBILITY_GATE_UNAVAILABLE' });
    };

    it('resolveFromAgent fails closed with 503 ELIGIBILITY_GATE_UNAVAILABLE', async () => {
      expectUnwired(await makeUnwired().resolveFromAgent(agent([model('primary')]), TENANT).catch((e: unknown) => e));
      expect(routing.resolveOrderedDefaults).not.toHaveBeenCalled();
    });

    it('admitPrimary fails closed with 503 ELIGIBILITY_GATE_UNAVAILABLE (never `available: true`)', async () => {
      expectUnwired(await makeUnwired().admitPrimary(agent([model('primary')]), TENANT).catch((e: unknown) => e));
    });
  });
});
