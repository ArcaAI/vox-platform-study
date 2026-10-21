/**
 * TASK-1086 — the agent run LEDGER.
 *
 * Every agent execution is a `WorkflowRun` row with `kind = AGENT`: the async run resource
 * (`POST /agents/:slug/runs`, TASK-1038 OD-26) and, since this ticket, every synchronous invocation
 * (`POST /agents/:slug/invocations`, blocking and stream). The history routes
 * (`GET admin/agents/:slug/runs[/:runId]`) read those rows. What a row carries beyond the run
 * resource is defined here, in ONE place, so the writer (the gateway's `AgentRunService`) and the
 * reader (`AgentRunHistoryService`) cannot drift:
 *
 * | Where | What |
 * |---|---|
 * | `resultRef.input` | the caller's request body, BESIDE the output (`{ kind: 'inline', value, input }`) — so the OD-25 retention purge, which replaces the whole `resultRef` with a tombstone, expires the input with the output. A failed run stores `value: null`. |
 * | `_metadata.runSource` | `run` (the async resource) or `invocation` (the synchronous route) |
 * | `_metadata.runMetrics` | the TASK-1083 `RunMetricsResponse` (latency, ttft, tokens, cost estimate, provider, model) when measured |
 * | `_metadata.guardrail` | `{ outcome: passed / warned / blocked, code, notices }` — notices are PHI-free `GuardrailNotice` v1 objects |
 * | `isSandbox` | a TEST run (the console's test panels send `runKind=test`) |
 *
 * Input and output are PHI. The history routes MASK them by default ({@link maskRunPayload}) and
 * reveal them only on an explicit, audited request.
 */
import type { RunMetricsResponse } from '../run-metrics/run-metrics.response';

export const AGENT_RUN_SOURCE_KEY = 'runSource';
export const AGENT_RUN_METRICS_KEY = 'runMetrics';
export const AGENT_RUN_GUARDRAIL_KEY = 'guardrail';

export const AGENT_RUN_SOURCES = Object.freeze(['run', 'invocation'] as const);
export type AgentRunSource = (typeof AGENT_RUN_SOURCES)[number];

/** `kind` on the history routes: a console TEST run, or a REAL one. Stored as `WorkflowRun.isSandbox`. */
export const AGENT_RUN_HISTORY_KINDS = Object.freeze(['test', 'real'] as const);
export type AgentRunHistoryKind = (typeof AGENT_RUN_HISTORY_KINDS)[number];

export const AGENT_RUN_GUARDRAIL_OUTCOMES = Object.freeze(['passed', 'warned', 'blocked'] as const);
export type AgentRunGuardrailOutcome = (typeof AGENT_RUN_GUARDRAIL_OUTCOMES)[number];

export interface AgentRunGuardrailRecord {
  outcome: AgentRunGuardrailOutcome;
  /** The block's fixed code (`CONTENT_BLOCKED…`); `null` when not blocked or when none was sent. */
  code: string | null;
  /** PHI-free `GuardrailNotice` v1 objects (validated by the writer). */
  notices: Record<string, unknown>[];
}

/** What a run row's `_metadata` may say about the run, beside the TASK-1038 keys. */
export interface AgentRunLedgerMeta {
  [AGENT_RUN_SOURCE_KEY]?: AgentRunSource;
  [AGENT_RUN_METRICS_KEY]?: RunMetricsResponse;
  [AGENT_RUN_GUARDRAIL_KEY]?: AgentRunGuardrailRecord;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The stored `resultRef` of an agent run: the inline output (or `null`) and the input beside it. */
export function inlineRunResultWithInput(value: unknown, input: unknown): { kind: 'inline'; value: unknown; input: unknown } {
  return { kind: 'inline', value: value ?? null, input: input ?? null };
}

export type AgentRunInputRead = { kind: 'present'; value: unknown } | { kind: 'expired' } | { kind: 'absent' };

/** The input a run row kept: present, expired with the output (OD-25), or never recorded (a pre-ledger row). */
export function readAgentRunInput(resultRef: unknown): AgentRunInputRead {
  if (!isRecord(resultRef)) return { kind: 'absent' };
  if (resultRef.kind === 'expired') return { kind: 'expired' };
  if (resultRef.kind === 'inline' && Object.prototype.hasOwnProperty.call(resultRef, 'input')) return { kind: 'present', value: resultRef.input };
  return { kind: 'absent' };
}

export function readAgentRunSource(meta: unknown): AgentRunSource {
  const value = isRecord(meta) ? meta[AGENT_RUN_SOURCE_KEY] : undefined;
  return value === 'invocation' ? 'invocation' : 'run';
}

/** The guardrail record of a run: blocked when a block code is given, warned when notices were raised, passed otherwise. */
export function agentRunGuardrailRecord(notices: readonly Record<string, unknown>[], blockedCode: string | null): AgentRunGuardrailRecord {
  if (blockedCode !== null) return { outcome: 'blocked', code: blockedCode, notices: [...notices] };
  return { outcome: notices.length > 0 ? 'warned' : 'passed', code: null, notices: [...notices] };
}

export function readAgentRunGuardrail(meta: unknown): AgentRunGuardrailRecord | null {
  const raw = isRecord(meta) ? meta[AGENT_RUN_GUARDRAIL_KEY] : undefined;
  if (!isRecord(raw) || !(AGENT_RUN_GUARDRAIL_OUTCOMES as readonly unknown[]).includes(raw.outcome)) return null;
  return {
    outcome: raw.outcome as AgentRunGuardrailOutcome,
    code: typeof raw.code === 'string' && raw.code.length > 0 ? raw.code : null,
    notices: Array.isArray(raw.notices) ? raw.notices.filter(isRecord) : [],
  };
}

/** Beyond this depth a structure is replaced whole — a mask must never echo a value it did not walk. */
const MASK_MAX_DEPTH = 16;

/**
 * The PHI mask the history routes apply by default: keys and shape are kept (field names are the
 * agent's declared schema, not patient data), every scalar becomes a placeholder. A string keeps
 * only its LENGTH, so an admin can tell an empty input from a long one without reading it.
 */
export function maskRunPayload(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (depth >= MASK_MAX_DEPTH) return '[redacted]';
  if (typeof value === 'string') return `[redacted · ${[...value].length} chars]`;
  if (Array.isArray(value)) return value.map((entry) => maskRunPayload(entry, depth + 1));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, maskRunPayload(entry, depth + 1)]));
  return '[redacted]';
}
