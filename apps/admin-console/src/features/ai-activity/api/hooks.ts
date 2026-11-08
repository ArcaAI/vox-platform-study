'use client';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getActivityProviders, getActivitySummary, getInferenceRequest, listInferenceAttempts, listInferenceRequests } from './client';
import { activityKeys } from './keys';
import type { ActivityWindow, RequestFilters } from './types';

/** First page, then more by keyset cursor. */
export function useInferenceRequests(filters: RequestFilters, enabled = true) {
  return useInfiniteQuery({
    queryKey: activityKeys.requests(filters),
    queryFn: ({ pageParam }) => listInferenceRequests(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.hasMore ? (last.nextCursor ?? undefined) : undefined),
    enabled,
    retry: false,
  });
}

/** The Attempts tab: first page, then more by keyset cursor. */
export function useInferenceAttempts(filters: RequestFilters, enabled = true) {
  return useInfiniteQuery({
    queryKey: activityKeys.attempts(filters),
    queryFn: ({ pageParam }) => listInferenceAttempts(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.hasMore ? (last.nextCursor ?? undefined) : undefined),
    enabled,
    retry: false,
  });
}

export function useActivitySummary(filters: RequestFilters, enabled = true) {
  return useQuery({ queryKey: activityKeys.summary(filters), queryFn: () => getActivitySummary(filters), enabled, retry: false });
}

export function useActivityProviders(window: ActivityWindow, enabled = true) {
  return useQuery({ queryKey: activityKeys.providers(window), queryFn: () => getActivityProviders(window), enabled, retry: false });
}

export function useInferenceRequest(requestId: string | null, tenantId?: string) {
  return useQuery({
    queryKey: activityKeys.request(requestId ?? '', tenantId),
    queryFn: () => getInferenceRequest(requestId!, tenantId),
    enabled: requestId !== null,
    retry: false,
  });
}
