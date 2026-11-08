'use client';

import { useQueries } from '@tanstack/react-query';
import { providerConnectionKeys } from '../../api/keys';
import { getActivitySummary, type ActivitySummary, type ActivityWindow } from '../../api/provider-plane';
import type { ProviderConnection } from '../../api/types';

export interface GroupActivity {
  summary: ActivitySummary | null;
  isLoading: boolean;
  isError: boolean;
}

/**
 * The last-24-hours summary of one provider: the gateway summarises per connection, and a provider
 * is one connection per capability, so the per-row summaries are added up (p95 is the worst row's).
 */
export function useGroupActivity(rows: readonly ProviderConnection[], window: ActivityWindow, enabled = true): GroupActivity {
  const ids = rows.map((row) => row.id).filter((id): id is string => Boolean(id));
  const results = useQueries({
    queries: ids.map((connectionId) => ({
      queryKey: providerConnectionKeys.activitySummary({ ...window, connectionId }),
      queryFn: () => getActivitySummary({ ...window, connectionId }),
      enabled,
    })),
  });
  const summaries = results.map((result) => result.data).filter((data): data is ActivitySummary => data !== undefined);
  if (summaries.length === 0) return { summary: null, isLoading: results.some((result) => result.isLoading), isError: results.some((result) => result.isError) };

  const first = summaries[0]!;
  const requests = summaries.reduce((total, item) => total + item.requests, 0);
  const attempts = summaries.reduce((total, item) => total + item.attempts, 0);
  const failedRequests = summaries.reduce((total, item) => total + item.failedRequests, 0);
  const served = summaries.reduce((total, item) => total + (item.requests - item.failedRequests), 0);
  const fallback = summaries.reduce((total, item) => total + item.buckets.reduce((sum, bucket) => sum + bucket.fallbackServed, 0), 0);
  const p95s = summaries.map((item) => item.p95LatencyMs).filter((value): value is number => value !== null);
  const buckets = first.buckets.map((bucket, index) => ({
    bucketStart: bucket.bucketStart,
    requests: summaries.reduce((total, item) => total + (item.buckets[index]?.requests ?? 0), 0),
    attempts: summaries.reduce((total, item) => total + (item.buckets[index]?.attempts ?? 0), 0),
    failedRequests: summaries.reduce((total, item) => total + (item.buckets[index]?.failedRequests ?? 0), 0),
    fallbackServed: summaries.reduce((total, item) => total + (item.buckets[index]?.fallbackServed ?? 0), 0),
  }));
  const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
  return {
    summary: {
      from: first.from,
      to: first.to,
      bucketSeconds: first.bucketSeconds,
      requests,
      attempts,
      failedRequests,
      failurePct: pct(failedRequests, requests),
      fallbackServedPct: pct(fallback, served),
      p95LatencyMs: p95s.length > 0 ? Math.max(...p95s) : null,
      buckets,
    },
    isLoading: results.some((result) => result.isLoading),
    isError: results.some((result) => result.isError),
  };
}
