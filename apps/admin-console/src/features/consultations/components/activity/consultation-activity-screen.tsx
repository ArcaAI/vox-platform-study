'use client';

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { IconArrowLeft, IconFileSearch, IconInbox, IconX } from '@tabler/icons-react';
import { parseAsString, parseAsStringLiteral, useQueryState } from 'nuqs';
import type { ActivityEntry, ActivityFeedbackEntry, ActivityAttachmentFailureEntry, ActivityItemEntry, ActivityLifecycleEntry, ActivitySegmentRunEntry, Aggregates, EncounterBlock } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { HistoryTimelineList, useIsMobile } from '@arcaai/ui';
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
import { NotesVersionsTab } from './notes-versions-tab';
import { ConsultationPlayer } from './player/consultation-player';
import { ConsultationPlayerProvider, useConsultationPlayer } from './player/player-context';
import { RecordingTab } from './recording-tab';
import { SegmentRunPanel } from './segment-run-panel';

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-[8.5rem] shrink-0 flex-col gap-0.5 rounded-md border px-3.5 py-2.5 md:min-w-0">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{children}</dd>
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
    // Below md the totals are one row that scrolls on its own, so the pinned top stays short on a phone.
    <dl
      aria-label="Consultation totals"
      tabIndex={0}
      className="focus-visible:ring-ring flex gap-3 overflow-x-auto rounded-md pb-1 focus-visible:ring-2 focus-visible:outline-none md:grid md:grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] md:overflow-visible md:pb-0"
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
 * TASK-1079 — the screen's panels (Screen Template line tabs), shareable in the URL as `?tab=`.
 * Timeline, Notes & versions and AI runs open an item in the detail column (OD-1: AI runs is its own
 * tab, no longer a Timeline filter); Recording, Context and Guardrail are full-width.
 * TASK-1143 OD-3 — Encounters is gone: an old `?tab=encounters` is no longer a known value, so it opens
 * the Timeline, whose bands now carry each encounter's times and the time away between them.
 */
const SCREEN_TABS = ['timeline', 'recording', 'context', 'notes', 'runs', 'guardrail'] as const;
type ScreenTab = (typeof SCREEN_TABS)[number];
const SCREEN_TAB_LABEL: Record<ScreenTab, string> = {
  timeline: 'Timeline',
  recording: 'Recording',
  context: 'Context',
  notes: 'Notes & versions',
  runs: 'AI runs',
  guardrail: 'Guardrail',
};
const DETAIL_TABS: ReadonlySet<ScreenTab> = new Set(['timeline', 'notes', 'runs']);
/** The tabs that always show the player. The audio itself lives above the tabs, and plays on through the others. */
const PLAYER_TABS: ReadonlySet<ScreenTab> = new Set(['timeline', 'recording', 'context']);
const screenTabParser = parseAsStringLiteral(SCREEN_TABS).withDefault('timeline');

type EventEntry = ActivityLifecycleEntry | ActivityFeedbackEntry | ActivityAttachmentFailureEntry;

/** After the detail closes, focus returns to the row that opened it (timeline row, note card or run row). */
function focusRow(id: string) {
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id;
  const target =
    document.querySelector<HTMLElement>(`[data-item-id="${escaped}"]`) ??
    document.getElementById(`timeline-item-${id}-title`)?.closest<HTMLElement>('article') ??
    null;
  target?.focus();
}

/**
 * Whether the player shows on this tab. Sound with no way to stop it is worse than a taller page, so it
 * shows on any tab while something plays, and stays until that tab is left: Pause would otherwise take
 * itself away, and focus with it.
 */
function usePlayerShown(tab: ScreenTab): boolean {
  const playing = useConsultationPlayer()?.playing ?? false;
  const [shownTab, setShownTab] = useState(tab);
  const [held, setHeld] = useState(false);
  if (tab !== shownTab) {
    setShownTab(tab);
    setHeld(playing);
  } else if (playing && !held) {
    setHeld(true);
  }
  return PLAYER_TABS.has(tab) || playing || held;
}

/**
 * One consultation, oldest first: the timeline of everything that happened (grouped by encounter, the
 * time away between encounters marked), its recording and transcript, its context, its notes with
 * their versions, its AI runs and guardrail. Selecting an event opens its detail beside the list
 * (non-modal), or as a full-screen sheet below `md`.
 */
export function ConsultationActivityScreen({ consultationId }: { consultationId: string }) {
  const [tab] = useQueryState('tab', screenTabParser);
  return (
    <ConsultationPlayerProvider key={consultationId} consultationId={consultationId} active={PLAYER_TABS.has(tab)}>
      <ConsultationActivityBody consultationId={consultationId} />
    </ConsultationPlayerProvider>
  );
}

function ConsultationActivityBody({ consultationId }: { consultationId: string }) {
  const [params, setParams] = useActivityParams();
  const [tab, setTab] = useQueryState('tab', screenTabParser);
  const playerShown = usePlayerShown(tab);
  // A control that sends the person to another tab goes away with the tab it was on.
  const tabListRef = useRef<HTMLDivElement>(null);
  const focusTabNext = useRef(false);
  useLayoutEffect(() => {
    if (!focusTabNext.current) return;
    focusTabNext.current = false;
    tabListRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [tab]);
  function jumpToTab(next: ScreenTab | null) {
    focusTabNext.current = true;
    void setTab(next);
  }
  // Below md the detail is a full-screen sheet; from md up it is the second column (master-detail).
  const isMobile = useIsMobile();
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
  // The entry a Notes / AI runs row handed over (it may not be among the timeline's loaded rows).
  const [pickedEntry, setPickedEntry] = useState<ActivityItemEntry | null>(null);
  const [contextSection, setContextSection] = useQueryState('cx', parseAsString.withDefault(DEFAULT_CONTEXT_SECTION));

  const filterState: ActivityFilterState = useMemo(
    () => ({
      group: params.group ?? null,
      kinds: params.kinds ?? [],
      edited: params.edited ?? false,
      agent: params.agent ?? null,
      node: params.node ?? null,
      outcome: params.outcome ?? null,
      stop: params.stop ?? null,
      gr: params.gr ?? null,
    }),
    [params.group, params.kinds, params.edited, params.agent, params.node, params.outcome, params.stop, params.gr],
  );
  const runFilters: RunFilterState = { agent: filterState.agent, node: filterState.node, outcome: filterState.outcome, stop: filterState.stop };
  const filters = serverActivityFilters(filterState, { aiRuns: params.aiRuns ?? undefined, encounterSeq: params.encounterSeq ?? undefined });
  const feed = useConsultationActivity(consultationId, filters);

  const pages = feed.data?.pages ?? [];
  const first = pages[0];
  // TASK-1143 — a session in progress: its state from the tenant stream, newer than this feed's.
  const session = useRunningSession(consultationId, first?.status);
  const shownState = session.row ?? first;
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
    setSegmentRun(null);
    setSelectedEvent(null);
    void setParams({ item: null, v: null, dt: null });
    if (opener) requestAnimationFrame(() => focusRow(opener));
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

  function openContextSection(section: string) {
    setSelectedEvent(null);
    void setContextSection(section);
    jumpToTab('context');
  }

  const forbidden = feed.error instanceof GatewayError && feed.error.status === 403;
  const notFound = feed.error instanceof GatewayError && feed.error.status === 404;
  const hasPanel = selectedItemId !== null || segmentRun !== null || selectedEvent !== null;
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

  const twoColumns = hasPanel && !isMobile && DETAIL_TABS.has(tab);
  const runningSide = session.running && tab === 'timeline' && !hasPanel;
  const stackedSide = runningSide && isMobile;
  const split = twoColumns || (runningSide && !isMobile);
  const masterDetail = (list: ReactNode) => (
    <div
      data-slot="activity-master-detail"
      data-columns={split ? '2' : '1'}
      className={
        split
          ? 'grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'
          : 'flex min-h-0 flex-1 flex-col gap-3'
      }
    >
      <div className={stackedSide ? 'flex h-80 min-w-0 shrink-0 flex-col gap-3' : 'flex min-h-0 min-w-0 flex-1 flex-col gap-3'}>{list}</div>
      {twoColumns ? detail(false) : null}
      {runningSide ? <RunningSessionSide consultationId={consultationId} session={session} encounters={encounters} /> : null}
    </div>
  );

  const timelineRef = useRef<HTMLDivElement>(null);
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
          <Button asChild variant="outline" size="sm">
            <Link href="/consultations">
              <IconArrowLeft aria-hidden />
              Back to consultations
            </Link>
          </Button>
          {forbidden || notFound ? null : (
            <Button asChild variant="outline" size="sm">
              <Link href={`/consultation-review?consultationId=${encodeURIComponent(consultationId)}`}>
                <IconFileSearch aria-hidden />
                Review evidence
              </Link>
            </Button>
          )}
        </>
      }
    />
  );

  // 403 / 404 replace the whole screen: there is nothing in any tab to show.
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

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => void setTab(value === 'timeline' ? null : (value as ScreenTab))}
      className="flex min-h-0 flex-1 flex-col"
    >
      <ScreenTemplate
        contentMode="fill"
        // The pinned group is tall with the player in it. Where it leaves too little room (a phone, a short
        // laptop), the panels keep a usable height and the whole screen scrolls instead of squeezing them.
        // On a phone the running session's column stacks under its events, and the screen is the one scroll.
        className={stackedSide ? 'overflow-y-auto [&>*:nth-child(2)]:flex-none' : 'overflow-y-auto [&>*:nth-child(2)]:min-h-96'}
        header={header}
        stats={
          first?.aggregates && !session.running ? (
            <StatsStrip
              encounters={encounters}
              aggregates={first.aggregates}
              editedItems={`${countHumanEdits(loadedItems)}${feed.hasNextPage ? '+' : ''}`}
            />
          ) : undefined
        }
        statusBanner={
          shownState ? (
            <>
              <RunningSessionStatus session={session} />
              <ConsultationHoldBanner consultationId={consultationId} processingReason={shownState.processingReason} />
            </>
          ) : undefined
        }
        toolbar={playerShown && first ? <ConsultationPlayer /> : undefined}
        tabs={
          <TabsList ref={tabListRef} variant="line" className="max-w-full overflow-x-auto">
            {SCREEN_TABS.map((value) => (
              <TabsTrigger key={value} value={value}>
                {SCREEN_TAB_LABEL[value]}
                {value === 'guardrail' && guardrailCount > 0 ? <span className="tabular-nums">{guardrailCount}</span> : null}
              </TabsTrigger>
            ))}
          </TabsList>
        }
        footer={
          <StatusFooter
            start={
              <span>
                {tab === 'recording'
                  ? 'Transcript and recording share one timeline. Select a line to play it. Items are decrypted for this view and the read is audited.'
                  : session.running
                    ? RUNNING_FOOTER
                    : 'Showing the latest version of every item. Items are decrypted for this view and the read is audited.'}
              </span>
            }
          />
        }
      >
        <TabsContent value="timeline" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* TASK-1078 — the filters sit inside the tab, after the tab list. */}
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
          {masterDetail(timeline)}
        </TabsContent>
        <TabsContent value="recording" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <RecordingTab consultationId={consultationId} encounters={encounters} />
        </TabsContent>
        <TabsContent value="context" className="flex min-h-0 min-w-0 flex-1 flex-col">
          <ContextTab
            consultationId={consultationId}
            encounters={encounters}
            status={first?.status}
            processing={first?.processing}
            section={contextSection}
            onSectionChange={(section) => void setContextSection(section === DEFAULT_CONTEXT_SECTION ? null : section)}
            onOpenItem={(itemId, options) => {
              openItem(itemId, options);
              jumpToTab(options?.tab ?? null);
            }}
            onOpenRuns={() => jumpToTab('runs')}
            onOpenTimeline={() => jumpToTab(null)}
          />
        </TabsContent>
        <TabsContent value="notes" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {masterDetail(
            <NotesVersionsTab
              consultationId={consultationId}
              encounters={encounters}
              selectedItemId={selectedItemId}
              onSelect={(entry) => openItem(entry.id, { entry })}
            />,
          )}
        </TabsContent>
        <TabsContent value="runs" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {masterDetail(
            <AiRunsTab
              consultationId={consultationId}
              filters={runFilters}
              onFiltersChange={(next) => void setParams(next)}
              selectedItemId={selectedItemId}
              onSelect={(entry) => openItem(entry.id, { entry, detailTab: 'run' })}
            />,
          )}
        </TabsContent>
        <TabsContent value="guardrail" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <ConsultationGuardrailTab consultationId={consultationId} />
        </TabsContent>
      </ScreenTemplate>
      <DetailDrawer
        open={isMobile && hasPanel && DETAIL_TABS.has(tab)}
        onOpenChange={(open) => (open ? undefined : closePanels())}
        title={detailTitle}
        size="lg"
      >
        {isMobile ? detail(true) : null}
      </DetailDrawer>
    </Tabs>
  );
}
