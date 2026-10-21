import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { AiCapability, AiUsageUnit } from '@arcaai/domains';

import { parseTextUsageDetail, toLedgerProvider } from '../consultation/summary/text-usage';
import { IPriceBookService } from '../priceBook/IPriceBookService';
import { computeCostMicros } from '../priceBook/price-book.resolution';
import { RunMetricsResponse } from './run-metrics.response';

/** What {@link RunMetricsService.measure} needs. Every field but the tenant may be unknown. */
export interface RunMetricsInput {
  tenantId: string;
  /** TEXT's own provider key — translated to the ledger slug before the price lookup. */
  provider: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  ttftMs: number | null;
  /** When the work happened — the price in force then applies. Defaults to now. */
  occurredAt?: Date;
}

const MICROS_PER_UNIT = 1_000_000;

/**
 * Server-measured test-run metrics (TASK-1083).
 *
 * One place composes the seven numbers a console shows for a prompt or agent test run, so the
 * prompt bench, the draft-agent bench and the published-agent invocation agree on what "latency"
 * and "cost estimate" mean. Timing comes from the TEXT service's own clock; cost is the COST-plane
 * price book (the same rates the usage ledger stamps), so this screen and the consumption-cost
 * screen cannot disagree about a run.
 *
 * RATING FAILS OPEN. A missing price row, an unwired price book or a throwing lookup yields
 * `costEstimate: null` and the measured numbers still come back: metrics decorate a result that is
 * already committed, so they must never fail it.
 */
@Injectable()
export class RunMetricsService {
  private readonly logger = new Logger(RunMetricsService.name);

  constructor(@Optional() @Inject(IPriceBookService) private readonly priceBook?: IPriceBookService) {}

  /**
   * Metrics for a run whose TEXT usage block is on hand. `rawUsageDetail` is the block exactly as
   * TEXT sent it (the task's `usage_detail`, or a terminal frame's `usage`); when it is absent or
   * unreadable, `fallback` supplies what a bare `TaskResponse` carries (provider, model, counts).
   */
  async measureFromTextUsage(
    tenantId: string,
    rawUsageDetail: unknown,
    fallback: Partial<Omit<RunMetricsInput, 'tenantId'>> = {},
  ): Promise<RunMetricsResponse> {
    const detail = parseTextUsageDetail(rawUsageDetail);
    if (!detail)
      return this.measure({
        provider: null,
        model: null,
        inputTokens: null,
        outputTokens: null,
        latencyMs: null,
        ttftMs: null,
        ...fallback,
        tenantId,
      });
    return this.measure({
      tenantId,
      provider: detail.textProvider || fallback.provider || null,
      model: detail.model || fallback.model || null,
      inputTokens: detail.promptTokens,
      outputTokens: detail.completionTokens,
      latencyMs: detail.totalMs ?? fallback.latencyMs ?? null,
      ttftMs: detail.ttftMs ?? null,
      occurredAt: detail.occurredAt,
    });
  }

  async measure(input: RunMetricsInput): Promise<RunMetricsResponse> {
    return {
      latencyMs: input.latencyMs,
      ttftMs: input.ttftMs,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      costEstimate: await this.estimateCost(input),
      provider: input.provider,
      model: input.model,
    };
  }

  private async estimateCost(input: RunMetricsInput): Promise<RunMetricsResponse['costEstimate']> {
    if (!this.priceBook) return null;
    const lines = [
      { unit: AiUsageUnit.INPUT_TOKEN, quantity: input.inputTokens ?? 0 },
      { unit: AiUsageUnit.OUTPUT_TOKEN, quantity: input.outputTokens ?? 0 },
    ].filter((line) => line.quantity > 0);
    // A run that reported no tokens consumed nothing to rate; "free" would be a claim, so null.
    if (lines.length === 0) return null;

    try {
      const provider = input.provider ? toLedgerProvider(input.provider) : null;
      let totalMicros = 0n;
      let currency: string | null = null;
      for (const line of lines) {
        const price = await this.priceBook.resolveCostPrice({
          tenantId: input.tenantId,
          capability: AiCapability.LLM,
          unit: line.unit,
          occurredAt: input.occurredAt ?? new Date(),
          provider,
          model: input.model,
        });
        // One unpriced unit makes the whole figure an under-count, which is worse than none.
        if (!price) return null;
        totalMicros += computeCostMicros(line.quantity, price.unitPriceMicros);
        currency ??= price.currency;
      }
      return { amount: Number(totalMicros) / MICROS_PER_UNIT, currency: currency ?? 'USD' };
    } catch (error) {
      this.logger.warn({
        message: 'Run cost estimate unavailable; returning the measured metrics without one',
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }
}
