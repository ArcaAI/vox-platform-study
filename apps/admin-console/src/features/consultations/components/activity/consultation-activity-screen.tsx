'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { IconArrowLeft, IconInbox, IconLock } from '@tabler/icons-react';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import type { ActivityEntry, ActivitySegmentRunEntry, Aggregates, EncounterBlock } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { HistoryTimelineList, useIsMobile } from '@arcaai/ui';
import { GatewayError } from '@/shared/api';
import { formatNumber } from '@/shared/format';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useActivityParams, useConsultationActivity } from '../../api';
import { guardrailCountsByItem, useConsultationGuardrailNotices, useGuardrailEvaluations } from '../../api/guardrail';
import { ConsultationGuardrailTab } from '../guardrail/consultation-guardrail-tab';
import { ConsultationHoldBanner } from '../guardrail/consultation-hold-banner';
import { ConsultationStatusBadge } from '../consultation-status-badge';
import { ConsultationHeaderMeta } from './consultation-header-meta';
import { ActivityFilterBar, matchesClientFilters, serverActivityFilters, stopReasonOf, type ActivityFilterState } from './activity-filters';
import { countHumanEdits, formatRunCost, kindLabel } from './activity-format';
import { ItemBody } from './activity-item-row';
import { buildActivityRows, isItemEntry, segmentRunRowId } from './activity-model';
import { GuardrailStatCard, type GuardrailAggregates } from './guardrail-stat-card';
import { NoteCoverageGapsSection } from './note-coverage-gaps-section';
import { SegmentRunPanel } from './segment-run-panel';
import { VersionHistoryPanel } from './version-history-panel';

function ActivitySkeleton() {
  return (
    <div role="status" aria-label="Loading consultation activity" className="flex flex-col gap-3">
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} className="h-20 w-full" />
      ))}
    </div>
  );
}

function RestrictedCard() {
  return (
    <Card role="note" className="mx-auto flex max-w-lg flex-col items-center gap-3 p-10 text-center">
      <IconLock aria-hidden className="text-muted-foreground size-8" />
      <div className="flex flex-col gap-1">
        <p className="font-medium">Restricted</p>
        <p className="text-muted-foreground text-sm">
          Consultation history includes decrypted patient data, so it is limited to platform and tenant administrators. Your account does not have
          access to it.
        </p>
      </div>
    </Card>
  );
}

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
      className="focus-visible:ring-ring flex gap-3 rounded-md focus-visible:ring-2 focus-visible:outline-none overflow-x-auto pb-1 md:grid md:grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] md:overflow-visible md:pb-0"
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
 * One consultation's activity, oldest first: every item the consultation produced, grouped by
 * encounter with the time away between encounters marked, AI runs annotated on the items they
 * produced. Selecting an item opens its version history beside the timeline (non-modal).
 */
/** TASK-1050: the screen's two panels (Screen Template line tabs); shareable in the URL. */
const SCREEN_TABS = ['activity', 'guardrail'] as const;

export function ConsultationActivityScreen({ consultationId }: { consultationId: string }) {
  const [params, setParams] = useActivityParams();
  const [tab, setTab] = useQueryState('tab', parseAsStringLiteral(SCREEN_TABS).withDefault('activity'));
  // Below md the detail is a full-screen sheet; from md up it is the second column (master-detail).
  const isMobile = useIsMobile();
  // TASK-1050 — per-item guardrail badges: the consultation's notices plus its newest evaluations.
  const guardrailNotices = useConsultationGuardrailNotices(consultationId);
  const guardrailEvaluations = useGuardrailEvaluations(consultationId, { limit: 100 });
  const guardrailByItem = useMemo(
    () => guardrailCountsByItem(guardrailNotices.data ?? [], guardrailEvaluations.data?.items ?? []),
    [guardrailNotices.data, guardrailEvaluations.data],
  );
  // TASK-1078 — "open" guardrail items: a notice on them asks for acknowledgement.
  const openGuardrailItems = useMemo(
    () => new Set((guardrailNotices.data ?? []).filter((notice) => notice.requiresAcknowledgement).flatMap((notice) => notice.itemIds)),
    [guardrailNotices.data],
  );
  const [segmentRun, setSegmentRun] = useState<ActivitySegmentRunEntry | null>(null);

  const filterState: ActivityFilterState = useMemo(
    () => ({
      group: params.group ?? null,
      kinds: params.kinds ?? [],
      edited: params.edited ?? false,
      agent: params.agent ?? null,
      stop: params.stop ?? null,
      gr: params.gr ?? null,
    }),
    [params.group, params.kinds, params.edited, params.agent, params.stop, params.gr],
  );
  const filters = serverActivityFilters(filterState, { aiRuns: params.aiRuns ?? undefined, encounterSeq: params.encounterSeq ?? undefined });
  const feed = useConsultationActivity(consultationId, filters);

  const pages = feed.data?.pages ?? [];
  const first = pages[0];
  const encounters = useMemo(() => {
    const merged = new Map<number, EncounterBlock>();
    for (const page of pages) for (const block of page.encounters) merged.set(block.seq, block);
    return [...merged.values()].sort((a, b) => a.seq - b.seq);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `pages` is rebuilt from `feed.data` every render; keying on the query data keeps the memo stable
  }, [feed.data]);
  const loadedItems: ActivityEntry[] = useMemo(() => pages.flatMap((page) => page.items), [feed.data]); // eslint-disable-line react-hooks/exhaustive-deps -- `pages` derives from `feed.data` (see above)
  // The AI-run sub-filter options come from the loaded rows, before the client-side filters apply.
  const runOptions = useMemo(() => {
    const agents = new Set<string>();
    const stops = new Set<string>();
    for (const entry of loadedItems) {
      if (entry.entryType !== 'item' || !entry.run) continue;
      if (entry.run.agentSlug) agents.add(entry.run.agentSlug);
      const stop = stopReasonOf(entry);
      if (stop) stops.add(stop);
    }
    return { agents: [...agents].sort(), stops: [...stops].sort() };
  }, [loadedItems]);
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
  const selectedId = selectedItemId ?? (segmentRun ? segmentRunRowId(segmentRun.runId) : null);

  function selectRow(id: string) {
    const entry = built.entries.get(id);
    if (entry?.entryType === 'segment_run') {
      setSegmentRun(entry);
      void setParams({ item: null, v: null });
    } else if (isItemEntry(entry)) {
      setSegmentRun(null);
      void setParams({ item: id, v: null });
    }
  }

  function selectItem(itemId: string, versionNumber?: number) {
    setSegmentRun(null);
    void setParams({ item: itemId, v: versionNumber ?? null });
  }

  function closePanels() {
    setSegmentRun(null);
    void setParams({ item: null, v: null });
  }

  function changeFilters(next: Partial<ActivityFilterState>) {
    const merged = { ...filterState, ...next };
    void setParams({
      group: merged.group,
      kinds: merged.kinds.length > 0 ? merged.kinds : null,
      edited: merged.edited || null,
      agent: merged.agent,
      stop: merged.stop,
      gr: merged.gr,
      // The legacy `aiRuns` toggle is folded into the AI-runs group.
      aiRuns: null,
    });
  }

  const forbidden = feed.error instanceof GatewayError && feed.error.status === 403;
  const hasPanel = selectedItemId !== null || segmentRun !== null;
  const selectedEntry =
    selectedItemId !== null
      ? (built.entries.get(selectedItemId) ?? loadedItems.find((entry) => entry.entryType === 'item' && entry.id === selectedItemId))
      : undefined;

  const detail = (embedded: boolean) =>
    selectedItemId !== null ? (
      <VersionHistoryPanel
        consultationId={consultationId}
        itemId={selectedItemId}
        entry={isItemEntry(selectedEntry) ? selectedEntry : undefined}
        version={params.v}
        onVersionChange={(v) => void setParams({ v })}
        onClose={closePanels}
        onSelectItem={selectItem}
        embedded={embedded}
      />
    ) : segmentRun ? (
      <SegmentRunPanel consultationId={consultationId} run={segmentRun} onSelectItem={selectItem} onClose={closePanels} embedded={embedded} />
    ) : null;

  const detailTitle =
    selectedItemId !== null
      ? isItemEntry(selectedEntry)
        ? kindLabel(selectedEntry.kind)
        : 'Item'
      : segmentRun
        ? `Segments #${segmentRun.firstSeq}–#${segmentRun.lastSeq}`
        : '';

  let list: React.ReactNode;
  if (feed.isPending) {
    list = <ActivitySkeleton />;
  } else if (forbidden) {
    list = <RestrictedCard />;
  } else if (feed.isError) {
    list = <ErrorState title={'Couldn’t load this consultation’s activity'} error={feed.error} onRetry={() => void feed.refetch()} />;
  } else if (built.rows.length === 0) {
    list =
      loadedItems.length === 0 ? (
        <EmptyState icon={IconInbox} title="No activity yet" description="Items from this consultation will appear here as they are created." />
      ) : (
        <EmptyState
          icon={IconInbox}
          title="Nothing matches these filters"
          description="Choose another filter, or All, to see more of this consultation's activity."
        />
      );
  } else {
    list = (
      <>
        <HistoryTimelineList
          items={built.rows}
          inputOrder="asc"
          aria-label="Consultation activity, oldest first"
          selectedId={selectedId}
          onItemSelect={selectRow}
          height="calc(100svh - 24rem)"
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
        <p className="text-muted-foreground text-xs">
          Showing the latest version of every item. Items are decrypted for this view and the read is audited.
        </p>
      </>
    );
  }

  const twoColumns = hasPanel && !isMobile && !feed.isPending && !forbidden && !feed.isError;
  const body = (
    <div
      data-slot="activity-master-detail"
      data-columns={twoColumns ? '2' : '1'}
      className={
        twoColumns
          ? 'grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]'
          : 'flex min-h-0 flex-1 flex-col'
      }
    >
      <div className="flex min-h-0 min-w-0 flex-col gap-3">{list}</div>
      {twoColumns ? detail(false) : null}
    </div>
  );

  return (
    <Tabs value={tab} onValueChange={(value) => void setTab(value === 'guardrail' ? 'guardrail' : null)} className="flex min-h-0 flex-1 flex-col">
      <ScreenTemplate
        contentMode="fill"
        header={
          <PageHeader
            title="Consultation"
            meta={
              <>
                <span className="font-mono text-xs break-all">{consultationId}</span>
                {first ? (
                  <ConsultationStatusBadge
                    status={first.status}
                    processing={first.processing}
                    processingReason={first.processingReason}
                    encounterSeq={encounters.at(-1)?.seq}
                  />
                ) : null}
                <ConsultationHeaderMeta consultationId={consultationId} />
              </>
            }
            actions={
              <Button asChild variant="outline" size="sm">
                <Link href="/consultations">
                  <IconArrowLeft aria-hidden />
                  Back to consultations
                </Link>
              </Button>
            }
          />
        }
        stats={
          first?.aggregates ? (
            <StatsStrip
              encounters={encounters}
              aggregates={first.aggregates}
              editedItems={`${countHumanEdits(loadedItems)}${feed.hasNextPage ? '+' : ''}`}
            />
          ) : undefined
        }
        statusBanner={first ? <ConsultationHoldBanner consultationId={consultationId} processingReason={first.processingReason} /> : undefined}
        tabs={
          <TabsList variant="line">
            <TabsTrigger value="activity">Activity</TabsTrigger>
            <TabsTrigger value="guardrail">Guardrail</TabsTrigger>
          </TabsList>
        }
      >
        <TabsContent value="activity" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* TASK-1078 — the filters sit inside the tab, after the tab list. */}
          {first || loadedItems.length > 0 || filterState.group !== null ? (
            <ActivityFilterBar state={filterState} onChange={changeFilters} agents={runOptions.agents} stopReasons={runOptions.stops} />
          ) : null}
          {body}
        </TabsContent>
        <TabsContent value="guardrail" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <ConsultationGuardrailTab consultationId={consultationId} />
        </TabsContent>
      </ScreenTemplate>
      <DetailDrawer
        open={isMobile && hasPanel && tab === 'activity'}
        onOpenChange={(open) => (open ? undefined : closePanels())}
        title={detailTitle}
        size="lg"
      >
        {isMobile ? detail(true) : null}
      </DetailDrawer>
    </Tabs>
  );
}
