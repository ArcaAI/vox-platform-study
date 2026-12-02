/**
 * TASK-876 — TextAgentResolverService: the TEXT_GENERATION counterpart of `AsrAgentResolverService`.
 *
 * One resolution from "generate text for tenant T" to a `ResolvedTextGenerationSpec`: the
 * primary (the assigned or explicit agent's model, provider, prompt, parameters, funding) and an
 * ORDERED fallback chain — the explicit `parameters.fallback.agentSlug` if set, else the agent's
 * own `AgentModelFallback` chain, then the task defaults (TASK-1150, `...chain.task1150.test.ts`).
 * `autoSwitch` is the tenant's per-agent toggle and is carried, never decided here. Funding is
 * DERIVED per candidate from the row that serves it (rule 09 §Tenant-first resolution & BYO).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AgentTask, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { QuotaExceededException } from '@arcaai/exceptions';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { ProviderVetoedException } from '../../ai-provider-connection/provider-vetoed.exception';
import { TEXT_SPEC_CACHE_TTL_MS, TextAgentResolverService } from '../text-agent-resolver.service';
import { permissiveAvailabilityFor } from '../../ai-model/__tests__/permissive-model-gate';

// A plain customer tenant. NOT `50000000-…` ("Global"): that is a RESERVED id — the
// platform-admin playground tenant — and a cascade test whose caller is a reserved tenant
// cannot show that the cascade is `request tenant → SYSTEM` and nothing else.
const TENANT = '7f3c1a2e-9b45-4c8d-a1e6-2f5b0d7c4a91';

// TASK-890 §3.1 — routing reads `wireModelId`, not the locator `sourceUri`. The
// fixture mirrors the one into the other exactly as the migration's backfill
// did for engine-served rows, so a test that only sets `sourceUri` still
// describes a routable model and a test that sets neither still describes an
// unrunnable one.
const model = (over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel => {
  const base = {
    role: 'primary' as const,
    slug: 'lms-gemma-4-e2b-it-qat',
    sourceUri: 'gemma-4-e2b-it-qat',
    sourceRevision: null,
    localPath: null,
    checksum: null,
    format: 'GGUF',
    computeType: null,
    provider: 'lm-studio',
    tenantId: SYSTEM_TENANT_ID,
    ...over,
  } as ResolvedAgentModel;
  return { ...base, wireModelId: over.wireModelId !== undefined ? over.wireModelId : base.sourceUri || null };
};

const agent = (over: Partial<ResolvedAgent> & { parameters?: Record<string, unknown> } = {}): ResolvedAgent => {
  const { parameters, ...rest } = over;
  const primary = rest.models?.[0] ?? model();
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
      model: { id: 'm1', slug: primary.slug, provider: primary.provider, taskType: 'TEXT_GENERATION' },
      fallbacks: [],
      instruction: { promptTemplateId: 'tmpl-1', promptVersionNumber: 2 },
      resolvedPrompt: { source: 'template', promptTemplateId: 'tmpl-1', promptVersionNumber: 2, content: 'You are a SOAP writer.' },
      parameters: parameters ?? { generation: { temperature: 0.2, maxTokens: 2048 }, responseFormat: 'text' },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      tools: [],
    },
    models: [primary],
    ...rest,
  };
};

/**
 * The tenant's OWN clone of the platform agent (TASK-890 §3.4). It is a TENANT row: after OD-M
 * the SYSTEM tenant is the reference set a tenant is provisioned FROM, never a row a runtime
 * resolver reads, so the only way `platform-summarization` reaches this tenant is as its own
 * provisioned copy — which is tenant-funded, like every other row the tenant owns.
 */
const platformClone = (): ResolvedAgent =>
  agent({
    agentId: 'platform-1',
    agentVersionId: 'platform-1',
    slug: 'platform-summarization',
    tenantId: TENANT,
    source: 'tenant',
    // A DIFFERENT endpoint from the default fixture: the chain dedupes by dispatch endpoint, so
    // a clone sharing the primary's model would (correctly) be dropped rather than listed.
    models: [model({ slug: 'lms-platform-default', sourceUri: 'platform-default-model' })],
  });

const agents = { resolve: vi.fn() };
const assignments = { resolve: vi.fn() };
const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn() };
const versions = { resolveVersion: vi.fn() };
const OTHER_TENANT = '6a1d2c3b-0000-4000-8000-000000000002';

const make = (withCredentials = true) =>
  new TextAgentResolverService(agents as never, assignments as never, withCredentials ? (credentials as never) : undefined);

/** TASK-1182 — the production wiring: the pinned-version resolver is present. */
const makePinned = () =>
  new TextAgentResolverService(agents as never, assignments as never, credentials as never, undefined, undefined, versions as never);

/** `agents.resolve` answering by slug: the tenant's own agent by default, the platform one for its slug. */
function bySlug(map: Record<string, ResolvedAgent | Error>, unassigned?: ResolvedAgent) {
  agents.resolve.mockImplementation(async (input: { agentSlug?: string | null }) => {
    if (!input.agentSlug) {
      if (!unassigned) throw new NotFoundException('No published TEXT_GENERATION agent is assigned for this tenant.');
      return unassigned;
    }
    const answer = map[input.agentSlug];
    if (answer === undefined) throw new NotFoundException('Agent not found');
    if (answer instanceof Error) throw answer;
    return { ...answer, source: 'explicit' };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  credentials.resolve.mockResolvedValue(null);
  assignments.resolve.mockResolvedValue({ agentSlug: 'platform-summarization', source: 'tenant' });
});

describe('TextAgentResolverService.resolve — the primary', () => {
  it('no slug → the assignment cascade through the ONE agent resolver, task pinned to TEXT_GENERATION', async () => {
    bySlug({ 'platform-summarization': platformClone() }, agent());
    const spec = await make().resolve({ tenantId: TENANT, departmentId: 'dept-1' });
    expect(agents.resolve).toHaveBeenCalledWith({
      tenantId: TENANT,
      task: AgentTask.TEXT_GENERATION,
      agentSlug: null,
      departmentId: 'dept-1',
      primaryBinding: 'mark',
    });
    expect(spec.schemaVersion).toBe(1);
    expect(spec.primary).toMatchObject({
      kind: 'primary',
      agent: { slug: 'clinic-summarizer', versionId: 'agent-1', versionNumber: 3, tenantId: TENANT, source: 'tenant' },
      modelSlug: 'lms-gemma-4-e2b-it-qat',
      provider: 'lm-studio',
      model: 'gemma-4-e2b-it-qat',
      resolvedPrompt: { source: 'template', content: 'You are a SOAP writer.' },
      parameters: { generation: { temperature: 0.2, maxTokens: 2048 } },
    });
  });

  it('the wire provider is what apps/text registers (`azure` → `azure-openai`) and the model is the provider-native wireModelId', async () => {
    bySlug(
      { 'platform-summarization': platformClone() },
      agent({ models: [model({ slug: 'azure-gpt', provider: 'azure', sourceUri: 'gpt-5.4-mini' })] }),
    );
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.primary.provider).toBe('azure-openai');
    expect(spec.primary.model).toBe('gpt-5.4-mini');
  });

  // TASK-1182 AC-1 — a pin means "run exactly this version", in this lane as in the harness (OD-21).
  it('a pin on a NON-ACTIVE published version resolves THAT version through the pinned-version resolver', async () => {
    bySlug({ 'clinic-summarizer': agent(), 'platform-summarization': platformClone() });
    versions.resolveVersion.mockResolvedValue({
      ...agent({ agentVersionId: 'agent-v2', versionNumber: 2, models: [model({ slug: 'lms-older', sourceUri: 'older-model' })] }),
      source: 'explicit',
    });
    const spec = await makePinned().resolve({ tenantId: TENANT, agentSlug: 'clinic-summarizer', versionNumber: 2 });
    expect(spec.primary.agent).toMatchObject({ versionId: 'agent-v2', versionNumber: 2 });
    expect(spec.primary.modelSlug).toBe('lms-older');
    expect(versions.resolveVersion).toHaveBeenCalledWith(
      { tenantId: TENANT, slug: 'clinic-summarizer', versionNumber: 2 },
      { task: AgentTask.TEXT_GENERATION, primaryBinding: 'mark' },
    );
    expect(agents.resolve).not.toHaveBeenCalledWith(expect.objectContaining({ agentSlug: 'clinic-summarizer' }));
  });

  it('a pin that names no runnable version is the pinned resolver`s 404 AGENT_VERSION_UNSERVABLE — never the active version, never cached', async () => {
    bySlug({ 'clinic-summarizer': agent(), 'platform-summarization': platformClone() });
    versions.resolveVersion.mockRejectedValueOnce(new NotFoundException({ code: 'AGENT_VERSION_UNSERVABLE', message: 'gone' }));
    const service = makePinned();
    const error = await service.resolve({ tenantId: TENANT, agentSlug: 'clinic-summarizer', versionNumber: 9 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as NotFoundException).getResponse()).toMatchObject({ code: 'AGENT_VERSION_UNSERVABLE' });
    versions.resolveVersion.mockResolvedValueOnce({ ...agent({ versionNumber: 9 }), source: 'explicit' });
    await expect(service.resolve({ tenantId: TENANT, agentSlug: 'clinic-summarizer', versionNumber: 9 })).resolves.toMatchObject({
      primary: { agent: { versionNumber: 9 } },
    });
  });

  it('foreign / unknown slug → the agent resolver’s one 404 propagates (404-over-403); nothing assigned → 404', async () => {
    bySlug({});
    await expect(make().resolve({ tenantId: TENANT, agentSlug: 'not-mine' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(make().resolve({ tenantId: TENANT })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('a primary whose model has no provider-native id is unrunnable → 409, never a guessed model', async () => {
    bySlug({}, agent({ models: [model({ sourceUri: '' })] }));
    await expect(make().resolve({ tenantId: TENANT })).rejects.toBeInstanceOf(ConflictException);
  });

  it('resolveFromAgent refuses a non-TEXT_GENERATION agent', async () => {
    await expect(make().resolveFromAgent(agent({ task: 'SPEECH_TO_TEXT' }), TENANT)).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('TextAgentResolverService.resolve — the ordered fallback chain', () => {
  // TASK-890 OD-M — the chain used to END with a candidate built from the SYSTEM tenant's own
  // TEXT_GENERATION assignment, read behind the caller's back. That read stays GONE: an agent is
  // CONTENT (§1.5). TASK-1150 (OD-4, OD-15) adds tiers 2 and 3 back for the MODEL only, keeping the
  // tenant's agent; these fixtures wire no routing service, so the chain below is the agent's own.
  // `text-agent-resolver.chain.task1150.test.ts` covers the tiers.
  it('a tenant agent with no fallback of its own has an EMPTY chain, and the SYSTEM assignment tier is never consulted', async () => {
    bySlug({ 'platform-summarization': platformClone() }, agent());
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.fallback).toMatchObject({ autoSwitch: true });
    // The TEXT block declares no `switchAfterConsecutiveFailures` — both text lanes are per-call.
    expect(spec.fallback).not.toHaveProperty('switchAfterConsecutiveFailures');
    expect(spec.fallback.chain).toEqual([]);
    expect(assignments.resolve).not.toHaveBeenCalledWith(SYSTEM_TENANT_ID, AgentTask.TEXT_GENERATION, null);
  });

  it('an explicit parameters.fallback.agentSlug is resolved first; the agent’s own model chain is then NOT used', async () => {
    const backup = agent({
      agentId: 'backup-1',
      agentVersionId: 'backup-1',
      slug: 'clinic-backup',
      models: [model({ slug: 'backup-model', sourceUri: 'backup' })],
    });
    const primary = agent({
      parameters: { fallback: { agentSlug: 'clinic-backup', autoSwitch: true } },
      models: [model(), model({ role: 'fallback', priority: 0, slug: 'own-fallback', sourceUri: 'own-fallback' })],
    });
    bySlug({ 'clinic-backup': backup, 'platform-summarization': platformClone() }, primary);
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.fallback).toMatchObject({ autoSwitch: true });
    expect(spec.fallback.chain.map((c) => [c.kind, c.agent.slug, c.modelSlug])).toEqual([['fallback-agent', 'clinic-backup', 'backup-model']]);
  });

  it('without an explicit agent, the agent’s own AgentModelFallback chain serves in priority order — and ends there', async () => {
    const primary = agent({
      models: [
        model(),
        model({ role: 'fallback', priority: 1, slug: 'second', sourceUri: 'second-uri' }),
        model({ role: 'fallback', priority: 0, slug: 'first', sourceUri: 'first-uri' }),
      ],
    });
    bySlug({ 'platform-summarization': platformClone() }, primary);
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.fallback.chain.map((c) => [c.kind, c.agent.slug, c.modelSlug, c.model])).toEqual([
      ['fallback-model', 'clinic-summarizer', 'first', 'first-uri'],
      ['fallback-model', 'clinic-summarizer', 'second', 'second-uri'],
    ]);
  });

  // TASK-1168 OD-3 retired the TASK-870 #4 funding exception: the tenant's autoSwitch holds on
  // every primary, BYO or platform-funded. The resolver is still the one place that decides it.
  it('a BYO (tenant-funded) primary honours autoSwitch:false — the chain is reported, the runtime must not switch', async () => {
    bySlug(
      { 'platform-summarization': platformClone() },
      agent({
        parameters: { fallback: { autoSwitch: false } },
        // The tenant's own row: a SYSTEM engine under a cloned agent is platform-funded (TASK-1150 AC-24).
        models: [model({ tenantId: TENANT }), model({ role: 'fallback', priority: 0, slug: 'own-fallback', sourceUri: 'own-fallback' })],
      }),
    );
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.primary.fundingTier).toBe('tenant');
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(spec.fallback.chain).toHaveLength(1);
  });

  it('a PLATFORM-funded primary honours autoSwitch:false too (TASK-1168 OD-3, AC-7)', async () => {
    // Funding is still derived from the ROW that serves; it no longer overrides the tenant's toggle.
    bySlug(
      { 'platform-summarization': platformClone() },
      agent({
        parameters: { fallback: { autoSwitch: false } },
        models: [
          model({ slug: 'azure-gpt', provider: 'azure', sourceUri: 'gpt-5.4-mini' }),
          model({ role: 'fallback', priority: 0, slug: 'own-fallback', sourceUri: 'own-fallback' }),
        ],
      }),
    );
    credentials.resolve.mockImplementation(async (_service: string, provider: string) =>
      provider === 'azure' ? { override: { api_key: 'k', funding: 'platform' }, fundingTier: 'platform', connectionId: 'c1' } : null,
    );
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.primary.fundingTier).toBe('platform');
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(spec.fallback.chain.map((c) => c.kind)).toEqual(['fallback-model']);
  });

  it('a tenant agent served by the PLATFORM cloud credential is platform-funded — autoSwitch:false holds there too (TASK-1168 OD-3)', async () => {
    bySlug(
      { 'platform-summarization': platformClone() },
      agent({
        parameters: { fallback: { autoSwitch: false } },
        models: [model({ slug: 'azure-gpt', provider: 'azure', sourceUri: 'gpt-5.4-mini' })],
      }),
    );
    credentials.resolve.mockResolvedValue({ override: { api_key: 'k', funding: 'platform' }, fundingTier: 'platform', connectionId: 'c1' });
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.primary.fundingTier).toBe('platform');
    expect(spec.fallback.autoSwitch).toBe(false);
  });

  it('a fallback agent that will not resolve DEGRADES to an empty chain — resilience config never blocks the primary', async () => {
    bySlug({ 'platform-summarization': platformClone() }, agent({ parameters: { fallback: { agentSlug: 'deleted-agent' } } }));
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.primary.kind).toBe('primary');
    expect(spec.fallback.chain).toEqual([]);
  });

  it('an explicit fallback agent is listed once, even when it is the tenant’s clone of the platform agent', async () => {
    bySlug({ 'platform-summarization': platformClone() }, agent({ parameters: { fallback: { agentSlug: 'platform-summarization' } } }));
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.fallback.chain.map((c) => [c.kind, c.agent.slug])).toEqual([['fallback-agent', 'platform-summarization']]);
  });

  it('a fallback agent bound to the SAME provider + model is deduped — a chain must not retry the dead endpoint', async () => {
    // A DIFFERENT agent (different version id, different model slug) that nonetheless dispatches
    // the same provider-native model to the same provider: identity is the ENDPOINT, not the row.
    const twin = agent({
      agentId: 'twin-1',
      agentVersionId: 'twin-1',
      slug: 'clinic-twin',
      models: [model({ slug: 'a-different-registry-slug', provider: 'lm-studio', sourceUri: 'gemma-4-e2b-it-qat' })],
    });
    bySlug({ 'clinic-twin': twin, 'platform-summarization': platformClone() }, agent({ parameters: { fallback: { agentSlug: 'clinic-twin' } } }));
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.primary.model).toBe('gemma-4-e2b-it-qat');
    expect(spec.fallback.chain).toEqual([]);
  });
});

describe('TextAgentResolverService.resolve — funding is derived per candidate from the row that serves it', () => {
  it('self-hosted models: every row the TENANT owns is tenant-funded, and no credential resolver is consulted', async () => {
    bySlug(
      { 'platform-summarization': platformClone() },
      // Rows the tenant owns: since TASK-1150 AC-24 a SYSTEM engine under a cloned agent is platform-funded.
      agent({ models: [model({ tenantId: TENANT }), model({ role: 'fallback', priority: 0, slug: 'own', sourceUri: 'own', tenantId: TENANT })] }),
    );
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.primary.fundingTier).toBe('tenant');
    expect(spec.fallback.chain[0].fundingTier).toBe('tenant');
    expect(credentials.resolve).not.toHaveBeenCalled();
  });

  it('a cloud provider resolves its credential through the ONE credential resolver, funding from the binding', async () => {
    bySlug(
      { 'platform-summarization': platformClone() },
      agent({
        models: [
          model({ slug: 'azure-gpt', provider: 'azure', sourceUri: 'gpt-5.4-mini' }),
          model({ role: 'fallback', priority: 0, slug: 'own-fallback', sourceUri: 'own-fallback', tenantId: TENANT }),
        ],
      }),
    );
    credentials.resolve.mockImplementation(async (_service: string, provider: string) =>
      provider === 'azure'
        ? { override: { api_key: 'k', funding: 'platform', deployment_name: 'gpt' }, fundingTier: 'platform', connectionId: 'c1' }
        : null,
    );
    const spec = await make().resolve({ tenantId: TENANT });
    expect(credentials.resolve).toHaveBeenCalledWith('llm', 'azure', TENANT);
    expect(spec.primary.fundingTier).toBe('platform');
    expect(spec.primary.providerOverride).toMatchObject({ provider: 'azure', api_key: 'k', funding: 'platform', deployment_name: 'gpt' });
    // Funding is per CANDIDATE: the cloud primary is platform-funded because the platform's
    // credential served it, while the agent's own self-hosted fallback row stays tenant-funded.
    expect(spec.fallback.chain[0]).toMatchObject({ kind: 'fallback-model', fundingTier: 'tenant' });
    expect(spec.fallback.chain[0].providerOverride).toBeUndefined();
  });

  it('a vetoed cloud PRIMARY propagates (fail closed); a vetoed or un-entitled cloud FALLBACK is left out of the chain', async () => {
    const cloudBackup = agent({
      agentId: 'b',
      agentVersionId: 'b',
      slug: 'cloud-backup',
      models: [model({ slug: 'az', provider: 'azure', sourceUri: 'gpt' })],
    });
    bySlug(
      { 'cloud-backup': cloudBackup, 'platform-summarization': platformClone() },
      agent({ parameters: { fallback: { agentSlug: 'cloud-backup' } } }),
    );
    credentials.resolve.mockRejectedValueOnce(new ProviderVetoedException('llm', 'azure', TENANT));
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.fallback.chain).toEqual([]);

    credentials.resolve.mockRejectedValueOnce(new QuotaExceededException('featurePlatformDefaultCredential'));
    const spec2 = await make().resolve({ tenantId: TENANT });
    expect(spec2.fallback.chain).toEqual([]);

    bySlug({ 'platform-summarization': platformClone() }, agent({ models: [model({ slug: 'az', provider: 'azure', sourceUri: 'gpt' })] }));
    credentials.resolve.mockRejectedValueOnce(new ProviderVetoedException('llm', 'azure', TENANT));
    await expect(make().resolve({ tenantId: TENANT })).rejects.toBeInstanceOf(ProviderVetoedException);
  });

  it('a cloud fallback with no credential at either tier is dropped (it could only 503); a cloud primary is kept and attributable', async () => {
    const cloudBackup = agent({
      agentId: 'b',
      agentVersionId: 'b',
      slug: 'cloud-backup',
      models: [model({ slug: 'az', provider: 'openai', sourceUri: 'gpt' })],
    });
    bySlug(
      { 'cloud-backup': cloudBackup, 'platform-summarization': platformClone() },
      agent({ parameters: { fallback: { agentSlug: 'cloud-backup' } } }),
    );
    const spec = await make().resolve({ tenantId: TENANT });
    expect(spec.fallback.chain).toEqual([]);

    bySlug({ 'platform-summarization': platformClone() }, agent({ models: [model({ slug: 'az', provider: 'openai', sourceUri: 'gpt' })] }));
    const spec2 = await make().resolve({ tenantId: TENANT });
    expect(spec2.primary).toMatchObject({ provider: 'openai', fundingTier: 'tenant' });
    expect(spec2.primary.providerOverride).toBeUndefined();
  });

  // TASK-1188 Phase 2 follow-up — this used to serve the agent resolver's own providerOverride. With
  // no credential resolver there is no eligibility gate either, and an unwired gate now fails closed.
  it('without TASK-862’s resolver wired, nothing is served: 503 ELIGIBILITY_GATE_UNAVAILABLE', async () => {
    bySlug(
      { 'platform-summarization': platformClone() },
      agent({
        models: [model({ slug: 'az', provider: 'azure', sourceUri: 'gpt' })],
        providerOverride: { provider: 'azure', api_key: 'k', funding: 'tenant' },
        fundingTier: 'tenant',
      }),
    );
    await expect(make(false).resolve({ tenantId: TENANT })).rejects.toMatchObject({
      status: 503,
      response: { code: 'ELIGIBILITY_GATE_UNAVAILABLE' },
    });
  });
});

// TASK-876 — the live documentation lane resolved the WHOLE spec on every flush (the assignment
// cascade, the agent row + models, the prompt, the platform-default agent, a credential per cloud
// candidate — ~10 round trips) at four call sites per flush.
describe('TextAgentResolverService.resolve — the short-TTL, tenant-keyed spec cache', () => {
  it('collapses repeated resolutions of the same key into ONE', async () => {
    bySlug({ 'platform-summarization': platformClone() }, agent());
    const service = make();
    await service.resolve({ tenantId: TENANT });
    await service.resolve({ tenantId: TENANT });
    await service.resolve({ tenantId: TENANT });
    // ONE: the primary cascade. TASK-890 OD-M removed the second round trip this used to make
    // (the SYSTEM-assigned platform-default lookup), so the cached shape is one call, not two.
    expect(agents.resolve).toHaveBeenCalledTimes(1);
  });

  it('keys by tenant FIRST — one tenant`s agent (and credential) can never serve another', async () => {
    bySlug({ 'platform-summarization': platformClone() }, agent());
    const service = make();
    await service.resolve({ tenantId: TENANT });
    agents.resolve.mockClear();
    await service.resolve({ tenantId: 'c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f' });
    expect(agents.resolve).toHaveBeenCalled();
  });

  it('keys by department and explicit slug too', async () => {
    bySlug({ 'clinic-summarizer': agent(), 'platform-summarization': platformClone() }, agent());
    const service = make();
    await service.resolve({ tenantId: TENANT });
    agents.resolve.mockClear();
    await service.resolve({ tenantId: TENANT, departmentId: 'dept-1' });
    expect(agents.resolve).toHaveBeenCalledWith(expect.objectContaining({ departmentId: 'dept-1' }));
    agents.resolve.mockClear();
    await service.resolve({ tenantId: TENANT, agentSlug: 'clinic-summarizer' });
    expect(agents.resolve).toHaveBeenCalledWith(expect.objectContaining({ agentSlug: 'clinic-summarizer' }));
  });

  it('re-resolves once the TTL is spent', async () => {
    vi.useFakeTimers();
    try {
      bySlug({ 'platform-summarization': platformClone() }, agent());
      const service = make();
      await service.resolve({ tenantId: TENANT });
      agents.resolve.mockClear();
      vi.advanceTimersByTime(TEXT_SPEC_CACHE_TTL_MS + 1);
      await service.resolve({ tenantId: TENANT });
      expect(agents.resolve).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('single-flights concurrent callers — a flush burst makes ONE round trip, not N', async () => {
    bySlug({ 'platform-summarization': platformClone() }, agent());
    const service = make();
    await Promise.all([service.resolve({ tenantId: TENANT }), service.resolve({ tenantId: TENANT }), service.resolve({ tenantId: TENANT })]);
    expect(agents.resolve).toHaveBeenCalledTimes(1);
  });

  it('hands every caller its own copy — one consumer cannot mutate another`s spec', async () => {
    bySlug({ 'platform-summarization': platformClone() }, agent());
    const service = make();
    const first = await service.resolve({ tenantId: TENANT });
    first.primary.model = 'mutated';
    const second = await service.resolve({ tenantId: TENANT });
    expect(second.primary.model).toBe('gemma-4-e2b-it-qat');
  });

  it('pinned and active specs are SEPARATE cache entries, keyed by tenant first', async () => {
    bySlug({ 'clinic-summarizer': agent(), 'platform-summarization': platformClone() });
    versions.resolveVersion.mockImplementation(async (input: { tenantId: string; versionNumber: number }) => ({
      ...agent({ agentVersionId: `${input.tenantId}-v${input.versionNumber}`, versionNumber: input.versionNumber }),
      source: 'explicit',
    }));
    const service = makePinned();
    const active = await service.resolve({ tenantId: TENANT, agentSlug: 'clinic-summarizer' });
    const pinned = await service.resolve({ tenantId: TENANT, agentSlug: 'clinic-summarizer', versionNumber: 2 });
    const again = await service.resolve({ tenantId: TENANT, agentSlug: 'clinic-summarizer', versionNumber: 2 });
    expect(active.primary.agent.versionNumber).toBe(3);
    expect(pinned.primary.agent.versionNumber).toBe(2);
    expect(again.primary.agent.versionNumber).toBe(2);
    expect(versions.resolveVersion).toHaveBeenCalledTimes(1);

    const other = await service.resolve({ tenantId: OTHER_TENANT, agentSlug: 'clinic-summarizer', versionNumber: 2 });
    expect(other.primary.agent.versionId).toBe(`${OTHER_TENANT}-v2`);
    expect(versions.resolveVersion).toHaveBeenCalledTimes(2);
  });

  it('never caches a failure', async () => {
    bySlug({});
    const service = make();
    await expect(service.resolve({ tenantId: TENANT })).rejects.toBeInstanceOf(NotFoundException);
    bySlug({ 'platform-summarization': platformClone() }, agent());
    await expect(service.resolve({ tenantId: TENANT })).resolves.toMatchObject({ primary: { kind: 'primary' } });
  });
});
