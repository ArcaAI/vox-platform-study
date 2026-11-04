'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { IconArrowLeft, IconFileSearch, IconInbox, IconInfoCircle, IconX } from '@tabler/icons-react';
import { parseAsString, parseAsStringLiteral, useQueryState } from 'nuqs';
import type { ActivityEntry, ActivityFeedbackEntry, ActivityAttachmentFailureEntry, ActivityItemEntry, ActivityLifecycleEntry, ActivitySegmentRunEntry, Aggregates, EncounterBlock } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { HistoryTimelineList, cn } from '@arcaai/ui';
import { GatewayError } from '@/shared/api';
import { formatNumber } from '@/shared/format';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useActivityParams, useConsultationActivity, type ItemDetailTab } from '../../api';
import { FeedRefresh, RUNNING_FOOTER, RunningSessionSide, RunningSessionStatus, useRunningSession } from '../../live/running-session';
import { guardrailCountsByItem, useConsultationGuardrailNotices, useGuardrailEvaluations } from '../../api/guardrail';
import { ConsultationGuardrailTab } from '../guardrail/consultation-guardrail-tab';
import { ConsultationHoldBanner } from '../guardrail/consultation-hold-banner';
import { ConsultationDetailPanel } from '../consultation-detail-panel';
import { ConsultationStatusBadge } from '../consultation-status-badge';
import { ConsultationHeaderMeta } from './consultation-header-meta';
import { ActivityFilterBar, matchesClientFilters, serverActivityFilters, type ActivityFilterState } from './activity-filters';
import { countHumanEdits, formatRunCost, kindLabel } from './activity-format';
import { ItemBody } from './activity-item-row';
import { buildActivityRows, entryTitle, isItemEntry, segmentRunRowId } from './activity-model';
import { ConsultationNotFound, RestrictedCard, TimelineSkeleton } from './activity-states';
import { AiRunsTab, type RunFilterState } from './ai-runs-tab';
import { ContextTab, DEFAULT_CONTEXT_SECTION } from './context/context-tab';
import { EventDetailPanel } from './event-detail-panel';
import { GuardrailStatCard, type GuardrailAggregates } from './guardrail-stat-card';
import { ItemDetailPanel } from './item-detail-panel';
import { NoteCoverageGapsSection } from './note-coverage-gaps-section';
import { ConsultationPlayer } from './player/consultation-player';
import { ConsultationPlayerProvider } from './player/player-context';
import { RecordingTab } from './recording-tab';
import { SegmentRunPanel } from './segment-run-panel';

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex shrink-0 items-baseline gap-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function StatsStrip({
  encounters,
  aggregates,
  editedItems,
}: {
  encounters: EncounterBlock[];
  aggregates: Aggregates & { guardrail?: GuardrailAggregates };
  /** Human edits counted over the loaded feed; `+` marks a feed with more pages still to load. */
  editedItems: string;
}) {
  return (
    // One line, which scrolls on its own where it is wider than the page, so the top stays short.
    <dl
      aria-label="Consultation totals"
      tabIndex={0}
      className="focus-visible:ring-ring flex shrink-0 gap-x-5 overflow-x-auto rounded-md text-xs whitespace-nowrap focus-visible:ring-2 focus-visible:outline-none"
    >
      <Stat label="Encounters">{encounters.length}</Stat>
      <Stat label="AI runs">{formatNumber(aggregates.aiRunCount)}</Stat>
      <Stat label="Tokens in/out">{`${formatNumber(aggregates.tokensIn)} / ${formatNumber(aggregates.tokensOut)}`}</Stat>
      <Stat label="AI cost">{formatRunCost(aggregates.costMicros)}</Stat>
      <Stat label="Edited items">{editedItems}</Stat>
      <Stat label="Feedback">{`${formatNumber(aggregates.feedbackUp)} up / ${formatNumber(aggregates.feedbackDown)} down`}</Stat>
      {/* TASK-1050 — the guardrail telemetry (counts only), when the gateway recorded it. */}
      <GuardrailStatCard aggregates={aggregates.guardrail} />
    </dl>
  );
}

/**
 * TASK-1149 — the inspector's tabs, shareable in the URL as `?panel=`. Absent means the default: Context,
 * or Transcript once a session has run on this screen.
 */
const PANELS = ['context', 'transcript', 'runs', 'guardrail'] as const;
type Panel = (typeof PANELS)[number];
const PANEL_LABEL: Record<Panel, string> = { context: 'Context', transcript: 'Transcript', runs: 'AI runs', guardrail: 'Guardrail' };
const panelParser = parseAsStringLiteral(PANELS);

/** AC-14 — the page tabs this replaced. Notes is a timeline filter now; any other value opens the default. */
const LEGACY_PANEL: Partial<Record<string, Panel>> = { recording: 'transcript', context: 'context', runs: 'runs', guardrail: 'guardrail' };
const LEGACY_NOTES_TAB = 'notes';

type EventEntry = ActivityLifecycleEntry | ActivityFeedbackEntry | ActivityAttachmentFailureEntry;

/** The row a closed detail came from: on the timeline, or in the inspector's AI runs. Null when it is not on screen. */
function rowElement(id: string, openedFrom: 'timeline' | 'inspector'): HTMLElement | null {
  if (openedFrom === 'inspector') return document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"]`);
  return document.getElementById(`timeline-item-${id}-title`)?.closest<HTMLElement>('article') ?? null;
}

const MD_PX = 768;

function subscribeToResize(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

/**
 * Null until the browser can say. Not `useIsMobile`: it answers false on its first render, and a section
 * mounted for that one render is an audited read on a phone that never shows it.
 */
function useBelowMd(): boolean | null {
  return useSyncExternalStore(subscribeToResize, () => window.innerWidth < MD_PX, () => null);
}

function InspectorSkeleton() {
  return (
    <div role="status" aria-label="Loading the inspector" className="flex flex-col gap-3 p-3">
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
    </div>
  );
}

/**
 * One consultation, oldest first: the player, the timeline of everything that happened (grouped by
 * encounter, the time away between encounters marked), and an inspector beside it with its context,
 * transcript, AI runs and guardrail. Selecting a row shows its detail in the inspector. Below `md` the
 * inspector and the detail open as a full-screen sheet.
 */
export function ConsultationActivityScreen({ consultationId }: { consultationId: string }) {
  return (
    <ConsultationPlayerProvider key={consultationId} consultationId={consultationId} active>
      <ConsultationActivityBody consultationId={consultationId} />
    </ConsultationPlayerProvider>
  );
}

function ConsultationActivityBody({ consultationId }: { consultationId: string }) {
  const [params, setParams] = useActivityParams();
  const [panelParam, setPanel] = useQueryState('panel', panelParser);
  const [legacyTab, setLegacyTab] = useQueryState('tab', parseAsString);
  // Read from the first render, not after the rewrite below: every section's read is audited, so the
  // default section must not read on the way to the one the link named.
  const chosenPanel = panelParam ?? (legacyTab !== null ? (LEGACY_PANEL[legacyTab] ?? null) : null);
  const legacyNotes = legacyTab === LEGACY_NOTES_TAB;
  const legacyRewritten = useRef(false);
  useEffect(() => {
    if (legacyRewritten.current) return;
    legacyRewritten.current = true;
    if (legacyTab === null) return;
    void setLegacyTab(null, { history: 'replace' });
    if (panelParam === null && LEGACY_PANEL[legacyTab]) void setPanel(LEGACY_PANEL[legacyTab], { history: 'replace' });
    if (legacyTab === LEGACY_NOTES_TAB && params.group === null) void setParams({ group: 'notes' }, { history: 'replace' });
  }, [legacyTab, panelParam, params.group, setLegacyTab, setPanel, setParams]);
  // Below md the inspector and the detail are a full-screen sheet.
  const belowMd = useBelowMd();
  const isMobile = belowMd === true;
  const [sessionInfoOpen, setSessionInfoOpen] = useState(false);
  const sessionInfoRef = useRef<HTMLButtonElement>(null);
  const sheetButtonsRef = useRef<HTMLDivElement>(null);
  // TASK-1050 — per-item guardrail badges: the consultation's notices plus its newest evaluations.
  const guardrailNotices = useConsultationGuardrailNotices(consultationId);
  const guardrailEvaluations = useGuardrailEvaluations(consultationId, { limit: 100 });
  const guardrailByItem = useMemo(
    () => guardrailCountsByItem(guardrailNotices.data ?? [], guardrailEvaluations.data?.items ?? []),
    [guardrailNotices.data, guardrailEvaluations.data],
  );
  // TASK-1078 — the fallback for "open" on a gateway whose feed items carry no `guardrailNotices`.
  const openGuardrailItems = useMemo(
    () => new Set((guardrailNotices.data ?? []).filter((notice) => notice.requiresAcknowledgement).flatMap((notice) => notice.itemIds)),
    [guardrailNotices.data],
  );
  const guardrailCount = guardrailNotices.data?.length ?? 0;
  const [segmentRun, setSegmentRun] = useState<ActivitySegmentRunEntry | null>(null);
  // A row that is not an item (a lifecycle or processing move, feedback, a failed file) has no URL of its own.
  const [selectedEvent, setSelectedEvent] = useState<{ id: string; entry: EventEntry } | null>(null);
  // The entry an AI runs row handed over (it may not be among the timeline's loaded rows).
  const [pickedEntry, setPickedEntry] = useState<ActivityItemEntry | null>(null);
  const [contextSection, setContextSection] = useQueryState('cx', parseAsString.withDefault(DEFAULT_CONTEXT_SECTION));

  const filterState: ActivityFilterState = useMemo(
    () => ({
      group: params.group ?? (legacyNotes ? 'notes' : null),
      kinds: params.kinds ?? [],
      edited: params.edited ?? false,
      agent: params.agent ?? null,
      node: params.node ?? null,
      outcome: params.outcome ?? null,
      stop: params.stop ?? null,
      gr: params.gr ?? null,
    }),
    [params.group, legacyNotes, params.kinds, params.edited, params.agent, params.node, params.outcome, params.stop, params.gr],
  );
  const runFilters: RunFilterState = { agent: filterState.agent, node: filterState.node, outcome: filterState.outcome, stop: filterState.stop };
  const filters = serverActivityFilters(filterState, { aiRuns: params.aiRuns ?? undefined, encounterSeq: params.encounterSeq ?? undefined });
  const feed = useConsultationActivity(consultationId, filters);

  const pages = feed.data?.pages ?? [];
  const first = pages[0];
  // TASK-1143 — a session in progress: its state from the tenant stream, newer than this feed's.
  const session = useRunningSession(consultationId, first?.status);
  const shownState = session.row ?? first;
  // Once a session has run here the default stays Transcript, so its end does not move the reader.
  const [sessionRan, setSessionRan] = useState(false);
  if (session.running && !sessionRan) setSessionRan(true);
  const panel: Panel = chosenPanel ?? (sessionRan ? 'transcript' : 'context');
  // Until the role and the status are known, the default section is not: reading one is audited.
  const inspectorReady = belowMd !== null && session.resolved && !feed.isPending;
  const encounters = useMemo(() => {
    const merged = new Map<number, EncounterBlock>();
    for (const page of pages) for (const block of page.encounters) merged.set(block.seq, block);
    return [...merged.values()].sort((a, b) => a.seq - b.seq);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `pages` is rebuilt from `feed.data` every render; keying on the query data keeps the memo stable
  }, [feed.data]);
  const loadedItems: ActivityEntry[] = useMemo(() => pages.flatMap((page) => page.items), [feed.data]); // eslint-disable-line react-hooks/exhaustive-deps -- `pages` derives from `feed.data` (see above)
  const built = useMemo(
    () =>
      buildActivityRows(
        {
          items: loadedItems.filter((entry) => matchesClientFilters(entry, filterState, { counts: guardrailByItem, openItems: openGuardrailItems })),
          encounters,
        },
        (entry) => (
          <>
            <ItemBody entry={entry} guardrail={entry.entryType === 'item' ? guardrailByItem.get(entry.id) : undefined} />
            {entry.entryType === 'item' && entry.kind === 'NOTE' ? (
              <NoteCoverageGapsSection consultationId={consultationId} noteId={entry.id} />
            ) : null}
          </>
        ),
      ),
    [loadedItems, encounters, guardrailByItem, openGuardrailItems, filterState, consultationId],
  );

  const openedFrom = useRef<'timeline' | 'inspector'>('timeline');
  const selectedItemId = params.item;
  const selectedId = selectedItemId ?? (segmentRun ? segmentRunRowId(segmentRun.runId) : (selectedEvent?.id ?? null));
  const detailTab: ItemDetailTab = params.dt ?? 'content';

  function openItem(itemId: string, options: { version?: number; detailTab?: ItemDetailTab; entry?: ActivityItemEntry } = {}) {
    setSegmentRun(null);
    setSelectedEvent(null);
    if (options.entry) setPickedEntry(options.entry);
    void setParams({ item: itemId, v: options.version ?? null, dt: options.detailTab && options.detailTab !== 'content' ? options.detailTab : null });
  }

  function selectRow(id: string) {
    openedFrom.current = 'timeline';
    const entry = built.entries.get(id);
    if (entry?.entryType === 'segment_run') {
      setSegmentRun(entry);
      setSelectedEvent(null);
      void setParams({ item: null, v: null, dt: null });
    } else if (isItemEntry(entry)) {
      openItem(id);
    } else if (entry) {
      setSegmentRun(null);
      setSelectedEvent({ id, entry });
      void setParams({ item: null, v: null, dt: null });
    }
  }

  function closePanels() {
    const opener = selectedId;
    const from = openedFrom.current;
    setSegmentRun(null);
    setSelectedEvent(null);
    void setParams({ item: null, v: null, dt: null });
    // A sheet that goes back to its section keeps focus inside it. Otherwise focus returns to the row, or
    // to the tab when the row is not on screen, so it is not lost with the control that went away.
    if (opener && !(isMobile && chosenPanel !== null)) {
      requestAnimationFrame(() => (rowElement(opener, from) ?? tabListRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus());
    }
  }

  function changeFilters(next: Partial<ActivityFilterState>) {
    const merged = { ...filterState, ...next };
    void setParams({
      group: merged.group,
      kinds: merged.kinds.length > 0 ? merged.kinds : null,
      edited: merged.edited || null,
      agent: merged.agent,
      node: merged.node,
      outcome: merged.outcome,
      stop: merged.stop,
      gr: merged.gr,
      // The legacy `aiRuns` toggle is retired with the Timeline's AI-runs group (OD-1).
      aiRuns: null,
    });
  }

  /** A link in a detail or a section that goes to another tab: the control goes away, so focus goes to the tab. */
  function jumpToPanel(next: Panel) {
    setSegmentRun(null);
    setSelectedEvent(null);
    void setParams({ item: null, v: null, dt: null });
    focusPanelNext.current = next;
    void setPanel(next);
  }

  function openContextSection(section: string) {
    void setContextSection(section);
    jumpToPanel('context');
  }

  /** "See the timeline": it is already on screen, so this shows all of it and goes to its first row. */
  function openTimeline() {
    void setParams({ group: null, kinds: null, edited: null, gr: null, encounterSeq: null });
    if (isMobile) void setPanel(null);
    setFocusFirstRow(true);
  }

  const forbidden = feed.error instanceof GatewayError && feed.error.status === 403;
  const notFound = feed.error instanceof GatewayError && feed.error.status === 404;
  const hasPanel = selectedItemId !== null || segmentRun !== null || selectedEvent !== null;
  // A detail covers the tabs rather than unmounting them, so Close finds the section as it was, with no
  // new audited read. They first mount when first shown: a deep link to a row reads no section behind it.
  const [tabsSeen, setTabsSeen] = useState(false);
  if (!hasPanel && !tabsSeen) setTabsSeen(true);
  const timelineEntry =
    selectedItemId !== null
      ? (built.entries.get(selectedItemId) ?? loadedItems.find((entry) => entry.entryType === 'item' && entry.id === selectedItemId))
      : undefined;
  const selectedEntry = isItemEntry(timelineEntry) ? timelineEntry : pickedEntry?.id === selectedItemId ? pickedEntry : undefined;

  const detail = (embedded: boolean) =>
    selectedItemId !== null ? (
      <ItemDetailPanel
        consultationId={consultationId}
        itemId={selectedItemId}
        entry={selectedEntry ?? undefined}
        version={params.v}
        onVersionChange={(v) => void setParams({ v })}
        tab={detailTab}
        onTabChange={(dt) => void setParams({ dt: dt === 'content' ? null : dt })}
        onClose={closePanels}
        onSelectItem={(itemId, version) => openItem(itemId, { version })}
        embedded={embedded}
      />
    ) : segmentRun ? (
      <SegmentRunPanel
        consultationId={consultationId}
        run={segmentRun}
        onSelectItem={(itemId) => openItem(itemId)}
        onClose={closePanels}
        embedded={embedded}
      />
    ) : selectedEvent ? (
      <EventDetailPanel
        entry={selectedEvent.entry}
        onClose={closePanels}
        onOpenAttachments={() => openContextSection('attachments')}
        embedded={embedded}
      />
    ) : null;

  const detailTitle =
    selectedItemId !== null
      ? selectedEntry
        ? kindLabel(selectedEntry.kind)
        : 'Item'
      : segmentRun
        ? `Segments #${segmentRun.firstSeq}–#${segmentRun.lastSeq}`
        : selectedEvent
          ? entryTitle(selectedEvent.entry)
          : '';

  const tabListRef = useRef<HTMLDivElement>(null);
  const focusPanelNext = useRef<Panel | null>(null);
  useLayoutEffect(() => {
    if (hasPanel || focusPanelNext.current !== panel) return;
    focusPanelNext.current = null;
    tabListRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [panel, hasPanel]);

  const timelineRef = useRef<HTMLDivElement>(null);
  const [focusFirstRow, setFocusFirstRow] = useState(false);
  const feedSettled = !feed.isFetching;
  useEffect(() => {
    if (!focusFirstRow || !feedSettled) return;
    setFocusFirstRow(false);
    // The list is virtual: the rows this filter brought in mount a frame after the data does.
    requestAnimationFrame(() => timelineRef.current?.querySelector<HTMLElement>('article[data-slot="timeline-item"]')?.focus());
  }, [focusFirstRow, feedSettled]);

  function goToLatest() {
    const list = timelineRef.current?.querySelector('[role="feed"]');
    if (!list) return;
    // The list is virtual: the rows this brings in are measured next, and the height moves with them.
    let frames = 5;
    const settle = () => {
      list.scrollTop = list.scrollHeight;
      frames -= 1;
      if (frames > 0) requestAnimationFrame(settle);
    };
    settle();
  }

  let timeline: ReactNode;
  if (feed.isPending) {
    timeline = <TimelineSkeleton />;
  } else if (feed.isError) {
    timeline = <ErrorState title={'Couldn’t load this consultation’s activity'} error={feed.error} onRetry={() => void feed.refetch()} />;
  } else if (built.rows.length === 0) {
    timeline =
      loadedItems.length === 0 && filterState.group === null && params.encounterSeq === null ? (
        <EmptyState icon={IconInbox} title="No activity yet" description="Items from this consultation will appear here as they are created." />
      ) : (
        <EmptyState
          icon={IconInbox}
          title="Nothing matches these filters"
          description="Choose another filter, or All, to see more of this consultation's activity."
          action={
            <Button
              type="button"
              variant="outline"
              onClick={() => void setParams({ group: null, kinds: null, edited: null, gr: null, encounterSeq: null })}
            >
              Clear filters
            </Button>
          }
        />
      );
  } else {
    timeline = (
      <div ref={timelineRef} className="contents">
        <HistoryTimelineList
          items={built.rows}
          inputOrder="asc"
          aria-label="Consultation activity, oldest first"
          selectedId={selectedId}
          onItemSelect={selectRow}
          selectMode="row"
          className="min-h-0 flex-1"
          height="100%"
        />
        {feed.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-center"
            disabled={feed.isFetchingNextPage}
            onClick={() => void feed.fetchNextPage()}
          >
            Load more
          </Button>
        ) : null}
      </div>
    );
  }

  const header = (
    <PageHeader
      title="Consultation"
      meta={
        <>
          <span className="font-mono text-xs break-all">{consultationId}</span>
          {shownState ? (
            <ConsultationStatusBadge
              status={shownState.status}
              processing={shownState.processing}
              processingReason={shownState.processingReason}
              encounterSeq={encounters.at(-1)?.seq}
            />
          ) : null}
          <ConsultationHeaderMeta consultationId={consultationId} />
        </>
      }
      actions={
        <>
          {forbidden || notFound ? null : (
            <>
              <Button ref={sessionInfoRef} type="button" variant="outline" size="sm" onClick={() => setSessionInfoOpen(true)}>
                <IconInfoCircle aria-hidden />
                Session info
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link href={`/consultation-review?consultationId=${encodeURIComponent(consultationId)}`}>
                  <IconFileSearch aria-hidden />
                  Review evidence
                </Link>
              </Button>
            </>
          )}
          <Button asChild variant="outline" size="sm">
            <Link href="/consultations">
              <IconArrowLeft aria-hidden />
              Back to consultations
            </Link>
          </Button>
        </>
      }
    />
  );

  // 403 / 404 replace the whole screen: there is nothing to show.
  if (forbidden || notFound) {
    return <ScreenTemplate header={header}>{forbidden ? <RestrictedCard /> : <ConsultationNotFound />}</ScreenTemplate>;
  }

  const encounterFilter =
    params.encounterSeq !== null ? (
      <Button type="button" variant="secondary" size="sm" onClick={() => void setParams({ encounterSeq: null })}>
        Encounter {params.encounterSeq} only
        <span className="sr-only">, clear this filter</span>
        <IconX aria-hidden />
      </Button>
    ) : null;

  const guardrailCountBadge = guardrailCount > 0 ? <span className="tabular-nums">{guardrailCount}</span> : null;

  const contextPanel = (
    <ContextTab
      consultationId={consultationId}
      encounters={encounters}
      status={first?.status}
      processing={first?.processing}
      section={contextSection}
      onSectionChange={(section) => void setContextSection(section === DEFAULT_CONTEXT_SECTION ? null : section)}
      onOpenItem={(itemId, options) => {
        openedFrom.current = 'inspector';
        openItem(itemId, options);
      }}
      onOpenRuns={() => jumpToPanel('runs')}
      onOpenTimeline={openTimeline}
    />
  );
  // The live transcript while a session runs; the stored one, on the recording's clock, once it stops.
  const transcriptPanel = session.running ? (
    <RunningSessionSide consultationId={consultationId} session={session} encounters={encounters} />
  ) : (
    <RecordingTab consultationId={consultationId} encounters={encounters} active={!hasPanel} />
  );
  const runsPanel = (
    <AiRunsTab
      consultationId={consultationId}
      filters={runFilters}
      onFiltersChange={(next) => void setParams(next)}
      selectedItemId={selectedItemId}
      onSelect={(entry) => {
        openedFrom.current = 'inspector';
        openItem(entry.id, { entry, detailTab: 'run' });
      }}
    />
  );
  const guardrailPanel = <ConsultationGuardrailTab consultationId={consultationId} />;
  const panelBody: Record<Panel, ReactNode> = { context: contextPanel, transcript: transcriptPanel, runs: runsPanel, guardrail: guardrailPanel };

  // By `panel`, not by what Radix has mounted: a tab it is still taking away renders once more, and the
  // default section would read for that one commit on the way to the one that was chosen.
  const inspectorBody = (value: Panel) => (inspectorReady && panel === value ? panelBody[value] : <InspectorSkeleton />);

  const inspector = (
    <section aria-label="Inspector" data-slot="consultation-inspector" className="grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]">
      {hasPanel ? detail(false) : null}
      {tabsSeen ? (
        <Tabs
          hidden={hasPanel}
          value={panel}
          onValueChange={(value) => void setPanel(value as Panel)}
          className={cn('bg-card min-h-0 min-w-0 flex-col gap-0 overflow-hidden rounded-md border', hasPanel ? 'hidden' : 'flex')}
        >
          <TabsList ref={tabListRef} variant="line" aria-label="Inspector sections" className="max-w-full shrink-0 justify-start overflow-x-auto px-3 pt-1">
            {PANELS.map((value) => (
              <TabsTrigger key={value} value={value} className="flex-none">
                {PANEL_LABEL[value]}
                {value === 'guardrail' ? guardrailCountBadge : null}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="context" className="flex min-h-0 min-w-0 flex-1 flex-col p-3">
            {inspectorBody('context')}
          </TabsContent>
          <TabsContent value="transcript" className="flex min-h-0 min-w-0 flex-1 flex-col">
            {inspectorBody('transcript')}
          </TabsContent>
          <TabsContent value="runs" className="flex min-h-0 min-w-0 flex-1 flex-col p-3">
            {inspectorBody('runs')}
          </TabsContent>
          <TabsContent value="guardrail" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-3">
            {inspectorBody('guardrail')}
          </TabsContent>
        </Tabs>
      ) : null}
    </section>
  );

  const sheetOpen = isMobile && (hasPanel || chosenPanel !== null);

  return (
    <div data-slot="consultation-detail" className="flex min-h-0 flex-1 flex-col">
      <ScreenTemplate
        contentMode="fill"
        // The top is tall. Where it leaves too little room (a phone, a short laptop) the panels keep a usable
        // height and the whole screen scrolls instead of squeezing them, and the player stays (AC-11): it sits
        // in the content region so it can stick to the top of this scroll, and the padding keeps a focused
        // control from landing under it.
        className="scroll-pt-48 overflow-y-auto [&>*:nth-child(2)]:min-h-[38rem] md:[&>*:nth-child(2)]:min-h-[60rem] lg:[&>*:nth-child(2)]:min-h-[36rem]"
        header={header}
        statusBanner={
          <>
            {shownState ? (
              <>
                <RunningSessionStatus session={session} />
                <ConsultationHoldBanner consultationId={consultationId} processingReason={shownState.processingReason} />
              </>
            ) : null}
            {first?.aggregates && !session.running ? (
              <StatsStrip
                encounters={encounters}
                aggregates={first.aggregates}
                editedItems={`${countHumanEdits(loadedItems)}${feed.hasNextPage ? '+' : ''}`}
              />
            ) : null}
          </>
        }
        footer={
          <StatusFooter
            start={
              <span>
                {session.running
                  ? RUNNING_FOOTER
                  : panel === 'transcript' && !hasPanel
                    ? 'Transcript and recording share one timeline. Select a line to play it. Items are decrypted for this view and the read is audited.'
                    : 'Showing the latest version of every item. Items are decrypted for this view and the read is audited.'}
              </span>
            }
          />
        }
      >
        {first ? (
          <div data-slot="activity-player" className="bg-background sticky top-0 z-10 shrink-0 pb-3">
            <ConsultationPlayer />
          </div>
        ) : null}
        <div
          data-slot="activity-master-detail"
          className={
            isMobile
              ? 'flex min-h-0 flex-1 flex-col gap-3'
              : 'grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:grid-rows-[minmax(0,1fr)]'
          }
        >
          <div data-slot="activity-timeline" className="flex min-h-0 min-w-0 flex-1 flex-col">
            {/* TASK-1078 — the filters sit with the list they narrow. */}
            {first || loadedItems.length > 0 || filterState.group !== null ? (
              <ActivityFilterBar
                state={filterState}
                onChange={changeFilters}
                extra={
                  <>
                    {encounterFilter}
                    <FeedRefresh session={session} refreshing={feed.isFetching && !feed.isFetchingNextPage} onGoToLatest={goToLatest} />
                  </>
                }
              />
            ) : null}
            {timeline}
          </div>
          {isMobile ? (
            <div ref={sheetButtonsRef} role="group" aria-label="Inspector" className="flex shrink-0 flex-wrap gap-2">
              {PANELS.map((value) => (
                <Button key={value} type="button" variant="outline" size="sm" className="flex-1" data-panel={value} aria-haspopup="dialog" onClick={() => void setPanel(value)}>
                  {PANEL_LABEL[value]}
                  {value === 'guardrail' ? guardrailCountBadge : null}
                </Button>
              ))}
            </div>
          ) : (
            inspector
          )}
        </div>
      </ScreenTemplate>
      <DetailDrawer
        open={sheetOpen}
        onOpenChange={(open) => {
          if (open) return;
          if (hasPanel) {
            closePanels();
          } else {
            void setPanel(null);
            // A sheet with no trigger of its own gives focus back to nothing.
            requestAnimationFrame(() => sheetButtonsRef.current?.querySelector<HTMLElement>(`[data-panel="${panel}"]`)?.focus());
          }
        }}
        title={hasPanel ? detailTitle : PANEL_LABEL[panel]}
        size="lg"
      >
        {!sheetOpen ? null : hasPanel ? (
          detail(true)
        ) : inspectorReady ? (
          <div className="flex h-full min-h-0 flex-col">{panelBody[panel]}</div>
        ) : (
          <InspectorSkeleton />
        )}
      </DetailDrawer>
      <ConsultationDetailPanel
        consultationId={sessionInfoOpen ? consultationId : null}
        onOpenChange={(open) => {
          setSessionInfoOpen(open);
          if (!open) requestAnimationFrame(() => sessionInfoRef.current?.focus());
        }}
      />
    </div>
  );
}
