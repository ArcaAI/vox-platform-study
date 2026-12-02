/**
 * TASK-1166 (AC-A6, AC-A7, D-1) — the Providers screens' vocabulary derives from `@arcaai/types`,
 * engine rows are presented as their provider type, and rows group into one provider per slug.
 */
import { PROVIDER_TYPE_IDS } from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import { CLOUD_BYO_PROVIDERS, type ProviderConnection } from '../../api/types';
import {
  CLOUD_VENDOR_IDS,
  PROVIDER_TYPE_COPY,
  findProviderGroup,
  groupDirectoryEntries,
  groupProviders,
  hasRuntimeTab,
  hostOf,
  providerHref,
  providerKindOf,
  providerStatusOf,
  providerTypeLabelOf,
  providerTypeOf,
  requiresContextLength,
} from '../provider-catalogue';

function row(over: Partial<ProviderConnection>): ProviderConnection {
  return {
    tenantId: '00000000-0000-0000-0000-000000000000',
    service: 'llm',
    provider: 'openai-compatible',
    baseUrl: null,
    region: null,
    apiVersion: null,
    deploymentName: null,
    hasKey: false,
    keyVersion: null,
    enabled: true,
    extraJson: null,
    maxConcurrent: null,
    rpmLimit: null,
    tpmLimit: null,
    timeoutS: null,
    version: 1,
    ...over,
  };
}

describe('provider types come from @arcaai/types (AC-A6)', () => {
  it('labels exactly the declared types, in declaration order', () => {
    expect(Object.keys(PROVIDER_TYPE_COPY)).toEqual([...PROVIDER_TYPE_IDS]);
    expect(PROVIDER_TYPE_IDS.map((id) => PROVIDER_TYPE_COPY[id].label)).toEqual([
      'Ollama',
      'LM Studio',
      'HOPE vLLM',
      'HOPE llama.cpp',
      'Custom (OpenAI-compatible)',
    ]);
  });

  // TASK-1185: the list was LLM-only, so the speech-only vendors (Sarvam, Azure Speech, Azure AI
  // Foundry) had no screen after the old AI providers screen was retired.
  it('names every cloud vendor the BYO list declares for LLM, speech-to-text and text-to-speech', () => {
    const declared = new Set([...CLOUD_BYO_PROVIDERS.llm, ...CLOUD_BYO_PROVIDERS.stt, ...CLOUD_BYO_PROVIDERS.tts]);
    expect([...CLOUD_VENDOR_IDS].sort()).toEqual([...declared].sort());
  });

  it('reads the Runtime tab and the context-length rule off the type flags', () => {
    expect(hasRuntimeTab('lm-studio')).toBe(true);
    expect(hasRuntimeTab('custom')).toBe(false);
    expect(hasRuntimeTab(null)).toBe(false);
    expect(requiresContextLength('ollama')).toBe(true);
    expect(requiresContextLength('hope-vllm')).toBe(false);
  });
});

describe('platform-run providers read as names, never raw ids', () => {
  it.each([
    ['azure-foundry', 'Azure AI Foundry'],
    ['azure-speech', 'Azure Speech'],
    ['sarvam', 'Sarvam'],
    ['tei-embed', 'TEI embeddings'],
  ])('%s → %s', (provider, label) => {
    expect(providerTypeLabelOf({ provider, providerType: null })).toBe(label);
  });
});

describe('engine rows are presented as their type (AC-A7, OD-2)', () => {
  it.each([
    ['lmstudio', 'lm-studio', 'LM Studio'],
    ['lm-studio', 'lm-studio', 'LM Studio'],
    ['vllm', 'hope-vllm', 'HOPE vLLM'],
    ['llama-cpp', 'hope-llama-cpp', 'HOPE llama.cpp'],
    ['ollama', 'ollama', 'Ollama'],
  ])('%s → %s', (provider, type, label) => {
    expect(providerTypeOf({ provider, providerType: null })).toBe(type);
    expect(providerTypeLabelOf({ provider, providerType: null })).toBe(label);
    expect(providerKindOf({ provider, providerType: null })).toBe('self-hosted');
  });

  it('presents a stored type on an openai-compatible row, and cloud vendors as Cloud', () => {
    expect(providerTypeLabelOf({ provider: 'openai-compatible', providerType: 'hope-vllm' })).toBe('HOPE vLLM');
    expect(providerTypeLabelOf({ provider: 'openai-compatible', providerType: null })).toBe('Custom (OpenAI-compatible)');
    expect(providerKindOf({ provider: 'azure', providerType: null })).toBe('cloud');
    expect(providerTypeLabelOf({ provider: 'bedrock', providerType: null })).toBe('AWS Bedrock');
  });
});

describe('status words', () => {
  it('maps health, Off and Suspended', () => {
    expect(providerStatusOf({ enabled: true, healthStatus: 'DEGRADED' })).toBe('degraded');
    expect(providerStatusOf({ enabled: true })).toBe('not-tested');
    expect(providerStatusOf({ enabled: false, healthStatus: 'HEALTHY' })).toBe('off');
    expect(
      providerStatusOf({ enabled: false, healthStatus: 'HEALTHY', governance: { state: 'SUSPENDED', action: 'SUSPEND', reason: 'r', actorName: 'a', at: 'x' } }),
    ).toBe('suspended');
  });
});

describe('groupProviders', () => {
  it('groups the rows of one slug across capabilities, worst status first', () => {
    const groups = groupProviders([
      row({ service: 'stt', slug: 'vllm', provider: 'vllm', healthStatus: 'DEGRADED', healthCheckedAt: '2026-11-08T09:00:00Z' }),
      row({ service: 'llm', slug: 'vllm', provider: 'vllm', name: 'HOPE vLLM', healthStatus: 'HEALTHY', baseUrl: 'https://vllm.hope.example/v1', healthCheckedAt: '2026-11-08T09:05:00Z' }),
      row({ service: 'llm', slug: 'azure', provider: 'azure', hasKey: true, keyVersion: 2 }),
    ]);
    expect(groups).toHaveLength(2);
    const vllm = groups.find((group) => group.id === 'vllm')!;
    expect(vllm.capabilities).toEqual(['llm', 'stt']);
    expect(vllm.status).toBe('degraded');
    expect(vllm.name).toBe('HOPE vLLM');
    expect(vllm.healthCheckedAt).toBe('2026-11-08T09:05:00Z');
    expect(hostOf(vllm.baseUrl)).toBe('vllm.hope.example');
    expect(groups.find((group) => group.id === 'azure')?.kind).toBe('cloud');
  });

  it('reads Off only when every row is off', () => {
    const [group] = groupProviders([row({ slug: 'x', enabled: false }), row({ service: 'stt', slug: 'x', enabled: true, healthStatus: 'HEALTHY' })]);
    expect(group?.status).toBe('healthy');
  });

  it('resolves a legacy engine route id to the engine row, whatever spelling it is stored under', () => {
    const groups = groupProviders([row({ slug: 'lmstudio', provider: 'lmstudio' })]);
    expect(findProviderGroup(groups, 'lm-studio')?.slug).toBe('lmstudio');
    expect(findProviderGroup(groups, 'nope')).toBeUndefined();
  });

  it('resolves a connection id (the id other AI Platform screens link with) to its provider', () => {
    const groups = groupProviders([row({ id: 'c-llm', slug: 'vllm', provider: 'vllm' }), row({ id: 'c-stt', service: 'stt', slug: 'vllm', provider: 'vllm' })]);
    expect(findProviderGroup(groups, 'c-stt')?.slug).toBe('vllm');
  });

  it('builds detail hrefs, with the tenant for a tenant endpoint', () => {
    expect(providerHref('lm-studio')).toBe('/ai-providers/lm-studio');
    expect(providerHref('gpu', 't-1')).toBe('/ai-providers/gpu?tenantId=t-1');
  });
});

describe('a provider whose capabilities disagree (TASK-1166 N-2)', () => {
  const vllm = (service: 'llm' | 'stt', healthStatus: ProviderConnection['healthStatus']) =>
    row({ id: `v-${service}`, service, provider: 'vllm', slug: 'vllm', name: 'HOPE vLLM', healthStatus });

  it('is Degraded with a per-capability detail, not Unreachable', () => {
    const [group] = groupProviders([vllm('llm', 'UNREACHABLE'), vllm('stt', 'HEALTHY')]);
    expect(group!.status).toBe('degraded');
    expect(group!.capabilityDetail).toBe('LLM unreachable, Speech-to-text healthy');
    expect(group!.capabilityDetail).not.toMatch(/https?:|\./);
  });

  it('stays Unreachable when every capability is down, and has no detail when they agree', () => {
    expect(groupProviders([vllm('llm', 'UNREACHABLE'), vllm('stt', 'UNREACHABLE')])[0]).toMatchObject({ status: 'unreachable', capabilityDetail: null });
    expect(groupProviders([vllm('llm', 'HEALTHY'), vllm('stt', 'HEALTHY')])[0]).toMatchObject({ status: 'healthy', capabilityDetail: null });
  });

  it('merges directory entries by the same rule and drops the hidden built-in row', () => {
    const entry = (over: Record<string, unknown>) => ({ id: 'e', service: 'llm', slug: 'vllm', provider: 'vllm', providerType: 'hope-vllm', name: 'HOPE vLLM', healthStatus: 'HEALTHY', healthCheckedAt: null, enabled: true, suspended: false, tenantId: '00000000-0000-0000-0000-000000000000', modelCount: 1, ...over });
    const groups = groupDirectoryEntries([entry({ id: 'a' }), entry({ id: 'b', service: 'stt' }), entry({ id: 'h', slug: 'built-in', provider: 'built-in', service: 'llm' })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ slug: 'vllm', capabilities: ['llm', 'stt'], modelCount: 2 });
  });
});
