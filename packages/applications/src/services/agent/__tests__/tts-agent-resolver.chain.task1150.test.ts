/**
 * TASK-1150 Wave 3 — the speech chain: selected model, the agent's own fallback, tenant task default,
 * platform task default. Tiers 2 and 3 keep the agent, and each candidate keeps a distinct runtime key.
 */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { QuotaExceededException } from '@arcaai/exceptions';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { TaskSelectionVetoedError } from '../../ai-routing-policy/task-selection-veto';
import { TtsAgentResolverService } from '../tts-agent-resolver.service';
import { toTtsSpecModel } from '../tts-spec';
import { permissiveAvailabilityFor } from '../../ai-model/__tests__/permissive-model-gate';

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

function harness(election: { tenant?: unknown; platform?: unknown } = { tenant: tenantRow, platform: platformRow }) {
  const warn = vi.fn();
  const routing = {
    resolveDefault: vi.fn(async (_tenantId: string, _key: string, options: { noWiden?: boolean }) => {
      if (options.noWiden) return { source: election.tenant ? 'tenant' : null, model: election.tenant ?? null };
      return { source: election.platform ? 'system' : null, model: election.platform ?? null };
    }),
  };
  const credentials = {
    availabilityFor: permissiveAvailabilityFor(),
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

describe('TtsAgentResolverService — the credential entry on the wire', () => {
  it('states every value as a string, because the TTS entry is dict[str, str] and a number is a 422', async () => {
    const h = harness();
    h.credentials.resolve.mockImplementation(async (_service: string, provider: string) => ({
      override: { api_key: 'k', funding: 'tenant', connection_id: `c-${provider}`, connection_slug: provider, max_concurrent: 4 } as never,
      fundingTier: 'tenant',
      connectionId: `c-${provider}`,
    }));
    const { providerOverrides } = await h.service.resolveFromAgent(agent(), TENANT);
    const entries = Object.values(providerOverrides ?? {});
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.max_concurrent).toBe('4');
      expect(Object.values(entry).every((value) => typeof value === 'string')).toBe(true);
    }
  });
});

describe('TtsAgentResolverService — tiers 2 and 3 (TASK-1150)', () => {
  it('a cloned agent on a SYSTEM engine with no connection row is platform-funded, and autoSwitch false still turns the chain off (TASK-1168 OD-3, AC-7)', async () => {
    const h = harness();
    h.connections.resolveConnection.mockResolvedValue(null as never);
    const engine = model({ slug: 'kokoro', sourceUri: 'kokoro', wireModelId: 'kokoro', provider: 'built-in', tenantId: SYSTEM_TENANT_ID, sourceConnectionId: null });
    const { spec } = await h.service.resolveFromAgent(agent({ parameters: { voice: 'nova', fallback: { autoSwitch: false } }, models: [engine] }), TENANT);
    expect(spec.primary.fundingTier).toBe('platform');
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(spec.fallback.chain).toEqual([]);
    expect(h.routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('orders primary, own fallback, tenant default, platform default, all under the tenant agent (AC-20, AC-21)', async () => {
    const own = model({ role: 'fallback', priority: 0, slug: 'own-voice', sourceUri: 'own-voice', sourceConnectionId: 'conn-3' });
    const h = harness();
    const { spec } = await h.service.resolveFromAgent(agent({ models: [model(), own] }), TENANT);
    expect(spec.fallback.chain.map((c) => [c.kind, c.model.slug, c.agent.slug])).toEqual([
      ['fallback-model', 'own-voice', 'tenant-tts'],
      ['tenant-default', 'tenant-default-voice', 'tenant-tts'],
      ['platform-default', 'kokoro', 'tenant-tts'],
    ]);
  });

  it('gives every candidate its own runtime key, so a switch stays visible to metering', async () => {
    const { spec } = await harness().service.resolveFromAgent(agent(), TENANT);
    const keys = [spec.primary, ...spec.fallback.chain].map((c) => c.runtimeKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('a self-hosted platform default is funded by the row that serves it (OD-7)', async () => {
    const { spec } = await harness({ platform: platformRow }).service.resolveFromAgent(agent(), TENANT);
    expect(spec.fallback.chain[0]).toMatchObject({ kind: 'platform-default', fundingTier: 'platform' });
  });

  it('a vetoed election drops both tiers (AC-24)', async () => {
    const h = harness();
    h.routing.resolveDefault.mockRejectedValue(new TaskSelectionVetoedError(TENANT, 'tts.synthesize'));
    const { spec } = await h.service.resolveFromAgent(agent(), TENANT);
    expect(spec.fallback.chain).toEqual([]);
  });

  it('autoSwitch false on a tenant-funded primary means no tiers (AC-24)', async () => {
    const h = harness();
    const { spec } = await h.service.resolveFromAgent(agent({ parameters: { voice: 'nova', fallback: { autoSwitch: false } } }), TENANT);
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(h.routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('a cloud platform default without the entitlement is left out and logged (AC-25)', async () => {
    const cloud = row({ slug: 'platform-azure', provider: 'azure', tenantId: SYSTEM_TENANT_ID, metaData: NOVA });
    const h = harness({ platform: cloud });
    h.credentials.resolve.mockImplementation(async (_service: string, provider: string) => {
      if (provider === 'azure') throw new QuotaExceededException('not entitled', { capability: 'featurePlatformDefaultCredential', limit: 0, used: 0, requested: 1 });
      return { override: { api_key: 'k', funding: 'tenant' }, fundingTier: 'tenant', connectionId: 'c1' };
    });
    const { spec } = await h.service.resolveFromAgent(agent(), TENANT);
    expect(spec.fallback.chain).toEqual([]);
    expect(h.warn).toHaveBeenCalledWith(expect.objectContaining({ kind: 'platform-default', reason: 'platform-default-not-entitled' }));
  });

  it('skips a candidate that declares voices without the one the agent names, and logs why (AC-26)', async () => {
    const other = row({ slug: 'other-voice', provider: 'kokoro', tenantId: SYSTEM_TENANT_ID, metaData: { voices: [{ id: 'alloy' }] } });
    const h = harness({ platform: other });
    const { spec } = await h.service.resolveFromAgent(agent(), TENANT);
    expect(spec.fallback.chain).toEqual([]);
    expect(h.warn).toHaveBeenCalledWith(expect.objectContaining({ modelSlug: 'other-voice', reason: 'voice-not-declared' }));
  });

  it('a primary whose named connection cannot serve is skipped: the next candidate serves (7c)', async () => {
    const h = harness();
    h.credentials.resolve.mockImplementation(async (_service: string, provider: string) =>
      provider === 'openai-compatible' ? (null as never) : { override: { api_key: 'k', funding: 'tenant' }, fundingTier: 'tenant', connectionId: 'c1' },
    );
    const { spec } = await h.service.resolveFromAgent(agent(), TENANT);
    expect(spec.primary).toMatchObject({ kind: 'tenant-default' });
    expect(spec.primary.model.slug).toBe('tenant-default-voice');
  });

  it('states the retry policy when the settings resolve', async () => {
    const values: Record<string, number> = {
      'inference.retry.maxRetries': 2,
      'inference.retry.totalBudgetMs': 60000,
      'inference.retry.live.maxRetries': 1,
      'inference.retry.live.totalBudgetMs': 5000,
    };
    const h = harness();
    (h.service as unknown as { effectiveSettings: unknown }).effectiveSettings = { resolveEffective: async (key: string) => ({ value: values[key] }) };
    const { spec } = await h.service.resolveFromAgent(agent(), TENANT);
    expect(spec.fallback.retry).toEqual({ batch: { maxRetries: 2, totalBudgetMs: 60000 }, live: { maxRetries: 1, totalBudgetMs: 5000 } });
  });
});

describe('toSpecModel — audioFormats (TASK-1150 7b)', () => {
  it('emits the declared formats, and omits the key when none are declared', () => {
    const declared = toTtsSpecModel(model(), { capabilities: { audioFormats: ['mp3', 'wav', 'flac'] } });
    expect(declared.audioFormats).toEqual(['mp3', 'wav']);
    expect(toTtsSpecModel(model(), {})).not.toHaveProperty('audioFormats');
  });
});
