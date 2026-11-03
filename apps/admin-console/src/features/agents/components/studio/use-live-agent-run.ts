'use client';

/**
 * TASK-1114 OD-5 — the Agent Studio's Live test transport: a TEST agent run
 * (`POST agents/:slug/runs?runKind=test`) whose ADMIN trace (`useRunTraceStream`, which admits
 * agent runs since W1) is folded into the Run Inspector's `RunTrace`. One stream per run: the hook
 * holds one run id at a time and the trace stream follows it.
 *
 * `startLiveRun` resolves once the run settles — its terminal event, or its status read, whichever
 * comes first — with the output read from `…/result` (or the error of a failed run). The status
 * read is polled for the whole run, not only after the stream gives up: the stream adds detail, it
 * is never the authority on completion, so a stream that is lost, still retrying, or closed
 * without a terminal frame cannot strand a finished run. Aborting the signal cancels the run on
 * the gateway (`…/cancel`), which then ends the stream with `run.cancelled`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { foldRunTrace, isTerminalTrace, type RunConnectionState, type RunTrace, type TraceEnvelope } from '@/shared/run-inspector';
import { useRunTraceStream } from '@/shared/sandbox/api/use-run-trace-stream';
import { cancelAgentRun, getAgentRunResult, getAgentRunStatus, startAgentRun } from '../../api';
import type { LiveRunOutcome } from '../task-panels';

interface PendingRun {
  slug: string;
  runId: string;
  resolve: (outcome: LiveRunOutcome) => void;
  settling: boolean;
}

/** Status poll interval while the trace stream is not delivering (lost, retrying or closed). */
const POLL_MS = 1_500;
/** Status poll interval while the trace stream is healthy: it normally ends the run first. */
const POLL_HEALTHY_MS = 3_000;

interface SettledRun {
  runId: string;
  status: LiveRunOutcome['status'];
  traceStatus: RunTrace['status'];
  durationMs?: number;
  error?: LiveRunOutcome['error'];
}

/** The terminal `RunStatus` values; anything else (RUNNING, or a state this console does not know) keeps the run open. */
const TERMINAL_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELED', 'CANCELLED', 'TIMED_OUT']);

function outcomeStatus(status: string): LiveRunOutcome['status'] {
  const upper = status.toUpperCase();
  if (upper === 'COMPLETED') return 'COMPLETED';
  if (upper === 'CANCELED' || upper === 'CANCELLED') return 'CANCELLED';
  return 'FAILED';
}

function settledTraceStatus(status: string): RunTrace['status'] {
  const upper = status.toUpperCase();
  if (upper === 'COMPLETED') return 'completed';
  if (upper === 'CANCELED' || upper === 'CANCELLED') return 'cancelled';
  if (upper === 'TIMED_OUT') return 'timed_out';
  return 'failed';
}

function traceOutcomeStatus(trace: RunTrace): LiveRunOutcome['status'] {
  return trace.status === 'completed' ? 'COMPLETED' : trace.status === 'cancelled' ? 'CANCELLED' : 'FAILED';
}

export interface LiveAgentRun {
  runId: string | null;
  /** The folded admin trace of the current run, `null` before the first run. */
  trace: RunTrace | null;
  connection: RunConnectionState | undefined;
  /** Why the live trace gave up (a 4xx ticket, retries exhausted) — `null` while it is healthy. */
  streamError: string | null;
  /** Re-open a trace stream that gave up (fresh ticket, same cursor). */
  retryStream: () => void;
  /** The frozen `TaskTestPanelProps.startLiveRun`. */
  startLiveRun: (body: Record<string, unknown>, signal: AbortSignal) => Promise<LiveRunOutcome>;
}

export function useLiveAgentRun(slug: string | null): LiveAgentRun {
  const [runId, setRunId] = useState<string | null>(null);
  const stream = useRunTraceStream(runId);
  const pending = useRef<PendingRun | null>(null);
  const [settled, setSettled] = useState<SettledRun | null>(null);

  const folded = useMemo(() => (runId ? foldRunTrace(stream.events as unknown as TraceEnvelope[], { runId, kind: 'agent' }) : null), [runId, stream.events]);
  // A trace that never reached its terminal frame (nothing delivered, or lost part-way) still has a
  // state: the status read says how the run ended.
  const trace = useMemo(() => {
    if (!folded || isTerminalTrace(folded) || settled?.runId !== folded.runId) return folded;
    return { ...folded, status: settled.traceStatus, durationMs: settled.durationMs, error: settled.error };
  }, [folded, settled]);

  const settle = useCallback(async (run: PendingRun, status: LiveRunOutcome['status'], detail: { traceStatus?: RunTrace['status']; durationMs?: number | null; error?: LiveRunOutcome['error'] | null } = {}) => {
    if (run.settling) return;
    run.settling = true;
    const error = status === 'FAILED' ? (detail.error ?? undefined) : undefined;
    setSettled({
      runId: run.runId,
      status,
      traceStatus: detail.traceStatus ?? settledTraceStatus(status),
      durationMs: detail.durationMs ?? undefined,
      error: error ? { code: error.code, message: error.message } : undefined,
    });
    let output: unknown = null;
    if (status === 'COMPLETED') output = await getAgentRunResult(run.slug, run.runId).catch(() => null);
    if (pending.current === run) pending.current = null;
    run.resolve({ runId: run.runId, status, output, ...(error ? { error } : {}) });
  }, []);

  // The run's terminal event settles it.
  useEffect(() => {
    const run = pending.current;
    if (!run || run.runId !== runId || !trace || !isTerminalTrace(trace)) return;
    void settle(run, traceOutcomeStatus(trace), { traceStatus: trace.status, durationMs: trace.durationMs, error: trace.error ? { code: trace.error.code, message: trace.error.message ?? 'The run failed.' } : null });
  }, [runId, trace, settle]);

  // The status read decides completion whatever the stream is doing. Quick while the stream is not
  // delivering (lost, retrying, closed), slow while it is healthy and normally ends the run first.
  const streamQuiet = stream.status !== 'open';
  useEffect(() => {
    const run = pending.current;
    if (!run || run.runId !== runId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;
    const poll = async () => {
      try {
        const state = await getAgentRunStatus(run.slug, run.runId);
        if (cancelled) return;
        if (TERMINAL_STATUSES.has(state.status.toUpperCase())) {
          void settle(run, outcomeStatus(state.status), { traceStatus: settledTraceStatus(state.status), durationMs: state.durationMs, error: state.error });
          return;
        }
      } catch {
        // A failed read is retried on the next tick.
      }
      if (!cancelled) timer = setTimeout(() => void poll(), streamQuiet ? POLL_MS : POLL_HEALTHY_MS);
    };
    // A quiet stream is read at once; a healthy one gets a full interval to deliver the end itself.
    if (streamQuiet) void poll();
    else timer = setTimeout(() => void poll(), POLL_HEALTHY_MS);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [streamQuiet, runId, settle]);

  const startLiveRun = useCallback(
    async (body: Record<string, unknown>, signal: AbortSignal): Promise<LiveRunOutcome> => {
      if (!slug) throw new Error('The agent is not loaded yet.');
      const started = await startAgentRun(slug, body, signal);
      return new Promise<LiveRunOutcome>((resolve) => {
        const run: PendingRun = { slug, runId: started.runId, resolve, settling: false };
        // A newer run supersedes an older one that never settled: it is cancelled on the gateway
        // (review C-7 — not only locally, or it keeps running and billing) and resolves as cancelled.
        const superseded = pending.current;
        if (superseded && !superseded.settling) {
          void cancelAgentRun(superseded.slug, superseded.runId).catch(() => undefined);
          void settle(superseded, 'CANCELLED');
        }
        pending.current = run;
        setRunId(started.runId);
        const cancel = () => void cancelAgentRun(slug, started.runId).catch(() => undefined);
        if (signal.aborted) cancel();
        else signal.addEventListener('abort', cancel, { once: true });
      });
    },
    [slug, settle],
  );

  // A stream that gave up is CLOSED, never "live" (review U-6): the studio says why and offers Retry.
  let connection: RunConnectionState | undefined;
  if (!runId) connection = undefined;
  else if (stream.status === 'error' || stream.status === 'closed') connection = 'closed';
  else if (stream.status === 'connecting' && trace && !isTerminalTrace(trace) && trace.events.length > 0) connection = 'reconnecting';
  else connection = 'live';
  const streamError = runId && stream.status === 'error' ? (stream.error ?? 'The live trace could not be opened.') : null;

  return { runId, trace, connection, streamError, retryStream: stream.reconnect, startLiveRun };
}
