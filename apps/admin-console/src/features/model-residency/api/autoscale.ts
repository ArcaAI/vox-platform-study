'use client';

/**
 * TASK-1178 C-4 (lane C2) — the vLLM autoscale POLICY: saved configuration (`vllm.autoscale`,
 * platform tier) that drives a recommendation. Nothing scales on its own (OD-3).
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getJson, putJson } from '@/shared/api';
import { modelResidencyKeys } from './keys';
import type { AutoscalePolicy, AutoscaleView, PutAutoscaleRequest } from './workspace-types';

const path = (pool: string) => `admin/model-residency/vllm/pools/${encodeURIComponent(pool)}/autoscale`;

export const autoscaleKeys = {
  pool: (pool: string) => [...modelResidencyKeys.root, 'vllm-autoscale', pool] as const,
};

export function getVllmAutoscale(pool: string): Promise<AutoscaleView> {
  return getJson(path(pool));
}

/** 400 `AUTOSCALE_POLICY_INVALID` { field } · 404 `VLLM_POOL_NOT_FOUND`. Audited server-side. */
export function putVllmAutoscale(pool: string, body: PutAutoscaleRequest): Promise<AutoscaleView> {
  return putJson(path(pool), body);
}

export function useVllmAutoscale(pool: string | null) {
  return useQuery<AutoscaleView>({
    queryKey: autoscaleKeys.pool(pool ?? ''),
    queryFn: () => getVllmAutoscale(pool as string),
    enabled: pool !== null,
  });
}

/** Re-reads the pool's view and the services overview (its rows embed the recommendation). */
export function usePutVllmAutoscale() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ pool, body }: { pool: string; body: PutAutoscaleRequest }) => putVllmAutoscale(pool, body),
    onSettled: (_data, _error, { pool }) => {
      void queryClient.invalidateQueries({ queryKey: autoscaleKeys.pool(pool) });
      void queryClient.invalidateQueries({ queryKey: [...modelResidencyKeys.root, 'services'] });
    },
  });
}

// ── validation (mirrors the C-4 gateway rules) ──────────────────────────────

export const AUTOSCALE_MAX_REPLICAS = 16;
export const AUTOSCALE_WINDOW_SECONDS = { min: 30, max: 3600 } as const;

export type AutoscaleField = 'minReplicas' | 'maxReplicas' | 'target' | 'scaleUpAfterSeconds' | 'scaleDownAfterSeconds';

const isReplicaCount = (n: number) => Number.isInteger(n) && n >= 0 && n <= AUTOSCALE_MAX_REPLICAS;
const isWindow = (n: number) => Number.isFinite(n) && n >= AUTOSCALE_WINDOW_SECONDS.min && n <= AUTOSCALE_WINDOW_SECONDS.max;

/** One message per invalid field: 0 ≤ min ≤ max ≤ 16, target > 0, windows 30..3600 s. */
export function validateAutoscalePolicy(policy: AutoscalePolicy): Partial<Record<AutoscaleField, string>> {
  const errors: Partial<Record<AutoscaleField, string>> = {};
  const range = `a whole number from 0 to ${AUTOSCALE_MAX_REPLICAS}`;
  if (!isReplicaCount(policy.minReplicas)) errors.minReplicas = `Min replicas must be ${range}.`;
  if (!isReplicaCount(policy.maxReplicas)) errors.maxReplicas = `Max replicas must be ${range}.`;
  if (!errors.minReplicas && !errors.maxReplicas && policy.minReplicas > policy.maxReplicas) {
    errors.minReplicas = 'Min replicas must not be more than max replicas.';
  }
  if (!(Number.isFinite(policy.target) && policy.target > 0)) errors.target = 'The target must be greater than 0.';
  const window = `Between ${AUTOSCALE_WINDOW_SECONDS.min / 60} and ${AUTOSCALE_WINDOW_SECONDS.max / 60} minutes.`;
  if (!isWindow(policy.scaleUpAfterSeconds)) errors.scaleUpAfterSeconds = window;
  if (!isWindow(policy.scaleDownAfterSeconds)) errors.scaleDownAfterSeconds = window;
  return errors;
}
