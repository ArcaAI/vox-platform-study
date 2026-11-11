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
};

export function useOperationsFeed() {
  return useInfiniteQuery({
    queryKey: operationsKeys.feed(),
    queryFn: ({ pageParam }) => getOperationsFeed(pageParam || undefined),
    initialPageParam: '',
    getNextPageParam: (lastPage) => (lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined),
  });
}
