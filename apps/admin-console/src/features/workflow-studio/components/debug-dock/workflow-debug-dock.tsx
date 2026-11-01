'use client';

/**
 * TASK-1114 AC-9 / AC-10 (OD-2) — the Composer's bottom Debug console: the shared Run Inspector
 * under the canvas, for quick iteration while editing. It reads the editor's ONE run store (the
 * same controller the Test tab renders, so there is never a second trace stream), opens itself when
 * a run is started from this studio, collapses to a one-line bar, and is resizable by pointer and
 * keyboard (a focusable `separator`: ↑/↓ by a step, PageUp/PageDown by a larger one, Home/End to
 * the bounds). Open state, height and the inspector's pane sizes are per-viewer conveniences in
 * browser storage (`dock-preferences.ts`).
 *
 * Canvas ↔ span selection goes through the graph store (`useSpanNodeSelection`); the failing node
 * is highlighted by the canvas run overlay the editor derives from the same run.
 */
import { IconChevronDown, IconChevronUp, IconPlugConnectedX } from '@tabler/icons-react';
import { useCallback, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cn } from '@arcaai/ui';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { RunInspector, RunStatusChip } from '@/shared/run-inspector';
import { GatewayError } from '@/shared/api';
import type { TestRunController } from '../test-tab/use-test-run';
import { DOCK_MIN_HEIGHT, clampDockHeight, dockMaxHeight, useDockPreferences } from './dock-preferences';
import { useRunConnectionNames } from './use-connection-names';
import { useSpanNodeSelection, useStudioRunTrace } from './use-studio-run-trace';

const STEP_PX = 24;
const PAGE_PX = 96;

export interface WorkflowDebugDockProps {
  controller: TestRunController;
  /** Opens the Test tab (the maximised run view, with the inputs). */
  onOpenTest: () => void;
  /**
   * Why Re-run is withheld (e.g. unsaved edits: a run executes the SAVED definition). `null` when
   * it is available.
   */
  rerunBlockedReason?: string | null;
  className?: string;
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof GatewayError) return cause.message;
  return cause instanceof Error ? cause.message : fallback;
}

export function WorkflowDebugDock({ controller, onOpenTest, rerunBlockedReason = null, className }: WorkflowDebugDockProps) {
  const { preferences, setOpen, setHeight, setLayout } = useDockPreferences();
  const { trace, loading, connection } = useStudioRunTrace(controller);
  const { selectedSpanId, onSelectSpan } = useSpanNodeSelection(trace);
  const connectionNames = useRunConnectionNames(preferences.open);
  const titleId = useId();
  const bodyId = useId();

  // A run started from this studio opens the dock (AC-9). Adjusted during render: the compiler
  // lint forbids `setState` in an effect body.
  const [seenRunId, setSeenRunId] = useState(controller.runId);
  if (controller.runId !== seenRunId) {
    setSeenRunId(controller.runId);
    if (controller.runId !== null && controller.startedLocalAt !== null && !preferences.open) setOpen(true);
  }

  const { open } = preferences;
  // Review U-7 — never taller than 70% of the editor the dock sits in (measured), so it cannot
  // cover the whole canvas. The stored preference is kept; only what renders is clamped.
  const [available, setAvailable] = useState<number | null>(null);
  const sectionRef = useCallback((node: HTMLElement | null) => {
    const editor = node?.parentElement;
    if (!editor || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const measured = (entries.find((entry) => entry.target === editor) ?? entries[0])?.contentRect.height ?? 0;
      if (measured > 0) setAvailable(measured);
    });
    observer.observe(editor);
    return () => observer.disconnect();
  }, []);
  const maxHeight = dockMaxHeight(available);
  const height = Math.min(preferences.height, maxHeight);

  const drag = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(null);
  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      drag.current = { pointerId: event.pointerId, startY: event.clientY, startHeight: height };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    },
    [height],
  );
  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId) return;
      // The dock grows upwards: dragging the handle up makes it taller.
      setHeight(Math.min(current.startHeight + (current.startY - event.clientY), maxHeight));
    },
    [maxHeight, setHeight],
  );
  const endDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }, []);
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const next: Record<string, number> = {
        ArrowUp: height + STEP_PX,
        ArrowDown: height - STEP_PX,
        PageUp: height + PAGE_PX,
        PageDown: height - PAGE_PX,
        Home: DOCK_MIN_HEIGHT,
        End: maxHeight,
      };
      const target = next[event.key];
      if (target === undefined) return;
      event.preventDefault();
      setHeight(Math.min(clampDockHeight(target), maxHeight));
    },
    [height, maxHeight, setHeight],
  );

  const stop = useCallback(async () => {
    try {
      await controller.cancel();
      toast.success('Stop requested — the run ends at its next step boundary.');
    } catch (cause) {
      toast.error(errorMessage(cause, 'The run could not be stopped.'));
    }
  }, [controller]);

  const rerun = useCallback(async () => {
    try {
      await controller.rerun();
    } catch (cause) {
      toast.error(errorMessage(cause, 'The test run could not start.'));
    }
  }, [controller]);

  // Review U-6 — a trace that gave up before (or after) its first event says so, with Retry,
  // instead of leaving the inspector on its "Run a test" empty state.
  const streamError = controller.runId !== null && controller.streamStatus === 'error' ? (controller.streamError ?? 'The live trace could not be opened.') : null;

  const canRerun = controller.lastStartBody !== null && rerunBlockedReason === null && !controller.starting;

  return (
    <section
      ref={sectionRef}
      aria-labelledby={titleId}
      data-slot="workflow-debug-dock"
      data-state={open ? 'open' : 'closed'}
      className={cn('bg-background flex shrink-0 flex-col border-t', className)}
    >
      {open ? (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-label="Resize the debug console"
          aria-controls={bodyId}
          aria-valuenow={height}
          aria-valuemin={DOCK_MIN_HEIGHT}
          aria-valuemax={maxHeight}
          aria-valuetext={`${height} pixels tall`}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          className="group flex h-3 shrink-0 cursor-row-resize touch-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span aria-hidden className="bg-border group-hover:bg-foreground/40 group-focus-visible:bg-ring h-1 w-10 rounded-full" />
        </div>
      ) : null}
      <div className="flex min-h-10 flex-wrap items-center gap-2 px-2 py-1">
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => setOpen(!open)}>
          {open ? <IconChevronDown aria-hidden /> : <IconChevronUp aria-hidden />}
          <span id={titleId}>Debug console</span>
        </Button>
        {!open && trace ? <RunStatusChip status={trace.status} /> : null}
        {rerunBlockedReason && controller.lastStartBody !== null ? (
          <span className="text-muted-foreground text-xs">
            {rerunBlockedReason}
          </span>
        ) : null}
        <Button type="button" variant="link" size="sm" className="ml-auto" onClick={onOpenTest}>
          Open in the Test tab
        </Button>
      </div>
      {open ? (
        <div id={bodyId} data-slot="debug-dock-body" style={{ height }} className="flex min-h-0 flex-col border-t">
          {streamError ? (
            <Alert variant="destructive" className="rounded-none border-x-0 border-t-0">
              <IconPlugConnectedX aria-hidden />
              <AlertTitle>The live trace is unavailable</AlertTitle>
              <AlertDescription>
                <span>{streamError}</span>
                <Button type="button" variant="outline" size="xs" onClick={controller.reconnect}>
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          <RunInspector
            className="h-auto min-h-0 flex-1"
            trace={trace}
            loading={loading}
            connection={connection}
            connectionNames={connectionNames}
            onStop={() => void stop()}
            stopping={controller.cancelling}
            onRerun={canRerun ? () => void rerun() : undefined}
            selectedSpanId={selectedSpanId}
            onSelectSpan={onSelectSpan}
            defaultLayout={preferences.layouts}
            onLayoutChange={setLayout}
          />
        </div>
      ) : null}
    </section>
  );
}
