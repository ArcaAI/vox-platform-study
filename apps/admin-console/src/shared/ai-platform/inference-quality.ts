'use client';

/**
 * TASK-1188 G3 / H6 — latency and errors per provider (from the per-call attempt record) and the tenant's BYO calls
 * with their guardrail verdicts. Two sources share one shape: the caller's own tenant (`tenants/me/*`) and the
 * platform admin's view (`admin/usage/*`, a named tenant or, without one, the working tenant / every tenant).
 * Wire shapes mirror `inference-quality.response.ts`. Ids and numbers only, never content.
 */

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';

export type InferenceQualitySource = { scope: 'me' } | { scope: 'admin'; tenantId?: string };

export interface ProviderLatencyRow {
  tenantId: string;
  provider: string;
  attempts: number;
  errors: number;
  errorRatePct: number | null;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  p50TtftMs: number | null;
  p95TtftMs: number | null;
}

export interface ProviderLatencyPage {
  from: string;
  to: string;
  rows: ProviderLatencyRow[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

export type GuardrailDecision = 'ALLOW' | 'WARN' | 'BLOCK' | 'UNVERIFIED';

export interface ByoActivityItem {
  id: string;
  requestId: string;
  startedAt: string;
  service: string;
  operation: string;
  provider: string;
  connectionId: string | null;
  model: string | null;
  agentSlug: string | null;
  deployment: string | null;
  locality: string | null;
  status: string;
  errorClass: string | null;
  totalMs: number | null;
  ttftMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  requestBytes: number | null;
  responseBytes: number | null;
  cpuSeconds: number | null;
  inboundDecision: string | null;
  outboundDecision: string | null;
  evaluationIds: string[];
}

export interface ByoActivityPage {
  from: string;
  to: string;
  data: ByoActivityItem[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

export const LATENCY_PAGE_SIZE = 50;
const BYO_PAGE_SIZE = 25;

const sourceKey = (source: InferenceQualitySource) => (source.scope === 'me' ? ['me'] : ['admin', source.tenantId ?? 'scope']);

export function getProviderLatency(source: InferenceQualitySource, offset = 0): Promise<ProviderLatencyPage> {
  if (source.scope === 'me') return getJson('tenants/me/usage-latency');
  return getJson('admin/usage/provider-latency', { tenantId: source.tenantId, limit: LATENCY_PAGE_SIZE, offset });
}

export function getByoActivity(source: InferenceQualitySource, cursor?: string): Promise<ByoActivityPage> {
  const page = { limit: BYO_PAGE_SIZE, cursor };
  if (source.scope === 'me') return getJson('tenants/me/byo-activity', page);
  return getJson('admin/usage/byo-activity', { tenantId: source.tenantId, ...page });
}

/** The last 7 days (the gateway's default window), one page at `offset`. */
export function useProviderLatency(source: InferenceQualitySource, offset = 0, enabled = true) {
  return useQuery({
    queryKey: ['inference-quality', 'latency', ...sourceKey(source), offset] as const,
    queryFn: () => getProviderLatency(source, offset),
    enabled,
    retry: false,
  });
}

/** Newest first, keyset-paginated: `fetchNextPage` follows `nextCursor`. */
export function useByoActivity(source: InferenceQualitySource, enabled = true) {
  return useInfiniteQuery({
    queryKey: ['inference-quality', 'byo-activity', ...sourceKey(source)] as const,
    queryFn: ({ pageParam }) => getByoActivity(source, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.hasMore && last.nextCursor ? last.nextCursor : undefined),
    enabled,
    retry: false,
  });
}
