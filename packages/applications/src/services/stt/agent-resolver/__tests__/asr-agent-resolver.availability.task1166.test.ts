/**
 * TASK-1166 AC-C2/C3 — the STT chain skips an agent fallback or task default the tenant may not use.
 * The ASR spec has no way to promote a fallback to primary, so a selected model the tenant may not
 * use fails CLOSED (409) whatever autoSwitch says.
 */
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { ModelUnavailableException } from '../../../ai-model/model-availability';
import { AsrAgentResolverService } from '../asr-agent-resolver.service';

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

function harness(refused: Record<string, string>, election: { tenant?: unknown; platform?: unknown } = { tenant: tenantRow, platform: platformRow }) {
  const warn = vi.fn();
  const routing = {
    resolveDefault: vi.fn(async (_tenantId: string, key: string, options: { noWiden?: boolean }) => {
      expect(key).toBe('stt.transcribe');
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

describe('TASK-1166 AsrAgentResolverService — availability', () => {
  it('an agent fallback and the platform default the tenant may not use are skipped', async () => {
    const h = harness({ 'own-0': 'MODEL_OPTED_OUT', 'arcaai-whisper': 'NOT_IN_PLAN' });
    const { spec } = await h.service.resolveFromAgent(agent({ models: [model(), own(0, 'conn-3')] }), TENANT);
    expect(spec.fallback.chain.map((c) => c.models.asr.slug)).toEqual(['tenant-default-asr']);
  });

  it('a selected model not in the plan fails with MODEL_NOT_IN_PLAN', async () => {
    const h = harness({ 'tenant-whisper': 'NOT_IN_PLAN' });
    const error = await h.service.resolveFromAgent(agent(), TENANT).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelUnavailableException);
    expect((error as ModelUnavailableException).getResponse()).toMatchObject({ code: 'MODEL_NOT_IN_PLAN' });
  });

  // TASK-1188 Phase 2 follow-up — an unwired gate used to admit every model.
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
