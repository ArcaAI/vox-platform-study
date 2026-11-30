/**
 * TASK-1150 C-1 — every call site that asks "may a tenant hold or resolve this" now says yes to a
 * tenant's own endpoint, and every site that asks "is this a cloud vendor" still says no.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest';
import type { ResolvedAgent, ResolvedAgentModel } from '@arcaai/types';
import { AgentResolverService, ConnectionIdentityLookup } from '../agent-resolver.service';
import { AgentService } from '../agent.service';
import { TextAgentResolverService } from '../text-agent-resolver.service';
import { TtsAgentResolverService } from '../tts-agent-resolver.service';
import { ttsEngineProvider, ttsVoiceBindingsOf } from '../tts-spec';
import { AsrAgentResolverService } from '../../stt/agent-resolver/asr-agent-resolver.service';
import { AiModelService } from '../../ai-model/aiModel.service';
import { findDisallowedCloudProvider } from '../../workflow-exposure/cloud-provider-guard';
import { permissiveAvailabilityFor, permissiveModelGate } from '../../ai-model/__tests__/permissive-model-gate';

const TENANT = '7f3c1a2e-9b45-4c8d-a1e6-2f5b0d7c4a91';
const ID = 'openai-compatible';
const CONNECTION = 'conn-self-1';

const binding = () => ({
  override: { api_key: 'not-needed', funding: 'tenant' as const, connection_id: CONNECTION, connection_slug: 'hospital-gpu', base_url: 'https://inference.hospital.example.com/v1' },
  fundingTier: 'tenant' as const,
  connectionId: CONNECTION,
});

const model = (over: Partial<ResolvedAgentModel> = {}): ResolvedAgentModel => ({
  role: 'primary',
  slug: 'hospital-gpu-voice',
  sourceUri: 'kokoro',
  wireModelId: 'kokoro',
  sourceRevision: null,
  localPath: null,
  checksum: null,
  format: 'CLOUD_API',
  computeType: null,
  provider: ID,
  tenantId: TENANT,
  sourceConnectionId: CONNECTION,
  ...over,
});

const agent = (task: string, service: string, models: ResolvedAgentModel[]): ResolvedAgent =>
  ({
    agentId: 'a1',
    agentVersionId: 'a1',
    slug: 'tenant-agent',
    versionNumber: 1,
    task,
    tenantId: TENANT,
    source: 'tenant',
    compiledConfig: {
      task,
      service,
      model: { id: 'm1', slug: models[0].slug, provider: models[0].provider, taskType: task },
      fallbacks: [],
      instruction: null,
      resolvedPrompt: null,
      parameters: { voice: 'alloy', language: 'en' },
      inputSchema: { type: 'object' },
      outputSchema: { type: 'object' },
      tools: [],
    },
    models,
    guardrail: { enabled: true },
  }) as unknown as ResolvedAgent;

const listed = [{ id: CONNECTION, slug: 'hospital-gpu', provider: ID, isDefault: false, enabled: true, hasKey: true }];

describe('resolve: moved to mayTenantHold', () => {
  it('TTS: the candidate gets its credential, under the namespaced key, with the engine named by the provider', async () => {
    const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn(async () => binding()) };
    const connections = {
      list: vi.fn(async () => listed),
      resolveConnection: vi.fn(async () => ({ baseUrl: 'https://inference.hospital.example.com/v1', region: null, timeoutS: null, source: 'tenant' })),
    };
    const repository = { findBySlug: vi.fn(async () => ({ metaData: { capabilities: { voices: ['alloy', 'nova'], audioFormats: ['mp3'] } } })) };
    const service = new TtsAgentResolverService({} as any, {} as any, repository as any, connections as any, credentials as any);
    const { spec, providerOverrides } = await service.resolveFromAgent(agent('TEXT_TO_SPEECH', 'tts', [model()]), TENANT);
    expect(credentials.resolve).toHaveBeenCalledWith('tts', ID, TENANT, { connectionId: CONNECTION });
    expect(spec.primary.connectionKey).toBe(`${ID}:hospital-gpu`);
    expect(spec.primary.model.provider).toBe(ID);
    expect(spec.primary.fundingTier).toBe('tenant');
    expect(providerOverrides?.[`${ID}:hospital-gpu`]?.api_key).toBe('not-needed');
    // Voices come from the declared capabilities, and the selected one is bound.
    expect(spec.primary.model.voices.map((voice) => voice.id)).toEqual(['alloy', 'nova']);
    expect(spec.primary.voice).toMatchObject({ id: 'alloy', providerVoice: 'alloy' });
  });

  it('TTS: declared `voices` still win, and a malformed capabilities list reads as none', () => {
    expect(ttsVoiceBindingsOf({ voices: [{ id: 'a' }], capabilities: { voices: ['b'] } }).map((v) => v.id)).toEqual(['a']);
    expect(ttsVoiceBindingsOf({ capabilities: { voices: [1, ''] } })).toEqual([]);
    expect(ttsEngineProvider({ provider: ID, slug: 'x' }, {})).toBe(ID);
  });

  it('ASR session: the chain resolves the bound connection, and declares its key', async () => {
    const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn(async () => binding()) };
    const connections = { list: vi.fn(async () => listed) };
    const service = Object.create(AsrAgentResolverService.prototype);
    Object.assign(service, { credentials, connections });
    const asr = model({ slug: 'hospital-gpu-whisper', sourceUri: 'whisper-1' });
    const out = await service.resolveCredentials(agent('SPEECH_TO_TEXT', 'stt', [asr]), null, TENANT, [], permissiveModelGate());
    expect(credentials.resolve).toHaveBeenCalledWith('stt', ID, TENANT, { connectionId: CONNECTION });
    expect(Object.keys(out.providerOverrides)).toEqual([`${ID}:hospital-gpu`]);
    expect(out.connections.primary.connectionKey).toBe(`${ID}:hospital-gpu`);
  });

  it('ASR batch pull: the provider and its named siblings are in the map', async () => {
    const credentials = {
      availabilityFor: permissiveAvailabilityFor(),
      resolve: vi.fn(async (_s: string, provider: string, _t: string, options?: { connectionId?: string }) => (provider === ID && options?.connectionId ? binding() : null)),
    };
    const service = Object.create(AsrAgentResolverService.prototype);
    Object.assign(service, { credentials, connections: { list: vi.fn(async () => listed) }, logger: { warn: vi.fn() } });
    const out = await service.resolveProviderOverrides(TENANT);
    expect(credentials.resolve).toHaveBeenCalledWith('stt', ID, TENANT);
    expect(Object.keys(out)).toEqual([`${ID}:hospital-gpu`]);
  });

  it('a sibling with `authMode: none` reads hasKey false from the DTO and still counts as able to serve', async () => {
    const lookup = new ConnectionIdentityLookup(
      { list: async () => [{ ...listed[0], service: 'stt', hasKey: false, extraJson: { authMode: 'none' } }, { ...listed[0], id: 'c2', slug: 'b', hasKey: false }] },
      'stt',
      TENANT,
    );
    expect((await lookup.siblings(ID)).map((row) => row.id)).toEqual([CONNECTION]);
  });

  it('Text: the candidate carries the tenant’s override and tenant funding', async () => {
    const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn(async () => binding()) };
    const service = Object.create(TextAgentResolverService.prototype);
    Object.assign(service, { credentials, logger: { warn: vi.fn() } });
    const funding = await service.fundingFor(agent('TEXT_GENERATION', 'llm', [model()]), model(), 'primary', TENANT);
    expect(credentials.resolve).toHaveBeenCalledWith('llm', ID, TENANT, { connectionId: CONNECTION });
    expect(funding).toMatchObject({ fundingTier: 'tenant', providerOverride: expect.objectContaining({ connection_id: CONNECTION }) });
  });

  it('Agent resolver: the primary’s one-hop override resolves', async () => {
    const credentials = { availabilityFor: permissiveAvailabilityFor(), resolve: vi.fn(async () => binding()) };
    const service = Object.create(AgentResolverService.prototype);
    Object.assign(service, { credentials, providerConnections: {}, logger: { warn: vi.fn() } });
    const out = await service.providerOverrideFor('s', { task: 'TEXT_GENERATION', model: { provider: ID, slug: 'm' } }, [model()], TENANT, 'fail-closed');
    expect(out).toMatchObject({ fundingTier: 'tenant', entry: { provider: ID, connection_id: CONNECTION } });
  });
});

describe('catalogue and publish gate: handled like cloud-byo', () => {
  const row = {
    id: 'm-self',
    slug: 'hospital-gpu-llama',
    name: 'Llama',
    description: null,
    tenantId: TENANT,
    provider: ID,
    taskType: 'TEXT_GENERATION',
    deploymentKind: 'SELF_HOSTED',
    availability: 'NOT_APPLICABLE',
    resourceStatus: 'ENABLED',
    tags: [],
    metaData: null,
    wireModelId: 'llama',
    sourceUri: 'llama',
    sourceConnectionId: CONNECTION,
    format: 'CLOUD_API',
    libraryName: ID,
    servedBy: 'text',
  };

  async function catalogue(connection: Record<string, unknown>) {
    const connections = {
      list: vi.fn(async (service: string) => (service === 'llm' ? [{ id: CONNECTION, service: 'llm', slug: 'hospital-gpu', provider: ID, name: null, isDefault: true, ...connection }] : [])),
      findDefaultRow: vi.fn(async () => null),
      resolveConnection: vi.fn(async () => null),
    };
    const service = new (AiModelService as any)(
      { findAll: vi.fn(async () => [row]) },
      { baseClient: {} },
      { emit: vi.fn() },
      { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'u', roles: ['TENANT_ADMIN'] } : undefined)) },
      connections,
      { findById: vi.fn(async () => ({ plan: 'ENTERPRISE' })) },
    );
    return service.getCatalogue();
  }

  it.each([
    ['bearer, keyed', { enabled: true, hasKey: true, extraJson: null }, true, null],
    ['none, stand-in hidden', { enabled: true, hasKey: false, extraJson: { authMode: 'none' } }, true, null],
    ['bearer, no key', { enabled: true, hasKey: false, extraJson: null }, false, 'credential-missing'],
  ])('%s', async (_label, connection, usable, reason) => {
    const out = await catalogue(connection);
    expect(out.models[0]).toMatchObject({ providerId: 'byo:llm:hospital-gpu', providerClass: 'tenant-self-host', usable });
    const entry = out.providers.find((p: any) => p.id === 'byo:llm:hospital-gpu');
    expect(entry).toMatchObject({ group: 'byo', providerClass: 'tenant-self-host', usable, reason });
  });

  it('a disabled connection is unusable, and stays listed under its own group', async () => {
    const out = await catalogue({ enabled: false, hasKey: true, extraJson: null });
    expect(out.models[0]).toMatchObject({ usable: false, unusableReason: 'no-enabled-connection' });
    expect(out.providers.find((p: any) => p.id === 'byo:llm:hospital-gpu')).toMatchObject({ group: 'byo', providerClass: 'tenant-self-host', usable: false });
  });

  function gate(resolved: unknown) {
    const service = Object.create(AgentService.prototype);
    Object.assign(service, { providerConnections: { resolveConnection: vi.fn(async () => resolved) } });
    return service.unusableReason('tenant-self-host', 'llm', row, TENANT, 'unknown');
  }

  it('the publish gate passes an enabled connection with key material, and refuses otherwise', async () => {
    await expect(gate({ encryptedApiKey: Buffer.from('vault:v1:x') })).resolves.toBeNull();
    await expect(gate({ encryptedApiKey: null })).resolves.toMatch(/credential/);
    await expect(gate(null)).resolves.toMatch(/no ENABLED/);
  });
});

describe('stays cloud', () => {
  it('the workflow-exposure guard does not count it as a cloud provider', () => {
    const compiled = { stages: [{ nodes: [{ config: { provider: ID } }] }] };
    expect(findDisallowedCloudProvider(compiled, false)).toBeNull();
  });
});

describe('the registry refuses a SYSTEM row on it', () => {
  it('create is a 400', async () => {
    const service = Object.create(AiModelService.prototype);
    Object.assign(service, {
      clsService: { get: (key: string) => (key === 'user' ? { id: 'u', roles: ['SUPER_ADMIN'], isSuperAdmin: true } : undefined) },
      databaseService: { baseClient: {} },
    });
    await expect(service.create({ provider: ID, slug: 'x', deploymentKind: 'SELF_HOSTED', wireModelId: 'x', taskType: 'TEXT_GENERATION' })).rejects.toMatchObject({ status: 400 });
  });
});
