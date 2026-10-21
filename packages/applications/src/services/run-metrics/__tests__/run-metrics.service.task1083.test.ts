/**
 * TASK-1083 — server-measured metrics for a test run: latency, time to first token, tokens, a
 * price-book cost ESTIMATE, provider and model.
 *
 * The contract worth pinning is what the numbers are NOT: cost is `null` (never 0) when the price
 * book has no row for a unit the run consumed, rating never throws into the caller's write, and the
 * result carries only these seven keys — no prompt, output or id that could hold PHI.
 */
import { AiCapability, AiUsageUnit } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RunMetricsService } from '../run-metrics.service';

const TENANT = 'tenant-1';

const price = (unitPriceMicros: bigint) => ({ priceBookId: 'pb-1', unitPriceMicros, bookVersion: 'v1', currency: 'USD' });

function makePriceBook(rates: Partial<Record<AiUsageUnit, bigint | null>>) {
  return {
    resolveCostPrice: vi.fn(async (input: { unit: AiUsageUnit }) => {
      const rate = rates[input.unit];
      return rate === undefined || rate === null ? null : price(rate);
    }),
  };
}

const usageBlock = (overrides: Record<string, unknown> = {}) => ({
  task_id: 'task-1',
  provider: 'azure-openai',
  model: 'gpt-4o',
  endpoint_kind: 'openai.chat',
  occurred_at: '2026-10-21T10:00:00.000Z',
  prompt_tokens: 1000,
  completion_tokens: 200,
  total_ms: 3200,
  ttft_ms: 410,
  ...overrides,
});

beforeEach(() => vi.clearAllMocks());

describe('RunMetricsService.measureFromTextUsage (TASK-1083)', () => {
  it('reports the server latency, ttft, tokens, provider and model off TEXT`s own usage block', async () => {
    const service = new RunMetricsService(makePriceBook({}) as never);

    const metrics = await service.measureFromTextUsage(TENANT, usageBlock());

    expect(metrics).toMatchObject({
      latencyMs: 3200,
      ttftMs: 410,
      inputTokens: 1000,
      outputTokens: 200,
      provider: 'azure-openai',
      model: 'gpt-4o',
    });
  });

  it('prices input and output tokens from the COST plane under the LLM capability, keyed by the LEDGER provider slug', async () => {
    const priceBook = makePriceBook({ [AiUsageUnit.INPUT_TOKEN]: 3n, [AiUsageUnit.OUTPUT_TOKEN]: 15n });
    const service = new RunMetricsService(priceBook as never);

    const metrics = await service.measureFromTextUsage(TENANT, usageBlock());

    // 1000 x 3 + 200 x 15 = 6000 micros = 0.006 USD
    expect(metrics.costEstimate).toEqual({ amount: 0.006, currency: 'USD' });
    expect(priceBook.resolveCostPrice).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, capability: AiCapability.LLM, unit: AiUsageUnit.INPUT_TOKEN, provider: 'azure', model: 'gpt-4o' }),
    );
  });

  it('is null — never zero — when a unit the run consumed has no price row', async () => {
    const service = new RunMetricsService(makePriceBook({ [AiUsageUnit.INPUT_TOKEN]: 3n }) as never);

    const metrics = await service.measureFromTextUsage(TENANT, usageBlock());

    expect(metrics.costEstimate).toBeNull();
  });

  it('does not need a price for a unit the run did not consume', async () => {
    const service = new RunMetricsService(makePriceBook({ [AiUsageUnit.INPUT_TOKEN]: 3n }) as never);

    const metrics = await service.measureFromTextUsage(TENANT, usageBlock({ completion_tokens: 0 }));

    expect(metrics.costEstimate).toEqual({ amount: 0.003, currency: 'USD' });
  });

  it('keeps a legitimate zero price as a zero estimate', async () => {
    const service = new RunMetricsService(makePriceBook({ [AiUsageUnit.INPUT_TOKEN]: 0n, [AiUsageUnit.OUTPUT_TOKEN]: 0n }) as never);

    const metrics = await service.measureFromTextUsage(TENANT, usageBlock({ provider: 'lm-studio' }));

    expect(metrics.costEstimate).toEqual({ amount: 0, currency: 'USD' });
  });

  it('is null when no price book is wired or rating throws, and still reports the measured numbers', async () => {
    const unwired = await new RunMetricsService(undefined as never).measureFromTextUsage(TENANT, usageBlock());
    expect(unwired.costEstimate).toBeNull();
    expect(unwired.latencyMs).toBe(3200);

    const failing = { resolveCostPrice: vi.fn().mockRejectedValue(new Error('db down')) };
    const failed = await new RunMetricsService(failing as never).measureFromTextUsage(TENANT, usageBlock());
    expect(failed.costEstimate).toBeNull();
    expect(failed.inputTokens).toBe(1000);
  });

  it('leaves ttft null for a blocking generation that measured none', async () => {
    const service = new RunMetricsService(makePriceBook({}) as never);

    const metrics = await service.measureFromTextUsage(TENANT, usageBlock({ ttft_ms: undefined }));

    expect(metrics.ttftMs).toBeNull();
  });

  it('falls back to bare counts when TEXT sent no usage block, with unmeasured timing as null', async () => {
    const service = new RunMetricsService(makePriceBook({ [AiUsageUnit.INPUT_TOKEN]: 2n, [AiUsageUnit.OUTPUT_TOKEN]: 4n }) as never);

    const metrics = await service.measureFromTextUsage(TENANT, null, { provider: 'lm-studio', model: 'medgemma', inputTokens: 10, outputTokens: 5 });

    expect(metrics).toEqual({
      latencyMs: null,
      ttftMs: null,
      inputTokens: 10,
      outputTokens: 5,
      costEstimate: { amount: 0.00004, currency: 'USD' },
      provider: 'lm-studio',
      model: 'medgemma',
    });
  });

  it('carries only the seven metric keys — nothing that could hold PHI', async () => {
    const service = new RunMetricsService(makePriceBook({}) as never);

    const metrics = await service.measureFromTextUsage(TENANT, usageBlock({ raw: { secret: 'patient text' }, task_id: 'task-9', request_id: 'req-9' }));

    expect(Object.keys(metrics).sort()).toEqual(['costEstimate', 'inputTokens', 'latencyMs', 'model', 'outputTokens', 'provider', 'ttftMs']);
  });
});

describe('RunMetricsService.measure (caller-measured latency, blocking invocation)', () => {
  it('uses the supplied latency and counts', async () => {
    const service = new RunMetricsService(makePriceBook({ [AiUsageUnit.INPUT_TOKEN]: 1n, [AiUsageUnit.OUTPUT_TOKEN]: 1n }) as never);

    const metrics = await service.measure({ tenantId: TENANT, provider: 'openai', model: 'gpt-5', inputTokens: 100, outputTokens: 50, latencyMs: 1800, ttftMs: null });

    expect(metrics).toMatchObject({ latencyMs: 1800, ttftMs: null, inputTokens: 100, outputTokens: 50, costEstimate: { amount: 0.00015, currency: 'USD' } });
  });

  it('prices nothing when the run reported no tokens at all', async () => {
    const priceBook = makePriceBook({ [AiUsageUnit.INPUT_TOKEN]: 1n });
    const service = new RunMetricsService(priceBook as never);

    const metrics = await service.measure({ tenantId: TENANT, provider: 'openai', model: 'gpt-5', inputTokens: null, outputTokens: null, latencyMs: 10, ttftMs: null });

    expect(metrics.costEstimate).toBeNull();
    expect(priceBook.resolveCostPrice).not.toHaveBeenCalled();
  });
});
