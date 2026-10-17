// `lmStudio.serving.liveLaneContextTokens`: the estimated prompt tokens (UTF-8 bytes / 2, the
// unit of `agentic.context.realtimePrompt.maxTokens`) the live generations in flight may hold
// before a live generation stops borrowing idle user-lane permits. A permit is a decode slot, not
// context: LM Studio's slots share ONE KV cache (65,536 tokens for gemma on the cluster), and on
// 2026-10-13 three ~18k-token live flushes on borrowed permits beside three pre-summaries
// overflowed it. Platform-only `global-kv`, default 32768 (TASK-1069: was 72000 > the 65,536 KV pool; served clamped to pool - finalize budget), served
// to text as `lmStudioServing.liveLaneContextTokens`.
import { describe, expect, it, vi } from 'vitest';
import type { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import type { IProviderConnectionService } from '../../ai-provider-connection/IProviderConnectionService';
import { HOPE_SETTINGS_REGISTRY } from '../../settings-registry/registry';
import { AGENTIC_CONTEXT_DEFAULTS } from '../../settings-registry/descriptors/agentic-context.descriptors';
import {
  LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT,
  LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_KEY,
  LM_STUDIO_SERVING_DEFAULTS,
} from '../../settings-registry/descriptors/lmstudio-serving.descriptors';
import { EffectiveConfigService } from '../effective-config.service';

const KEY = 'lmStudio.serving.liveLaneContextTokens';

function settingsStub(overrides: Record<string, unknown> = {}) {
  return {
    resolveEffective: vi.fn(async (key: string) => {
      const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
      return {
        key,
        tier: descriptor.tier,
        value: key in overrides ? overrides[key] : descriptor.default,
        sourceScope: key in overrides ? 'system' : 'code-default',
      };
    }),
  } as unknown as EffectiveSettingsService;
}

function serviceWith(settings: EffectiveSettingsService): EffectiveConfigService {
  const connections = { list: vi.fn(async () => []) } as unknown as IProviderConnectionService;
  return new EffectiveConfigService(settings, connections);
}

describe('the live-lane context descriptor', () => {
  it('is registered as a platform-only global-kv number, open-to-default', () => {
    expect(LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_KEY).toBe(KEY);
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(KEY);
    expect(d.tier).toBe('global-kv');
    expect(d.dataType).toBe('number');
    expect(d.default).toBe(LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT);
    expect(d.maxScope).toBe('system');
    expect(d.globalOnly).toBe(true);
    expect(d.failMode).toBe('open-to-default');
    expect(d.description).toMatch(/realtimePrompt\.maxTokens/);
  });

  it('defaults to half the KV pool, and holds at least one full-budget live prompt', () => {
    expect(LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT).toBe(LM_STUDIO_SERVING_DEFAULTS['lmStudio.serving.contextLength'] / 2);
    expect(LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT).toBeGreaterThanOrEqual(AGENTIC_CONTEXT_DEFAULTS['realtimePrompt.maxTokens']);
  });

  it('accepts whole token counts from 1000 to 1048576 and refuses anything else', () => {
    const validate = (value: unknown) => HOPE_SETTINGS_REGISTRY.getOrThrow(KEY).validate?.(value);
    expect(validate(1000)).toBeUndefined();
    expect(validate(72000)).toBeUndefined();
    expect(validate(1048576)).toBeUndefined();
    expect(validate(999)).toMatch(/whole number/);
    expect(validate(1048577)).toMatch(/whole number/);
    expect(validate(1.5)).toMatch(/whole number/);
    expect(validate('72000')).toMatch(/whole number/);
  });

  it('is not one of the LM Studio pod`s boot-plan keys', () => {
    expect(Object.keys(LM_STUDIO_SERVING_DEFAULTS)).not.toContain(KEY);
  });
});

describe('service=text: the live-lane context budget is served', () => {
  it('serves the default beside the other live-lane values', async () => {
    const response = await serviceWith(settingsStub()).resolveForService('text');
    expect(response.lmStudioServing).toMatchObject({ parallel: 8, liveLaneSlots: 2, liveLaneContextTokens: 32768 });
  });

  it('serves a platform admin`s stored value', async () => {
    const response = await serviceWith(settingsStub({ [KEY]: 20000 })).resolveForService('text');
    expect(response.lmStudioServing).toMatchObject({ liveLaneContextTokens: 20000 });
  });

  it('falls back to the default when the row is unresolved', async () => {
    const response = await serviceWith(settingsStub({ [KEY]: null })).resolveForService('text');
    expect(response.lmStudioServing).toMatchObject({ liveLaneContextTokens: 32768 });
  });

  it('is not part of the LM Studio pod`s boot plan', async () => {
    const response = await serviceWith(settingsStub()).resolveForService('lmstudio');
    expect(response.lmStudioServing).not.toHaveProperty('liveLaneContextTokens');
  });
});
