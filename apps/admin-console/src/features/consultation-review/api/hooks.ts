'use client';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { getConsultationReview, getConsultationTranscriptPage } from './client';
import { consultationReviewKeys } from './keys';

/** Every read here writes an audit row, so nothing refetches on its own. */
export function useConsultationReview(consultationId: string) {
  return useQuery({
    queryKey: consultationReviewKeys.detail(consultationId),
    queryFn: () => getConsultationReview(consultationId),
    enabled: !!consultationId,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnReconnect: false,
  });
}

export function useConsultationReviewTranscript(consultationId: string, options: { enabled: boolean }) {
  return useInfiniteQuery({
    queryKey: consultationReviewKeys.transcript(consultationId),
    queryFn: ({ pageParam }) => getConsultationTranscriptPage(consultationId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => (page.hasMore && page.nextCursor ? page.nextCursor : undefined),
    enabled: options.enabled && !!consultationId,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnReconnect: false,
  });
}
