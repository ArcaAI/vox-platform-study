/** TASK-1169 AC-25 — the pre-summary job rethrows a platform-defaults-off stop unchanged. */
import { describe, expect, it, vi } from 'vitest';
import { PreSummaryProcessor } from '../pre-summary.processor';
import { PlatformDefaultsOffException } from '../../../../agent';
import { TextRequestEnrichmentService } from '../../../../text-request/text-request-enrichment.service';

const TENANT = 'tenant-1';
const PRIMARY = { provider: 'openai-compatible', model: 'qwen3', deploymentKind: 'SELF_HOSTED', agentSlug: 'clinic' };
const providerFailure = () => Object.assign(new Error('provider failed'), { response: { status: 502, data: {} } });

function build(walk: unknown) {
  const post = vi.fn().mockRejectedValue(providerFailure());
  const enrichment = new TextRequestEnrichmentService(
    { get: vi.fn().mockReturnValue(TENANT) } as never,
    { resolveTenantCloudOverrides: vi.fn(async () => ({ overrides: {} })) } as never,
    { resolveEffective: vi.fn(async () => ({ value: null, sourceScope: 'system' })) } as never,
  );
  const harnessPolicyService = { resolveTextSelection: vi.fn(async () => PRIMARY), resolveTextFallbackWalk: vi.fn(async () => walk) };
  const processor = new PreSummaryProcessor(
    { notifyProgress: vi.fn(), notifyComplete: vi.fn(), notifyFailed: vi.fn() } as never,
    {} as never,
    {} as never,
    { axiosRef: { post } } as never,
    { get: vi.fn(() => 'http://text.test') } as never,
    {} as never,
    {} as never,
    { recordTextCallDuration: vi.fn() } as never,
    { run: vi.fn(), set: vi.fn(), get: vi.fn() } as never,
    undefined,
    harnessPolicyService as never,
    undefined,
    undefined,
    enrichment as never,
  );
  return () =>
    (processor as unknown as { callTextService(a: unknown, r: unknown, t: string): Promise<unknown> }).callTextService(
      { systemPrompt: 's', userPrompt: 'u', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' },
      { options: {} },
      TENANT,
    );
}

describe('PreSummaryProcessor — platform defaults off', () => {
  it('rethrows PlatformDefaultsOffException instead of the generic failure', async () => {
    const call = build({ selections: [{ ...PRIMARY, model: 'other', candidateKind: 'fallback-model' }], platformDefaultsOff: true });
    const error = await call().catch((e) => e);
    expect(error).toBeInstanceOf(PlatformDefaultsOffException);
  });

  it('keeps the generic failure when the walk is not flagged', async () => {
    const call = build({ selections: [{ ...PRIMARY, model: 'other', candidateKind: 'fallback-model' }] });
    await expect(call()).rejects.toThrow('Failed to generate pre-summary');
  });
});
