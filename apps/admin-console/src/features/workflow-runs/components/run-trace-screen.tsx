'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IconHistory, IconLayoutGrid, IconList, IconRoute } from '@tabler/icons-react';
import Link from 'next/link';
import { parseAsString, useQueryState } from 'nuqs';
import { WorkflowCanvas, type WorkflowCanvasNodeProblem } from '@arcaai/ui/components/workflow-canvas';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { formatDateTime, formatDurationMs, formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { GatewayError } from '@/shared/api';
import { WorkingTenantGate } from '@/shared/tenant-scope/working-tenant-gate';
import { RunInspector, foldRunTrace } from '@/shared/run-inspector';
import { foldRunEvents, type RunView } from '@/shared/sandbox/api/run-fold';
import { useRunTraceStream } from '@/shared/sandbox/api/use-run-trace-stream';
import { NodeGuardrailBadge } from '@/shared/sandbox/components/run-guardrail-summary';
import { useRunLiveEvents } from '../api/live-events';
import { useRunTrace, useWorkflowDefinitionVersion, useWorkflowRun } from '../api/hooks';
import { isNonTerminalRunStatus } from '../api/polling';
import type { RunNodeRollup, WorkflowGraph, WorkflowRunDetail } from '../api/types';
import { humanizeNodeType, toCanvasGraph } from '../lib/graph-layout';
import { problemForLiveNode, problemForRollup } from '../lib/node-problem';
import { correlateRollups, loopIterationsFromEvents } from '../lib/rollup-correlation';
import { FailurePanel } from './failure-panel';
import { GateApprovalPanel } from './gate-approval-panel';
import { NodeRunBadge } from './node-run-badge';
import { RunLiveActivity } from './run-live-activity';
import { RunNodeDetailDrawer } from './run-node-detail-drawer';
import { RunReplayScrubber } from './run-replay-scrubber';
import { RunGuardrailPanel } from './run-guardrail-panel';
import { RunStatusBadge } from './run-status-badge';
import { StopRunButton } from './stop-run-button';
import { RunTraceListView } from './run-trace-list-view';
import { TracePrunedState } from './trace-pruned-state';
import { useRunConnectionNames } from './use-run-connection-names';

const VIEW_VALUES = ['canvas', 'list'] as const;
type View = (typeof VIEW_VALUES)[number];

/** Stable selection key for a rollup — its correlation to a graph node id is best-effort (lib/rollup-correlation), so selection is keyed off the rollup itself, not off a graph node id that might not exist. */
function rollupKey(rollup: Pick<RunNodeRollup, 'nodeType' | 'order'>): string {
  return `${rollup.nodeType}#${rollup.order}`;
}

/** Selection key for a graph node that has no matching rollup — kept distinguishable from a rollup key by prefix. */
function nodeOnlyKey(graphNodeId: string): string {
  return `node:${graphNodeId}`;
}

function isWorkflowGraph(value: unknown): value is WorkflowGraph {
  return typeof value === 'object' && value !== null && Array.isArray((value as { nodes?: unknown }).nodes);
}

/** The step trajectory could not be read (aged out, never captured, or not visible): the run row itself is still worth showing. */
function TraceUnavailable({ run }: { run: WorkflowRunDetail }) {
  return (
    <ScreenTemplate
      header={
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {run.definitionName}
              <RunStatusBadge status={run.status} />
            </span>
          }
          meta={
            <>
              <span>
                v{run.workflowVersionNumber} &middot; {run.workflowSlug}
              </span>
              <span>{run.trigger}</span>
              <span title={formatDateTime(run.startedAt)}>Started {formatRelativeTime(run.startedAt)}</span>
              {run.durationMs !== null ? <span>{formatDurationMs(run.durationMs)}</span> : null}
            </>
          }
        />
      }
      footer={<StatusFooter start={<span>Finished &mdash; no longer updating</span>} />}
    >
      <EmptyState
        icon={IconRoute}
        title="Step details aren’t available for this run"
        description="The run record is shown above, but its step-by-step trace could not be loaded. It may not have been captured or may have aged out."
      />
    </ScreenTemplate>
  );
}

function TraceBody({ runId }: { runId: string }) {
  // Fed back by the SSE hook below once it knows its own status — see that hook's own doc
  // comment for why this two-hook wiring can't be collapsed into one call.
  const [streamDegraded, setStreamDegraded] = useState(false);
  // TASK-1050 W3b — the protocol-v2 admin-trace fold, present only while the guardrail panel is open.
  const [guardrailView, setGuardrailView] = useState<RunView | null>(null);
  const traceQuery = useRunTrace(runId, streamDegraded);
  // F-04 — the protocol-v2 admin trace is the only source that names the exact node a step belongs
  // to (and carries each node's bound inputs/outputs). It is read once here and shared with the
  // guardrail panel. Empty (aged out, no access, offline) falls back to the REST rollup alone.
  // A 403/404 on the trace read is a decision, not a blip: do not open (and retry) the live stream.
  const traceUnavailable = traceQuery.error instanceof GatewayError && (traceQuery.error.isNotFound || traceQuery.error.status === 403);
  const adminTrace = useRunTraceStream(runId, !traceUnavailable);
  const adminView = useMemo(() => (adminTrace.events.length > 0 ? foldRunEvents(adminTrace.events, undefined, runId) : null), [adminTrace.events, runId]);
  // TASK-1114 OD-8 — the SAME stream feeds the read-only Run Inspector (a finished run replays every
  // stored v2 event from `after=0`); there is no second connection. No events (pruned / expired /
  // 403 / 404) = no inspector: the graph and list view below stay the fallback.
  const inspectorTrace = useMemo(
    () => (adminTrace.events.length > 0 ? foldRunTrace(adminTrace.events, { runId, kind: 'workflow' }) : null),
    [adminTrace.events, runId],
  );
  const inspectorLoading = !inspectorTrace && !traceUnavailable && adminTrace.status === 'connecting';
  // TASK-1114 AC-3 (review U-2) — the inspector names the connection a model call ran on.
  const connectionNames = useRunConnectionNames(inspectorTrace !== null);
  const [pickedSpanId, setPickedSpanId] = useState<string | null>(null);
  const trace = traceQuery.data;
  const isLiveRun = isNonTerminalRunStatus(trace?.run.status);
  // TASK-959 §3.4 — `cpuSeconds` lives on the DETAIL route, not the trace's
  // own `run` (`WorkflowRunResponse`, shared with the list page); it lands
  // minutes after the run finishes via the usage outbox, so this is a
  // separate, independently-loading read rather than a field threaded
  // through the trace fetch.
  const runDetailQuery = useWorkflowRun(runId);
  const definitionQuery = useWorkflowDefinitionVersion(trace?.run.workflowVersionId ?? null);
  const [viewParam, setViewParam] = useQueryState('view', parseAsString.withDefault('canvas'));
  const view: View = (VIEW_VALUES as readonly string[]).includes(viewParam) ? (viewParam as View) : 'canvas';
  const [selectedKey, setSelectedKey] = useQueryState('node', parseAsString);

  // Replay/scrub — reads only the durable REST trace already
  // fetched above; `replayStep` is the count of `orderedNodes` REVEALED so far. Only offered
  // for a terminal run (a live run already has its own live front — scrubbing a run that is
  // still moving underneath you is a different feature this ticket doesn't ask for).
  const orderedNodes = useMemo(() => [...(trace?.nodes ?? [])].sort((a, b) => a.order - b.order), [trace]);
  const [replayActive, setReplayActive] = useState(false);
  const [replayStep, setReplayStep] = useState(0);
  const effectiveRollups = useMemo(
    () => (replayActive ? orderedNodes.slice(0, replayStep) : (trace?.nodes ?? [])),
    [replayActive, orderedNodes, replayStep, trace],
  );

  const live = useRunLiveEvents({
    runId,
    // `WorkflowRun.workflowSlug` — unknown until the trace resolves.
    slug: trace?.run.workflowSlug ?? null,
    enabled: isLiveRun,
    onResnapshot: () => void traceQuery.refetch(),
  });
  // Adjusted DURING RENDER, not in an effect (same idiom as `live-events.ts`'s reset-on-runId —
  // react-hooks/set-state-in-effect forbids a synchronous setState in an effect body, and this
  // is the sanctioned "derive one piece of state from another" exception to that rule).
  const [streamStatusSeen, setStreamStatusSeen] = useState(live.status);
  if (live.status !== streamStatusSeen) {
    setStreamStatusSeen(live.status);
    setStreamDegraded(live.status === 'error');
  }

  const graph = definitionQuery.data && isWorkflowGraph(definitionQuery.data.graph) ? definitionQuery.data.graph : null;
  const canvasGraph = useMemo(() => (graph ? toCanvasGraph(graph) : null), [graph]);
  const correlation = useMemo(() => {
    if (!graph) return new Map<string, RunNodeRollup>();
    // Exact attribution by the rollup's own nodeId; the execution-order / authored-order
    // heuristics only serve old runs whose rollups carry none.
    return correlateRollups(graph.nodes, effectiveRollups, adminView?.nodeOrder ?? []);
  }, [graph, effectiveRollups, adminView]);
  // Per-graph-node canvas border (lane C step 6): the durable rollup first, then the
  // LIVE control frame for that exact `nodeId` overrides it — the live frame can arrive before
  // the next REST re-snapshot resolves, and a retry that just started must clear a stale ERROR
  // border from the previous attempt. Replay never consults live state (a completed run's live
  // hook is disabled anyway — see `enabled: isLiveRun` above).
  const nodeProblemById = useMemo(() => {
    const map = new Map<string, WorkflowCanvasNodeProblem>();
    for (const [nodeId, rollup] of correlation) {
      const problem = problemForRollup(rollup);
      if (problem) map.set(nodeId, problem);
    }
    if (!replayActive) {
      for (const [nodeId, payload] of live.nodeStatusById) {
        const problem = problemForLiveNode(payload);
        if (problem) map.set(nodeId, problem);
        else map.delete(nodeId);
      }
    }
    return map;
  }, [correlation, live.nodeStatusById, replayActive]);
  const canvasNodes = useMemo(
    () => canvasGraph?.nodes.map((node) => (nodeProblemById.has(node.id) ? { ...node, problem: nodeProblemById.get(node.id) } : node)) ?? [],
    [canvasGraph, nodeProblemById],
  );
  // Inverse of `correlation`, keyed the same way selection is keyed, so a
  // canvas click (graph node id) and a list click (rollup) resolve to the
  // same selection state either way.
  const graphNodeIdByRollupKey = useMemo(() => {
    const map = new Map<string, string>();
    for (const [graphNodeId, rollup] of correlation) map.set(rollupKey(rollup), graphNodeId);
    return map;
  }, [correlation]);
  const rollupsByKey = useMemo(() => new Map((trace?.nodes ?? []).map((rollup) => [rollupKey(rollup), rollup])), [trace]);

  const selectedRollup = selectedKey ? (rollupsByKey.get(selectedKey) ?? null) : null;
  const selectedGraphNodeId = selectedRollup
    ? (graphNodeIdByRollupKey.get(selectedKey as string) ?? null)
    : selectedKey?.startsWith('node:')
      ? selectedKey.slice('node:'.length)
      : null;
  const selectedNodeType = selectedRollup?.nodeType ?? canvasGraph?.nodes.find((node) => node.id === selectedGraphNodeId)?.type ?? null;

  // MUST be identity-stable: the canvas re-emits its selection whenever its `onSelect` changes
  // (see the note on `handleSelectionChange` in workflow-canvas.tsx).
  const canvasSelectionRef = useRef<string | null>(null);
  const selectGraphNode = useCallback(
    (graphNodeId: string | null) => {
      // The canvas echoes a selection WE pushed (a span picked in the inspector): not a click.
      if (graphNodeId !== null && graphNodeId === canvasSelectionRef.current) return;
      setPickedSpanId(null);
      if (!graphNodeId) return void setSelectedKey(null);
      const rollup = correlation.get(graphNodeId);
      void setSelectedKey(rollup ? rollupKey(rollup) : nodeOnlyKey(graphNodeId));
    },
    [correlation, setSelectedKey],
  );

  // Graph <-> span sync: a span picked in the inspector highlights its graph node (without opening
  // the drawer); a graph/list selection moves the inspector to that node's span.
  const pickedSpan = pickedSpanId && inspectorTrace ? inspectorTrace.spans[pickedSpanId] : undefined;
  const inspectorSelectedSpanId = pickedSpan
    ? pickedSpan.id
    : inspectorTrace && selectedGraphNodeId && inspectorTrace.spans[`node:${selectedGraphNodeId}`]
      ? `node:${selectedGraphNodeId}`
      : null;
  const canvasSelectedNodeId = pickedSpan?.nodeId && canvasGraph?.nodes.some((node) => node.id === pickedSpan.nodeId) ? pickedSpan.nodeId : selectedGraphNodeId;

  useEffect(() => {
    canvasSelectionRef.current = canvasSelectedNodeId;
  }, [canvasSelectedNodeId]);

  if (traceQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (traceUnavailable && runDetailQuery.data) {
    return <TraceUnavailable run={runDetailQuery.data} />;
  }

  if (traceQuery.isError || !trace) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-2xl font-medium tracking-tight">Run trace</h1>
        <ErrorState error={traceQuery.error} onRetry={() => void traceQuery.refetch()} />
      </div>
    );
  }

  const { run, nodes, truncated, tracePruned } = trace;
  const isLive = isLiveRun;

  const mainView = (
    <>
      {tracePruned ? (
        <TracePrunedState startedAt={run.startedAt} />
      ) : definitionQuery.isLoading ? (
        <Skeleton className="h-full w-full" />
      ) : definitionQuery.isError ? (
        <ErrorState error={definitionQuery.error} onRetry={() => void definitionQuery.refetch()} />
      ) : !canvasGraph ? (
        <EmptyState icon={IconRoute} title="No graph available" description="The pinned definition version did not return a readable graph." />
      ) : nodes.length === 0 ? (
        <EmptyState
          icon={IconRoute}
          title="No steps recorded yet"
          description={isLive ? 'This run is still starting — steps will appear as nodes execute.' : 'This run recorded no trajectory steps.'}
        />
      ) : view === 'list' ? (
        // `contentMode="fill"` hands the FULL region height to this child and
        // expects it to own its own scroll (rule 11 §1) — the canvas does via
        // React Flow's internal pane; the list needs an explicit scroll
        // container of its own so it never grows the page instead.
        <div className="h-full min-h-0 overflow-y-auto">
          <RunTraceListView
            nodes={replayActive ? effectiveRollups : nodes}
            onSelect={(rollup) => {
              setPickedSpanId(null);
              void setSelectedKey(rollupKey(rollup));
            }}
            nodeViewFor={(rollup) => {
              const graphNodeId = graphNodeIdByRollupKey.get(rollupKey(rollup));
              return graphNodeId ? (adminView?.nodes[graphNodeId] ?? null) : null;
            }}
          />
        </div>
      ) : (
        <WorkflowCanvas
          nodes={canvasNodes}
          edges={canvasGraph.edges}
          readOnly
          selectedNodeId={canvasSelectedNodeId}
          onSelect={selectGraphNode}
          overlay={(node) => {
            const rollup = correlation.get(node.id);
            // The v2 trace keys nodes by the authored graph node id, so this match is exact.
            const guardrailNode = guardrailView?.nodes[node.id];
            if (!guardrailNode) return rollup ? <NodeRunBadge rollup={rollup} /> : null;
            return (
              <span className="flex flex-wrap items-center gap-1">
                {rollup ? <NodeRunBadge rollup={rollup} /> : null}
                <NodeGuardrailBadge node={guardrailNode} />
              </span>
            );
          }}
          aria-label={`Run trace for ${run.definitionName} v${run.workflowVersionNumber}, pinned to the immutable published version`}
        />
      )}
    </>
  );
  const showInspector = !tracePruned && (inspectorTrace !== null || inspectorLoading);

  return (
    <ScreenTemplate
      contentMode={tracePruned ? 'scroll' : 'fill'}
      header={
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-2">
              {run.definitionName}
              <RunStatusBadge status={run.status} />
            </span>
          }
          meta={
            <>
              <span>
                v{run.workflowVersionNumber} &middot; {run.workflowSlug}
              </span>
              <Link href={`/workflow-studio/${encodeURIComponent(run.workflowVersionId)}`} className="text-foreground underline underline-offset-2">
                Open version {run.workflowVersionNumber} in Studio
              </Link>
              <span>{run.trigger}</span>
              <span title={formatDateTime(run.startedAt)}>Started {formatRelativeTime(run.startedAt)}</span>
              {run.durationMs !== null ? <span>{formatDurationMs(run.durationMs)}</span> : null}
              {run.isSandbox ? <span className="text-warning-strong font-medium">Sandbox run</span> : null}
              {runDetailQuery.data ? (
                <span className="inline-flex items-center gap-1">
                  Worker CPU{' '}
                  {/* `!= null` on purpose: an older gateway (or a test fixture that never
                      declared the field) omits it entirely, and that reads the same as the
                      documented `null` — "no CPU samples recorded". A native `title` matches
                      the "Started …" span right beside it, rather than pulling in a Radix
                      Tooltip (which needs a `TooltipProvider` this screen does not mount). */}
                  {runDetailQuery.data.cpuSeconds != null ? (
                    <span>{runDetailQuery.data.cpuSeconds.toFixed(3)} s</span>
                  ) : (
                    <span
                      tabIndex={0}
                      className="cursor-help underline decoration-dotted"
                      title="No CPU samples recorded for this run."
                      aria-label="Worker CPU: no data"
                    >
                      &mdash;
                    </span>
                  )}
                </span>
              ) : null}
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <StopRunButton slug={run.workflowSlug} runId={run.runId} status={run.status} />
              {!tracePruned ? (
              <div className="flex items-center gap-1 rounded-md border p-0.5">
                <Button
                  type="button"
                  variant={view === 'canvas' ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={view === 'canvas'}
                  onClick={() => void setViewParam(null)}
                >
                  <IconLayoutGrid aria-hidden />
                  Canvas
                </Button>
                <Button
                  type="button"
                  variant={view === 'list' ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={view === 'list'}
                  onClick={() => void setViewParam('list')}
                >
                  <IconList aria-hidden />
                  List
                </Button>
              </div>
              ) : null}
            </div>
          }
        />
      }
      statusBanner={
        <div className="flex flex-col gap-2">
          {/* The gate sits ABOVE the failure summary: a run waiting on a human is an action the
              clinician must take now, whereas the failure panel is a report on what already
              happened. `GateApprovalPanel` renders nothing unless the gate is genuinely
              waiting. */}
          <GateApprovalPanel run={run} />
          <FailurePanel run={run} nodes={nodes} />
          <RunLiveActivity status={live.status} events={live.events} />
          {!tracePruned ? <RunGuardrailPanel runId={runId} view={adminView} onView={setGuardrailView} /> : null}
        </div>
      }
      toolbar={
        !isLive && !tracePruned && nodes.length > 0 ? (
          <div className="flex flex-col gap-2">
            <Button
              type="button"
              variant={replayActive ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={replayActive}
              onClick={() => {
                if (replayActive) {
                  setReplayActive(false);
                } else {
                  setReplayActive(true);
                  setReplayStep(orderedNodes.length);
                }
              }}
            >
              <IconHistory aria-hidden />
              {replayActive ? 'Exit replay' : 'Replay this run'}
            </Button>
            {replayActive ? (
              <RunReplayScrubber
                totalSteps={orderedNodes.length}
                step={replayStep}
                onStepChange={setReplayStep}
                stepLabel={replayStep > 0 && replayStep <= orderedNodes.length ? humanizeNodeType(orderedNodes[replayStep - 1].nodeType) : null}
              />
            ) : null}
          </div>
        ) : undefined
      }
      footer={
        <StatusFooter
          start={<span>{isLive ? 'Live — updating while the run is in progress' : 'Finished — no longer updating'}</span>}
          end={truncated ? <span>Showing the first part of a long run</span> : undefined}
        />
      }
    >
      {showInspector ? (
        <div className="grid h-full min-h-0 grid-rows-[minmax(16rem,1fr)_minmax(24rem,1.2fr)] gap-3 overflow-y-auto">
          <div className="min-h-0">{mainView}</div>
          <div className="min-h-0 overflow-hidden rounded-md border">
            <h2 className="sr-only">Run inspector</h2>
            <RunInspector
              trace={inspectorTrace}
              loading={inspectorLoading}
              connection={inspectorTrace && isLive ? (adminTrace.status === 'connecting' ? 'reconnecting' : 'live') : undefined}
              selectedSpanId={inspectorSelectedSpanId}
              onSelectSpan={setPickedSpanId}
              connectionNames={connectionNames}
            />
          </div>
        </div>
      ) : (
        mainView
      )}

      <RunNodeDetailDrawer
        open={!!selectedKey}
        nodeType={selectedNodeType}
        rollup={selectedRollup}
        nodeView={selectedGraphNodeId ? (adminView?.nodes[selectedGraphNodeId] ?? null) : null}
        loopIterations={loopIterationsFromEvents(live.events, selectedGraphNodeId)}
        liveOutputPreview={selectedGraphNodeId ? live.liveOutputByNodeId.get(selectedGraphNodeId) : undefined}
        onOpenChange={(open) => !open && void setSelectedKey(null)}
      />
    </ScreenTemplate>
  );
}

/** Frame N.1 — Run trace (canvas overlay), tier 30-49. */
export function RunTraceScreen({ runId }: { runId: string }) {
  return (
    <WorkingTenantGate
      title="Run trace"
      description="Workflow runs are tenant-scoped. Pick a working tenant from the top-bar switcher to load this run."
    >
      <TraceBody runId={runId} />
    </WorkingTenantGate>
  );
}
