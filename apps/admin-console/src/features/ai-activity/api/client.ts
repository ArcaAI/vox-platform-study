import { getJson } from '@/shared/api';
import type { ActivityWindow, InferenceActivityProviders, InferenceActivitySummary, InferenceAttemptPage, InferenceRequestDetail, InferenceRequestPage, RequestFilters } from './types';

export function listInferenceRequests(filters: RequestFilters, cursor?: string, limit = 25): Promise<InferenceRequestPage> {
  return getJson('admin/inference-requests', { ...filters, cursor, limit });
}

/** Every attempt in the window, newest first; the filters match the attempt itself (`tier` = candidate kind). */
export function listInferenceAttempts(filters: RequestFilters, cursor?: string, limit = 25): Promise<InferenceAttemptPage> {
  return getJson('admin/inference-activity/attempts', { ...filters, cursor, limit });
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
