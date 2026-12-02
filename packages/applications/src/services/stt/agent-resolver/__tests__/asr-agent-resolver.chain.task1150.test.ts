/**
 * TASK-1150 Wave 3 — the STT chain: selected model, the agent's own fallback, tenant task default,
 * platform task default. Tiers 2 and 3 keep the agent's front end and instruction (OD-15), and the
 * WHOLE chain is credentialed, not just its first two positions.
 */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { QuotaExceededException } from '@arcaai/exceptions';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { TaskSelectionVetoedError } from '../../../ai-routing-policy/task-selection-veto';
import { AsrAgentResolverService } from '../asr-agent-resolver.service';
import { permissiveAvailabilityFor } from '../../../ai-model/__tests__/permissive-model-gate';

const TENANT = '7f3c1a2e-9b45-4c8d-a1e6-2f5b0d7c4a91';

const model = (over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel => ({
  role: 'primary',
  slug: 'tenant-whisper',
  sourceUri: 'tenant-whisper',
  sourceRevision: null,
  localPath: null,
  checksum: null,
  format: 'CLOUD_API',
  libraryName: 'openai-compatible',
  computeType: null,
  provider: 'openai-compatible',
  tenantId: TENANT,
  sourceConnectionId: 'conn-1',
  wireModelId: 'tenant-whisper',
  ...over,
});

const agent = (over: { parameters?: Record<string, unknown>; models?: ResolvedAgentModel[] } = {}): ResolvedAgent =>
  ({
    agentId: 'agent-asr-1',
    agentVersionId: 'agent-asr-1',
    slug: 'tenant-asr',
    versionNumber: 2,
    task: 'SPEECH_TO_TEXT',
    tenantId: TENANT,
    source: 'tenant',
    compiledConfig: {
      task: 'SPEECH_TO_TEXT',
      service: 'stt',
      model: { id: 'm1', slug: 'tenant-whisper', provider: 'openai-compatible', taskType: 'AUTOMATIC_SPEECH_RECOGNITION' },
      fallbacks: [],
      instruction: { hotwords: ['tenant-term'] },
      resolvedPrompt: null,
      parameters: over.parameters ?? {},
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      tools: [],
    },
    models: over.models ?? [model()],
  }) as ResolvedAgent;

const row = (over: Record<string, unknown>) => ({ sourceUri: over.slug, wireModelId: over.slug, format: 'GGUF', libraryName: 'whisper-cpp', resourceStatus: 'ENABLED', ...over });
const tenantRow = row({ slug: 'tenant-default-asr', provider: 'sarvam', tenantId: TENANT, format: 'SARVAM_API', sourceConnectionId: 'conn-2' });
const platformRow = row({ slug: 'arcaai-whisper', provider: 'built-in', tenantId: SYSTEM_TENANT_ID });

function harness(election: { tenant?: unknown; platform?: unknown } = { tenant: tenantRow, platform: platformRow }) {
  const warn = vi.fn();
  const routing = {
    resolveDefault: vi.fn(async (_tenantId: string, key: string, options: { noWiden?: boolean }) => {
      expect(key).toBe('stt.transcribe');
      if (options.noWiden) return { source: election.tenant ? 'tenant' : null, model: election.tenant ?? null };
      return { source: election.platform ? 'system' : null, model: election.platform ?? null };
    }),
  };
  const credentials = {
    availabilityFor: permissiveAvailabilityFor(),
    resolve: vi.fn(async (_service: string, provider: string, _tenant: string, options?: { connectionId?: string }) => ({
      override: { api_key: 'k', funding: 'tenant', connection_id: options?.connectionId ?? `c-${provider}`, connection_slug: options?.connectionId ?? provider },
      fundingTier: 'tenant',
      connectionId: options?.connectionId ?? `c-${provider}`,
    })),
  };
  const service = new AsrAgentResolverService(
    { resolve: vi.fn() } as never,
    credentials as never,
    undefined,
    undefined,
    undefined,
    routing as never,
  );
  (service as unknown as { logger: { warn: typeof warn } }).logger = { warn } as never;
  return { service, routing, credentials, warn };
}

const own = (index: number, connectionId: string) =>
  model({ role: 'fallback', priority: index, slug: `own-${index}`, sourceUri: `own-${index}`, wireModelId: `own-${index}`, sourceConnectionId: connectionId });

describe('AsrAgentResolverService — tiers 2 and 3 (TASK-1150)', () => {
  it('orders primary, own fallback, tenant default, platform default, under the tenant agent (AC-20, AC-21)', async () => {
    const { spec } = await harness().service.resolveFromAgent(agent({ models: [model(), own(0, 'conn-3')] }), TENANT);
    expect(spec.fallback.kind).toBe('model');
    expect(spec.fallback.chain.map((c) => [c.candidateKind, c.models.asr.slug, c.agent.slug])).toEqual([
      [undefined, 'own-0', 'tenant-asr'],
      ['tenant-default', 'tenant-default-asr', 'tenant-asr'],
      ['platform-default', 'arcaai-whisper', 'tenant-asr'],
    ]);
    expect(spec.fallback.chain[2].instruction.hotwords).toEqual(['tenant-term']);
  });

  it('with no fallback of its own the tiers still make a chain, each with a distinct runtime key', async () => {
    const { spec } = await harness().service.resolveFromAgent(agent(), TENANT);
    expect(spec.fallback.kind).toBe('model');
    const keys = [spec.runtimeKey, ...spec.fallback.chain.map((c) => c.runtimeKey)];
    expect(new Set(keys).size).toBe(3);
  });

  it('credentials the WHOLE chain, each entry on the connection its row names', async () => {
    const h = harness();
    const { spec, providerOverrides } = await h.service.resolveFromAgent(agent({ models: [model(), own(0, 'conn-3'), own(1, 'conn-4')] }), TENANT);
    expect(spec.fallback.chain.map((c) => c.connectionId)).toEqual(['conn-3', 'conn-4', 'conn-2', undefined]);
    expect(Object.keys(providerOverrides ?? {}).sort()).toEqual(
      ['openai-compatible:conn-1', 'openai-compatible:conn-3', 'openai-compatible:conn-4', 'sarvam:conn-2'].sort(),
    );
  });

  it('a cloned agent on a SYSTEM engine is platform-funded, and autoSwitch false still turns the chain off (TASK-1168 OD-3, AC-7)', async () => {
    const h = harness();
    const engine = model({ slug: 'arcaai-whisper', sourceUri: 'arcaai-whisper', wireModelId: 'arcaai-whisper', provider: 'built-in', format: 'GGUF', libraryName: 'whisper-cpp', tenantId: SYSTEM_TENANT_ID, sourceConnectionId: null });
    const { spec } = await h.service.resolveFromAgent(agent({ parameters: { fallback: { autoSwitch: false } }, models: [engine] }), TENANT);
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(h.routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('a cloud SYSTEM row with no credential keeps the agent row: autoSwitch false still holds', async () => {
    const h = harness();
    h.credentials.resolve.mockResolvedValue(null as never);
    const cloud = model({ slug: 'platform-sarvam', sourceUri: 'platform-sarvam', wireModelId: 'platform-sarvam', provider: 'sarvam', format: 'SARVAM_API', tenantId: SYSTEM_TENANT_ID, sourceConnectionId: null });
    const { spec } = await h.service.resolveFromAgent(agent({ parameters: { fallback: { autoSwitch: false } }, models: [cloud] }), TENANT);
    expect(spec.fallback.autoSwitch).toBe(false);
  });

  it('a vetoed election drops both tiers (AC-24)', async () => {
    const h = harness();
    h.routing.resolveDefault.mockRejectedValue(new TaskSelectionVetoedError(TENANT, 'stt.transcribe'));
    const { spec } = await h.service.resolveFromAgent(agent(), TENANT);
    expect(spec.fallback).toMatchObject({ kind: 'none', chain: [] });
  });

  it('autoSwitch false means no tiers (AC-24)', async () => {
    const h = harness();
    const { spec } = await h.service.resolveFromAgent(agent({ parameters: { fallback: { autoSwitch: false } } }), TENANT);
    expect(spec.fallback).toMatchObject({ kind: 'none', autoSwitch: false });
    expect(h.routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('a cloud platform default without the entitlement is left out and logged; the primary survives (AC-25)', async () => {
    const cloud = row({ slug: 'platform-sarvam', provider: 'sarvam', tenantId: SYSTEM_TENANT_ID, format: 'SARVAM_API' });
    const h = harness({ platform: cloud });
    h.credentials.resolve.mockImplementation(async (_service: string, provider: string, _tenant: string, options?: { connectionId?: string }) => {
      if (provider === 'sarvam') throw new QuotaExceededException('not entitled', { capability: 'featurePlatformDefaultCredential', limit: 0, used: 0, requested: 1 });
      return { override: { api_key: 'k', funding: 'tenant' }, fundingTier: 'tenant', connectionId: options?.connectionId ?? 'c1' };
    });
    const { spec } = await h.service.resolveFromAgent(agent(), TENANT);
    expect(spec.fallback.chain).toEqual([]);
    expect(h.warn).toHaveBeenCalledWith(expect.objectContaining({ modelSlug: 'platform-sarvam', kind: 'platform-default', reason: 'platform-default-not-entitled' }));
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

// TASK-1168 OD-3 retired the funding exception these cases pinned: a raw false now holds on every
// primary, whoever funds it.
describe('AsrAgentResolverService — the EFFECTIVE autoSwitch (TASK-1150 AC-24, TASK-1168 OD-3)', () => {
  const off = { parameters: { fallback: { autoSwitch: false } } };

  it('a raw false on a primary the PLATFORM funds is honoured: no tiers, and the runtime is told (AC-7)', async () => {
    const h = harness();
    h.credentials.resolve.mockImplementation(async (_service: string, provider: string, _tenant: string, options?: { connectionId?: string }) => ({
      override: { api_key: 'k', funding: provider === 'openai-compatible' ? 'platform' : 'tenant' },
      fundingTier: provider === 'openai-compatible' ? 'platform' : 'tenant',
      connectionId: options?.connectionId ?? 'c1',
    }));
    const { spec } = await h.service.resolveFromAgent(agent(off), TENANT);
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(spec.fallback.chain).toEqual([]);
    expect(h.routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('a raw false on a primary the TENANT funds is honoured', async () => {
    const h = harness();
    const { spec } = await h.service.resolveFromAgent(agent(off), TENANT);
    expect(spec.fallback.autoSwitch).toBe(false);
    expect(spec.fallback.chain).toEqual([]);
    expect(h.routing.resolveDefault).not.toHaveBeenCalled();
  });

  it('a self-hosted primary with no credential on a SYSTEM agent honours the toggle too (AC-7)', async () => {
    const h = harness();
    const system = { ...agent({ ...off, models: [model({ provider: 'built-in', sourceConnectionId: undefined })] }), tenantId: SYSTEM_TENANT_ID };
    const { spec } = await h.service.resolveFromAgent(system, TENANT);
    expect(spec.fallback.autoSwitch).toBe(false);
  });
});
