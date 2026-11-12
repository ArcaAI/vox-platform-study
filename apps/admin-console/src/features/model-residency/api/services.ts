'use client';

/**
 * TASK-1178 C-2 — one read of every built-in inference service (lane C1: Services tab, service sheet,
 * Overview's Busiest now). `GET admin/model-residency/services`, platform-admin only, polled every 10 s.
 */
import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { pollEvery, useResidencyPollingPaused } from './polling';
import type { ServicesResponse } from './workspace-types';

const REFRESH_MS = 10_000;

export const servicesOverviewKeys = {
  root: ['model-residency', 'services'] as const,
};

export function getModelResidencyServices(): Promise<ServicesResponse> {
  return getJson('admin/model-residency/services');
}

export function useModelResidencyServices() {
  const paused = useResidencyPollingPaused();
  return useQuery<ServicesResponse>({
    queryKey: servicesOverviewKeys.root,
    queryFn: getModelResidencyServices,
    refetchInterval: pollEvery(paused, REFRESH_MS),
  });
}
