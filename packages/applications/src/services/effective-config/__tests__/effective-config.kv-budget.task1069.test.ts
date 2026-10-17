// TASK-1069 S2. LM Studio serves its slots from ONE unified KV pool (= `lmStudio.serving.contextLength`,
// 65,536 on the cluster). The live lane's budget (was 72,000 > pool) and the new finalize (user-lane)
// budget are derived from that pool and always sum within it: finalize = floor(pool x fraction),
// live = min(setting, pool - finalize).
import { describe, expect, it, vi } from 'vitest';
import type { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import type { IProviderConnectionService } from '../../ai-provider-connection/IProviderConnectionService';
import { HOPE_SETTINGS_REGISTRY } from '../../settings-registry/registry';
import {
  LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT,
  LM_STUDIO_FINALIZE_KV_FRACTION_KEY,
  LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT,
  LM_STUDIO_SERVING_DEFAULTS,
  lmStudioKvBudgets,
} from '../../settings-registry/descriptors/lmstudio-serving.descriptors';
import { EffectiveConfigService } from '../effective-config.service';

function settingsStub(overrides: Record<string, unknown> = {}) {
  return {
    resolveEffective: vi.fn(async (key: string) => {
      const descriptor = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
      return { key, tier: descriptor.tier, value: key in overrides ? overrides[key] : descriptor.default, sourceScope: 'code-default' };
    }),
  } as unknown as EffectiveSettingsService;
}
const serve = (overrides = {}) =>
  new EffectiveConfigService(settingsStub(overrides), { list: vi.fn(async () => []) } as unknown as IProviderConnectionService).resolveForService('text');

describe('the finalize KV budget descriptor', () => {
  const d = () => HOPE_SETTINGS_REGISTRY.getOrThrow(LM_STUDIO_FINALIZE_KV_FRACTION_KEY);
  it('is a platform-only global-kv number, open-to-default, outside the pod boot plan', () => {
    expect(d().tier).toBe('global-kv');
    expect(d().maxScope).toBe('system');
    expect(d().globalOnly).toBe(true);
    expect(d().failMode).toBe('open-to-default');
    expect(d().default).toBe(LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT);
    expect(Object.keys(LM_STUDIO_SERVING_DEFAULTS)).not.toContain(LM_STUDIO_FINALIZE_KV_FRACTION_KEY);
  });
  it('accepts a fraction from 0.1 to 0.9 only', () => {
    expect(d().validate?.(0.5)).toBeUndefined();
    expect(d().validate?.(0.1)).toBeUndefined();
    expect(d().validate?.(0.9)).toBeUndefined();
    expect(d().validate?.(0.05)).toMatch(/0\.1/);
    expect(d().validate?.(0.95)).toMatch(/0\.9/);
    expect(d().validate?.('0.5')).toMatch(/0\.1/);
  });
});

describe('lmStudioKvBudgets', () => {
  it('splits the pool: finalize = floor(pool x fraction), live = min(setting, remainder)', () => {
    expect(lmStudioKvBudgets(65536, 72000, 0.5)).toEqual({ finalizeKvBudgetTokens: 32768, liveLaneContextTokens: 32768 });
    expect(lmStudioKvBudgets(65536, 10000, 0.5)).toEqual({ finalizeKvBudgetTokens: 32768, liveLaneContextTokens: 10000 });
    expect(lmStudioKvBudgets(65536, 40000, 0.7)).toEqual({ finalizeKvBudgetTokens: 45875, liveLaneContextTokens: 19661 });
  });
  it('always sums within the pool, and the live share is never below 1', () => {
    for (const pool of [8192, 32768, 65536, 131072]) {
      for (const fraction of [0.1, 0.5, 0.9]) {
        const b = lmStudioKvBudgets(pool, 1_000_000, fraction);
        expect(b.finalizeKvBudgetTokens + b.liveLaneContextTokens).toBeLessThanOrEqual(pool);
        expect(b.liveLaneContextTokens).toBeGreaterThanOrEqual(1);
      }
    }
  });
  it('the live default fits the default pool beside the default finalize share', () => {
    const pool = LM_STUDIO_SERVING_DEFAULTS['lmStudio.serving.contextLength'];
    const b = lmStudioKvBudgets(pool, LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT, LM_STUDIO_FINALIZE_KV_FRACTION_DEFAULT);
    expect(LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT).toBeLessThanOrEqual(pool);
    expect(b.liveLaneContextTokens).toBe(LM_STUDIO_LIVE_LANE_CONTEXT_TOKENS_DEFAULT);
  });
});

describe('service=text serves the derived budgets', () => {
  it('serves defaults: pool 65536 -> finalize 32768, live 32768', async () => {
    const r = await serve();
    expect(r.lmStudioServing).toMatchObject({ liveLaneContextTokens: 32768, finalizeKvBudgetTokens: 32768 });
  });
  it('follows the served contextLength (the pool) and clamps a live setting that would not fit', async () => {
    const r = await serve({ 'lmStudio.serving.contextLength': 32768, 'lmStudio.serving.liveLaneContextTokens': 72000 });
    expect(r.lmStudioServing).toMatchObject({ liveLaneContextTokens: 16384, finalizeKvBudgetTokens: 16384 });
  });
  it('follows a platform admin`s fraction', async () => {
    const r = await serve({ [LM_STUDIO_FINALIZE_KV_FRACTION_KEY]: 0.7 });
    expect(r.lmStudioServing).toMatchObject({ finalizeKvBudgetTokens: 45875, liveLaneContextTokens: 19661 });
  });
});
