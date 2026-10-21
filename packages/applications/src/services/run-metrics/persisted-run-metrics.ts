import type { RunMetricsResponse } from './run-metrics.response';

/** The `_metadata.source` tag a prompt-template test run leaves on its `PromptUsageRecord`. */
export const RUN_METRICS_SOURCE_PROMPT_TEST = 'PROMPT_TEST';

const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const stringOrNull = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);

/**
 * What a `PromptUsageRecord` row's `_metadata` says about a test run, read defensively.
 *
 * The blob is opaque JSON that other writers (consultation resolution, seeds) leave empty, so every
 * field is type-checked and anything unrecognised reads as "no metrics" rather than throwing — a
 * "Recent runs" list must render even when one row is odd.
 */
export function readPersistedRunMetrics(metaData: unknown): { source: string | null; runMetrics: RunMetricsResponse | null } {
  if (!metaData || typeof metaData !== 'object') return { source: null, runMetrics: null };
  const blob = metaData as Record<string, unknown>;
  const source = stringOrNull(blob.source);
  const raw = blob.runMetrics;
  if (!raw || typeof raw !== 'object') return { source, runMetrics: null };
  const metrics = raw as Record<string, unknown>;
  const cost = metrics.costEstimate as Record<string, unknown> | null | undefined;
  const amount = cost ? numberOrNull(cost.amount) : null;
  const currency = cost ? stringOrNull(cost.currency) : null;
  return {
    source,
    runMetrics: {
      latencyMs: numberOrNull(metrics.latencyMs),
      ttftMs: numberOrNull(metrics.ttftMs),
      inputTokens: numberOrNull(metrics.inputTokens),
      outputTokens: numberOrNull(metrics.outputTokens),
      costEstimate: amount !== null && currency !== null ? { amount, currency } : null,
      provider: stringOrNull(metrics.provider),
      model: stringOrNull(metrics.model),
    },
  };
}
