'use client';

/**
 * TASK-1114 OD-1 / AC-8 — the Agent Studio (`/agents/[agentId]/studio`): the draft's configuration,
 * the test (input + streamed output) and the Run Inspector side by side, in resizable panes whose
 * sizes persist per viewer.
 *
 *  - Header: name and slug, the version picker, the Draft | Live choice (the reasons and disabled
 *    states of the drawer's old Test tab carry over), Run (Ctrl/⌘+Enter) and Stop (Esc).
 *  - Left: the drawer's Draft form (`draft-config-form.tsx`). Running the draft with unsaved edits
 *    saves them first — the draft bench tests the SAVED draft.
 *  - Center: TEXT_GENERATION — the draft bench (`DraftTestPanel`, task stream → `fromTaskStream`) or
 *    the Live run (`LiveTextPanel`); every other task — the frozen `TaskTestPanel` slot.
 *  - Right: `RunInspector`. A Live run is an agent RUN (OD-5) whose admin trace is folded here
 *    (`useLiveAgentRun`); everything else hands its trace over through `onTrace`.
 *
 * `agentRef` is the lineage slug (the drawer's address); a version row id is accepted too.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { IconPlayerPlay, IconPlayerStop, IconPlugConnectedX, IconRobotOff } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Kbd } from '@arcaai/ui/components/shadcn/kbd';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@arcaai/ui/components/shadcn/resizable';
import { ScrollArea } from '@arcaai/ui/components/shadcn/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@arcaai/ui/components/shadcn/select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { useSession } from '@/shared/auth';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { RunInspector, type RunTrace } from '@/shared/run-inspector';
import { EmptyState } from '@/shared/state/empty-state';
import { WorkingTenantGate } from '@/shared/tenant-scope/working-tenant-gate';
import { AGENT_TASK_LABEL, useAgent, useAgentLineageBySlug, useAgentLineageVersions, useRunConnectionNames, useUpdateAgent, type Agent, type AgentLineage } from '../../api';
import { buildDraftPatch, draftSaveBlockedReason, isDraftDirty, type DraftForm } from '../../lib/draft-patch';
import { AgentConfigurationSummary, FindingsList } from '../agent-overview';
import { DraftConfigForm, draftFromAgent, type SchemaValidity } from '../draft-config-form';
import { DraftTestPanel } from '../draft-test-panel';
import { TaskTestPanel, type LiveRunOutcome, type TaskTestTarget } from '../task-panels';
import type { StudioRunBridge } from './bridge';
import { LiveTextPanel } from './live-text-panel';
import { readStudioLayout, writeStudioLayout, type StudioLayout } from './studio-layout';
import { useLiveAgentRun } from './use-live-agent-run';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Below this container width (rem) the studio's three panes stack vertically (review U-7). */
const STACK_BELOW_REM = 64;

/**
 * Whether the element a callback ref is attached to is narrower than `rem`. Only a ResizeObserver
 * measurement decides (it reports on observe): before one, and on the server, the wide layout.
 */
function useNarrowContainer(rem: number): [(node: HTMLElement | null) => (() => void) | undefined, boolean] {
  const [narrow, setNarrow] = useState(false);
  const ref = useCallback(
    (node: HTMLElement | null) => {
      if (!node || typeof ResizeObserver === 'undefined') return undefined;
      const observer = new ResizeObserver((entries) => {
        const width = (entries.find((entry) => entry.target === node) ?? entries[0])?.contentRect.width ?? 0;
        if (width <= 0) return;
        const rootPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        setNarrow(width < rem * rootPx);
      });
      observer.observe(node);
      return () => observer.disconnect();
    },
    [rem],
  );
  return [ref, narrow];
}

/** An open popup layer (Select listbox, menu, dialog, popover) owns the keys pressed inside it. */
const POPUP_SELECTOR = '[role="listbox"], [role="menu"], [role="dialog"], [role="alertdialog"], [data-radix-popper-content-wrapper]';

/**
 * The panel's own wrapper is `overflow: auto` (react-resizable-panels). Each pane scrolls inside its
 * own ScrollArea / the inspector, so the wrapper must not scroll too: a second, unfocusable scroll
 * container is a WCAG 2.1.1 failure (axe `scrollable-region-focusable`).
 */
const PANE_STYLE = { overflow: 'hidden' } as const;

/** Apple platforms show ⌘, everyone else Ctrl. The server render (and hydration) says ⌘. */
function isApplePlatform(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}
const noSubscription = () => () => undefined;
function useApplePlatform(): boolean {
  return useSyncExternalStore(noSubscription, isApplePlatform, () => true);
}

function insidePopup(target: EventTarget | null): boolean {
  return typeof Element !== 'undefined' && target instanceof Element && target.closest(POPUP_SELECTOR) !== null;
}

export interface AgentStudioScreenProps {
  /** The lineage slug (or one version row's id). */
  agentRef: string;
}

export function AgentStudioScreen({ agentRef }: AgentStudioScreenProps) {
  return (
    <WorkingTenantGate title="Agent Studio">
      <AgentStudioBody agentRef={agentRef} />
    </WorkingTenantGate>
  );
}

function StudioSkeleton() {
  return (
    <div className="flex h-full flex-col gap-4" aria-hidden>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-4 w-40" />
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-9 w-32" />
          <Skeleton className="h-9 w-40" />
          <Skeleton className="h-9 w-20" />
        </div>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[3fr_3fr_4fr] gap-3">
        <Skeleton className="h-full w-full" />
        <Skeleton className="h-full w-full" />
        <Skeleton className="h-full w-full" />
      </div>
    </div>
  );
}

function useStudioLineage(agentRef: string): { lineage: AgentLineage | null; loading: boolean } {
  const isRowId = UUID.test(agentRef);
  const byId = useAgent(isRowId ? agentRef : null);
  const slug = isRowId ? (byId.data?.data.slug ?? null) : agentRef;
  const lineage = useAgentLineageBySlug(slug);
  return { lineage: lineage.data ?? null, loading: (isRowId && byId.isPending) || (!!slug && lineage.isPending) };
}

/** The open draft's edit buffer, always on in the studio (the drawer arms it with "Edit draft"). */
function useDraftBuffer(draftAgent: Agent | null, draftEtag: string | null, elevated: boolean) {
  const update = useUpdateAgent();
  const [buffer, setBuffer] = useState<{ id: string; base: DraftForm; draft: DraftForm; etag: string } | null>(null);
  const [schemaValid, setSchemaValid] = useState<SchemaValidity>({ inputSchema: true, outputSchema: true });
  // Seeded during render when the draft row first arrives (React's prop-derived state pattern).
  if (draftAgent && draftEtag && buffer?.id !== draftAgent.id) {
    const seeded = draftFromAgent(draftAgent);
    setBuffer({ id: draftAgent.id, base: seeded, draft: seeded, etag: draftEtag });
  }
  const dirty = !!buffer && isDraftDirty(buffer.base, buffer.draft);
  const blockedReason = draftAgent && buffer ? draftSaveBlockedReason(draftAgent.task, buffer.draft, schemaValid) : null;

  async function save(): Promise<boolean> {
    if (!draftAgent || !buffer || blockedReason) return false;
    try {
      const saved = await update.mutateAsync({ id: draftAgent.id, etag: buffer.etag, patch: buildDraftPatch(draftAgent.task, buffer.base, buffer.draft, elevated) });
      const seeded = draftFromAgent(saved.data);
      setBuffer({ id: draftAgent.id, base: seeded, draft: seeded, etag: saved.etag ?? buffer.etag });
      toast.success('Draft saved');
      return true;
    } catch (error) {
      // A 412/428 is the inline conflict alert (its Reload re-seeds), never a toast.
      if (!(error instanceof GatewayError && (error.isVersionConflict || error.isMissingPrecondition))) toast.error(error instanceof Error ? error.message : 'Could not save the draft.');
      return false;
    }
  }

  function discard() {
    if (buffer) setBuffer({ ...buffer, draft: buffer.base });
  }

  function reseed(row: Agent, etag: string) {
    const seeded = draftFromAgent(row);
    setBuffer({ id: row.id, base: seeded, draft: seeded, etag });
    update.reset();
  }

  return { buffer, setDraft: (draft: DraftForm) => buffer && setBuffer({ ...buffer, draft }), setSchemaValid, dirty, blockedReason, save, discard, reseed, update };
}

function AgentStudioBody({ agentRef }: AgentStudioScreenProps) {
  const ids = useId();
  const session = useSession();
  const elevated = session.data?.effectiveIsElevated ?? false;
  const { lineage, loading } = useStudioLineage(agentRef);
  const versions = useAgentLineageVersions(lineage);
  const versionRows = useMemo(() => [...(versions.data ?? [])].sort((a, b) => b.versionNumber - a.versionNumber), [versions.data]);
  const draftQuery = useAgent(lineage?.draft?.id ?? null);
  const draftAgent = draftQuery.data?.data ?? null;
  const activeQuery = useAgent(lineage?.active?.id ?? null);
  const activeAgent = activeQuery.data?.data ?? null;
  const editor = useDraftBuffer(draftAgent, draftQuery.data?.etag ?? null, elevated);

  const hasDraft = !!lineage?.draft;
  const hasActive = !!lineage?.active;
  const [chosen, setChosen] = useState<TaskTestTarget | null>(null);
  const target: TaskTestTarget | null = chosen === 'draft' && hasDraft ? 'draft' : chosen === 'active' && hasActive ? 'active' : hasDraft ? 'draft' : hasActive ? 'active' : null;
  const [viewedId, setViewedId] = useState<string | null>(null);
  const viewed = versionRows.find((row) => row.id === viewedId) ?? null;
  const effectiveViewedId = viewed?.id ?? (target === 'active' ? lineage?.active?.id : lineage?.draft?.id) ?? lineage?.active?.id ?? null;
  const viewedRow = versionRows.find((row) => row.id === effectiveViewedId) ?? (effectiveViewedId === draftAgent?.id ? draftAgent : effectiveViewedId === activeAgent?.id ? activeAgent : null);
  const inactivePublished = viewedRow && viewedRow.status === 'PUBLISHED' && !viewedRow.isActive ? viewedRow : null;

  // --- the run, owned by whichever panel is mounted --------------------------------------------
  const live = useLiveAgentRun(lineage?.slug ?? null);
  const connectionNames = useRunConnectionNames();
  const [panelTrace, setPanelTrace] = useState<RunTrace | null>(null);
  const [traceSource, setTraceSource] = useState<'live' | 'panel'>('panel');
  const [running, setRunning] = useState(false);
  const [canRun, setCanRun] = useState(false);
  const [canStop, setCanStop] = useState(false);
  const [canRerun, setCanRerun] = useState(false);
  const runRef = useRef<(() => void) | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const rerunRef = useRef<(() => void) | null>(null);

  const bridge: StudioRunBridge = useMemo(
    () => ({
      registerRun: (run) => {
        runRef.current = run;
        setCanRun(!!run);
      },
      registerStop: (stop) => {
        stopRef.current = stop;
        setCanStop(!!stop);
      },
      registerRerun: (rerun) => {
        rerunRef.current = rerun;
        setCanRerun(!!rerun);
      },
      onRunningChange: setRunning,
      onTrace: (trace) => {
        setPanelTrace(trace);
        setTraceSource('panel');
      },
    }),
    [],
  );
  const { startLiveRun: startLive } = live;
  const startLiveRun = useCallback(
    (body: Record<string, unknown>, signal: AbortSignal): Promise<LiveRunOutcome> => {
      setTraceSource('live');
      return startLive(body, signal);
    },
    [startLive],
  );

  /** The test target; the config pane follows it unless a version is picked explicitly. */
  function chooseTarget(next: TaskTestTarget, viewId: string | null = null) {
    if (running) return;
    setChosen(next);
    setViewedId(viewId);
    setPanelTrace(null);
    setTraceSource('panel');
  }

  /** Picking the draft or the live version also makes it the test target; any other version is shown read-only. */
  function chooseVersion(id: string) {
    if (id === lineage?.draft?.id) chooseTarget('draft', id);
    else if (id === lineage?.active?.id) chooseTarget('active', id);
    else setViewedId(id);
  }

  const draftBlocked = target === 'draft' && editor.dirty && !!editor.blockedReason;
  /** The draft bench tests the SAVED draft: unsaved edits are saved first (Run and Re-run alike). */
  const mustSaveFirst = target === 'draft' && editor.dirty;
  async function saveBeforeRun(): Promise<boolean> {
    if (editor.blockedReason) return false;
    return editor.save();
  }
  async function runNow() {
    if (running || editor.update.isPending || !runRef.current) return;
    if (mustSaveFirst && !(await saveBeforeRun())) return;
    runRef.current?.();
  }
  function stopNow() {
    stopRef.current?.();
  }
  async function rerunNow() {
    if (running || editor.update.isPending || !(rerunRef.current ?? runRef.current)) return;
    if (mustSaveFirst && !(await saveBeforeRun())) return;
    (rerunRef.current ?? runRef.current)?.();
  }

  // AC-12 — Ctrl/⌘+Enter runs, Esc stops (anywhere on the page, the text fields included) — but
  // never a key meant for an open popup: an Esc that closes a Select / menu / dialog must not also
  // cancel a billed run (review U-1).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || insidePopup(event.target)) return;
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void runNow();
      } else if (event.key === 'Escape' && running && stopRef.current) {
        stopNow();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Review U-4 (WCAG 2.4.3) — Run goes disabled while running and Stop unmounts when the run ends,
  // so the focused control is replaced: focus moves to its counterpart, only when it was on it.
  const showStop = running && canStop;
  const apple = useApplePlatform();
  const { runButtonRef, stopButtonRef, onRunFocus, onRunBlur, onStopFocus, onStopBlur } = useFocusHandoff(showStop);

  const [layout, setLayout] = useState<StudioLayout>(() => readStudioLayout());
  const [panesRef, stacked] = useNarrowContainer(STACK_BELOW_REM);
  function rememberLayout(next: StudioLayout) {
    setLayout(next);
    writeStudioLayout(next);
  }

  if (loading) return <StudioSkeleton />;
  if (!lineage) {
    return (
      <ScreenTemplate header={<PageHeader title="Agent Studio" />}>
        <EmptyState icon={IconRobotOff} title="Agent not found" description="This agent does not exist in the working tenant, or it was archived." />
      </ScreenTemplate>
    );
  }

  const testAgent = target === 'draft' ? draftAgent : target === 'active' ? activeAgent : null;
  const trace = traceSource === 'live' ? live.trace : panelTrace;
  const runDisabledReason = !target
    ? 'Open a draft, or make a published version live, to test it.'
    : draftBlocked
      ? `Fix the draft before running: ${editor.blockedReason}`
      : testAgent && !running && !canRun && !editor.update.isPending
        ? // The panel withholds Run (`registerRun(null)`) without saying why: say the usual reason.
          'Fill in the test input to run.'
        : null;

  return (
    <ScreenTemplate
      contentMode="fill"
      header={
        <PageHeader
          title={lineage.name}
          meta={
            <>
              <span className="font-mono">{lineage.slug}</span>
              <Badge variant="outline">{AGENT_TASK_LABEL[lineage.task]}</Badge>
              {target === 'draft' && editor.dirty ? <span>Unsaved edits are saved before the run.</span> : null}
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Label htmlFor={`${ids}-version`} className="text-sm font-normal">
                  Version
                </Label>
                <Select value={effectiveViewedId ?? undefined} onValueChange={chooseVersion}>
                  <SelectTrigger id={`${ids}-version`} size="sm" className="w-44">
                    <SelectValue placeholder="Version" />
                  </SelectTrigger>
                  <SelectContent>
                    {versionRows.map((row) => (
                      <SelectItem key={row.id} value={row.id}>
                        v{row.versionNumber} · {row.isActive ? 'Live' : row.status === 'PUBLISHED' ? 'Published, not live' : row.status === 'DEPRECATED' ? 'Deprecated' : 'Draft'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <RadioGroup
                aria-label="Test target"
                value={target ?? ''}
                onValueChange={(next) => chooseTarget(next as TaskTestTarget)}
                className="flex items-center gap-3 rounded-full border px-3 py-1.5"
              >
                <div className="flex items-center gap-1.5">
                  <RadioGroupItem value="draft" id={`${ids}-draft`} disabled={!hasDraft || running} aria-describedby={!hasDraft ? `${ids}-draft-reason` : undefined} />
                  <Label htmlFor={`${ids}-draft`} className="text-sm font-normal">
                    {hasDraft ? `Draft v${lineage.draft?.versionNumber}` : 'Draft'}
                  </Label>
                </div>
                <div className="flex items-center gap-1.5">
                  <RadioGroupItem value="active" id={`${ids}-active`} disabled={!hasActive || running} aria-describedby={!hasActive ? `${ids}-active-reason` : undefined} />
                  <Label htmlFor={`${ids}-active`} className="text-sm font-normal">
                    {hasActive ? `Live v${lineage.active?.versionNumber}` : 'Live'}
                  </Label>
                </div>
              </RadioGroup>
              {showStop ? (
                <Button ref={stopButtonRef} type="button" variant="outline" onClick={stopNow} onFocus={onStopFocus} onBlur={onStopBlur} aria-keyshortcuts="Escape">
                  <IconPlayerStop aria-hidden className="size-4" />
                  Stop
                  <Kbd aria-hidden>Esc</Kbd>
                </Button>
              ) : null}
              <Button
                ref={runButtonRef}
                type="button"
                onClick={() => void runNow()}
                onFocus={onRunFocus}
                onBlur={onRunBlur}
                disabled={running || !canRun || draftBlocked || editor.update.isPending}
                aria-keyshortcuts="Control+Enter Meta+Enter"
                aria-describedby={runDisabledReason ? `${ids}-run-reason` : undefined}
              >
                {running || editor.update.isPending ? <Spinner /> : <IconPlayerPlay aria-hidden className="size-4" />}
                Run
                <Kbd aria-hidden>{apple ? '⌘ ↵' : 'Ctrl ↵'}</Kbd>
              </Button>
            </div>
          }
        />
      }
      statusBanner={
        <div className="text-muted-foreground flex flex-col gap-0.5 text-xs empty:hidden">
          {!hasDraft ? <span id={`${ids}-draft-reason`}>No draft is open. Branch a new draft from the Versions tab to change and test it before publishing.</span> : null}
          {!hasActive ? <span id={`${ids}-active-reason`}>No version is live yet. Publish and activate one to test what callers get.</span> : null}
          {inactivePublished ? (
            <span>
              v{inactivePublished.versionNumber} is published but not live. Only the live version can be called: activate it from the Versions tab to test it.
            </span>
          ) : null}
          {target === 'active' ? <span>Live tests call v{lineage.active?.versionNumber} exactly as an integration would. The run is billed to the tenant.</span> : null}
          {runDisabledReason ? <span id={`${ids}-run-reason`}>{runDisabledReason}</span> : null}
        </div>
      }
    >
      {/* Review U-7 (WCAG 1.4.10) — below a 64rem container the three panes stack in ONE scrolling
          region (the same tree, re-oriented: a run in flight is never remounted). */}
      <div
        ref={panesRef}
        data-slot="agent-studio-panes"
        data-layout={stacked ? 'stacked' : 'side-by-side'}
        className={stacked ? 'min-h-0 flex-1 overflow-y-auto' : 'flex min-h-0 flex-1 flex-col'}
      >
        <ResizablePanelGroup
          orientation={stacked ? 'vertical' : 'horizontal'}
          defaultLayout={layout.panes}
          onLayoutChanged={(next, meta) => {
            // Only the side-by-side sizes are remembered; the stacked layout is derived.
            if (meta?.isUserInteraction && !stacked) rememberLayout({ ...layout, panes: next });
          }}
          className={stacked ? 'h-[84rem] rounded-lg border' : 'min-h-0 flex-1 rounded-lg border'}
        >
          <ResizablePanel id="config" defaultSize={layout.panes?.config ?? 28} minSize={18} className="flex min-w-0 flex-col" style={PANE_STYLE}>
            <section aria-label="Configuration" className="flex min-h-0 flex-1 flex-col">
              <h2 className="border-b px-3 py-2 text-sm font-medium">Configuration</h2>
              {/* A published version is read-only: the pane can scroll with nothing focusable in it, so
                  the scroller itself takes focus (WCAG 2.1.1, axe `scrollable-region-focusable`). */}
              <div
                tabIndex={0}
                aria-label="Configuration details"
                className="focus-visible:ring-ring min-h-0 flex-1 overflow-y-auto outline-hidden focus-visible:ring-[3px]"
              >
                <div className="flex flex-col gap-4 p-3">
                  <ConfigPane
                    viewed={viewedRow}
                    draftAgent={draftAgent}
                    editor={editor}
                    elevated={elevated}
                    onReload={async () => {
                      const fresh = await draftQuery.refetch();
                      if (fresh.data) editor.reseed(fresh.data.data, fresh.data.etag ?? '');
                    }}
                  />
                </div>
              </div>
            </section>
          </ResizablePanel>
          <ResizableHandle withHandle aria-label="Resize the configuration pane" />
          <ResizablePanel id="test" defaultSize={layout.panes?.test ?? 32} minSize={20} className="flex min-w-0 flex-col" style={PANE_STYLE}>
            <section aria-label="Test" className="flex min-h-0 flex-1 flex-col">
              <h2 className="border-b px-3 py-2 text-sm font-medium">Test input and output</h2>
              <ScrollArea className="min-h-0 flex-1">
                <div className="flex flex-col gap-3 p-3">
                  {!target ? (
                    <EmptyState icon={IconPlayerPlay} title="Nothing to test yet" description="Open a draft to test it before publishing, or make a published version live (Versions → Activate)." />
                  ) : !testAgent ? (
                    <Skeleton className="h-32 w-full" />
                  ) : lineage.task === 'TEXT_GENERATION' ? (
                    target === 'draft' ? (
                      <DraftTestPanel key={testAgent.id} agent={testAgent} studio={bridge} />
                    ) : (
                      <LiveTextPanel key={testAgent.id} agent={testAgent} studio={bridge} startLiveRun={startLiveRun} trace={traceSource === 'live' ? live.trace : null} />
                    )
                  ) : (
                    <TaskTestPanel
                      key={`${target}-${testAgent.id}`}
                      agent={testAgent}
                      target={target}
                      startLiveRun={startLiveRun}
                      onTrace={bridge.onTrace}
                      onRunningChange={bridge.onRunningChange}
                      registerRun={bridge.registerRun}
                      registerStop={bridge.registerStop}
                    />
                  )}
                </div>
              </ScrollArea>
            </section>
          </ResizablePanel>
          <ResizableHandle withHandle aria-label="Resize the run inspector" />
          <ResizablePanel id="inspector" defaultSize={layout.panes?.inspector ?? 40} minSize={25} className="flex min-w-0 flex-col" style={PANE_STYLE}>
            {traceSource === 'live' && live.streamError ? (
              <Alert variant="destructive" className="rounded-none border-x-0 border-t-0">
                <IconPlugConnectedX aria-hidden />
                <AlertTitle>The live trace is unavailable</AlertTitle>
                <AlertDescription>
                  <span>{live.streamError}</span>
                  <span>The run keeps going; its result still appears when it finishes.</span>
                  <Button type="button" variant="outline" size="xs" onClick={live.retryStream}>
                    Retry
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
            <RunInspector
              className="h-auto min-h-0 flex-1"
              trace={trace}
              loading={running && !trace}
              connection={traceSource === 'live' ? live.connection : undefined}
              connectionNames={connectionNames}
              onRerun={!running && !draftBlocked && (canRerun || canRun) ? () => void rerunNow() : undefined}
              onRun={canRun && !running ? () => void runNow() : undefined}
              runShortcutHint={apple ? '⌘ ↵' : 'Ctrl ↵'}
              defaultLayout={layout.inspector}
              onLayoutChange={(group, next) => rememberLayout({ ...layout, inspector: { ...layout.inspector, [group]: next } })}
            />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </ScreenTemplate>
  );
}

/**
 * Tracks whether Run or Stop holds focus, and hands it to the other one when `showStop` flips.
 * A blur that sends focus nowhere because the button was disabled or removed (no `relatedTarget`)
 * keeps the flag: that is exactly the focus loss being repaired.
 */
function lostToNothing(event: React.FocusEvent<HTMLButtonElement>): boolean {
  return event.relatedTarget === null && (event.currentTarget.disabled || !event.currentTarget.isConnected);
}

function useFocusHandoff(showStop: boolean) {
  const runRef = useRef<HTMLButtonElement>(null);
  const stopRef = useRef<HTMLButtonElement>(null);
  const runHadFocus = useRef(false);
  const stopHadFocus = useRef(false);
  const shown = useRef(showStop);

  useLayoutEffect(() => {
    if (shown.current === showStop) return;
    shown.current = showStop;
    if (showStop && runHadFocus.current) stopRef.current?.focus();
    else if (!showStop && stopHadFocus.current) {
      stopHadFocus.current = false;
      runRef.current?.focus();
    }
  }, [showStop]);

  return {
    runButtonRef: runRef,
    stopButtonRef: stopRef,
    onRunBlur: (event: React.FocusEvent<HTMLButtonElement>) => {
      if (!lostToNothing(event)) runHadFocus.current = false;
    },
    onStopBlur: (event: React.FocusEvent<HTMLButtonElement>) => {
      if (!lostToNothing(event)) stopHadFocus.current = false;
    },
    onRunFocus: () => {
      runHadFocus.current = true;
      stopHadFocus.current = false;
    },
    onStopFocus: () => {
      stopHadFocus.current = true;
      runHadFocus.current = false;
    },
  };
}

function ConfigPane({
  viewed,
  draftAgent,
  editor,
  elevated,
  onReload,
}: {
  viewed: Agent | null;
  draftAgent: Agent | null;
  editor: ReturnType<typeof useDraftBuffer>;
  elevated: boolean;
  onReload: () => Promise<void>;
}) {
  if (!viewed) return <Skeleton className="h-48 w-full" />;
  if (draftAgent && viewed.id === draftAgent.id && editor.buffer) {
    return (
      <>
        <OccConflictAlert error={editor.update.error} onReload={() => void onReload()} />
        <DraftConfigForm
          agent={draftAgent}
          draft={editor.buffer.draft}
          onChange={editor.setDraft}
          onSchemaValidityChange={editor.setSchemaValid}
          elevated={elevated}
          saveBlockedReason={editor.blockedReason}
          saving={editor.update.isPending}
          onSubmit={() => void editor.save()}
          onCancel={editor.discard}
        />
        <FindingsList agent={draftAgent} />
      </>
    );
  }
  return (
    <>
      <p className="text-muted-foreground text-xs">v{viewed.versionNumber} is published and cannot change. Open a new draft from the Versions tab to edit it.</p>
      <AgentConfigurationSummary agent={viewed} />
    </>
  );
}
