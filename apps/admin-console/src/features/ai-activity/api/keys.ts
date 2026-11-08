import type { ActivityWindow, RequestFilters } from './types';

export const activityKeys = {
  root: ['ai-activity'] as const,
  requests: (filters: RequestFilters) => [...activityKeys.root, 'requests', filters] as const,
  request: (requestId: string, tenantId?: string) => [...activityKeys.root, 'request', requestId, tenantId ?? ''] as const,
  attempts: (filters: RequestFilters) => [...activityKeys.root, 'attempts', filters] as const,
  summary: (filters: RequestFilters) => [...activityKeys.root, 'summary', filters] as const,
  providers: (window: ActivityWindow) => [...activityKeys.root, 'providers', window] as const,
};
