'use client';

import { useState } from 'react';
import { IconBolt } from '@tabler/icons-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { formatDateTime, formatDurationMs } from '@/shared/format';
import { AttemptGroup } from './attempt-group';
import { humanizeNodeType } from '../lib/graph-layout';
import { LoopIterationDrilldown, type LoopIterationState } from './loop-iteration-drilldown';
import { NodeModelCalls } from './node-model-calls';
import { NodeRunBadge } from './node-run-badge';
import type { NodeView } from '@/shared/sandbox/api/run-fold';
import type { RunNodeRollup } from '../api/types';

/** The loop container's registry key (`packages/workflow-contract/src/node-registry.ts`). The
 *  retired `agentic.loop` name is gone from the vocabulary (F-22). */
const LOOP_NODE_TYPE = 'core.loop';

type DrawerTab = 'input' | 'output' | 'error';

/** Rendered values are capped so one large payload cannot freeze the drawer. */
const MAX_VALUE_CHARS = 8_000;

function renderValue(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? String(value));
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}\n… (shortened)` : text;
}

function PayloadUnavailableNotice({ label }: { label: string }) {
  return (
    <div className="rounded-md border border-dashed p-3 text-sm">
      <p className="text-muted-foreground">
        {label} isn&rsquo;t available for this step. The detailed trace is only kept for a short time after a run, and it can&rsquo;t be read for runs
        that have aged out.
      </p>
    </div>
  );
}

function ValueBlock({ name, value, note }: { name: string; value: unknown; note?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
        <span className="font-mono">{name}</span>
        {note ? <span className="text-muted-foreground text-xs font-normal">{note}</span> : null}
      </div>
      {value === undefined ? (
        <p className="text-muted-foreground text-xs">The value isn&rsquo;t shown in the trace.</p>
      ) : (
        <pre className="max-h-64 overflow-auto font-mono text-xs text-wrap whitespace-pre-wrap">{renderValue(value)}</pre>
      )}
    </div>
  );
}

/**
 * Node-level detail for the run trace (Task 8, extended lane C step 6 into
 * Input/Output/Error tabs). The always-visible summary (status, timing, attempts)
 * sits ABOVE the tabs — the tabs are for the three things a debugger actually digs
 * into per node, matching the ticket's own wording.
 */
export function RunNodeDetailDrawer({
  open,
  nodeType,
  rollup,
  degraded,
  nodeView,
  loopIterations,
  onLoopStep,
  liveOutputPreview,
  onOpenChange,
}: {
  open: boolean;
  /** The authored graph node's `type`, shown even when no rollup matched it (node never reached / no trace). */
  nodeType: string | null;
  rollup: RunNodeRollup | null;
  degraded?: boolean;
  /** This exact node's fold of the protocol-v2 admin trace (keyed by node id) — the source of Input/Output. */
  nodeView?: NodeView | null;
  /** Only meaningful when `nodeType === 'core.loop'` — see `LoopIterationDrilldown`'s own honesty note. */
  loopIterations?: LoopIterationState | null;
  onLoopStep?: (direction: -1 | 1) => void;
  /**
* Live-accumulated `workflow.token.delta` text for this exact node (lane C step 6/8;
   *  see `liveOutputByNodeId`'s own doc comment in `api/live-events.ts`). A PREVIEW only — never
   *  the durable output, and absent once the node settles and the connection's map is cleared. 
 */
  liveOutputPreview?: string;
  onOpenChange: (open: boolean) => void;
}) {
  const [tab, setTab] = useState<DrawerTab>('output');
  const isLoop = nodeType === LOOP_NODE_TYPE;
  const [cursor, setCursor] = useState<number | null>(null);
  const loopState =
    loopIterations && loopIterations.total !== null
      ? { current: Math.min(Math.max(cursor ?? loopIterations.current, 1), loopIterations.total), total: loopIterations.total }
      : (loopIterations ?? null);
  const stepLoop = (direction: -1 | 1) => {
    if (onLoopStep) onLoopStep(direction);
    else if (loopState && loopState.total !== null) setCursor(loopState.current + direction);
  };

  return (
    <Tabs value={tab} onValueChange={(next) => setTab(next as DrawerTab)}>
      <DetailDrawer
        open={open}
        onOpenChange={onOpenChange}
        title={nodeType ? humanizeNodeType(nodeType) : ''}
        meta={nodeType ? <code className="font-mono">{nodeType}</code> : null}
        tabs={
          rollup ? (
            <TabsList variant="line">
              <TabsTrigger value="input">Input</TabsTrigger>
              <TabsTrigger value="output">Output</TabsTrigger>
              <TabsTrigger value="error">Error</TabsTrigger>
            </TabsList>
          ) : null
        }
      >
        {rollup ? (
          <div className="flex flex-col gap-4">
            <NodeRunBadge rollup={rollup} degraded={degraded} />

            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Started</dt>
              <dd>{formatDateTime(rollup.startedAt)}</dd>
              <dt className="text-muted-foreground">Ended</dt>
              <dd>{rollup.endedAt ? formatDateTime(rollup.endedAt) : 'In progress'}</dd>
              <dt className="text-muted-foreground">Duration</dt>
              <dd>{rollup.durationMs !== null ? formatDurationMs(rollup.durationMs) : '—'}</dd>
            </dl>

            <AttemptGroup rollup={rollup} />

            <NodeModelCalls calls={rollup.calls} />

            <TabsContent value="input" className="mt-0">
              {nodeView && nodeView.inputs.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {nodeView.inputs.map((bound) => (
                    <ValueBlock key={bound.input} name={bound.input} value={bound.empty ? '' : bound.value} note={bound.empty ? 'empty' : undefined} />
                  ))}
                </div>
              ) : (
                <PayloadUnavailableNotice label="Input" />
              )}
            </TabsContent>
            <TabsContent value="output" className="mt-0 flex flex-col gap-4">
              {isLoop ? <LoopIterationDrilldown iterations={loopState} onStep={stepLoop} /> : null}
              {liveOutputPreview ? (
                <div className="flex flex-col gap-1.5 rounded-md border p-3">
                  <div className="flex items-center gap-2 text-sm font-medium">
                    <IconBolt aria-hidden className="size-4" />
                    Live output
                    <span className="text-muted-foreground text-xs font-normal">(streaming preview, not the durable record)</span>
                  </div>
                  <pre aria-live="polite" className="max-h-64 overflow-y-auto text-wrap whitespace-pre-wrap font-mono text-xs">
                    {liveOutputPreview}
                  </pre>
                </div>
              ) : nodeView && Object.keys(nodeView.outputs).length > 0 ? (
                <div className="flex flex-col gap-2">
                  {Object.entries(nodeView.outputs).map(([field, value]) => (
                    <ValueBlock key={field} name={field} value={value} />
                  ))}
                </div>
              ) : (
                <PayloadUnavailableNotice label="Output" />
              )}
            </TabsContent>
            <TabsContent value="error" className="mt-0">
              {rollup.errorCode || rollup.status.toUpperCase() === 'ERROR' || rollup.status.toUpperCase() === 'TIMEOUT' ? (
                <div className="flex flex-col gap-3">
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted-foreground">Error code</dt>
                    <dd className="font-mono">{rollup.errorCode ?? nodeView?.error?.code ?? '—'}</dd>
                    <dt className="text-muted-foreground">Status</dt>
                    <dd>{rollup.status}</dd>
                  </dl>
                  {/* TASK-1094 M8 — the run's own account of the failure, beside the code. */}
                  {nodeView?.error ? (
                    <div className="flex flex-col gap-1 text-sm">
                      <p>{nodeView.error.message}</p>
                      {nodeView.error.detail ? <p className="text-muted-foreground font-mono text-xs break-words">{nodeView.error.detail}</p> : null}
                    </div>
                  ) : null}
                </div>
              ) : nodeView?.error ? (
                <div className="flex flex-col gap-1 text-sm">
                  <p>{nodeView.error.message}</p>
                  {nodeView.error.detail ? <p className="text-muted-foreground font-mono text-xs break-words">{nodeView.error.detail}</p> : null}
                </div>
              ) : (
                <p className="text-muted-foreground text-sm">No error was recorded for this node.</p>
              )}
            </TabsContent>
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">
            This node has no recorded step in this run &mdash; it was not reached, or the run ended before it started.
          </p>
        )}
      </DetailDrawer>
    </Tabs>
  );
}
