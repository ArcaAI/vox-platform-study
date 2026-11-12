'use client';

/**
 * TASK-1178 C-1 — capacity time series for the Overview tab (lane C1).
 * `GET admin/model-residency/capacity?window=1h|6h|24h`, platform-admin only, polled every 10 s.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { pollEvery, useResidencyPollingPaused } from './polling';
import type { CapacityResponse, CapacityWindow } from './workspace-types';

const REFRESH_MS = 10_000;

export const capacityKeys = {
  root: ['model-residency', 'capacity'] as const,
  window: (window: CapacityWindow) => [...capacityKeys.root, window] as const,
};

export function getModelResidencyCapacity(window: CapacityWindow): Promise<CapacityResponse> {
  return getJson('admin/model-residency/capacity', { window });
}

export function useModelResidencyCapacity(window: CapacityWindow) {
  const paused = useResidencyPollingPaused();
  return useQuery<CapacityResponse>({
    queryKey: capacityKeys.window(window),
    queryFn: () => getModelResidencyCapacity(window),
    refetchInterval: pollEvery(paused, REFRESH_MS),
    // Switching the window keeps the previous figures on screen until the new series lands.
    placeholderData: keepPreviousData,
  });
}
