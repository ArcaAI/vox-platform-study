/** Percentiles and tallies. Pure. */

export interface LatencySummary {
  count: number;
  p50: number | null;
  p95: number | null;
  max: number | null;
}

/** Nearest-rank percentile. `null` for no data: no measurement is not a latency of zero. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.max(rank, 1) - 1] ?? null;
}

const oneDecimal = (value: number | null): number | null => (value === null ? null : Math.round(value * 10) / 10);

export function summarize(values: readonly number[]): LatencySummary {
  return {
    count: values.length,
    p50: oneDecimal(percentile(values, 50)),
    p95: oneDecimal(percentile(values, 95)),
    max: oneDecimal(values.length === 0 ? null : values.reduce((max, value) => Math.max(max, value), -Infinity)),
  };
}

export function tally(keys: Iterable<string>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}

/** Add one tally into another. */
export function mergeTally(into: Record<string, number>, from: Record<string, number>): void {
  for (const [key, count] of Object.entries(from)) into[key] = (into[key] ?? 0) + count;
}
