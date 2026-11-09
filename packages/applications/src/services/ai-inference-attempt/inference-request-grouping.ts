import { AUXILIARY_INFERENCE_SERVICES } from '@arcaai/domains';

/**
 * How a request is read from its attempts (TASK-1166, OD-8). The list, summary and providers reads do
 * this in SQL (`AiInferenceAttemptRepository.requestsCte`); the per-request detail does it here, over
 * rows it already holds. The two must agree, and the domains integration suite runs the SQL against
 * the same cases.
 */

/** The window the activity reads accept, at most (OD-8). */
export const INFERENCE_ACTIVITY_MAX_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Most attempts the per-request detail reads. A request is a few tiers with a few retries each. */
export const INFERENCE_REQUEST_DETAIL_MAX_ATTEMPTS = 200;

/** Most connections the providers aggregate returns; beyond it the response says `truncated`. */
export const INFERENCE_ACTIVITY_MAX_PROVIDER_ROWS = 500;

/**
 * TASK-1166 L4 — the connection services the providers read lists even with no attempts in the window,
 * so an idle or never-used endpoint still shows its health. Integration-only services (vector,
 * model-registry, deployment) carry no inference and stay out.
 */
export const INFERENCE_PROVIDER_SERVICES: readonly string[] = ['llm', 'stt', 'tts', 'embeddings', 'rerank'];

/** The candidate kind that is not a fallback. */
export const INFERENCE_PRIMARY_CANDIDATE = 'primary';

/** The `provider` an in-process model call is recorded under; such a row names no connection. */
export const INFERENCE_IN_PROCESS_PROVIDER = 'built-in';

/** Summary bucket width for a window: at most 72 buckets for any window up to 7 days. */
export function inferenceActivityBucketSeconds(windowMs: number): number {
  const hour = 60 * 60 * 1000;
  if (windowMs <= 6 * hour) return 300;
  if (windowMs <= 48 * hour) return 3600;
  return 21600;
}

export interface GroupableAttempt {
  tier: number;
  attempt: number;
  candidateKind: string;
  status: string;
  startedAt: Date;
  totalMs: number | null;
  provider: string;
  connectionId: string | null;
  model: string | null;
  service: string;
  operation: string;
  agentSlug?: string | null;
  traceId?: string | null;
}

export interface RequestSummary {
  startedAt: Date;
  service: string;
  operation: string;
  /** `ok` when any attempt succeeded, otherwise the last attempt's status. */
  status: string;
  servingTier: string | null;
  servingTierIndex: number | null;
  provider: string | null;
  connectionId: string | null;
  model: string | null;
  attemptCount: number;
  totalLatencyMs: number;
  /** The first agent slug in chain order; null when no attempt carried one. */
  agentSlug: string | null;
}

/** Chain order: start, then tier, then retry. */
const chainOrder = (a: GroupableAttempt, b: GroupableAttempt): number =>
  a.startedAt.getTime() - b.startedAt.getTime() || a.tier - b.tier || a.attempt - b.attempt;

const isAuxiliary = (attempt: GroupableAttempt): boolean => AUXILIARY_INFERENCE_SERVICES.includes(attempt.service);

/**
 * The id a request answers by: its earliest row's, a tie on chain position going to the lowest id. A request
 * grouped by trace holds several ids, and this is the one the list shows and pages on. `requestsCte` is the twin.
 */
export function requestGroupId(attempts: readonly (GroupableAttempt & { requestId: string })[]): string {
  return [...attempts].sort((a, b) => chainOrder(a, b) || (a.requestId < b.requestId ? -1 : 1))[0].requestId;
}

/**
 * TASK-1166 (F-10) — the attempts that belong to the request itself: those of its own service, the first
 * service in chain order that is not auxiliary (`AUXILIARY_INFERENCE_SERVICES`), else the first service.
 * An NLP guard call that reused a text request's id is therefore neither an attempt nor the "served by"
 * of that request. Rows that are all auxiliary with a trace are a request grouped by trace, and all of them
 * are its attempts, as in `requestsCte`. Returned in chain order.
 */
export function requestTaskAttempts<T extends GroupableAttempt>(attempts: readonly T[]): T[] {
  const ordered = [...attempts].sort(chainOrder);
  if (ordered.every(isAuxiliary) && ordered.some((attempt) => attempt.traceId)) return ordered;
  const own = ordered.find((attempt) => !isAuxiliary(attempt)) ?? ordered[0];
  return own ? ordered.filter((attempt) => attempt.service === own.service) : [];
}

/**
 * TASK-1166 (N-4) — how many attempts a request's own rows are. Guardrail scans a text window by window,
 * and NLP writes every call at tier 1, attempt 0, under the trace now and under one request id before F-10.
 * A repeated position there is another window, not a retry, so only distinct positions count. A chain
 * service keeps every row: an STT fallback can share tier 1, attempt 0 with the leg it replaced.
 */
export function countRequestAttempts(attempts: readonly GroupableAttempt[]): number {
  if (!attempts.every(isAuxiliary)) return attempts.length;
  return new Set(attempts.map((attempt) => `${attempt.tier}:${attempt.attempt}`)).size;
}

/**
 * Summarise one request's attempts. The serving tier is the `candidateKind` of the LAST successful
 * attempt in chain order; latency runs from the first start to the last end, so backoff counts, except
 * when rows repeat a position: then it is the longest call, as the span of a window scan is not a call's
 * latency (N-4). Only the request's own service's attempts count (`requestTaskAttempts`).
 */
export function summarizeRequestAttempts(attempts: readonly GroupableAttempt[]): RequestSummary {
  if (attempts.length === 0) throw new Error('A request has at least one attempt.');
  const ordered = requestTaskAttempts(attempts);
  const first = ordered[0];
  const last = ordered[ordered.length - 1];
  const served = ordered.filter((attempt) => attempt.status === 'ok').pop();
  const end = Math.max(...ordered.map((attempt) => attempt.startedAt.getTime() + (attempt.totalMs ?? 0)));
  const attemptCount = countRequestAttempts(ordered);

  return {
    startedAt: first.startedAt,
    service: first.service,
    operation: first.operation,
    status: served ? 'ok' : last.status,
    servingTier: served?.candidateKind ?? null,
    servingTierIndex: served?.tier ?? null,
    provider: served?.provider ?? null,
    connectionId: served?.connectionId ?? null,
    model: served?.model ?? null,
    attemptCount,
    totalLatencyMs: attemptCount < ordered.length ? Math.max(...ordered.map((attempt) => attempt.totalMs ?? 0)) : end - first.startedAt.getTime(),
    agentSlug: ordered.find((attempt) => attempt.agentSlug)?.agentSlug ?? null,
  };
}
