'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconFilterOff, IconRefresh, IconStethoscope } from '@tabler/icons-react';
import { useIsFetching, useQueryClient, type Query } from '@tanstack/react-query';
import { VirtualizedDataGrid, useContainerBreakpoint, type DataQueryState, type GroupByConfig, type SortRule } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { isElevated, isTenantAdmin, useSession } from '@/shared/auth';
import { useAdminGridParams } from '@/shared/data/admin-data-grid';
import { normalizeList } from '@/shared/data/envelopes';
import { gridPersistence } from '@/shared/data/grid-persistence';
import { formatNumber } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorBanner, ErrorState } from '@/shared/state/error-state';
import { CONSULTATION_STATUSES, VISIT_TYPES, consultationKeys, useConsultations } from '../api';
import type { Consultation, ConsultationStatus, ConsultationVisitType, ListConsultationsParams } from '../api';
import { formatClock } from '../live/live-format';
import { groupSessions } from '../live/live-model';
import { Banner, ConnectionBanner, LatestChanges, LiveState, PausedBanner, plural } from '../live/live-status';
import { useConsultationsShow } from '../live/use-consultations-view';
import { useLiveAnnouncements } from '../live/use-live-announcements';
import { useLiveMonitor, type UseLiveMonitorResult } from '../live/use-live-monitor';
import { useNow } from '../live/use-now';
import { AggregateStrip } from './aggregate-chart-card';
import { LIST_GROUP_TITLE, LIST_SHOW, buildConsultationsList, type ListFilters, type ListGroupKey, type ListRow, type ListShow } from './consultations-list-model';
import { ConsultationsListContext, LIST_GRID_CLASS, useConsultationColumns, useListRowFocus } from './consultations-table';

/** Latest-updated first, the gateway's own default (TASK-999). */
const CONSULTATIONS_DEFAULT_SORT: SortRule[] = [{ id: 'updatedAt', desc: true }];

/** Two lines per row: status and its reason, doctor and department. */
const ROW_HEIGHT_PX = 56;

/** How often the sessions coming and going may re-read the list. */
const LIST_REREAD_MIN_INTERVAL_MS = 3_000;

const GROUP_FOR_TITLE = Object.fromEntries((Object.entries(LIST_GROUP_TITLE) as [ListGroupKey, string][]).map(([key, title]) => [title, key])) as Record<string, ListGroupKey>;

const CHIP_LABEL: Record<ListShow, string> = { all: 'All', ...LIST_GROUP_TITLE };

/** Scalar value of a single-value faceted filter from the grid query-state. */
function scalarFilterValue(state: DataQueryState, id: string): string {
  const rule = state.filters.find((filter) => filter.id === id);
  if (!rule) return '';
  return Array.isArray(rule.value) ? String(rule.value[0] ?? '') : String(rule.value ?? '');
}

/**
 * Everything but the live list: the stream keeps that current, and each read of it writes an audit row.
 * A read here would also race the frames, which only a read the monitor started holds back.
 */
const notTheLiveList = (query: Query) => query.queryKey[1] !== 'live';

function RefreshAction() {
  const queryClient = useQueryClient();
  const isFetching = useIsFetching({ queryKey: consultationKeys.root, predicate: notTheLiveList }) > 0;
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={isFetching}
      onClick={() => void queryClient.invalidateQueries({ queryKey: consultationKeys.root, predicate: notTheLiveList })}
    >
      {isFetching ? <Spinner /> : <IconRefresh aria-hidden />}
      Refresh
    </Button>
  );
}

function RefreshStatus() {
  const isFetching = useIsFetching({ queryKey: consultationKeys.root, predicate: notTheLiveList }) > 0;
  return <span>{isFetching ? 'Refreshing' : 'Read-only'}</span>;
}

/** An elevated session with no working tenant: totals across tenants. Rows need a tenant, so no table. */
function CrossTenantAggregateView() {
  return (
    <ScreenTemplate
      header={<PageHeader title="Consultations" actions={<RefreshAction />} />}
      statusBanner={<Banner>Cross-tenant totals only. Select a working tenant to browse consultations.</Banner>}
      footer={<StatusFooter start={<RefreshStatus />} />}
    >
      <AggregateStrip />
    </ScreenTemplate>
  );
}

/**
 * A session that ended is on no page the list has loaded, and one that started changes the list's total,
 * so the set of live ids changing is what re-reads it. `ids` is null until the monitor has joined.
 */
function useListFollowsLiveSet(ids: string | null, refetch: () => unknown) {
  const known = useRef<string | null>(null);
  const lastRead = useRef(0);
  useEffect(() => {
    if (ids === null) return undefined;
    if (known.current === null || known.current === ids) {
      known.current = ids;
      return undefined;
    }
    known.current = ids;
    const timer = setTimeout(
      () => {
        lastRead.current = Date.now();
        void refetch();
      },
      Math.max(0, lastRead.current + LIST_REREAD_MIN_INTERVAL_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [ids, refetch]);
}

function ShowChips({ show, counts, onChange }: { show: ListShow; counts: Record<ListShow, number | null>; onChange: (next: ListShow) => void }) {
  return (
    <div role="group" aria-label="Show" className="flex items-center gap-1 overflow-x-auto">
      {LIST_SHOW.map((chip) => (
        <Button key={chip} type="button" variant={show === chip ? 'secondary' : 'ghost'} size="sm" aria-pressed={show === chip} onClick={() => onChange(chip)}>
          {CHIP_LABEL[chip]}
          {counts[chip] === null ? null : <span className="tabular-nums">{formatNumber(counts[chip])}</span>}
        </Button>
      ))}
    </div>
  );
}

function HeaderMeta({ consultations, live }: { consultations: number; live: { active: number; attention: number } | null }) {
  const dot = <span aria-hidden>·</span>;
  return (
    <>
      <span>{formatNumber(consultations)} consultations</span>
      {live ? (
        <>
          {dot}
          <span>{formatNumber(live.active)} running or open</span>
          {dot}
          <span>
            {formatNumber(live.attention)} {plural(live.attention, 'needs', 'need')} attention
          </span>
        </>
      ) : null}
    </>
  );
}

/** The one list. `live` is absent for a caller the monitor is not for: same table, nothing live. */
function ConsultationsList({ live, now: liveNow, announcement }: { live: UseLiveMonitorResult | null; now?: number; announcement?: string }) {
  const query = useAdminGridParams({ defaultSort: CONSULTATIONS_DEFAULT_SORT });
  const [show, setShow] = useConsultationsShow();
  const [feedOpen, setFeedOpen] = useState(false);
  const [mountedAt] = useState(() => Date.now());
  const now = liveNow ?? mountedAt;
  const { rootRef, onRowLeaving } = useListRowFocus();
  const tableRef = useRef<HTMLDivElement>(null);
  const { width } = useContainerBreakpoint(tableRef);
  const columns = useConsultationColumns(width);

  const patientId = scalarFilterValue(query.queryState, 'patientId');
  const doctorId = scalarFilterValue(query.queryState, 'doctorId');
  const departmentId = scalarFilterValue(query.queryState, 'departmentId');
  const statusValue = scalarFilterValue(query.queryState, 'status');
  const typeValue = scalarFilterValue(query.queryState, 'type');
  const status = (CONSULTATION_STATUSES as readonly string[]).includes(statusValue) ? (statusValue as ConsultationStatus) : undefined;
  const type = (VISIT_TYPES as readonly string[]).includes(typeValue) ? (typeValue as ConsultationVisitType) : undefined;

  // page/limit/sort come from the shared grid-state pipeline, which already applies the 0-based-state ->
  // 1-based-request conversion this endpoint expects. The filters stay hand-built: this endpoint takes
  // plain top-level params, not the bracket grammar `toListParams` would otherwise produce.
  const listParams: ListConsultationsParams = {
    page: query.listParams.page,
    limit: query.listParams.limit,
    ...(query.listParams.sort ? { sort: query.listParams.sort } : {}),
    ...(patientId ? { patientId } : {}),
    ...(doctorId ? { doctorId } : {}),
    ...(departmentId ? { departmentId } : {}),
    ...(status ? { status } : {}),
  };
  const list = useConsultations(listParams);
  const { rows: pageRows, total } = normalizeList<Consultation>(list.data);
  const listTotal = list.data ? (total ?? 0) : undefined;

  // A refusal or a failed first read leaves what the list can show on its own: every row, ungrouped.
  const joined = Boolean(live?.joined && !live.refusal);
  const liveRows = live?.rows;
  const liveLoading = Boolean(live && !joined && !live.refusal && !live.error);
  const filters: ListFilters = { patientId, doctorId, departmentId, status, type };
  const model = buildConsultationsList({
    pageRows,
    total: listTotal,
    filters,
    show: joined ? show : 'all',
    live: joined && live ? { rows: live.rows, total: live.total, truncated: live.truncated, silentAfterMs: live.silentAfterMs, now } : null,
  });

  const liveIds = useMemo(() => (joined && liveRows ? liveRows.map((row) => row.id).sort().join(',') : null), [joined, liveRows]);
  useListFollowsLiveSet(liveIds, list.refetch);

  const clearFilters = () => query.setQueryState({ ...query.queryState, filters: [] });
  const seeAll = () => void setShow(null);
  const hasFilters = Boolean(patientId || doctorId || departmentId || status || type);
  const liveChip = joined && show !== 'all' && show !== 'done';
  const consultations = model.counts.all ?? model.matched;
  const rowCount = liveChip || type ? model.rows.length : (listTotal ?? 0);
  const current = joined && live?.connection.status === 'open' && !live.paused;

  // The pager belongs to the list. A live group is not paged, so a page number in the URL must not strand it.
  const queryState = useMemo<DataQueryState>(
    () => (liveChip && query.queryState.pagination.mode === 'offset' ? { ...query.queryState, pagination: { ...query.queryState.pagination, page: 0 } } : query.queryState),
    [liveChip, query.queryState],
  );

  const finishedCount = model.counts.done;
  const groupBy = useMemo<GroupByConfig<ListRow> | undefined>(
    () =>
      joined
        ? {
            accessor: (row) => (row.group ? LIST_GROUP_TITLE[row.group] : null),
            renderHeader: (label, count) => {
              const shown = GROUP_FOR_TITLE[label] === 'done' ? finishedCount : count;
              return (
                <span className="truncate">
                  {label} {shown === null ? null : <span className="tabular-nums">{formatNumber(shown)}</span>}
                </span>
              );
            },
          }
        : undefined,
    [joined, finishedCount],
  );

  const clearAction = (
    <Button variant="outline" onClick={clearFilters} aria-label="Clear filters and show all rows">
      <IconFilterOff aria-hidden />
      Clear filters
    </Button>
  );
  const seeAllAction = (
    <Button type="button" variant="outline" onClick={seeAll}>
      See all consultations
    </Button>
  );
  let empty: ReactNode;
  if (liveChip) {
    empty =
      (liveRows?.length ?? 0) === 0 ? (
        <EmptyState icon={IconStethoscope} title="No active sessions right now" description="A session appears here as soon as a doctor opens it. This page keeps listening." action={seeAllAction} />
      ) : (
        <EmptyState icon={IconFilterOff} title="No sessions in this group" description="Sessions move between groups as they change. Choose All to see them all." action={seeAllAction} />
      );
  } else if (type && pageRows.length > 0) {
    empty = (
      <EmptyState
        icon={IconFilterOff}
        title="No match on this page"
        description="The New and Revisit filter only checks the page already loaded. Go to the next page, or filter by patient, doctor, department or status."
        action={clearAction}
      />
    );
  } else if (hasFilters) {
    empty = <EmptyState icon={IconFilterOff} title="No consultations match these filters" description="Clear the filters to see every consultation in this tenant." action={clearAction} />;
  } else if (show === 'done' && joined && pageRows.length > 0) {
    empty = <EmptyState icon={IconStethoscope} title="Nothing finished on this page" description="Running and open sessions fill this page. Go to the next page." action={seeAllAction} />;
  } else {
    empty = <EmptyState icon={IconStethoscope} title="No consultations yet" description="They appear here as clinicians run them." />;
  }

  const banners = (
    <>
      {live && joined ? <ConnectionBanner live={live} now={now} /> : null}
      {live?.paused ? <PausedBanner live={live} now={now} /> : null}
      {live?.readError ? <ErrorBanner error={live.readError} /> : null}
      {live?.refusal === 'no-tenant' ? (
        <Banner>
          <p className="font-medium">Select a working tenant to see running sessions.</p>
          <p className="text-muted-foreground">Live monitoring runs one tenant at a time.</p>
        </Banner>
      ) : null}
      {live?.error ? (
        <Banner
          action={
            <Button type="button" variant="outline" size="sm" onClick={live.tryAgain}>
              Retry
            </Button>
          }
        >
          <p className="font-medium">Couldn’t load the live sessions.</p>
          <p className="text-muted-foreground">The table below shows the saved list, so running sessions may be out of date.</p>
        </Banner>
      ) : null}
      {joined && live?.truncated ? (
        <Banner>
          Showing {formatNumber(live.rows.length)} of {formatNumber(live.total)} active sessions: the most recently active ones. Chips and groups count only these.
        </Banner>
      ) : null}
      {list.error && model.rows.length > 0 ? <ErrorBanner error={list.error} onRetry={() => void list.refetch()} /> : null}
    </>
  );

  return (
    <ScreenTemplate
      contentMode="fill"
      header={
        <PageHeader
          title="Consultations"
          meta={
            list.data && !liveLoading ? (
              <HeaderMeta consultations={consultations} live={joined ? { active: model.active, attention: model.attention } : null} />
            ) : list.isError ? null : (
              <Skeleton className="h-4 w-48" />
            )
          }
          actions={
            <>
              {live && joined ? (
                <>
                  <LiveState live={live} now={now} />
                  {/* One control, not two that swap: focus stays on it. */}
                  <Button type="button" variant={live.paused ? 'default' : 'outline'} size="sm" onClick={live.paused ? live.resume : live.pause}>
                    {live.paused ? 'Resume updates' : 'Pause updates'}
                  </Button>
                  <Button type="button" variant="outline" size="sm" aria-pressed={feedOpen} onClick={() => setFeedOpen(!feedOpen)}>
                    Latest changes
                  </Button>
                </>
              ) : null}
              <RefreshAction />
            </>
          }
        />
      }
      stats={<AggregateStrip className="hidden md:flex" />}
      statusBanner={banners}
      toolbar={joined ? <ShowChips show={show} counts={model.counts} onChange={(next) => void setShow(next === 'all' ? null : next)} /> : liveLoading ? <Skeleton className="h-8 w-96 max-w-full" /> : undefined}
      footer={
        <StatusFooter
          start={live && joined ? <span>Read-only. Rows of running and open sessions update as they change, with session state only, never clinical content.</span> : <RefreshStatus />}
          end={
            live && joined ? (
              <span>{live.paused ? `${live.waiting} ${plural(live.waiting, 'update', 'updates')} waiting` : `Updated ${formatClock(live.connection.staleSince ?? now)}`}</span>
            ) : undefined
          }
        />
      }
    >
      {live ? (
        <p data-testid="live-announcer" role="status" aria-live="polite" className="sr-only">
          {announcement}
        </p>
      ) : null}
      <ConsultationsListContext.Provider value={{ now, current, onRowLeaving }}>
        <div ref={rootRef} className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
          <div ref={tableRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
            <VirtualizedDataGrid<ListRow>
              aria-label="Consultations"
              className={LIST_GRID_CLASS}
              columns={columns}
              data={model.rows}
              getRowId={(row) => row.id}
              estimateRowHeight={ROW_HEIGHT_PX}
              groupBy={groupBy}
              manual={{ filtering: true, pagination: true, sorting: true }}
              rowCount={rowCount}
              queryState={queryState}
              onQueryStateChange={query.setQueryState}
              // A new key: a layout saved for the old columns would break the column order AC-4 asks for.
              persistence={gridPersistence('consultations-list')}
              features={{
                columnReorder: true,
                columnResize: true,
                // Pinning needs the sticky position the row-wide link takes from the patient cell.
                columnPinning: false,
                columnVisibility: true,
                rowSelection: false,
                globalSearch: false,
                facetedFilters: true,
                sorting: true,
              }}
              isLoading={list.isLoading || liveLoading}
              isBusy={list.isFetching && !list.isLoading}
              error={model.rows.length > 0 ? null : (list.error ?? null)}
              errorState={(error) => <ErrorState title={'Couldn’t load consultations'} error={error} onRetry={() => void list.refetch()} />}
              onRetry={() => void list.refetch()}
              emptyState={empty}
            />
          </div>
          {live && joined && feedOpen ? <LatestChanges feed={live.feed} now={now} waiting={live.waiting} /> : null}
        </div>
      </ConsultationsListContext.Provider>
    </ScreenTemplate>
  );
}

/** The list for a tenant or super admin: the working tenant's sessions, as they change. */
function MonitoredConsultations({ tenantId }: { tenantId: string }) {
  const live = useLiveMonitor({ tenantId });
  const now = useNow(live.pausedAt);
  const attention = groupSessions(live.rows, now, live.silentAfterMs).attention.length;
  const announcement = useLiveAnnouncements(live, attention, (more) => `${more} ${plural(more, 'session needs', 'sessions need')} attention`);
  return <ConsultationsList live={live} now={now} announcement={announcement} />;
}

/**
 * Consultations (TASK-1149): every consultation on one read-only page, with running and open sessions
 * live above the finished ones. The patient shows as the masked id: a consultation has no patient name.
 * An elevated session with NO working tenant gets the cross-tenant totals instead of the tenant gate.
 */
export function ConsultationsScreen() {
  const session = useSession();

  if (!session.data) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title="Consultations" meta={<Skeleton className="h-4 w-40" />} />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  // The EFFECTIVE identity decides: a super admin impersonating a tenant admin is a tenant admin
  // here, so they get the grid, not the cross-tenant aggregate (TASK-1059 C-01). `?? ` keeps an
  // older session payload (without the effective fields) on the operator fields.
  const elevated = session.data.effectiveIsElevated ?? session.data.isElevated;
  const tenantId = session.data.effectiveTenantId !== undefined ? session.data.effectiveTenantId : session.data.workingTenantId;
  // TASK-1143 OD-4 — live is for a super admin or a tenant admin. The gateway enforces it; this keeps
  // anyone else from making a request that would only be refused.
  const roles = session.data.effectiveUser?.roles ?? session.data.user.roles;
  const canMonitor = isElevated(roles) || isTenantAdmin(roles);

  if (elevated && !tenantId) return <CrossTenantAggregateView />;
  if (canMonitor && tenantId) return <MonitoredConsultations tenantId={tenantId} />;
  return <ConsultationsList live={null} />;
}
