/** TASK-1166 F-5 — ONE derivation of "Self-hosted vs Cloud", right for every SYSTEM provider in the seed. */
import { describe, expect, it } from 'vitest';
import { providerKindOf } from '../provider-types';
import { providerKindLabel } from '../use-provider-directory';
import { providerKindOf as catalogueKindOf } from '@/features/ai-providers/model/provider-catalogue';

const CLOUD = ['azure', 'bedrock', 'openai', 'anthropic', 'vertex', 'azure-speech', 'azure-foundry', 'sarvam'];
const SELF_HOSTED = ['ollama', 'lm-studio', 'lmstudio', 'vllm', 'llama-cpp', 'built-in', 'kokoro', 'indic_parler', 'indic_f5', 'tei-embed', 'openai-compatible'];

describe('provider kind (F-5)', () => {
  it.each(CLOUD)('%s is Cloud everywhere', (provider) => {
    const row = { provider, providerType: null };
    expect(providerKindOf(row)).toBe('cloud');
    expect(catalogueKindOf(row)).toBe('cloud');
    expect(providerKindLabel(row)).toBe('Cloud');
  });

  it.each(SELF_HOSTED)('%s is Self-hosted everywhere', (provider) => {
    const row = { provider, providerType: null };
    expect(providerKindOf(row)).toBe('self-hosted');
    expect(catalogueKindOf(row)).toBe('self-hosted');
    expect(providerKindLabel(row)).toBe('Self-hosted');
  });

  it('a stored provider type wins', () => {
    expect(providerKindOf({ provider: 'openai-compatible', providerType: 'hope-vllm' })).toBe('self-hosted');
  });
});
