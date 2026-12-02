/**
 * TASK-1166 AC-C2/C3 — the speech chain skips a model the tenant may not use at every tier; a
 * selected one falls through only when autoSwitch allows, otherwise MODEL_VETOED / MODEL_NOT_IN_PLAN.
 */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { ModelUnavailableException } from '../../ai-model/model-availability';
import { TtsAgentResolverService } from '../tts-agent-resolver.service';

const TENANT = '7f3c1a2e-9b45-4c8d-a1e6-2f5b0d7c4a91';

const model = (over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel => ({
  role: 'primary',
  slug: 'tenant-voice',
  sourceUri: 'tenant-voice',
  sourceRevision: null,
  localPath: null,
  checksum: null,
  format: 'CLOUD_API',
  computeType: null,
  provider: 'openai-compatible',
  tenantId: TENANT,
  sourceConnectionId: 'conn-1',
  wireModelId: 'tenant-voice',
  ...over,
});

const agent = (over: { parameters?: Record<string, unknown>; models?: ResolvedAgentModel[] } = {}): ResolvedAgent =>
  ({
    agentId: 'agent-tts-1',
    agentVersionId: 'agent-tts-1',
    slug: 'tenant-tts',
    versionNumber: 2,
    task: 'TEXT_TO_SPEECH',
    tenantId: TENANT,
    source: 'tenant',
    compiledConfig: {
      task: 'TEXT_TO_SPEECH',
      service: 'tts',
      model: { id: 'm1', slug: 'tenant-voice', provider: 'openai-compatible', taskType: 'TEXT_TO_SPEECH' },
      fallbacks: [],
      instruction: null,
      resolvedPrompt: null,
      parameters: over.parameters ?? { voice: 'nova', language: 'en', speed: 1, format: 'wav', sampleRate: 24000 },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      tools: [],
    },
    models: over.models ?? [model()],
  }) as ResolvedAgent;

const row = (over: Record<string, unknown>) => ({ sourceUri: over.slug, wireModelId: over.slug, format: 'PYTORCH', resourceStatus: 'ENABLED', ...over });
const NOVA = { voices: [{ id: 'nova', locale: 'en', providerVoice: 'nova', refAudioPath: null, refText: null }] };
const tenantRow = row({ slug: 'tenant-default-voice', provider: 'sarvam', tenantId: TENANT, metaData: NOVA });
const platformRow = row({ slug: 'kokoro', provider: 'built-in', tenantId: SYSTEM_TENANT_ID, metaData: { ...NOVA, ttsProvider: 'kokoro' } });

function harness(refused: Record<string, string>, election: { tenant?: unknown; platform?: unknown } = { tenant: tenantRow, platform: platformRow }) {
  const warn = vi.fn();
  const routing = {
    resolveDefault: vi.fn(async (_tenantId: string, _key: string, options: { noWiden?: boolean }) => {
      if (options.noWiden) return { source: election.tenant ? 'tenant' : null, model: election.tenant ?? null };
      return { source: election.platform ? 'system' : null, model: election.platform ?? null };
    }),
  };
  const gate = {
    prefetch: vi.fn(),
    check: vi.fn(async (m: { slug: string }) => (refused[m.slug] ? { available: false, reason: refused[m.slug] } : { available: true })),
  };
  const credentials = {
    availabilityFor: vi.fn(async () => gate),
    resolve: vi.fn(async (_service: string, provider: string) => ({
      override: { api_key: 'k', funding: 'tenant', connection_id: `c-${provider}`, connection_slug: provider },
      fundingTier: 'tenant',
      connectionId: `c-${provider}`,
    })),
  };
  const connections = {
    resolveConnection: vi.fn(async (_service: string, provider: string) =>
      provider === 'kokoro'
        ? { baseUrl: null, region: null, timeoutS: null, source: 'system' }
        : { baseUrl: `https://${provider}.example`, region: null, timeoutS: null, source: 'tenant' },
    ),
    listMasked: vi.fn(async () => []),
    list: vi.fn(async () => []),
  };
  const repository = {
    findBySlug: vi.fn(async (_tenantId: string, slug: string) => {
      if (slug === 'kokoro') return { metaData: platformRow.metaData };
      if (slug === 'tenant-default-voice') return { metaData: NOVA };
      if (slug === 'tenant-voice') return { metaData: { capabilities: { voices: ['nova'] } } };
      return (election.platform as { slug?: string; metaData?: unknown } | undefined)?.slug === slug ? { metaData: (election.platform as { metaData?: unknown }).metaData } : null;
    }),
  };
  const service = new TtsAgentResolverService(
    { resolve: vi.fn() } as never,
    {} as never,
    repository as never,
    connections as never,
    credentials as never,
    routing as never,
  );
  (service as unknown as { logger: { warn: typeof warn } }).logger = { warn } as never;
  return { service, routing, credentials, connections, warn };
}

describe('TASK-1166 TtsAgentResolverService — availability', () => {
  it('a vetoed selected voice with autoSwitch ON is skipped; the next candidate serves', async () => {
    const h = harness({ 'tenant-voice': 'MODEL_OPTED_OUT' });
    const { spec } = await h.service.resolveFromAgent(agent(), TENANT);
    expect(spec.primary.model.slug).toBe('tenant-default-voice');
  });

  it('a vetoed selected voice with autoSwitch OFF fails with MODEL_VETOED', async () => {
    const h = harness({ 'tenant-voice': 'PROVIDER_OPTED_OUT' });
    const error = await h.service
      .resolveFromAgent(agent({ parameters: { voice: 'nova', fallback: { autoSwitch: false } } }), TENANT)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelUnavailableException);
    expect((error as ModelUnavailableException).getResponse()).toMatchObject({ code: 'MODEL_VETOED' });
  });

  it('an agent fallback and a platform default the tenant may not use are skipped', async () => {
    const own = model({ role: 'fallback', priority: 0, slug: 'own-voice', sourceUri: 'own-voice', sourceConnectionId: 'conn-3' });
    const h = harness({ 'own-voice': 'CONNECTION_SUSPENDED', kokoro: 'NOT_IN_PLAN' });
    const { spec } = await h.service.resolveFromAgent(agent({ models: [model(), own] }), TENANT);
    expect(spec.fallback.chain.map((c) => c.model.slug)).toEqual(['tenant-default-voice']);
  });

  // TASK-1188 Phase 2 follow-up — an unwired gate used to admit every voice.
  it.each([
    ['no availabilityFor on the credential resolver', (c: Record<string, unknown>) => delete c.availabilityFor],
    ['availabilityFor answers null (repositories unwired)', (c: Record<string, unknown>) => (c.availabilityFor = vi.fn(async () => null))],
  ])('an unwired gate (%s) fails closed with 503 ELIGIBILITY_GATE_UNAVAILABLE', async (_label, unwire) => {
    const h = harness({});
    unwire(h.credentials as unknown as Record<string, unknown>);
    const error = await h.service.resolveFromAgent(agent(), TENANT).catch((e: unknown) => e);
    expect((error as { getStatus(): number }).getStatus()).toBe(503);
    expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'ELIGIBILITY_GATE_UNAVAILABLE' });
    expect(h.credentials.resolve).not.toHaveBeenCalled();
  });
});
