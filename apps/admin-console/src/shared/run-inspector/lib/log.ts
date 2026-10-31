/**
 * TASK-1114 AC-7 — the log console's rows, derived from a trace's ordered events.
 *
 * Summaries are built from STRUCTURAL fields only (codes, counts, timings, model identity), so a
 * row's one-line text never carries a patient value; the expanded JSON is masked separately.
 * Consecutive token deltas of one node and field collapse into one `×N` row.
 */
import { formatMs, formatTokens } from './format';
import type { LogCategory, LogLevel, RunTrace, TraceEnvelope } from './types';

export interface LogEntry {
  /** The first event's seq — stable across refolds. */
  id: number;
  seq: number;
  ts: string;
  /** Milliseconds from the run's start. */
  offsetMs: number;
  epochMs: number;
  type: string;
  nodeId?: string;
  level: LogLevel;
  category: LogCategory;
  summary: string;
  count: number;
  events: TraceEnvelope[];
}

export const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];
export const LOG_CATEGORIES: readonly LogCategory[] = ['run', 'node', 'llm', 'guardrail', 'io', 'binding'];

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function atLeast(level: LogLevel, minimum: LogLevel): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[minimum];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function categoryOf(type: string): LogCategory {
  if (type.startsWith('run.')) return 'run';
  if (type.startsWith('node.')) return 'node';
  if (type.startsWith('guardrail.')) return 'guardrail';
  if (type === 'prompt.composed' || type.startsWith('model.')) return 'llm';
  if (type === 'data.bound' || type === 'binding.warning' || type === 'input.validated' || type === 'consultation.read') return 'binding';
  return 'io';
}

function levelOf(type: string, data: Record<string, unknown>): LogLevel {
  switch (type) {
    case 'run.failed':
      return 'error';
    case 'node.failed':
      return data.willRetry === true ? 'warn' : 'error';
    case 'model.response':
      return data.outcome === 'error' ? 'error' : data.outcome === 'cancelled' ? 'warn' : 'info';
    case 'output.validated':
    case 'input.validated':
      return data.valid === true ? 'info' : 'error';
    case 'guardrail.inbound':
    case 'guardrail.outbound':
      return data.action === 'BLOCK' ? 'error' : data.action === 'WARN' || data.action === 'REDACT' ? 'warn' : 'info';
    case 'node.completed':
      return data.status === 'DEGRADED' ? 'warn' : 'info';
    case 'binding.warning':
    case 'run.resync':
    case 'run.cancelled':
    case 'run.paused':
    case 'guardrail.notice':
      return 'warn';
    case 'output.text.delta':
    case 'output.audio.delta':
    case 'transcript.partial':
    case 'ping':
      return 'debug';
    default:
      return 'info';
  }
}

const GUARDRAIL_WORD: Record<string, string> = { ALLOW: 'pass', IGNORE: 'recorded', WARN: 'warn', REDACT: 'redacted', BLOCK: 'blocked' };

function join(...parts: Array<string | false | undefined | null>): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join(' · ');
}

function errorCode(value: unknown): string | undefined {
  return isRecord(value) && typeof value.code === 'string' ? value.code : undefined;
}

function summaryOf(event: TraceEnvelope, count: number): string {
  const d = isRecord(event.data) ? event.data : {};
  const tokens = isRecord(d.tokens) ? formatTokens({ in: Number(d.tokens.in ?? 0), out: Number(d.tokens.out ?? 0) }) : undefined;
  switch (event.type) {
    case 'run.started':
      return join(String(d.kind ?? ''), typeof d.slug === 'string' ? `${d.slug}${typeof d.versionNumber === 'number' ? ` v${d.versionNumber}` : ''}` : undefined, typeof d.mode === 'string' && `mode ${d.mode}`);
    case 'run.completed':
      return join(formatMs(Number(d.durationMs)), tokens && `${tokens} tokens`);
    case 'run.failed':
      return join(errorCode(d.error), typeof d.durationMs === 'number' && formatMs(d.durationMs));
    case 'run.cancelled':
      return join('cancelled', typeof d.reason === 'string' && d.reason, typeof d.durationMs === 'number' && formatMs(d.durationMs));
    case 'run.resync':
      return join(String(d.reason ?? 'gap'), 'state re-read from the run snapshot');
    case 'node.started':
      return join(typeof d.label === 'string' ? d.label : event.nodeId, `attempt ${typeof d.attempt === 'number' ? d.attempt : 1}`);
    case 'node.completed':
      return join(String(d.status ?? 'COMPLETED').toLowerCase(), typeof d.durationMs === 'number' && formatMs(d.durationMs));
    case 'node.failed':
      return join(errorCode(d.error), typeof d.attempt === 'number' && `attempt ${d.attempt}`, d.willRetry === true && 'will retry', typeof d.durationMs === 'number' && formatMs(d.durationMs));
    case 'guardrail.inbound':
    case 'guardrail.outbound': {
      const checks = Array.isArray(d.checks) ? d.checks.length : undefined;
      return join(GUARDRAIL_WORD[String(d.action)] ?? String(d.action ?? ''), checks !== undefined && `${checks} check${checks === 1 ? '' : 's'}`, typeof d.latencyMs === 'number' && formatMs(d.latencyMs));
    }
    case 'prompt.composed': {
      const layers = Array.isArray(d.layers) ? d.layers.length : 0;
      const excluded = Array.isArray(d.excluded) ? d.excluded.length : 0;
      return join(`${layers} layer${layers === 1 ? '' : 's'}`, typeof d.tokensTotal === 'number' && `${d.tokensTotal.toLocaleString('en-US')} tok`, excluded > 0 && `${excluded} excluded`);
    }
    case 'model.request':
      return join(typeof d.model === 'string' && d.model, `attempt ${typeof d.attempt === 'number' ? d.attempt : 1}`, d.fallback === true && 'fallback', d.stream === true && 'stream');
    case 'model.response':
      return d.outcome === 'error'
        ? join(typeof d.model === 'string' && d.model, typeof d.errorCode === 'string' ? d.errorCode : 'error', typeof d.latencyMs === 'number' && formatMs(d.latencyMs))
        : join(
            typeof d.model === 'string' && d.model,
            String(d.outcome ?? 'ok'),
            typeof d.finishReason === 'string' && d.finishReason,
            typeof d.ttftMs === 'number' && `${formatMs(d.ttftMs)} TTFT`,
            typeof d.latencyMs === 'number' && formatMs(d.latencyMs),
            tokens,
          );
    case 'output.text.delta':
    case 'output.audio.delta':
      return join(`×${count}`, typeof d.field === 'string' && d.field);
    case 'output.data':
      return join(typeof d.field === 'string' ? d.field : 'value');
    case 'output.validated':
    case 'input.validated': {
      const problems = Array.isArray(d.problems) ? d.problems.length : 0;
      return join(d.valid === true ? 'valid' : 'invalid', problems > 0 && `${problems} problem${problems === 1 ? '' : 's'}`);
    }
    case 'data.bound': {
      const inputs = Array.isArray(d.inputs) ? d.inputs.length : 0;
      return `${inputs} input${inputs === 1 ? '' : 's'}`;
    }
    case 'binding.warning':
      return join(typeof d.input === 'string' && d.input, typeof d.code === 'string' && d.code);
    default:
      return '';
  }
}

function isDelta(event: TraceEnvelope): boolean {
  return event.type === 'output.text.delta' || event.type === 'output.audio.delta';
}

function fieldOf(event: TraceEnvelope): unknown {
  return isRecord(event.data) ? event.data.field : undefined;
}

/** The trace's events as log rows (deltas coalesced). Pure. */
export function toLogEntries(trace: RunTrace): LogEntry[] {
  const base = trace.startEpochMs ?? 0;
  const entries: LogEntry[] = [];
  for (const event of trace.events) {
    if (event.type === 'ping') continue;
    const previous = entries[entries.length - 1];
    if (previous && isDelta(event) && previous.type === event.type && previous.nodeId === event.nodeId && fieldOf(previous.events[0]!) === fieldOf(event)) {
      previous.events.push(event);
      previous.count += 1;
      previous.summary = summaryOf(previous.events[0]!, previous.count);
      continue;
    }
    const epoch = Date.parse(event.ts);
    const data = isRecord(event.data) ? event.data : {};
    entries.push({
      id: event.seq,
      seq: event.seq,
      ts: event.ts,
      epochMs: Number.isFinite(epoch) ? epoch : base,
      offsetMs: Number.isFinite(epoch) ? Math.max(0, epoch - base) : 0,
      type: event.type,
      ...(event.nodeId ? { nodeId: event.nodeId } : {}),
      level: levelOf(event.type, data),
      category: categoryOf(event.type),
      summary: summaryOf(event, 1),
      count: 1,
      events: [event],
    });
  }
  return entries;
}
