import { getJson } from '@/shared/api';
import type { ActivityWindow, InferenceActivityProviders, InferenceActivitySummary, InferenceRequestDetail, InferenceRequestPage, RequestFilters } from './types';

export function listInferenceRequests(filters: RequestFilters, cursor?: string, limit = 25): Promise<InferenceRequestPage> {
  return getJson('admin/inference-requests', { ...filters, cursor, limit });
}

export function getInferenceRequest(requestId: string, tenantId?: string): Promise<InferenceRequestDetail> {
  return getJson(`admin/inference-requests/${encodeURIComponent(requestId)}`, { tenantId });
}

export function getActivitySummary(filters: RequestFilters): Promise<InferenceActivitySummary> {
  return getJson('admin/inference-activity/summary', { ...filters });
}

export function getActivityProviders(window: ActivityWindow): Promise<InferenceActivityProviders> {
  return getJson('admin/inference-activity/providers', { ...window });
}
