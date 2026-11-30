/**
 * TASK-1168 (OD-2, AC-1 to AC-4) — the tenant's "Follow platform defaults" switch. Off, the platform
 * default tier is left out of the text, STT and TTS chains; the tenant default tier stays. Each task
 * may override the tenant-wide value. A chain that runs out with the tier left out fails with the
 * stable code `PLATFORM_DEFAULTS_OFF`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { AsrAgentResolverService } from '../../stt/agent-resolver/asr-agent-resolver.service';
import { resolveTaskDefaultModels, resolveTaskDefaults, type InferenceTaskKey } from '../inference-chain';
import { readFollowPlatformDefaults } from '../inference-policy';
import { PlatformDefaultsOffException } from '../platform-defaults-off.exception';
import { TextAgentResolverService } from '../text-agent-resolver.service';
import { TtsAgentResolverService } from '../tts-agent-resolver.service';
import { permissiveAvailabilityFor, permissiveModelGate } from '../../ai-model/__tests__/permissive-model-gate';

const TENANT = '7f3c1a2e-9b45-4c8d-a1e6-2f5b0d7c4a91';
const FOLLOW = 'inference.platformDefaults.follow';
const OVERRIDE: Record<InferenceTaskKey, string> = {
  'text.generation': 'inference.platformDefaults.followTextGeneration',
  'stt.transcribe': 'inference.platformDefaults.followSpeechToText',
  'tts.synthesize': 'inference.platformDefaults.followTextToSpeech',
};
const TASKS = Object.keys(OVERRIDE) as InferenceTaskKey[];

/** A settings read that answers from `values` (an absent key resolves to nothing, as an unseeded row would). */
const settingsOf = (values: Record<string, unknown> = {}) => ({ resolveEffective: vi.fn(async (key: string) => ({ value: values[key] })) });

const ent = (id: string, tenantId = SYSTEM_TENANT_ID, over: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  sourceUri: id,
  wireModelId: id,
  format: 'GGUF',
  provider: 'lm-studio',
  tenantId,
  limitedToPlans: [],
  resourceStatus: 'ENABLED',
  ...over,
});

const orderedRouting = (tenant: unknown[], system: unknown[]) => ({
  resolveDefault: vi.fn(),
  resolveOrderedDefaults: vi.fn(async (_t: string, _k: string, { tier }: { tier: string }) =>
    tier === 'tenant' ? { source: tenant.length ? 'tenant' : null, models: tenant } : { source: system.length ? 'system' : null, models: system },
  ),
});

describe('readFollowPlatformDefaults — the effective value for one tenant and task', () => {
  const logger = { warn: vi.fn() };

  it.each(TASKS)('%s: a tenant that never set anything follows the platform defaults (AC-1)', async (task) => {
    const settings = settingsOf();
    expect(await readFollowPlatformDefaults(settings, TENANT, task, logger)).toBe(true);
    expect(settings.resolveEffective).toHaveBeenCalledWith(FOLLOW, { tenantId: TENANT });
    expect(settings.resolveEffective).toHaveBeenCalledWith(OVERRIDE[task], { tenantId: TENANT });
  });

  it.each(TASKS)('%s: tenant-wide off with no override leaves the task off (AC-2)', async (task) => {
    expect(await readFollowPlatformDefaults(settingsOf({ [FOLLOW]: false, [OVERRIDE[task]]: 'inherit' }), TENANT, task, logger)).toBe(false);
  });

  it('tenant-wide off, STT override on: only STT follows (AC-3)', async () => {
    const settings = settingsOf({ [FOLLOW]: false, [OVERRIDE['stt.transcribe']]: 'on' });
    expect(await readFollowPlatformDefaults(settings, TENANT, 'stt.transcribe', logger)).toBe(true);
    expect(await readFollowPlatformDefaults(settings, TENANT, 'text.generation', logger)).toBe(false);
    expect(await readFollowPlatformDefaults(settings, TENANT, 'tts.synthesize', logger)).toBe(false);
  });

  it('tenant-wide on, TTS override off: only TTS leaves the tier out (AC-3, mirror)', async () => {
    const settings = settingsOf({ [FOLLOW]: true, [OVERRIDE['tts.synthesize']]: 'off' });
    expect(await readFollowPlatformDefaults(settings, TENANT, 'tts.synthesize', logger)).toBe(false);
    expect(await readFollowPlatformDefaults(settings, TENANT, 'text.generation', logger)).toBe(true);
    expect(await readFollowPlatformDefaults(settings, TENANT, 'stt.transcribe', logger)).toBe(true);
  });

  it('nothing wired, or a read that fails, keeps today’s behaviour and says so', async () => {
    expect(await readFollowPlatformDefaults(undefined, TENANT, 'text.generation', logger)).toBe(true);
    const broken = { resolveEffective: vi.fn().mockRejectedValue(new Error('cache down')) };
    expect(await readFollowPlatformDefaults(broken, TENANT, 'text.generation', logger)).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT, taskKey: 'text.generation' }));
  });
});

describe('resolveTaskDefaultModels — followPlatformDefaults', () => {
  it.each(TASKS)('%s: absent, the platform tier is included exactly as today (AC-1)', async (task) => {
    const r = orderedRouting([ent('t1', TENANT)], [ent('s1')]);
    const out = await resolveTaskDefaultModels(r as never, TENANT, task, { warn: vi.fn() }, { gate: permissiveModelGate() });
    expect(out.map((d) => [d.kind, d.model.slug])).toEqual([
      ['tenant-default', 't1'],
      ['platform-default', 's1'],
    ]);
  });

  it.each(TASKS)('%s: off, the platform tier is left out, the tenant tier kept, and the log says why (AC-2, AC-4)', async (task) => {
    const warn = vi.fn();
    const r = orderedRouting([ent('t1', TENANT)], [ent('s1')]);
    const out = await resolveTaskDefaultModels(r as never, TENANT, task, { warn }, { gate: permissiveModelGate(), followPlatformDefaults: false });
    expect(out.map((d) => [d.kind, d.model.slug])).toEqual([['tenant-default', 't1']]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'platform-defaults-off', tenantId: TENANT, taskKey: task }));
  });

  it.each(TASKS)('%s: off, the switch counts only when it dropped a platform model', async (task) => {
    const dropped = await resolveTaskDefaults(orderedRouting([], [ent('s1')]) as never, TENANT, task, { warn: vi.fn() }, { gate: permissiveModelGate(), followPlatformDefaults: false });
    expect(dropped).toMatchObject({ defaults: [], platformDefaultsDropped: true });
    const warn = vi.fn();
    const nothing = await resolveTaskDefaults(orderedRouting([ent('t1', TENANT)], []) as never, TENANT, task, { warn }, { gate: permissiveModelGate(), followPlatformDefaults: false });
    expect(nothing.platformDefaultsDropped).toBe(false);
    expect(nothing.defaults.map((d) => d.kind)).toEqual(['tenant-default']);
    expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ reason: 'platform-defaults-off' }));
  });

  it('off on a reader without the ordered read leaves the platform row out too', async () => {
    const r = {
      resolveDefault: vi.fn(async (_t: string, _k: string, o: { noWiden?: boolean }) =>
        o.noWiden ? { source: 'tenant', model: ent('t1', TENANT) } : { source: 'system', model: ent('s1') },
      ),
    };
    const out = await resolveTaskDefaults(r as never, TENANT, 'stt.transcribe', { warn: vi.fn() }, { gate: permissiveModelGate(), followPlatformDefaults: false });
    expect(out.defaults.map((d) => d.kind)).toEqual(['tenant-default']);
    expect(out.platformDefaultsDropped).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
// The three resolvers read the switch for their own task.
// ---------------------------------------------------------------------------------------------

const textModel = (over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel =>
  ({
    role: 'primary',
    slug: 'tenant-llm',
    sourceUri: 'tenant-llm',
    wireModelId: 'tenant-llm',
    format: 'CLOUD_API',
    provider: 'openai-compatible',
    deploymentKind: 'SELF_HOSTED',
    tenantId: TENANT,
    sourceConnectionId: 'conn-1',
    ...over,
  }) as ResolvedAgentModel;

const textAgent = (models: ResolvedAgentModel[] = [textModel()], parameters: Record<string, unknown> = { generation: { temperature: 0.2 } }): ResolvedAgent =>
  ({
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
      instruction: null,
      resolvedPrompt: { source: 'inline', content: 'Tenant prompt' },
      parameters,
      inputSchema: { type: 'object' },
      outputSchema: null,
      tools: [],
    },
    models,
  }) as unknown as ResolvedAgent;

const row = (over: Record<string, unknown>) => ({ sourceUri: over.slug, wireModelId: over.slug, format: 'GGUF', resourceStatus: 'ENABLED', ...over });

/** One-row-per-tier reader; `null` means the tier has no default. */
const singleRouting = (tenant: unknown, platform: unknown) => ({
  resolveDefault: vi.fn(async (_t: string, _k: string, options: { noWiden?: boolean; systemOnly?: boolean }) =>
    options.noWiden ? { source: tenant ? 'tenant' : null, model: tenant } : { source: platform ? 'system' : null, model: platform },
  ),
});

describe('TextAgentResolverService — the switch (text.generation)', () => {
  const tenantRow = row({ slug: 'tenant-default-llm', provider: 'openai', tenantId: TENANT, deploymentKind: 'CLOUD', sourceConnectionId: 'conn-2' });
  const platformRow = row({ slug: 'lms-gemma', provider: 'lm-studio', tenantId: SYSTEM_TENANT_ID, deploymentKind: 'SELF_HOSTED' });
  const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn() };
  const warn = vi.fn();

  const make = (routing: unknown, settings: unknown) => {
    const service = new TextAgentResolverService({ resolve: vi.fn() } as never, {} as never, credentials as never, routing as never, settings as never);
    (service as unknown as { logger: { warn: typeof warn } }).logger = { warn } as never;
    return service;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    credentials.resolve.mockResolvedValue({ override: { api_key: 'k', funding: 'tenant' }, fundingTier: 'tenant', connectionId: 'c1' });
  });

  it('never set: the platform default is in the chain and the spec carries no flag (AC-1)', async () => {
    const spec = await make(singleRouting(tenantRow, platformRow), settingsOf()).resolveFromAgent(textAgent(), TENANT);
    expect(spec.fallback.chain.map((c) => c.kind)).toEqual(['tenant-default', 'platform-default']);
    expect(spec.fallback).not.toHaveProperty('platformDefaultsOff');
  });

  it('off: the platform default is left out, the tenant default stays, and the spec says so (AC-2, AC-4)', async () => {
    const spec = await make(singleRouting(tenantRow, platformRow), settingsOf({ [FOLLOW]: false })).resolveFromAgent(textAgent(), TENANT);
    expect(spec.fallback.chain.map((c) => c.kind)).toEqual(['tenant-default']);
    expect(spec.fallback.platformDefaultsOff).toBe(true);
  });

  it('off, and nothing is left once the primary cannot serve: PLATFORM_DEFAULTS_OFF, logged with tenant and task (AC-4)', async () => {
    credentials.resolve.mockResolvedValue(null);
    const resolver = make(singleRouting(null, platformRow), settingsOf({ [FOLLOW]: false }));
    const error = await resolver.resolveFromAgent(textAgent(), TENANT).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlatformDefaultsOffException);
    expect((error as PlatformDefaultsOffException).getResponse()).toMatchObject({ code: PLATFORM_DEFAULTS_OFF, taskKey: 'text.generation' });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ code: PLATFORM_DEFAULTS_OFF, reason: 'platform-defaults-off', tenantId: TENANT, taskKey: 'text.generation' }));
  });

  it('off, but the platform has no default for the task: the old refusal, no flag, no switch log', async () => {
    credentials.resolve.mockResolvedValue(null);
    const resolver = make(singleRouting(null, null), settingsOf({ [FOLLOW]: false }));
    await expect(resolver.resolveFromAgent(textAgent(), TENANT)).rejects.toMatchObject({ response: { code: 'TEXT_AGENT_UNRUNNABLE' } });
    expect(warn).not.toHaveBeenCalledWith(expect.objectContaining({ reason: 'platform-defaults-off' }));
    credentials.resolve.mockResolvedValue({ override: { api_key: 'k', funding: 'tenant' }, fundingTier: 'tenant', connectionId: 'c1' });
    const spec = await make(singleRouting(tenantRow, null), settingsOf({ [FOLLOW]: false })).resolveFromAgent(textAgent(), TENANT);
    expect(spec.fallback).not.toHaveProperty('platformDefaultsOff');
  });

  it('on, with nothing left, keeps the old refusal: the switch is not why', async () => {
    credentials.resolve.mockResolvedValue(null);
    const resolver = make(singleRouting(null, null), settingsOf());
    await expect(resolver.resolveFromAgent(textAgent(), TENANT)).rejects.toMatchObject({ response: { code: 'TEXT_AGENT_UNRUNNABLE' } });
  });
});

describe('AsrAgentResolverService — the switch (stt.transcribe)', () => {
  const asrModel = (over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel =>
    ({
      role: 'primary',
      slug: 'tenant-whisper',
      sourceUri: 'tenant-whisper',
      format: 'CLOUD_API',
      libraryName: 'openai-compatible',
      provider: 'openai-compatible',
      tenantId: TENANT,
      sourceConnectionId: 'conn-1',
      wireModelId: 'tenant-whisper',
      ...over,
    }) as ResolvedAgentModel;
  const asrAgent = {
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
      instruction: { hotwords: [] },
      resolvedPrompt: null,
      parameters: {},
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      tools: [],
    },
    models: [asrModel()],
  } as unknown as ResolvedAgent;
  const asrRow = (over: Record<string, unknown>) => ({ ...row(over), libraryName: 'whisper-cpp' });
  const tenantRow = asrRow({ slug: 'tenant-default-asr', provider: 'sarvam', tenantId: TENANT, format: 'SARVAM_API', sourceConnectionId: 'conn-2' });
  const platformRow = asrRow({ slug: 'arcaai-whisper', provider: 'built-in', tenantId: SYSTEM_TENANT_ID });

  const make = (settings: unknown) => {
    const credentials = {
      availabilityFor: permissiveAvailabilityFor(),
      resolve: vi.fn(async (_s: string, provider: string, _t: string, options?: { connectionId?: string }) => ({
        override: { api_key: 'k', funding: 'tenant' },
        fundingTier: 'tenant',
        connectionId: options?.connectionId ?? `c-${provider}`,
      })),
    };
    const service = new AsrAgentResolverService(
      { resolve: vi.fn() } as never,
      credentials as never,
      undefined,
      undefined,
      settings as never,
      singleRouting(tenantRow, platformRow) as never,
    );
    (service as unknown as { logger: { warn: () => void } }).logger = { warn: vi.fn() } as never;
    return service;
  };

  it('never set: both tiers serve (AC-1)', async () => {
    const session = await make(settingsOf()).resolveFromAgent(asrAgent, TENANT);
    expect(session.spec.fallback.chain.map((c) => c.candidateKind)).toEqual(['tenant-default', 'platform-default']);
    expect(session).not.toHaveProperty('platformDefaultsOff');
  });

  it('tenant-wide off: the platform default is left out; the session (not the strict wire spec) says so (AC-2, AC-4)', async () => {
    const session = await make(settingsOf({ [FOLLOW]: false })).resolveFromAgent(asrAgent, TENANT);
    expect(session.spec.fallback.chain.map((c) => c.candidateKind)).toEqual(['tenant-default']);
    expect(session.platformDefaultsOff).toBe(true);
    expect(session.spec.fallback).not.toHaveProperty('platformDefaultsOff');
  });

  it('tenant-wide off, STT override on: STT keeps the platform default (AC-3)', async () => {
    const session = await make(settingsOf({ [FOLLOW]: false, [OVERRIDE['stt.transcribe']]: 'on' })).resolveFromAgent(asrAgent, TENANT);
    expect(session.spec.fallback.chain.map((c) => c.candidateKind)).toEqual(['tenant-default', 'platform-default']);
  });
});

describe('TtsAgentResolverService — the switch (tts.synthesize)', () => {
  const NOVA = { voices: [{ id: 'nova', locale: 'en', providerVoice: 'nova', refAudioPath: null, refText: null }] };
  const tenantRow = { ...row({ slug: 'tenant-default-voice', provider: 'sarvam', tenantId: TENANT, metaData: NOVA }), format: 'PYTORCH' };
  const platformRow = { ...row({ slug: 'kokoro', provider: 'built-in', tenantId: SYSTEM_TENANT_ID, metaData: { ...NOVA, ttsProvider: 'kokoro' } }), format: 'PYTORCH' };
  const ttsAgent = {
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
      parameters: { voice: 'nova', language: 'en', speed: 1, format: 'wav', sampleRate: 24000 },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      tools: [],
    },
    models: [
      {
        role: 'primary',
        slug: 'tenant-voice',
        sourceUri: 'tenant-voice',
        format: 'CLOUD_API',
        provider: 'openai-compatible',
        tenantId: TENANT,
        sourceConnectionId: 'conn-1',
        wireModelId: 'tenant-voice',
      },
    ],
  } as unknown as ResolvedAgent;

  const make = (settings: unknown, election: { tenant: unknown; platform: unknown } = { tenant: tenantRow, platform: platformRow }, primaryUp = true) => {
    const warn = vi.fn();
    const credentials = {
      availabilityFor: permissiveAvailabilityFor(),
      resolve: vi.fn(async (_s: string, provider: string) =>
        !primaryUp && provider === 'openai-compatible'
          ? null
          : { override: { api_key: 'k', funding: 'tenant', connection_id: `c-${provider}`, connection_slug: provider }, fundingTier: 'tenant', connectionId: `c-${provider}` },
      ),
    };
    const connections = {
      resolveConnection: vi.fn(async (_s: string, provider: string) =>
        provider === 'kokoro'
          ? { baseUrl: null, region: null, timeoutS: null, source: 'system' }
          : !primaryUp && provider === 'openai-compatible'
            ? null
            : { baseUrl: `https://${provider}.example`, region: null, timeoutS: null, source: 'tenant' },
      ),
      listMasked: vi.fn(async () => []),
      list: vi.fn(async () => []),
    };
    const repository = {
      findBySlug: vi.fn(async (_t: string, slug: string) => {
        if (slug === 'kokoro') return { metaData: platformRow.metaData };
        if (slug === 'tenant-default-voice') return { metaData: NOVA };
        if (slug === 'tenant-voice') return { metaData: { capabilities: { voices: ['nova'] } } };
        return null;
      }),
    };
    const service = new TtsAgentResolverService(
      { resolve: vi.fn() } as never,
      {} as never,
      repository as never,
      connections as never,
      credentials as never,
      singleRouting(election.tenant, election.platform) as never,
      settings as never,
    );
    (service as unknown as { logger: { warn: typeof warn } }).logger = { warn } as never;
    return { service, warn };
  };

  it('never set: both tiers serve (AC-1)', async () => {
    const session = await make(settingsOf()).service.resolveFromAgent(ttsAgent, TENANT);
    expect(session.spec.fallback.chain.map((c) => c.kind)).toEqual(['tenant-default', 'platform-default']);
    expect(session).not.toHaveProperty('platformDefaultsOff');
  });

  it('tenant-wide on, TTS override off: TTS leaves the platform default out (AC-3)', async () => {
    const session = await make(settingsOf({ [FOLLOW]: true, [OVERRIDE['tts.synthesize']]: 'off' })).service.resolveFromAgent(ttsAgent, TENANT);
    expect(session.spec.fallback.chain.map((c) => c.kind)).toEqual(['tenant-default']);
    expect(session.platformDefaultsOff).toBe(true);
    expect(session.spec.fallback).not.toHaveProperty('platformDefaultsOff');
  });

  it('off, and nothing is left once the primary cannot serve: PLATFORM_DEFAULTS_OFF (AC-4)', async () => {
    const { service, warn } = make(settingsOf({ [FOLLOW]: false }), { tenant: null, platform: platformRow }, false);
    const error = await service.resolveFromAgent(ttsAgent, TENANT).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlatformDefaultsOffException);
    expect((error as PlatformDefaultsOffException).getResponse()).toMatchObject({ code: PLATFORM_DEFAULTS_OFF, taskKey: 'tts.synthesize' });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ reason: 'platform-defaults-off', tenantId: TENANT, taskKey: 'tts.synthesize' }));
  });
});
