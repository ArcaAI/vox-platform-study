/**
 * TASK-1188 Phase 2 lane 2c (OD-7) — what the console shows is what is REGISTERED. The self-hosted
 * provider types a platform admin can pick are derived from the registered inference engines, never
 * from the static `PROVIDER_TYPES` list.
 */
import { describe, expect, it } from 'vitest';
import { engineHasType, providerTypeOfEngine, registeredSelfHostedTypes, type InferenceEngine } from '../inference-engines';

const engine = (over: Partial<InferenceEngine>): InferenceEngine => ({
  id: 'e-1',
  tenantId: '00000000-0000-0000-0000-000000000000',
  slug: 'lm-studio',
  name: 'LM Studio',
  engineType: 'lmstudio',
  servedTasks: ['llm'],
  acceptedFormats: ['GGUF'],
  mode: 'placed',
  healthProbe: null,
  status: 'REGISTERED',
  statusChangedAt: null,
  statusDetail: null,
  connectionId: 'c-1',
  version: 1,
  createdAt: '2026-11-23T00:00:00.000Z',
  updatedAt: '2026-11-23T00:00:00.000Z',
  ...over,
});

describe('registeredSelfHostedTypes', () => {
  it('maps registered engine types to provider types, in registration order, once each', () => {
    const types = registeredSelfHostedTypes([
      engine({ engineType: 'vllm', slug: 'vllm-asr' }),
      engine({ engineType: 'lmstudio' }),
      engine({ engineType: 'lmstudio', slug: 'lm-studio-2' }),
    ]);
    expect(types).toEqual(['hope-vllm', 'lm-studio']);
  });

  it('shows nothing for an engine type no provider type stands for, and for a retired engine', () => {
    expect(registeredSelfHostedTypes([engine({ engineType: 'tts', slug: 'tts-kokoro' })])).toEqual([]);
    expect(registeredSelfHostedTypes([engine({ engineType: 'ollama', status: 'RETIRED' })])).toEqual([]);
    expect(registeredSelfHostedTypes([])).toEqual([]);
  });

  it('maps external-openai-compatible to the custom type', () => {
    expect(providerTypeOfEngine('external-openai-compatible')).toBe('custom');
    expect(providerTypeOfEngine('nlp')).toBeNull();
  });
});

describe('engineHasType', () => {
  it('is true only for a registered, non-retired engine of that type', () => {
    expect(engineHasType([engine({ engineType: 'llama-cpp' })], 'llama-cpp')).toBe(true);
    expect(engineHasType([engine({ engineType: 'llama-cpp', status: 'RETIRED' })], 'llama-cpp')).toBe(false);
    expect(engineHasType([engine({})], 'llama-cpp')).toBe(false);
  });
});
