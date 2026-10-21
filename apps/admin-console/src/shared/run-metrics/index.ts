/**
 * Server-measured run metrics (TASK-1083) — the wire shape and the formatters every test-run
 * surface shares (prompt templates, Agent Studio). Mirrors `RunMetricsResponse` in
 * `packages/applications/src/services/run-metrics`.
 *
 * Every value is measured or looked up by the platform, never by this browser; `null` means the
 * server could not measure it and is rendered as "left out", never as 0. Cost is a price-book
 * ESTIMATE and is always labelled so.
 */

const EM_DASH = '—';

export interface RunCostEstimate {
  /** Whole currency units (not micros). */
  amount: number;
  currency: string;
}

export interface RunMetrics {
  latencyMs: number | null;
  ttftMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costEstimate: RunCostEstimate | null;
  provider: string | null;
  model: string | null;
}

/** True when the server measured at least one value. */
export function hasRunMetrics(metrics: RunMetrics | null | undefined): metrics is RunMetrics {
  if (!metrics) return false;
  return (
    metrics.latencyMs !== null ||
    metrics.ttftMs !== null ||
    metrics.inputTokens !== null ||
    metrics.outputTokens !== null ||
    metrics.costEstimate !== null ||
    metrics.provider !== null ||
    metrics.model !== null
  );
}

/** "850 ms" / "2.4 s". */
export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return EM_DASH;
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/**
 * "≈ $0.0042". Rated costs are often fractions of a cent, so the precision follows the amount
 * (never fewer than two decimals); the "≈" is part of the string so no caller can show it bare.
 */
export function formatCostEstimate(estimate: RunCostEstimate | null | undefined): string {
  if (!estimate) return EM_DASH;
  try {
    const formatted = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: estimate.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    }).format(estimate.amount);
    return `≈ ${formatted}`;
  } catch {
    return `≈ ${estimate.amount} ${estimate.currency}`;
  }
}

const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

/**
 * Read a metrics object off an SSE frame, defensively. A frame that is not a metrics object (or a
 * gateway that predates the field) reads as `null` — the caller then keeps what the browser measured.
 */
export function parseRunMetrics(value: unknown): RunMetrics | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const cost = raw.costEstimate as Record<string, unknown> | null | undefined;
  const amount = cost ? numberOrNull(cost.amount) : null;
  const currency = cost ? stringOrNull(cost.currency) : null;
  const metrics: RunMetrics = {
    latencyMs: numberOrNull(raw.latencyMs),
    ttftMs: numberOrNull(raw.ttftMs),
    inputTokens: numberOrNull(raw.inputTokens),
    outputTokens: numberOrNull(raw.outputTokens),
    costEstimate: amount !== null && currency !== null ? { amount, currency } : null,
    provider: stringOrNull(raw.provider),
    model: stringOrNull(raw.model),
  };
  return hasRunMetrics(metrics) ? metrics : null;
}
