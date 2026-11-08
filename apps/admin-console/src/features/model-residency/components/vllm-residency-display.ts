/**
 * TASK-1164 lane C — pure helpers for the vLLM panel: the named refusals of
 * `admin/model-residency/vllm/*`, and whether a change has converged on every replica.
 */

import type { VllmPoolResidency, VllmReplicaModelStatus, VllmReplicaStatus, VllmResidencyView } from '../api/types';

/** A replica gets at most this long to reach the target after a change, then the panel shows where each one stands. */
export const VLLM_CONVERGENCE_DEADLINE_MS = 60_000;

/** TASK-1165 AC-4 — a re-warm drains, rebuilds and swaps an engine per replica: it gets 120 s. */
export const VLLM_RESHAPE_DEADLINE_MS = 120_000;

export const VLLM_STATUS_WORDS: Record<VllmReplicaStatus, string> = {
  loaded: 'Loaded',
  loading: 'Loading',
  unloading: 'Unloading',
  reloading: 'Reloading',
  absent: 'Not loaded',
};

/** 12.5 -> "12.5", 20 -> "20", 12.345 -> "12.3". */
export function formatGiB(value: number): string {
  return String(Number(value.toFixed(1)));
}

// ── refusals ────────────────────────────────────────────────────────────────

export type VllmRefusalCode =
  | 'VRAM_BUDGET_EXCEEDED'
  | 'ENGINE_PINNED'
  | 'MODEL_UNKNOWN'
  | 'POOL_UNKNOWN'
  | 'POOL_REQUIRED'
  | 'KIND_NOT_ACCEPTED'
  | 'MODEL_NOT_SERVABLE'
  | 'POOL_UNAVAILABLE'
  /** 412 — another admin wrote `vllm.pools` between the gateway's read and its write. */
  | 'VERSION_CONFLICT';

const CODES: ReadonlySet<string> = new Set<VllmRefusalCode>([
  'VRAM_BUDGET_EXCEEDED',
  'ENGINE_PINNED',
  'MODEL_UNKNOWN',
  'POOL_UNKNOWN',
  'POOL_REQUIRED',
  'KIND_NOT_ACCEPTED',
  'MODEL_NOT_SERVABLE',
  'POOL_UNAVAILABLE',
]);

export interface VllmRefusal {
  code: VllmRefusalCode;
  /** Short name of the refusal, sentence case, no full stop. */
  title: string;
  /** What happened, in words — never a bare code. */
  detail: string;
  /** POOL_REQUIRED — the pools that accept the model. */
  pools?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);

/**
 * The named refusal a vLLM write carries, or null for any other failure. Reads the parsed
 * error body (`GatewayError.details`) and its status — never the message string.
 */
export function asVllmRefusal(error: unknown, modelRef: string): VllmRefusal | null {
  const status = (error as { status?: unknown } | null)?.status;
  if (status === 412) {
    return {
      code: 'VERSION_CONFLICT',
      title: 'Changed by another admin',
      detail: 'Another admin changed the vLLM pools at the same time. The view was refreshed — try again.',
    };
  }
  const details = (error as { details?: unknown } | null)?.details;
  if (!isRecord(details) || typeof details['code'] !== 'string' || !CODES.has(details['code'])) return null;
  const code = details['code'] as Exclude<VllmRefusalCode, 'VERSION_CONFLICT'>;
  const message = str(details['message']);
  const pool = str(details['pool']);
  switch (code) {
    case 'VRAM_BUDGET_EXCEEDED': {
      const need = num(details['vramGiB']);
      const budget = num(details['vramBudgetGiB']);
      const detail =
        need !== undefined && budget !== undefined
          ? `It needs ${formatGiB(need)} GiB; ${pool ? `pool ${pool}` : 'the pool'} has a budget of ${formatGiB(budget)} GiB. Nothing was changed.`
          : (message ?? "It needs more VRAM than the pool's budget. Nothing was changed.");
      return { code, title: 'Too large for the pool', detail };
    }
    case 'ENGINE_PINNED':
      return {
        code,
        title: 'Pinned',
        detail: `${modelRef} is pinned on pool ${pool ?? 'this pool'}. Force unload removes the pin and unloads it.`,
      };
    case 'MODEL_UNKNOWN':
      return { code, title: 'Unknown model', detail: `No platform catalogue model is named ${modelRef}.` };
    case 'POOL_UNKNOWN':
      return { code, title: 'Unknown pool', detail: pool ? `vllm.pools declares no pool ${pool}.` : 'vllm.pools does not declare that pool.' };
    case 'POOL_REQUIRED': {
      const pools = Array.isArray(details['pools']) ? details['pools'].filter((p): p is string => typeof p === 'string') : [];
      return {
        code,
        title: 'Choose a pool',
        detail: pools.length > 0 ? `Several pools accept ${modelRef}: ${pools.join(', ')}.` : `Several pools accept ${modelRef}.`,
        pools,
      };
    }
    case 'KIND_NOT_ACCEPTED':
      return { code, title: "Pool doesn't accept this kind", detail: message ?? `${pool ? `Pool ${pool}` : 'The pool'} does not accept this model's kind.` };
    case 'MODEL_NOT_SERVABLE':
      return { code, title: "vLLM can't serve this model", detail: message ?? `vLLM cannot serve ${modelRef}.` };
    case 'POOL_UNAVAILABLE':
      return { code, title: 'No pool accepts this model', detail: message ?? `No vLLM pool accepts ${modelRef}.` };
  }
}

/** The one-line form a dialog shows: "Title. Detail". */
export function vllmRefusalText(refusal: VllmRefusal): string {
  return `${refusal.title}. ${refusal.detail}`;
}

// ── convergence ─────────────────────────────────────────────────────────────

/** `loaded` after a load / pin, `absent` after an unload, `reshaped` once every replica runs the desired engine size (TASK-1165). */
export type VllmTarget = 'loaded' | 'absent' | 'reshaped';

export function vllmDeadlineMs(target: VllmTarget): number {
  return target === 'reshaped' ? VLLM_RESHAPE_DEADLINE_MS : VLLM_CONVERGENCE_DEADLINE_MS;
}

export interface VllmChangeTarget {
  pool: string;
  modelRef: string;
  target: VllmTarget;
}

export interface VllmConvergence {
  /** Every live replica reports the target (false while heartbeats are unavailable or no replica is live). */
  converged: boolean;
  /** How many replicas report the target. */
  reached: number;
  /** One entry per live replica of the pool. */
  replicas: VllmReplicaModelStatus[];
}

/**
 * Where a change stands on each live replica of its pool. A model missing from the pool's
 * `models` is `absent` everywhere. Unknown heartbeats or no live replica never count as done.
 */
export function vllmConvergence(view: VllmResidencyView | undefined, change: VllmChangeTarget): VllmConvergence {
  const pool: VllmPoolResidency | undefined = view?.pools.find((candidate) => candidate.pool === change.pool);
  if (!view || view.heartbeat !== 'live' || !pool) return { converged: false, reached: 0, replicas: [] };
  const model = pool.models.find((candidate) => candidate.modelRef === change.modelRef);
  const onReplica = (pod: string) => model?.replicas.find((r) => r.pod === pod);
  const replicas = pool.replicas.map(({ pod }) => ({ pod, status: onReplica(pod)?.status ?? ('absent' as const) }));
  // `reshaped`: a replica is there once it is not re-warming and its built shape is not known to be stale.
  const isReached =
    change.target === 'reshaped'
      ? (pod: string, status: VllmReplicaStatus) => status !== 'reloading' && onReplica(pod)?.shapeCurrent !== false
      : (_pod: string, status: VllmReplicaStatus) => status === change.target;
  const reached = replicas.filter((replica) => isReached(replica.pod, replica.status)).length;
  return { converged: replicas.length > 0 && reached === replicas.length, reached, replicas };
}
