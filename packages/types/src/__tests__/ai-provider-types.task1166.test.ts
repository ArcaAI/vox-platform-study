import { describe, expect, it } from 'vitest';
import {
  DISCOVERABLE_ENGINE_PROVIDER_IDS,
  LEGACY_ENGINE_PROVIDER_IDS,
  PROVIDER_TYPE_IDS,
  PROVIDER_TYPES,
  isProviderTypeId,
  providerTypeOfLegacyProvider,
} from '../ai-provider-types.js';

describe('TASK-1166 — PROVIDER_TYPES', () => {
  it('declares exactly the five self-hosted types of the frozen contract', () => {
    expect(PROVIDER_TYPE_IDS).toEqual(['ollama', 'lm-studio', 'hope-vllm', 'hope-llama-cpp', 'custom']);
    for (const id of PROVIDER_TYPE_IDS) expect(PROVIDER_TYPES[id].kind).toBe('self-hosted');
  });

  it('only Ollama and LM Studio require a context length at registration (AC-B4)', () => {
    expect(PROVIDER_TYPE_IDS.filter((id) => PROVIDER_TYPES[id].requiresContextLength)).toEqual(['ollama', 'lm-studio']);
  });

  it('every type except Custom has a Runtime tab (AC-F5)', () => {
    expect(PROVIDER_TYPE_IDS.filter((id) => !PROVIDER_TYPES[id].hasRuntime)).toEqual(['custom']);
  });

  it('the legacy engine ids are exactly the engine rows that exist today (OD-2)', () => {
    expect(new Set(LEGACY_ENGINE_PROVIDER_IDS)).toEqual(new Set(['lm-studio', 'lmstudio', 'ollama', 'vllm', 'llama-cpp']));
    expect(DISCOVERABLE_ENGINE_PROVIDER_IDS).toEqual(['ollama', 'lm-studio', 'vllm', 'llama-cpp']);
  });

  it('presents each legacy engine row with its matching type (AC-A7)', () => {
    expect(providerTypeOfLegacyProvider('ollama')).toBe('ollama');
    expect(providerTypeOfLegacyProvider('lm-studio')).toBe('lm-studio');
    expect(providerTypeOfLegacyProvider('lmstudio')).toBe('lm-studio');
    expect(providerTypeOfLegacyProvider('vllm')).toBe('hope-vllm');
    expect(providerTypeOfLegacyProvider('llama-cpp')).toBe('hope-llama-cpp');
    expect(providerTypeOfLegacyProvider('openai')).toBeNull();
    expect(providerTypeOfLegacyProvider('openai-compatible')).toBeNull();
    expect(providerTypeOfLegacyProvider(null)).toBeNull();
  });

  it('isProviderTypeId accepts only declared ids', () => {
    expect(isProviderTypeId('custom')).toBe(true);
    expect(isProviderTypeId('vllm')).toBe(false);
    expect(isProviderTypeId('toString')).toBe(false);
    expect(isProviderTypeId(undefined)).toBe(false);
  });
});
