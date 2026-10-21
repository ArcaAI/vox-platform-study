'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { getResidencyHistory } from './client';
import { modelResidencyKeys } from './keys';

/** TASK-1084 — entries per page of a model's history. */
export const HISTORY_PAGE_SIZE = 25;

/**
 * One model's residency history on one service, newest first. Pages are keyset-paginated: `fetchNextPage` follows the
 * server's `nextCursor`. Deliberately not polled — it is an audit trail, and `enabled` keeps it unread until its tab opens.
 */
export function useResidencyHistory(service: string, modelKey: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: modelResidencyKeys.history(service, modelKey),
    queryFn: ({ pageParam }) => getResidencyHistory({ service, modelKey, limit: HISTORY_PAGE_SIZE, cursor: pageParam || undefined }),
    initialPageParam: '',
    getNextPageParam: (lastPage) => (lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined),
    enabled,
  });
}
