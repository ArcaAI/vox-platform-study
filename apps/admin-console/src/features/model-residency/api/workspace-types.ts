/**
 * TASK-1178 — FROZEN SEAM (gate G-1, 2026-11-12). Wire types for the Model residency workspace.
 * Each type mirrors a pinned fixture in tests/contracts/ (its `$comment` is normative):
 *   C-1 model-residency-capacity · C-2 model-residency-services · C-3 inference-activity-breakdown · C-4 vllm-autoscale
 * Lanes C1, C2, C3 import from here; none edits this file (the orchestrator owns it).
 */

export type Series = Array<[epochSeconds: number, value: number]>;
export type CapacityWindow = '1h' | '6h' | '24h';
export type MetricSourceState = 'available' | 'unavailable';

export interface CapacityCard {
  index: number;
  uuid: string;
  name: string;
  totalMiB: number;
  usedMiB: number;
  /** Used level above which the card is over headroom (fleet rule, TASK-1165 OD-4). */
  headroomLineMiB: number;
  /** headroomLineMiB − usedMiB; negative when over the line. */
  headroomMiB: number;
  utilPct: number | null;
  temperatureC: number | null;
  series: { utilPct: Series; usedMiB: Series };
}

export interface CapacityNode {
  node: string;
  cpu: { usedCores: number | null; totalCores: number | null; series: Series };
  memory: { usedMiB: number | null; totalMiB: number | null; series: Series };
  cards: CapacityCard[];
}

export interface CapacityResponse {
  observedAt: string;
  window: CapacityWindow;
  stepSeconds: number;
  sources: { gpu: MetricSourceState; host: MetricSourceState; reason: string | null };
  totals: {
    gpuMemUsedMiB: number | null;
    gpuMemTotalMiB: number | null;
    gpuUtilPct: number | null;
    cpuUsedCores: number | null;
    cpuTotalCores: number | null;
    hostMemUsedMiB: number | null;
    hostMemTotalMiB: number | null;
  };
  nodes: CapacityNode[];
}

export type AutoscaleMode = 'manual' | 'autoscale';
export type AutoscaleSignalName = 'final_text_p95' | 'rps_per_replica' | 'queue_depth';
export type AutoscaleAction = 'scale_up' | 'scale_down' | 'none';

export interface AutoscalePolicy {
  mode: AutoscaleMode;
  minReplicas: number;
  maxReplicas: number;
  signal: AutoscaleSignalName;
  target: number;
  scaleUpAfterSeconds: number;
  scaleDownAfterSeconds: number;
}

export interface AutoscaleRecommendation {
  action: AutoscaleAction;
  replicas: number;
  fitReplicas: number;
  cardHint: { index: number; freeMiB: number } | null;
  reason: string;
}

export interface AutoscaleView {
  pool: string;
  policy: AutoscalePolicy | null;
  enforced: false;
  scalerInstalled: false;
  signal: { name: AutoscaleSignalName; value: number | null; unit: string; aboveTargetSeconds: number | null };
  recommendation: AutoscaleRecommendation;
}

export interface PutAutoscaleRequest extends AutoscalePolicy {
  reason: string;
}

export type ServiceKind = 'model-server' | 'service';
export type ServiceHealth = 'healthy' | 'degraded' | 'unreachable' | 'starting' | 'stale' | 'unknown';
export type ServiceLoadUnit = 'req/s' | 'req/min' | 'sessions' | 'jobs';
export type ServiceModelState = 'loaded' | 'loading' | 'unloading' | 'not_loaded' | 'failed' | 'unknown';

/** `vllm:<pool>` · `lmstudio:<slug>` · `ollama:<slug>` · `tts` · `stt` · `stt-worker` · `nlp` · `guardrail` · `text` · `harness` */
export type ServiceKey = string;

export interface ServiceRow {
  key: ServiceKey;
  kind: ServiceKind;
  name: string;
  health: ServiceHealth;
  lastReportAt: string | null;
  replicas: { ready: number; desired: number } | null;
  resources: { cards: Array<{ index: number; reservedMiB: number | null }>; vramReservedMiB: number | null; cpuCores: number | null };
  models: Array<{ modelKey: string; state: ServiceModelState }>;
  uses: ServiceKey[];
  load: { value: number; unit: ServiceLoadUnit; limit: number | null } | null;
  /** vLLM only (wave 2, F-2): requests in flight and the engines' admission limit, summed over the pool's instances. */
  concurrency: { inflight: number; limit: number } | null;
  scaling: { mode: AutoscaleMode; enforced: false; recommendation: AutoscaleRecommendation | null };
  controls: { placement: boolean; attach: boolean; load: boolean };
}

export interface ServicesResponse {
  observedAt: string;
  data: ServiceRow[];
}

/** The vLLM pool name of a `vllm:<pool>` key, else null. */
export function vllmPoolOf(key: ServiceKey): string | null {
  return key.startsWith('vllm:') ? key.slice('vllm:'.length) : null;
}

export type WorkloadGroupBy = 'service' | 'model' | 'operation' | 'tenant';
export type WorkloadMeasure = 'requests' | 'gpuSeconds' | 'failures';

export interface WorkloadBucket {
  bucketStart: string;
  requests: number;
  gpuSeconds: number | null;
}

export interface WorkloadGroup {
  key: string;
  label: string;
  requests: number;
  failedRequests: number;
  failurePct: number;
  p95LatencyMs: number | null;
  gpuSeconds: number | null;
  gpuSharePct: number | null;
  remote: boolean;
  buckets: WorkloadBucket[];
}

export interface WorkloadBreakdownResponse {
  from: string;
  to: string;
  bucketSeconds: number;
  groupBy: WorkloadGroupBy;
  totals: { requests: number; failedRequests: number; failurePct: number; p95LatencyMs: number | null; gpuSeconds: number | null };
  groups: WorkloadGroup[];
  other: Omit<WorkloadGroup, 'key'> | null;
}

export interface WorkloadBreakdownQuery {
  groupBy: WorkloadGroupBy;
  from: string;
  to: string;
  measure?: WorkloadMeasure;
  tenantId?: string;
  service?: string;
  model?: string;
  operation?: string;
}

/** What a release confirm acts on (C-5 `release/release-dialogs`). */
export type ReleaseTarget =
  | { kind: 'instance'; serviceKey: ServiceKey; cardIndex: number }
  | { kind: 'scale-down'; serviceKey: ServiceKey; toReplicas: number }
  | { kind: 'unload'; serviceKey: ServiceKey; modelKey: string };
