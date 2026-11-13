'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import type { ResidencyHistoryPage } from './types';

/** Entries per page of the feed-wide operations history. */
export const OPERATIONS_PAGE_SIZE = 25;

/** The same audit route as a model's History tab, with no `service` / `modelKey` filter: every residency action, newest first. */
export function getOperationsFeed(cursor?: string): Promise<ResidencyHistoryPage> {
  return getJson('admin/model-residency/history', { limit: OPERATIONS_PAGE_SIZE, cursor });
}

export const operationsKeys = {
  feed: () => ['model-residency', 'operations', 'feed'] as const,
  activity: (service: string, device: string | undefined) => ['model-residency', 'operations', 'activity', service, device ?? null] as const,
};

export function useOperationsFeed() {
  return useInfiniteQuery({
    queryKey: operationsKeys.feed(),
    queryFn: ({ pageParam }) => getOperationsFeed(pageParam || undefined),
    initialPageParam: '',
    getNextPageParam: (lastPage) => (lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined),
  });
}

/**
 * TASK-1178 wave 3 — one service's latest operations, filtered by the server (`service`, and `device` for a vLLM pool),
 * so an entry older than the feed's first page still shows. `null` filter = no read.
 */
export function useServiceActivity(filter: { service: string; device?: string } | null, pageSize: number) {
  return useInfiniteQuery({
    queryKey: operationsKeys.activity(filter?.service ?? '', filter?.device),
    queryFn: ({ pageParam }) =>
      getJson<ResidencyHistoryPage>('admin/model-residency/history', {
        service: filter!.service,
        device: filter!.device,
        limit: pageSize,
        cursor: pageParam || undefined,
      }),
    initialPageParam: '',
    getNextPageParam: (lastPage) => (lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined),
    enabled: filter !== null,
  });
}
