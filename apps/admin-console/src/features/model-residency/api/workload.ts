'use client';

import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import type { WorkloadBreakdownQuery, WorkloadBreakdownResponse } from './workspace-types';

/** TASK-1178 C-3 — platform-admin read; groups = top 8 by `measure`, the rest folded into `other`. */
export function getWorkloadBreakdown(query: WorkloadBreakdownQuery): Promise<WorkloadBreakdownResponse> {
  return getJson('admin/inference-activity/breakdown', {
    groupBy: query.groupBy,
    from: query.from,
    to: query.to,
    measure: query.measure,
    tenantId: query.tenantId,
    service: query.service,
    model: query.model,
    operation: query.operation,
  });
}

export const workloadKeys = {
  breakdown: (query: WorkloadBreakdownQuery) => ['model-residency', 'workload', query] as const,
};

/** Not polled: the window is an analysis view, refreshed when its controls change. */
export function useWorkloadBreakdown(query: WorkloadBreakdownQuery) {
  return useQuery<WorkloadBreakdownResponse>({
    queryKey: workloadKeys.breakdown(query),
    queryFn: () => getWorkloadBreakdown(query),
    staleTime: 60_000,
  });
}
