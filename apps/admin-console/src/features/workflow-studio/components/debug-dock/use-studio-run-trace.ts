'use client';

/**
 * TASK-1114 AC-9 — the Run Inspector's view of the studio's ONE run store.
 *
 * `useStudioRunTrace` folds the run store's events into a `RunTrace` (at the playback cursor, so
 * Freeze view / Step move the inspector with the rest of the Test tab). `useSpanNodeSelection`
 * keeps the inspector's span selection and the canvas's node selection (the graph store) in step:
 * a canvas click selects that node's span, a span click selects (and scrolls to) its node. Both the
 * Composer dock and the Test tab use them, over the same controller — there is no second stream.
 */
import { useCallback, useMemo, useState } from 'react';
import { foldRunTrace, type RunConnectionState, type RunTrace } from '@/shared/run-inspector';
import type { RunTraceStreamStatus } from '@/shared/sandbox/api/use-run-trace-stream';
import { selectSelectedNodeId, useGraphStore, useGraphStoreApi } from '../../store';
import type { TestRunController } from '../test-tab/use-test-run';

export interface StudioRunTrace {
  /** `null` = no run, or a run whose first event has not arrived. */
  trace: RunTrace | null;
  /** A run exists but nothing streamed yet (the inspector's skeleton). */
  loading: boolean;
  connection: RunConnectionState | undefined;
}

function connectionOf(status: RunTraceStreamStatus, hasEvents: boolean): RunConnectionState | undefined {
  switch (status) {
    case 'open':
      return 'live';
    case 'connecting':
      return hasEvents ? 'reconnecting' : 'live';
    case 'error':
    case 'closed':
      return 'closed';
    default:
      return undefined;
  }
}

export function useStudioRunTrace(controller: TestRunController): StudioRunTrace {
  const { runId, events, viewCount, streamStatus } = controller;
  const trace = useMemo(() => {
    if (!runId || events.length === 0) return null;
    const shown = viewCount === null ? events : events.slice(0, viewCount);
    return foldRunTrace(shown, { runId, kind: 'workflow' });
  }, [events, runId, viewCount]);
  return {
    trace,
    loading: runId !== null && events.length === 0 && streamStatus !== 'error',
    connection: connectionOf(streamStatus, events.length > 0),
  };
}

function revealCanvasNode(nodeId: string): void {
  if (typeof document === 'undefined') return;
  queueMicrotask(() => {
    const selector = `.react-flow__node[data-id="${CSS.escape(nodeId)}"]`;
    document.querySelector<HTMLElement>(selector)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
}

export interface SpanNodeSelection {
  selectedSpanId: string | null;
  onSelectSpan: (spanId: string) => void;
}

export function useSpanNodeSelection(trace: RunTrace | null): SpanNodeSelection {
  const storeApi = useGraphStoreApi();
  const selectedNodeId = useGraphStore(selectSelectedNodeId);
  // The span the user picked, and the canvas selection it was picked under: while the canvas
  // selection is unchanged the picked span wins (an LLM call inside a node, or the run itself);
  // a new canvas selection moves the inspector to that node's span.
  const [picked, setPicked] = useState<{ spanId: string; anchor: string | null } | null>(null);

  let selectedSpanId: string | null = null;
  if (trace) {
    if (picked && picked.anchor === selectedNodeId && trace.spans[picked.spanId]) selectedSpanId = picked.spanId;
    else if (selectedNodeId && trace.spans[`node:${selectedNodeId}`]) selectedSpanId = `node:${selectedNodeId}`;
  }

  const onSelectSpan = useCallback(
    (spanId: string) => {
      const nodeId = trace?.spans[spanId]?.nodeId;
      const state = storeApi.getState();
      const onCanvas = nodeId !== undefined && state.nodes.some((node) => node.id === nodeId);
      if (onCanvas && state.selectedNodeId !== nodeId) {
        state.selectNode(nodeId);
        revealCanvasNode(nodeId);
      }
      setPicked({ spanId, anchor: onCanvas ? nodeId : state.selectedNodeId });
    },
    [storeApi, trace],
  );

  return { selectedSpanId, onSelectSpan };
}
