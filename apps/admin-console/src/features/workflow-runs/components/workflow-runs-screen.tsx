'use client';

import { IconFilterOff, IconListTree, IconRefresh } from '@tabler/icons-react';
import { parseAsBoolean, parseAsString, useQueryStates } from 'nuqs';
import { useQueryClient } from '@tanstack/react-query';
import { VirtualizedDataGrid, type ColumnDef, type DataQueryState } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { FilterBar, FilterSearch, FilterSelect, type FilterOption } from '@/shared/data/filter-bar';
import { gridPersistence } from '@/shared/data/grid-persistence';
import { formatDateTime, formatDurationMs, formatNumber, formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useSession } from '@/shared/auth/hooks';
import { WorkingTenantGate } from '@/shared/tenant-scope/working-tenant-gate';
import { workflowRunsKeys, useWorkflowDefinitionOptions, useWorkflowRuns } from '../api';
import type { WorkflowRun } from '../api/types';
import { RunStatusBadge } from './run-status-badge';

const PAGE_SIZE = 25;

const STATUS_OPTIONS: FilterOption[] = [
  { value: 'RUNNING', label: 'Running' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'FAILED', label: 'Failed' },
  { value: 'CANCELED', label: 'Canceled' },
  { value: 'TIMED_OUT', label: 'Timed out' },
];

/** Exactly the values the backend stamps on `WorkflowRun.trigger` — nothing emits `schedule`. */
const TRIGGER_OPTIONS: FilterOption[] = [
  { value: 'consultation open', label: 'Consultation open' },
  { value: 'consultation resume', label: 'Consultation resume' },
  { value: 'api invoke', label: 'API invoke' },
  { value: 'webhook', label: 'Webhook' },
  { value: 'workbench sandbox', label: 'Workbench sandbox' },
];

const RETENTION_FOOTER_NOTE = 'Run history is kept longer than the step-by-step trace, so very old runs may open without their step details.';

function WorkflowRunsBody() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const [{ workflowSlug, status, trigger, from, to, includeSandbox, cursor: rawCursor }, setParams] = useQueryStates({
    workflowSlug: parseAsString.withDefault(''),
    status: parseAsString.withDefault(''),
    trigger: parseAsString.withDefault(''),
    from: parseAsString.withDefault(''),
    to: parseAsString.withDefault(''),
    includeSandbox: parseAsBoolean.withDefault(false),
    // F-24: the page cursor lives in the URL so Back returns to the page you left and a page can be shared.
    cursor: parseAsString.withDefault(''),
  }, { history: 'push' });
  const cursor = rawCursor || null;
  const setCursor = (next: string | null) => void setParams({ cursor: next });
  const definitionOptions = useWorkflowDefinitionOptions();
  // The platform-ops runs screen is tier 10-19: a tenant admin following the link would meet a 404.
  const session = useSession();
  const canSeePlatformRuns = session.data?.effectiveIsElevated === true;

  const params = {
    workflowSlug: workflowSlug || undefined,
    status: status || undefined,
    trigger: trigger || undefined,
    from: from ? new Date(from).toISOString() : undefined,
    to: to ? new Date(to).toISOString() : undefined,
    // The gateway coerces the query string with `Boolean(...)`, so the literal "false" arrives as
    // true and the toggle would show sandbox runs while it reads off: send the param only when on.
    includeSandbox: includeSandbox || undefined,
    limit: PAGE_SIZE,
    cursor: cursor ?? undefined,
  };
  const runsQuery = useWorkflowRuns(params);
  const rows = runsQuery.data?.data ?? [];
  const knownDefinitions: FilterOption[] = (definitionOptions.data?.data ?? []).map((definition) => ({ value: definition.slug, label: definition.name }));
  // A slug arriving from the URL (a deep link) must still show as selected even if the first page of the register omits it.
  const definitionPickerOptions =
    workflowSlug && !knownDefinitions.some((option) => option.value === workflowSlug) ? [...knownDefinitions, { value: workflowSlug, label: workflowSlug }] : knownDefinitions;
  const hasFilters = Boolean(workflowSlug || status || trigger || from || to || includeSandbox);

  const queryState: DataQueryState = { pagination: { mode: 'cursor', cursor, limit: PAGE_SIZE }, sorting: [], filters: [], globalSearch: undefined };
  const setQueryState = (next: DataQueryState) => setCursor(next.pagination.mode === 'cursor' ? next.pagination.cursor : null);

  function updateFilters(patch: Partial<{ workflowSlug: string | null; status: string | null; trigger: string | null; from: string | null; to: string | null; includeSandbox: boolean | null }>) {
    void setParams({ ...patch, cursor: null });
  }

  const columns: ColumnDef<WorkflowRun>[] = [
    {
      accessorKey: 'definitionName',
      header: 'Definition',
      meta: { label: 'Definition' },
      cell: ({ row }) => (
        <div className="flex flex-col">
          <span className="truncate font-medium">{row.original.definitionName}</span>
          <span className="text-muted-foreground font-mono text-xs">
            {row.original.workflowSlug} &middot; v{row.original.workflowVersionNumber}
          </span>
        </div>
      ),
    },
    {
      accessorKey: 'status',
      header: 'Status',
      meta: { label: 'Status' },
      cell: ({ row }) => (
        <div className="flex flex-col items-start gap-0.5">
          <RunStatusBadge status={row.original.status} />
          {/* Degradation is a flag on the row, never a run status (pitfall 6) — but a "Completed" that
              hides skipped-over steps reads as clean, so the count rides under the badge. */}
          {row.original.status.toUpperCase() === 'COMPLETED' && row.original.degradedNodeCount > 0 ? (
            <span className="text-warning-strong text-xs">
              {formatNumber(row.original.degradedNodeCount)} degraded {row.original.degradedNodeCount === 1 ? 'step' : 'steps'}
            </span>
          ) : null}
        </div>
      ),
    },
    { accessorKey: 'trigger', header: 'Trigger', meta: { label: 'Trigger' } },
    {
      accessorKey: 'startedAt',
      header: 'Started',
      meta: { label: 'Started' },
      cell: ({ row }) => (
        <span className="whitespace-nowrap" title={formatDateTime(row.original.startedAt)}>
          {formatRelativeTime(row.original.startedAt)}
        </span>
      ),
    },
    {
      accessorKey: 'durationMs',
      header: 'Duration',
      meta: { label: 'Duration' },
      cell: ({ row }) => (row.original.durationMs !== null ? formatDurationMs(row.original.durationMs) : '—'),
    },
    {
      id: 'nodeCounts',
      header: 'Failed / degraded',
      meta: { label: 'Failed / degraded' },
      cell: ({ row }) => (
        <span className="font-mono text-xs">
          {formatNumber(row.original.failedNodeCount)} / {formatNumber(row.original.degradedNodeCount)}
        </span>
      ),
    },
    {
      id: 'sandbox',
      header: 'Sandbox',
      meta: { label: 'Sandbox' },
      cell: ({ row }) => (row.original.isSandbox ? <span className="text-warning-strong text-xs font-medium">Sandbox</span> : null),
    },
  ];

  const emptyState = hasFilters ? (
    <EmptyState
      icon={IconFilterOff}
      title="No runs match the filter"
      description="Try widening the date range or clearing a filter."
      action={
        <Button variant="outline" onClick={() => updateFilters({ workflowSlug: null, status: null, trigger: null, from: null, to: null, includeSandbox: null })} aria-label="Clear filters and show all rows">
          <IconFilterOff aria-hidden />
          Clear filters
        </Button>
      }
    />
  ) : (
    <EmptyState
      icon={IconListTree}
      title="No workflow runs yet"
      description="Runs appear here once a workflow has run for this tenant."
    />
  );

  return (
    <ScreenTemplate
      contentMode="fill"
      header={
        <PageHeader
          title="Workflow Runs"
          meta={
            <>
              {runsQuery.data ? (
                <span>
                  Showing {formatNumber(rows.length)} {rows.length === 1 ? 'run' : 'runs'}
                  {runsQuery.data.hasMore ? ' \u2014 more available' : ''}
                </span>
              ) : (
                <Skeleton className="h-4 w-32" />
              )}
              {canSeePlatformRuns ? (
                <Link href="/ai-operations/runs" className="text-foreground underline underline-offset-2">
                  See all agentic runs (cross-tenant platform ops) →
                </Link>
              ) : null}
            </>
          }
          actions={
            <Button variant="outline" onClick={() => void queryClient.invalidateQueries({ queryKey: workflowRunsKeys.root })}>
              <IconRefresh aria-hidden />
              Refresh
            </Button>
          }
        />
      }
      toolbar={
        <FilterBar collapsible activeCount={[workflowSlug, status, trigger, from, to, includeSandbox].filter(Boolean).length}>
          {definitionOptions.isError ? (
            // The picker's list could not be read (e.g. no access to the definition register): keep
            // the filter usable with the slug typed by hand rather than dropping it.
            <FilterSearch
              label="Filter by definition"
              placeholder="Definition name or slug…"
              value={workflowSlug}
              onChange={(value) => updateFilters({ workflowSlug: value || null })}
            />
          ) : (
            <FilterSelect
              id="runs-definition-filter"
              label="Definition"
              value={workflowSlug}
              onChange={(value) => updateFilters({ workflowSlug: value || null })}
              options={definitionPickerOptions}
            />
          )}
          <FilterSelect
            id="runs-status-filter"
            label="Status"
            value={status}
            onChange={(value) => updateFilters({ status: value || null })}
            options={STATUS_OPTIONS}
          />
          <FilterSelect
            id="runs-trigger-filter"
            label="Trigger"
            value={trigger}
            onChange={(value) => updateFilters({ trigger: value || null })}
            options={TRIGGER_OPTIONS}
          />
          <div className="flex items-center gap-1.5">
            <Label htmlFor="runs-from" className="text-muted-foreground text-sm font-normal">
              From
            </Label>
            <Input id="runs-from" type="date" className="h-9 w-36" value={from} onChange={(event) => updateFilters({ from: event.target.value || null })} />
          </div>
          <div className="flex items-center gap-1.5">
            <Label htmlFor="runs-to" className="text-muted-foreground text-sm font-normal">
              To
            </Label>
            <Input id="runs-to" type="date" className="h-9 w-36" value={to} onChange={(event) => updateFilters({ to: event.target.value || null })} />
          </div>
          <div className="flex items-center gap-1.5">
            <Switch
              id="runs-include-sandbox"
              checked={includeSandbox}
              onCheckedChange={(checked) => updateFilters({ includeSandbox: checked || null })}
            />
            <Label htmlFor="runs-include-sandbox" className="text-muted-foreground text-sm font-normal">
              Include sandbox runs
            </Label>
          </div>
        </FilterBar>
      }
      footer={
        <StatusFooter
          start={<span>{RETENTION_FOOTER_NOTE}</span>}
        />
      }
    >
      <VirtualizedDataGrid<WorkflowRun>
        aria-label="Workflow runs"
        columns={columns}
        data={rows}
        getRowId={(row) => row.id}
        persistence={gridPersistence('workflow-runs')}
        manual={{ pagination: true }}
        rowCount={rows.length}
        pageMode="cursor"
        cursor={{ hasMore: Boolean(runsQuery.data?.hasMore), nextCursor: runsQuery.data?.nextCursor ?? undefined }}
        queryState={queryState}
        onQueryStateChange={setQueryState}
        features={{
          columnReorder: true,
          columnResize: true,
          columnPinning: true,
          columnVisibility: true,
          rowSelection: false,
          globalSearch: false,
          facetedFilters: false,
          sorting: false,
        }}
        isLoading={runsQuery.isLoading}
        isBusy={runsQuery.isFetching && !runsQuery.isLoading}
        error={runsQuery.error}
        onRetry={() => void runsQuery.refetch()}
        errorState={(err) => <ErrorState error={err} onRetry={() => void runsQuery.refetch()} />}
        emptyState={emptyState}
        // `:runId` on `GET /admin/workflow-runs/:runId` is `WorkflowRun.runId`
        // (the domain run id the controller's `findRunOrThrow` looks up by),
        // never the row's own `id` primary key.
        onRowClick={(row) => router.push(`/workflow-runs/${encodeURIComponent(row.runId)}`)}
      />
    </ScreenTemplate>
  );
}

/** Frame N — Workflow Runs list (tier 30-49). Definition-scoped tenant view; cross-links `/ai-operations/runs`. */
export function WorkflowRunsScreen() {
  return (
    <WorkingTenantGate
      title="Workflow Runs"
      description="Workflow runs are tenant-scoped. Pick a working tenant from the top-bar switcher to load its runs."
    >
      <WorkflowRunsBody />
    </WorkingTenantGate>
  );
}
