/**
 * TASK-1166 W3-M1 — wire types for the inference activity read plane. Hand-declared to mirror
 * `packages/applications/src/services/ai-inference-attempt/dto/inference-activity.dto.ts`.
 */

export interface InferenceRequest {
  tenantId: string;
  tenantName: string | null;
  requestId: string;
  startedAt: string;
  service: string;
  operation: string;
  /** `ok | error | timeout | cancelled` — `ok` when any attempt succeeded, else the last attempt's. */
  status: string;
  /** `primary | fallback-agent | fallback-model | tenant-default | platform-default` of the last ok attempt. */
  servingTier: string | null;
  servingTierIndex: number | null;
  attemptCount: number;
  totalLatencyMs: number;
  provider: string | null;
  connectionId: string | null;
  model: string | null;
}

export interface InferenceRequestPage {
  data: InferenceRequest[];
  nextCursor: string | null;
  hasMore: boolean;
  limit: number;
}

export interface InferenceAttemptCompute {
  cpuSeconds: number | null;
  cpuSource: string | null;
  gpuSeconds: number | null;
  gpuSource: string | null;
  memoryMb: number | null;
  memorySource: string | null;
}

export interface InferenceRequestAttempt {
  id: string;
  attempt: number;
  startedAt: string;
  status: string;
  errorClass: string | null;
  httpStatus: number | null;
  queueMs: number | null;
  ttftMs: number | null;
  totalMs: number | null;
  locality: string | null;
  pseudonymized: boolean | null;
  deployment: string | null;
  fundingTier: string | null;
  endpointHost: string | null;
  traceId: string | null;
  compute: InferenceAttemptCompute;
}

export interface InferenceRequestTier {
  tier: number;
  candidateKind: string;
  provider: string;
  connectionId: string | null;
  model: string | null;
  retries: number;
  attempts: InferenceRequestAttempt[];
}

export interface InferenceRequestDetail extends InferenceRequest {
  tiers: InferenceRequestTier[];
}

export interface InferenceActivityBucket {
  bucketStart: string;
  requests: number;
  attempts: number;
  failedRequests: number;
  fallbackServed: number;
  p95LatencyMs: number | null;
}

export interface InferenceActivitySummary {
  from: string;
  to: string;
  bucketSeconds: number;
  requests: number;
  attempts: number;
  failedRequests: number;
  failurePct: number | null;
  fallbackServedPct: number | null;
  p95LatencyMs: number | null;
  buckets: InferenceActivityBucket[];
}

export interface InferenceActivityProvider {
  connectionId: string | null;
  provider: string;
  service: string | null;
  slug: string | null;
  name: string | null;
  kind: 'built-in' | 'tenant';
  tenantId: string | null;
  tenantName: string | null;
  attempts: number;
  errors: number;
  errorRatePct: number;
  p95LatencyMs: number | null;
}

export interface InferenceActivityProviders {
  from: string;
  to: string;
  data: InferenceActivityProvider[];
  truncated: boolean;
}

/** Window + scope every read takes. `from` and `to` are ISO instants; the window is at most 7 days. */
export interface ActivityWindow {
  tenantId?: string;
  from: string;
  to: string;
}

export interface RequestFilters extends ActivityWindow {
  provider?: string;
  connectionId?: string;
  model?: string;
  service?: string;
  tier?: string;
  status?: string;
}
