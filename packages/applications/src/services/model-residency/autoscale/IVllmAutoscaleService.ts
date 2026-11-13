/**
 * TASK-1178 C-4 — FROZEN SEAM (gate G-1, 2026-11-12). Shape: tests/contracts/vllm-autoscale.fixture.json.
 *
 * The vLLM autoscale POLICY is saved configuration (`vllm.autoscale`, global-kv, platform tier
 * only) that drives a RECOMMENDATION. Nothing scales on its own (OD-3: no scaler is installed),
 * so `enforced` and `scalerInstalled` are always false.
 *
 * Lane G2 implements this token; lane G1 injects it to embed `recommendation` in the C-2 services rows.
 * Neither lane edits this file.
 */

export const IVllmAutoscaleService = Symbol('IVllmAutoscaleService');

export type VllmAutoscaleMode = 'manual' | 'autoscale';
export type VllmAutoscaleSignalName = 'final_text_p95' | 'rps_per_replica' | 'queue_depth';
export type VllmAutoscaleAction = 'scale_up' | 'scale_down' | 'none';

export interface VllmAutoscalePolicy {
  mode: VllmAutoscaleMode;
  minReplicas: number;
  maxReplicas: number;
  signal: VllmAutoscaleSignalName;
  target: number;
  scaleUpAfterSeconds: number;
  scaleDownAfterSeconds: number;
}

/** The value stored under `vllm.autoscale`: one policy per pool. */
export type VllmAutoscaleSetting = Record<string, VllmAutoscalePolicy>;

export interface VllmAutoscaleSignal {
  name: VllmAutoscaleSignalName;
  value: number | null;
  /** 's' | 'req/s' | 'requests' */
  unit: string;
  aboveTargetSeconds: number | null;
}

export interface VllmAutoscaleRecommendation {
  action: VllmAutoscaleAction;
  replicas: number;
  fitReplicas: number;
  cardHint: { index: number; freeMiB: number } | null;
  reason: string;
}

export interface VllmAutoscaleView {
  pool: string;
  policy: VllmAutoscalePolicy | null;
  enforced: false;
  scalerInstalled: false;
  signal: VllmAutoscaleSignal;
  recommendation: VllmAutoscaleRecommendation;
}

export interface IVllmAutoscaleService {
  /** GET — 404 VLLM_POOL_NOT_FOUND for an unknown pool. */
  get(pool: string): Promise<VllmAutoscaleView>;
  /** PUT — validates, stores in `vllm.autoscale`, audits `autoscale.update`; returns the fresh view. */
  put(pool: string, policy: VllmAutoscalePolicy, reason: string): Promise<VllmAutoscaleView>;
  /** One view per pool that has a saved policy (pools without one are absent) — used by the C-2 services read. */
  listViews(): Promise<VllmAutoscaleView[]>;
  /**
   * TASK-1178 wave 3 — drop the saved policies of pools `pools` no longer declares (called by the pool delete, platform
   * admin already asserted there). Returns the pools whose policy was removed; writes nothing when there are none.
   */
  prune(pools: Readonly<Record<string, unknown>>): Promise<string[]>;
}
