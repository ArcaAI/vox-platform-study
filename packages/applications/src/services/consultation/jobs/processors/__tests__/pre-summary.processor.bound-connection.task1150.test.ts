/**
 * TASK-1150 AC-13, AC-17, AC-20, AC-23 — the pre-summary job sends the note to the connection its agent
 * is bound to, and walks the chain. The REAL enrichment service runs, with a connection plane that
 * answers by provider NAME with the tenant's DEFAULT row.
 */
import { describe, expect, it, vi } from 'vitest';
import { GUARDRAIL_BLOCKED_PROBLEM_TYPE } from '@arcaai/types';
import { PreSummaryProcessor } from '../pre-summary.processor';
import { TextRequestEnrichmentService } from '../../../../text-request/text-request-enrichment.service';

const TENANT = 'tenant-1';
const DEFAULT_URL = 'https://default.hospital.example.com/v1';
const SIBLING_URL = 'https://sibling.hospital.example.com/v1';
const BACKUP_URL = 'https://backup.hospital.example.com/v1';

const override = (url: string, connection: string) => ({ provider: 'openai-compatible', api_key: `key-${connection}`, funding: 'tenant', base_url: url, connection_id: connection });
const PRIMARY = { provider: 'openai-compatible', model: 'qwen3', deploymentKind: 'SELF_HOSTED', agentSlug: 'clinic', providerOverride: override(SIBLING_URL, 'conn-sibling') };
const providerFailure = () => Object.assign(new Error('provider failed'), { response: { status: 502, data: {} } });

function build(post: ReturnType<typeof vi.fn>, walk: unknown = { selections: [] }) {
  const settings: Record<string, number> = {
    'inference.retry.maxRetries': 3,
    'inference.retry.totalBudgetMs': 300000,
    'inference.retry.live.maxRetries': 1,
    'inference.retry.live.totalBudgetMs': 20000,
  };
  const enrichment = new TextRequestEnrichmentService(
    { get: vi.fn().mockReturnValue(TENANT) } as never,
    { resolveTenantCloudOverrides: vi.fn(async () => ({ overrides: { 'openai-compatible': { api_key: 'key-default', funding: 'tenant', base_url: DEFAULT_URL } } })) } as never,
    { resolveEffective: vi.fn(async (key: string) => ({ value: settings[key] ?? null, sourceScope: 'system' })) } as never,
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
  const call = () =>
    (processor as unknown as { callTextService(assembled: unknown, request: unknown, tenantId: string): Promise<{ summary: string }> }).callTextService(
      { systemPrompt: 'system', userPrompt: 'Chest pain for three days.', hyperparameters: {}, responseFormat: null, resolvedFrom: 'tenant' },
      { options: {} },
      TENANT,
    );
  const bodies = () => post.mock.calls.map((c) => c[1] as Record<string, any>);
  return { call, bodies, harnessPolicyService };
}

const urlOn = (body: Record<string, any>) => body.provider_overrides?.[body.provider]?.base_url;

describe('PreSummaryProcessor — the text call', () => {
  it('sends the body to the bound sibling, not the default row of that provider, on the batch lane', async () => {
    const h = build(vi.fn().mockResolvedValue({ data: { summary: 'S' } }));
    await h.call();
    expect(urlOn(h.bodies()[0])).toBe(SIBLING_URL);
    expect(h.bodies()[0].retry_config).toEqual({ max_retries: 3, total_budget_ms: 300000 });
  });

  it('walks the chain in order, each candidate with its own connection and locality', async () => {
    const walk = {
      selections: [
        { ...PRIMARY, candidateKind: 'fallback-model', providerOverride: override(BACKUP_URL, 'conn-backup') },
        { provider: 'azure-openai', model: 'gpt', deploymentKind: 'CLOUD', candidateKind: 'platform-default', providerOverride: { provider: 'azure-openai', api_key: 'k', funding: 'platform' } },
      ],
      retry: { maxRetries: 3, totalBudgetMs: 300000 },
    };
    const h = build(vi.fn().mockRejectedValueOnce(providerFailure()).mockRejectedValueOnce(providerFailure()).mockResolvedValue({ data: { summary: 'S' } }), walk);
    await expect(h.call()).resolves.toMatchObject({ summary: 'S' });
    expect(h.harnessPolicyService.resolveTextFallbackWalk).toHaveBeenCalledWith(TENANT, 'finalize');
    expect(h.bodies().map((b) => [b.provider, urlOn(b), b.candidate_kind])).toEqual([
      ['openai-compatible', SIBLING_URL, undefined],
      ['openai-compatible', BACKUP_URL, 'fallback-model'],
      ['azure-openai', undefined, 'platform-default'],
    ]);
    expect(h.bodies().map((b) => b.provider_locality)).toEqual([{ 'openai-compatible': 'local' }, { 'openai-compatible': 'local' }, { 'azure-openai': 'cloud' }]);
  });

  it('a guardrail stop is never walked past', async () => {
    const stop = Object.assign(new Error('blocked'), { response: { status: 422, data: { type: GUARDRAIL_BLOCKED_PROBLEM_TYPE } } });
    const h = build(vi.fn().mockRejectedValue(stop), { selections: [{ ...PRIMARY, candidateKind: 'fallback-model', model: 'other' }] });
    await expect(h.call()).rejects.toThrow('Failed to generate pre-summary');
    expect(h.bodies()).toHaveLength(1);
    expect(h.harnessPolicyService.resolveTextFallbackWalk).not.toHaveBeenCalled();
  });

  it('an unreachable TEXT is not a reason to try another model', async () => {
    const h = build(vi.fn().mockRejectedValue(Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })), { selections: [{ ...PRIMARY, candidateKind: 'fallback-model', model: 'other' }] });
    await expect(h.call()).rejects.toThrow('Failed to generate pre-summary');
    expect(h.bodies()).toHaveLength(1);
  });

  it('starts no new candidate once the budget is spent', async () => {
    const h = build(vi.fn().mockRejectedValue(providerFailure()), { selections: [{ ...PRIMARY, candidateKind: 'fallback-model', model: 'other' }], retry: { maxRetries: 3, totalBudgetMs: 0 } });
    await expect(h.call()).rejects.toThrow('Failed to generate pre-summary');
    expect(h.bodies()).toHaveLength(1);
  });
});
