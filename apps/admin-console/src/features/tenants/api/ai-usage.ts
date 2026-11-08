'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';

/** TASK-1166 — the slice of `GET admin/inference-activity/{summary,providers}` the Usage tab reads. */
export interface TenantAiSummary {
  requests: number;
  attempts: number;
  failedRequests: number;
  failurePct: number | null;
  fallbackServedPct: number | null;
  p95LatencyMs: number | null;
}

export interface TenantAiProviderRow {
  connectionId: string | null;
  attempts: number;
  errors: number;
  errorRatePct: number;
  p95LatencyMs: number | null;
}

const DAY_MS = 86_400_000;

/** The last 24 hours, anchored on the minute so the query keys stay stable across renders. */
export function useLast24Hours(): { from: string; to: string } {
  const [anchor] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  return { from: new Date(anchor - DAY_MS).toISOString(), to: new Date(anchor).toISOString() };
}

export function useTenantAiSummary(tenantId: string) {
  const range = useLast24Hours();
  return useQuery({
    queryKey: ['tenants', 'ai-usage', 'summary', tenantId, range],
    queryFn: () => getJson<TenantAiSummary>('admin/inference-activity/summary', { tenantId, ...range }),
    retry: false,
  });
}

export function useTenantAiProviders(tenantId: string) {
  const range = useLast24Hours();
  return useQuery({
    queryKey: ['tenants', 'ai-usage', 'providers', tenantId, range],
    queryFn: () => getJson<{ data: TenantAiProviderRow[] }>('admin/inference-activity/providers', { tenantId, ...range }),
    retry: false,
  });
}
