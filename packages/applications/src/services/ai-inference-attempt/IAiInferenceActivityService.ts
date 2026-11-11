import { InferenceActivityBreakdownQuery } from './dto/inference-activity-breakdown.dto';
import { InferenceActivityBreakdownResponse } from './dto/inference-activity-breakdown.response.dto';
import {
  InferenceActivityProvidersQuery,
  InferenceActivityProvidersResponse,
  InferenceActivitySummaryQuery,
  InferenceActivitySummaryResponse,
  InferenceAttemptActivityPageResponse,
  InferenceRequestDetailResponse,
  InferenceRequestPageResponse,
  ListInferenceAttemptsActivityQuery,
  ListInferenceRequestsQuery,
} from './dto/inference-activity.dto';

/**
 * The inference activity read plane (TASK-1166 AC-D1…D6). Every method takes the RESOLVED scope:
 * `undefined` reads every tenant (a platform admin with no working tenant), a tenant id reads that
 * tenant only and is a 404 when the tenant does not exist.
 */
export interface IAiInferenceActivityService {
  /** One row per request, newest first, keyset paginated. */
  listRequests(tenantId: string | undefined, query: Omit<ListInferenceRequestsQuery, 'tenantId'>): Promise<InferenceRequestPageResponse>;
  /** One request's attempts, tier by tier. */
  getRequest(tenantId: string | undefined, requestId: string): Promise<InferenceRequestDetailResponse>;
  /** Totals, rates, p95 and time buckets over the window. */
  summary(tenantId: string | undefined, query: Omit<InferenceActivitySummaryQuery, 'tenantId'>): Promise<InferenceActivitySummaryResponse>;
  /** TASK-1166 L3 — attempts, newest first, keyset paginated (the Attempts tab). */
  listAttempts(
    tenantId: string | undefined,
    query: Omit<ListInferenceAttemptsActivityQuery, 'tenantId'>,
  ): Promise<InferenceAttemptActivityPageResponse>;
  /** TASK-1178 C-3 — requests, failures, p95 and estimated GPU time per service, model, operation or tenant (top 8 + Other). */
  breakdown(tenantId: string | undefined, query: Omit<InferenceActivityBreakdownQuery, 'tenantId'>): Promise<InferenceActivityBreakdownResponse>;
  /** Attempts, error rate, p95 and persisted health per connection over the window. */
  providers(tenantId: string | undefined, query: Omit<InferenceActivityProvidersQuery, 'tenantId'>): Promise<InferenceActivityProvidersResponse>;
}

export const IAiInferenceActivityService = Symbol('IAiInferenceActivityService');
