/**
 * TASK-1150 (OD-5, OD-6, AC-27) — every gateway → TEXT body states how hard it is tried, per lane,
 * and which candidate of the chain it is. Neither is a caller's to choose.
 */
import { describe, expect, it, vi } from 'vitest';
import { TextRequestEnrichmentService } from '../text-request-enrichment.service';

const VALUES: Record<string, number> = {
  'inference.retry.maxRetries': 3,
  'inference.retry.totalBudgetMs': 600000,
  'inference.retry.live.maxRetries': 1,
  'inference.retry.live.totalBudgetMs': 8000,
};

function make(settings: unknown = { resolveEffective: vi.fn(async (key: string) => ({ value: VALUES[key] })) }) {
  const cls = { get: vi.fn(() => 'tenant-1') };
  return new TextRequestEnrichmentService(cls as never, undefined, settings as never);
}

describe('TextRequestEnrichmentService — retry_config', () => {
  it('a live call carries the live lane', async () => {
    const body = await make().applyEgressSafety({ provider: 'p' } as Record<string, unknown>, { phase: 'live' });
    expect(body.retry_config).toEqual({ max_retries: 1, total_budget_ms: 8000 });
  });

  it('anything else carries the batch lane', async () => {
    const body = await make().applyEgressSafety({ provider: 'p' } as Record<string, unknown>, { phase: 'finalize' });
    expect(body.retry_config).toEqual({ max_retries: 3, total_budget_ms: 600000 });
  });

  it('reads the settings for the request tenant', async () => {
    const settings = { resolveEffective: vi.fn(async (key: string) => ({ value: VALUES[key] })) };
    await make(settings).applyEgressSafety({} as Record<string, unknown>, {});
    expect(settings.resolveEffective).toHaveBeenCalledWith('inference.retry.maxRetries', { tenantId: 'tenant-1' });
  });

  it('discards a caller-supplied retry_config, even when the settings cannot be read', async () => {
    const body = await make({ resolveEffective: vi.fn().mockRejectedValue(new Error('down')) }).applyEgressSafety(
      { retry_config: { max_retries: 99 } } as Record<string, unknown>,
      {},
    );
    expect(body).not.toHaveProperty('retry_config');
  });

  it('an unwired settings service states nothing, which leaves apps/text its own default', async () => {
    const body = await make(null).applyEgressSafety({} as Record<string, unknown>, {});
    expect(body).not.toHaveProperty('retry_config');
  });
});

describe('TextRequestEnrichmentService — the attempt-row seam (AC-28)', () => {
  it('states which candidate this call is, and its tier', async () => {
    const body = await make().applyEgressSafety({} as Record<string, unknown>, { candidateKind: 'platform-default' });
    expect(body).toMatchObject({ candidate_kind: 'platform-default', candidate_tier: 3 });
  });

  it('a caller cannot state it for itself', async () => {
    const body = await make().applyEgressSafety({ candidate_kind: 'forged', candidate_tier: 9 } as Record<string, unknown>, {});
    expect(body).not.toHaveProperty('candidate_kind');
    expect(body).not.toHaveProperty('candidate_tier');
  });
});
