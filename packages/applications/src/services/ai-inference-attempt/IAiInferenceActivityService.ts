import {
  InferenceActivityProvidersQuery,
  InferenceActivityProvidersResponse,
  InferenceActivitySummaryQuery,
  InferenceActivitySummaryResponse,
  InferenceRequestDetailResponse,
  InferenceRequestPageResponse,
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
  /** Attempts, error rate and p95 per connection over the window. */
  providers(tenantId: string | undefined, query: Omit<InferenceActivityProvidersQuery, 'tenantId'>): Promise<InferenceActivityProvidersResponse>;
}

export const IAiInferenceActivityService = Symbol('IAiInferenceActivityService');
