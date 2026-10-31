/**
 * TASK-1114 — the Run Inspector's model. One `RunTrace` is built from any run the console can
 * watch (a v2 agent/workflow run, a draft TEXT task stream, a TTS blob, an ASR job detail), so
 * every studio renders the same tree, waterfall, detail and log.
 *
 * `ModelResponseData` is a LOCAL copy of the frozen W1 `model.response` schema
 * (README "Frozen W1 contract — model.response"). Lane L-PROTO adds the same type to
 * `shared/sandbox/api/run-protocol.ts`; after the W1 merge this copy is replaced by a re-export.
 */
import type { BoundInput, GuardrailEventData, ModelRequestData, PromptComposedData, RunTokens } from '@/shared/sandbox/api/run-protocol';

/** RECONCILE AFTER W1 MERGE: re-export from `shared/sandbox/api/run-protocol.ts`. */
export interface ModelResponseData {
  attempt: number;
  provider: string;
  model: string;
  connectionId?: string;
  fundingTier?: 'byok' | 'platform';
  outcome: 'ok' | 'error' | 'cancelled';
  errorCode?: string;
  finishReason?: string;
  ttftMs?: number;
  latencyMs: number;
  tokens?: { in: number; out: number };
  costEstimate?: { amount: number; currency: string };
  requestId?: string;
  composedPromptId?: string;
  /** Media fields (OD-11, OD-12): an LLM call never sets them; TTS / NER set only their own. */
  ttfaMs?: number;
  audioSeconds?: number;
  characters?: number;
  sampleRate?: number;
  format?: string;
  device?: string;
  inferenceMs?: number;
  modelVersion?: string;
}

/**
 * A v2 envelope as the inspector reads it. Looser than `RunEvent` on purpose: `type` is any string
 * so an event the console's vocabulary does not list yet (`model.response` before the W1 merge)
 * still reaches the log instead of being dropped.
 */
export interface TraceEnvelope {
  seq: number;
  runId: string;
  type: string;
  ts: string;
  nodeId?: string;
  data: unknown;
}

export type RunTraceStatus = 'idle' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled' | 'timed_out';

export type SpanKind = 'run' | 'node' | 'attempt' | 'llm' | 'tts' | 'asr' | 'queue' | 'guardrail' | 'prompt' | 'binding' | 'validation';

export type SpanStatus = 'pending' | 'running' | 'ok' | 'degraded' | 'error' | 'cancelled' | 'skipped';

export interface CostEstimate {
  amount: number;
  currency: string;
}

export interface SpanError {
  code: string;
  message?: string;
}

/** A model call: what was asked (`model.request`) merged with how it settled (`model.response`). */
export interface ModelCallDetail {
  attempt: number;
  provider?: string;
  model?: string;
  fallback?: boolean;
  stream?: boolean;
  parameters?: ModelRequestData['parameters'];
  /** From `model.response`, else the `prompt.composed` that preceded the call. */
  composedPromptId?: string;
  response?: ModelResponseData;
}

export interface GuardrailDetail extends GuardrailEventData {
  direction: 'inbound' | 'outbound';
}

export interface ValidationDetail {
  valid: boolean;
  problems: string[];
  field?: string;
}

export interface Span {
  /** Stable across folds: `run`, `node:<id>`, `node:<id>/a<n>`, `node:<id>/a<n>/llm<k>`, … */
  id: string;
  parentId: string | null;
  kind: SpanKind;
  name: string;
  status: SpanStatus;
  /** Milliseconds from the run's start. */
  startMs?: number;
  endMs?: number;
  durationMs?: number;
  /** First token (or first audio) as milliseconds from the run's start. */
  firstTokenMs?: number;
  tokens?: RunTokens;
  cost?: CostEstimate;
  nodeId?: string;
  attempt?: number;
  willRetry?: boolean;
  error?: SpanError;
  /** The seqs of the events that built this span (the Raw tab). */
  seqs: number[];
  children: string[];
  model?: ModelCallDetail;
  guardrail?: GuardrailDetail;
  prompt?: PromptComposedData;
  bindings?: BoundInput[];
  validation?: ValidationDetail;
  /** Outputs by field: streamed text so far, then the final value. Kept after a failure. */
  outputs?: Record<string, unknown>;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type LogCategory = 'run' | 'node' | 'llm' | 'guardrail' | 'io' | 'binding';

export interface RunTrace {
  runId: string | null;
  kind?: 'workflow' | 'agent' | 'tts' | 'asr' | 'task';
  status: RunTraceStatus;
  /** Epoch ms of the run's start (the first event when `run.started` was not seen). */
  startEpochMs?: number;
  durationMs?: number;
  /** First token of the first model call, from the run's start. */
  ttftMs?: number;
  tokens?: RunTokens;
  cost?: CostEstimate;
  /** Model calls made, all attempts included. */
  attempts: number;
  requestId?: string;
  queueWaitMs?: number;
  error?: SpanError;
  cancelReason?: string;
  rootId: 'run';
  spans: Record<string, Span>;
  /** Deduplicated, ordered by `seq`. */
  events: TraceEnvelope[];
  lastSeq: number;
  resync?: { reason: string; seq: number };
}
