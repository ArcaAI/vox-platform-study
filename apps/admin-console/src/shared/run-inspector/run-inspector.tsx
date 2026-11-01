'use client';

/**
 * TASK-1114 — the shared Run Inspector (Agent Studio, the Workflow Studio debug dock, the Test tab).
 *
 * Layout: the run header, then a vertical split of [span tree | waterfall] + span detail over the
 * log console. It renders a `RunTrace` and owns no stream: the studio folds its events
 * (`foldRunTrace` / the adapters) and passes the trace in, so one run store feeds every surface.
 *
 * States (Inspector-States board): empty, loading (Skeleton, never a spinner), failed with the
 * partial output kept, cancelled, and reconnecting / resynced banners.
 */
import { IconAlertTriangle, IconPlayerPlay, IconPlugConnectedX, IconRefreshAlert, IconTimeline } from '@tabler/icons-react';
import { useState } from 'react';
import { cn } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Kbd } from '@arcaai/ui/components/shadcn/kbd';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@arcaai/ui/components/shadcn/resizable';
import { ScrollArea } from '@arcaai/ui/components/shadcn/scroll-area';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { formatCost, formatMs, formatTokens } from './lib/format';
import { childrenOf, failingSpanOf } from './lib/run-trace';
import type { RunTrace } from './lib/types';
import { LogConsole } from './log-console';
import { RunHeader } from './run-header';
import { RunStateAnnouncer, type RunConnectionState } from './run-state-announcer';
import { SpanDetail } from './span-detail/span-detail';
import { SpanTree } from './span-tree';
import { SpanWaterfall } from './span-waterfall';

/** Panel sizes by panel id (percentages), as `react-resizable-panels` reports them. */
export type RunInspectorLayout = Record<string, number>;

export interface RunInspectorLayouts {
  /** `{ main, log }` */
  vertical?: RunInspectorLayout;
  /** `{ spans, detail }` */
  horizontal?: RunInspectorLayout;
}

export interface RunInspectorProps {
  /** `null` = no run yet (the empty state). */
  trace: RunTrace | null;
  /** Opening a run whose events have not arrived yet. */
  loading?: boolean;
  /** Transport state of the live stream: `reconnecting` shows the banner. */
  connection?: RunConnectionState;
  onStop?: () => void;
  stopping?: boolean;
  onRerun?: () => void;
  /** The empty state's primary action. */
  onRun?: () => void;
  /** The keyboard shortcut the HOST binds to `onRun` (e.g. `⌘ ↵`), shown on the empty state's button; none when omitted. */
  runShortcutHint?: string;
  /** Controlled selection (canvas ↔ span sync); uncontrolled when omitted. */
  selectedSpanId?: string | null;
  onSelectSpan?: (spanId: string) => void;
  connectionNames?: Readonly<Record<string, string>>;
  /** Persisted pane sizes (per viewer, owned by the studio). */
  defaultLayout?: RunInspectorLayouts;
  onLayoutChange?: (group: 'vertical' | 'horizontal', layout: RunInspectorLayout) => void;
  /**
   * Render the inspector's own visually hidden "Run inspector" heading at this level, with the Log
   * heading one level below, so a host needs no heading of its own. Omitted: no own heading and the
   * Log heading stays an h3 (the host supplies the h2).
   */
  headingLevel?: 1 | 2 | 3 | 4 | 5;
  className?: string;
}

/**
 * Radix wraps a ScrollArea's children in a `display: table` box that never shrinks below its
 * widest row, while the viewport hides horizontal overflow. In a narrow pane the span tree and the
 * span detail grew wider than the pane, and focusing a tab scrolled the detail sideways with no
 * scrollbar to bring it back. A block wrapper makes the content take the pane's width and wrap.
 */
const FIT_SCROLL = 'h-full [&_[data-slot=scroll-area-viewport]>div]:block!';

function InspectorSkeleton() {
  return (
    <div data-slot="run-inspector-loading" aria-hidden className="flex h-full flex-col gap-3 p-3">
      <div className="flex items-center gap-2">
        <Skeleton className="h-5 w-24 rounded-full" />
        <Skeleton className="h-5 w-36 rounded-md" />
        <Skeleton className="h-5 w-28 rounded-md" />
      </div>
      <div className="flex gap-4">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} className="h-4 w-20" />
        ))}
      </div>
      <div className="grid flex-1 grid-cols-[2fr_3fr] gap-3">
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3, 4].map((index) => (
            <Skeleton key={index} className="h-6 w-full" />
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      </div>
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

function Banner({ tone, icon, title, children }: { tone: 'error' | 'warn' | 'info'; icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : undefined}
      data-tone={tone}
      className={cn(
        'flex flex-wrap items-start gap-2 border-b px-3 py-2 text-sm',
        tone === 'error' && 'bg-destructive/10',
        tone === 'warn' && 'bg-warning/10',
        tone === 'info' && 'bg-muted/50',
      )}
    >
      <span aria-hidden className="mt-0.5 shrink-0">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium">{title}</span>
        {children}
      </div>
    </div>
  );
}

export function RunInspector({
  trace,
  loading,
  connection,
  onStop,
  stopping,
  onRerun,
  onRun,
  runShortcutHint,
  selectedSpanId,
  onSelectSpan,
  connectionNames,
  defaultLayout,
  onLayoutChange,
  headingLevel,
  className,
}: RunInspectorProps) {
  const [ownSelection, setOwnSelection] = useState<string>('run');
  const [view, setView] = useState<'tree' | 'waterfall'>('tree');

  // ONE announcer for the inspector's lifetime, at the same tree position in every state (review
  // U-5): a remount would re-insert the region already holding its message (never announced) and
  // reset Pause. With no run its Pause control is not rendered (nothing to pause, nothing invisible
  // to focus).
  const OwnHeading = headingLevel ? (`h${headingLevel}` as const) : null;
  const ownHeading = OwnHeading ? <OwnHeading className="sr-only">Run inspector</OwnHeading> : null;
  const header = (
    <div className="flex items-start">
      {trace ? <RunHeader trace={trace} onStop={onStop} onRerun={onRerun} stopping={stopping} className="flex-1" /> : null}
      <RunStateAnnouncer trace={trace} connection={connection} showPause={trace !== null} className={trace ? 'border-b px-1 py-2' : undefined} />
    </div>
  );

  if (!trace) {
    return (
      <section aria-label="Run inspector" data-slot="run-inspector" className={cn('flex h-full min-h-0 flex-col', className)}>
        {ownHeading}
        {header}
        {loading ? (
          <InspectorSkeleton />
        ) : (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <IconTimeline aria-hidden />
              </EmptyMedia>
              <EmptyTitle>Run a test to see its trace</EmptyTitle>
              <EmptyDescription>Events, model calls, prompt messages and timings appear here while the run streams.</EmptyDescription>
            </EmptyHeader>
            {onRun ? (
              <EmptyContent>
                <Button type="button" onClick={onRun}>
                  <IconPlayerPlay aria-hidden />
                  Run test
                  {runShortcutHint ? <Kbd aria-hidden>{runShortcutHint}</Kbd> : null}
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        )}
      </section>
    );
  }

  const selected = selectedSpanId !== undefined && selectedSpanId !== null && trace.spans[selectedSpanId] ? selectedSpanId : trace.spans[ownSelection] ? ownSelection : 'run';
  const span = trace.spans[selected]!;
  const select = (id: string) => {
    setOwnSelection(id);
    onSelectSpan?.(id);
  };
  const failing = trace.status === 'failed' || trace.status === 'timed_out' ? failingSpanOf(trace) : undefined;
  const nodes = childrenOf(trace, 'run').filter((child) => child.kind === 'node');
  const settledNodes = nodes.filter((node) => node.status === 'ok' || node.status === 'degraded' || node.status === 'skipped').length;

  return (
    <section aria-label="Run inspector" data-slot="run-inspector" className={cn('flex h-full min-h-0 flex-col', className)}>
      {ownHeading}
      {header}

      {connection === 'reconnecting' ? (
        <Banner tone="warn" icon={<IconPlugConnectedX className="size-4" />} title="Live stream interrupted">
          <span className="text-muted-foreground text-xs">Reconnecting… The run keeps going; updates resume from event {trace.lastSeq + 1}.</span>
        </Banner>
      ) : null}
      {trace.resync ? (
        <Banner tone="info" icon={<IconRefreshAlert className="size-4" />} title="Run state re-read">
          <span className="text-muted-foreground text-xs">Some events were trimmed; state re-read from the run snapshot (seq {trace.resync.seq}).</span>
        </Banner>
      ) : null}
      {trace.status === 'failed' || trace.status === 'timed_out' ? (
        <Banner tone="error" icon={<IconAlertTriangle className="text-destructive-strong size-4" />} title={`Run ${trace.status === 'timed_out' ? 'timed out' : 'failed'}${trace.error?.code ? ` · ${trace.error.code}` : ''}`}>
          {trace.error?.message ? <span className="text-xs">{trace.error.message}</span> : null}
          <span className="text-muted-foreground text-xs">Partial output kept · stopped at failure.</span>
          {failing ? (
            <span>
              <Button type="button" variant="outline" size="xs" onClick={() => select(failing.id)}>
                Open the failing span
              </Button>
            </span>
          ) : null}
        </Banner>
      ) : null}
      {trace.status === 'cancelled' ? (
        <Banner tone="info" icon={<IconAlertTriangle className="size-4" />} title={!trace.cancelReason || trace.cancelReason === 'user' ? 'Stopped by you' : 'Run cancelled'}>
          <span className="text-muted-foreground text-xs">
            Cancelled at {formatMs(trace.durationMs)}
            {nodes.length > 0 ? ` · ${settledNodes} of ${nodes.length} nodes` : ''}
          </span>
          {trace.tokens || trace.cost ? (
            <span className="text-muted-foreground text-xs">
              Tokens used before the stop still count: {formatTokens(trace.tokens)}
              {trace.cost ? ` · ${formatCost(trace.cost)} est.` : ''}
            </span>
          ) : null}
        </Banner>
      ) : null}

      <ResizablePanelGroup
        orientation="vertical"
        defaultLayout={defaultLayout?.vertical}
        onLayoutChanged={(layout, meta) => {
          if (meta?.isUserInteraction) onLayoutChange?.('vertical', layout);
        }}
        className="min-h-0 flex-1"
      >
        <ResizablePanel id="main" defaultSize={defaultLayout?.vertical?.main ?? 65} minSize={25} className="min-h-0">
          <ResizablePanelGroup
            orientation="horizontal"
            defaultLayout={defaultLayout?.horizontal}
            onLayoutChanged={(layout, meta) => {
              if (meta?.isUserInteraction) onLayoutChange?.('horizontal', layout);
            }}
            className="h-full"
          >
            <ResizablePanel id="spans" defaultSize={defaultLayout?.horizontal?.spans ?? 40} minSize={20} className="min-w-0">
              <Tabs value={view} onValueChange={(value) => setView(value as 'tree' | 'waterfall')} className="flex h-full min-h-0 flex-col">
                <TabsList variant="line" aria-label="Span view" className="px-3">
                  <TabsTrigger value="tree">Tree</TabsTrigger>
                  <TabsTrigger value="waterfall">Waterfall</TabsTrigger>
                </TabsList>
                <TabsContent value="tree" className="min-h-0">
                  <ScrollArea className={FIT_SCROLL}>
                    <SpanTree trace={trace} selectedId={selected} onSelect={select} />
                  </ScrollArea>
                </TabsContent>
                <TabsContent value="waterfall" className="min-h-0">
                  <ScrollArea className={FIT_SCROLL}>
                    <SpanWaterfall trace={trace} selectedId={selected} onSelect={select} />
                  </ScrollArea>
                </TabsContent>
              </Tabs>
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize span list" />
            <ResizablePanel id="detail" defaultSize={defaultLayout?.horizontal?.detail ?? 60} minSize={25} className="min-w-0">
              <ScrollArea className={FIT_SCROLL}>
                <SpanDetail key={span.id} trace={trace} span={span} connectionNames={connectionNames} className="p-3" />
              </ScrollArea>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
        <ResizableHandle withHandle aria-label="Resize log" />
        <ResizablePanel id="log" defaultSize={defaultLayout?.vertical?.log ?? 35} minSize={12} className="min-h-0">
          <LogConsole
            trace={trace}
            onSelectNode={(nodeId) => {
              const nodeSpan = nodes.find((node) => node.nodeId === nodeId);
              if (nodeSpan) select(nodeSpan.id);
            }}
            headingLevel={headingLevel ? ((headingLevel + 1) as 2 | 3 | 4 | 5 | 6) : 3}
            className="h-full"
          />
        </ResizablePanel>
      </ResizablePanelGroup>
    </section>
  );
}
