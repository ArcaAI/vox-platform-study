'use client';

import { useCallback, useMemo, useState } from 'react';
import { IconCloudDownload, IconCpu, IconDots, IconDatabaseSearch, IconFilterOff, IconListDetails, IconPencil, IconPlayerStop, IconPlus, IconRadar, IconStar, IconTrash, IconUsersGroup } from '@tabler/icons-react';
import { toast } from 'sonner';
import { type ColumnDef, type FilterRule, type SortRule } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@arcaai/ui/components/shadcn/dropdown-menu';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { useModelCatalogue } from '@/shared/catalog';
import { AdminDataGrid, useAdminGridParams } from '@/shared/data/admin-data-grid';
import { normalizeList } from '@/shared/data/envelopes';
import { toListParams } from '@/shared/data/grid-url-state';
import type { FilterOption } from '@/shared/data/filter-bar';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { CopyButton } from '@/shared/copy-button';
import { formatBytes, formatNumber, formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { ResourceStatusBadge } from '@/shared/status/resource-status-badge';
import { useDownloadMissingModels, useLastInventoryReport, useModelsPaginated, usePublisherJobs, useRunModelInventory } from '../api/hooks';
import { isActiveJob } from '../api/lifecycle';
import { MODEL_LIFECYCLE_STATUSES, type AiModel, type ModelLifecycleStatus, type UnregisteredBucketPrefix } from '../api/types';
import { availabilityLabel } from '../api/platform-models';
import { AvailabilityBadge, AVAILABILITY_META } from './availability-badge';
import { AvailabilityDialog } from './availability-dialog';
import { CancelDownloadDialog, type CancelDownloadTarget } from './cancel-download-dialog';
import { DiscoveryDrawer } from './discovery-drawer';
import { DownloadJobsDrawer } from './download-jobs-drawer';
import { LIFECYCLE_META, LifecycleCell } from './lifecycle-badge';
import { ModelDetailDrawer } from './model-detail-drawer';
import { ModelEditSheet } from './model-edit-sheet';
import { TenantModelsPanel } from './tenant-models-panel';
import {
  AVAILABILITY_OPTIONS,
  DEPLOYMENT_KIND_LABELS,
  DEPLOYMENT_KIND_OPTIONS,
  LIBRARY_OPTIONS,
  SERVED_BY_OPTIONS,
  TASK_KIND_LABELS,
  isProviderServed,
  pipelineTagRank,
} from './model-meta';
import { PlatformDefaultDialog } from './platform-default-dialog';
import { RegisterModelSheet } from './register-model-sheet';
import { UnregisteredPrefixesDrawer } from './unregistered-prefixes-drawer';
import { UnregisterModelDialog } from './unregister-model-dialog';

/** Omni search targets (→ gateway `searchFields`) and the implicit sort — stable refs for the hook. */
const AI_MODEL_SEARCH_FIELDS = ['name', 'slug'];
const AI_MODEL_DEFAULT_SORT: SortRule[] = [{ id: 'name', desc: false }];
const DEFAULT_SORT_KEY = 'name:asc';

const LIBRARY_FILTER_OPTIONS: FilterOption[] = LIBRARY_OPTIONS.map((library) => ({ value: library, label: library }));
const SERVED_BY_FILTER_OPTIONS: FilterOption[] = SERVED_BY_OPTIONS.map((workload) => ({ value: workload, label: workload }));
const DEPLOYMENT_FILTER_OPTIONS: FilterOption[] = DEPLOYMENT_KIND_OPTIONS.map((kind) => ({ value: kind, label: DEPLOYMENT_KIND_LABELS[kind] }));
const AVAILABILITY_FILTER_OPTIONS: FilterOption[] = AVAILABILITY_OPTIONS.map((availability) => ({
  value: availability,
  label: AVAILABILITY_META[availability].label,
}));
const LIFECYCLE_FILTER_OPTIONS: FilterOption[] = MODEL_LIFECYCLE_STATUSES.map((status) => ({ value: status, label: LIFECYCLE_META[status].label }));
/** The grid column id the lifecycle status lives under — filtered on the client, never sent to the gateway. */
const LIFECYCLE_COLUMN_ID = 'lifecycle';

/**
 * Lifecycle is DERIVED by the gateway from residency + download state, so it is
 * not a column the list endpoint can filter on. The grid still owns the filter
 * UI and URL state; the screen strips it from the request and applies it to the
 * page it loaded.
 */
function matchesLifecycleFilter(rule: FilterRule, status: ModelLifecycleStatus | undefined): boolean {
  const wanted = (Array.isArray(rule.value) ? rule.value : [rule.value]).map(String);
  const hit = status !== undefined && wanted.includes(status);
  return rule.operator === 'notInArray' || rule.operator === 'ne' ? !hit : hit;
}
const STATUS_OPTIONS: FilterOption[] = [
  { value: 'ENABLED', label: 'Enabled' },
  { value: 'DISABLED', label: 'Disabled' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'ARCHIVED', label: 'Archived' },
];

/** Edit / platform-default / unregister row actions — module-level so the column memo stays stable. */
function ModelRowActions({
  model,
  onEdit,
  onAvailability,
  onPlatformDefault,
  onDelete,
  onCancelDownload,
}: {
  model: AiModel;
  onEdit: () => void;
  onAvailability: () => void;
  onPlatformDefault: () => void;
  onDelete: () => void;
  onCancelDownload: () => void;
}) {
  return (
    <span className="flex w-full items-center justify-end gap-1">
      {model.lifecycle?.status === 'DOWNLOADING' ? (
        <Button variant="ghost" size="icon-sm" aria-label={`Cancel download of ${model.name}`} onClick={onCancelDownload}>
          <IconPlayerStop aria-hidden />
        </Button>
      ) : null}
      <Button variant="ghost" size="icon-sm" aria-label={`Edit ${model.name}`} onClick={onEdit}>
        <IconPencil aria-hidden />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Change who can use ${model.name}`} onClick={onAvailability}>
        <IconUsersGroup aria-hidden />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Set platform default for ${model.name}`} onClick={onPlatformDefault}>
        <IconStar aria-hidden />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Unregister ${model.name}`} onClick={onDelete}>
        <IconTrash aria-hidden />
      </Button>
    </span>
  );
}

/** Rows in Hugging Face task order, then by name — the "grouped by pipeline_tag" reading of the page. */
function orderByPipelineTag(rows: AiModel[]): AiModel[] {
  return [...rows].sort(
    (a, b) =>
      pipelineTagRank(a.pipelineTag) - pipelineTagRank(b.pipelineTag) || a.pipelineTag.localeCompare(b.pipelineTag) || a.name.localeCompare(b.name),
  );
}

/**
 * Frame 15 — AI Model Registry, the MANAGEMENT grid (/ai-models for a platform admin), TASK-860 v2.
 *
 * ONE catalogue, SYSTEM-owned, organised the way the Hugging Face Hub is:
 * task (`pipelineTag`) → serving library → model. Columns: Model · Task ·
 * Library · Served by · Deployment · Availability (measured by the inventory,
 * with when it was checked) · Platform default for · Licence/gated · Status ·
 * Updated. Facets: library, served-by, deployment kind, availability, status.
 *
 * Header actions: Register (drawer), Run inventory (measures every row against
 * the bucket and opens "In bucket, not registered" when it finds orphans),
 * Loaded on engines (read-only live discovery). Row actions: edit, set
 * platform default per task, unregister (TASK-1019).
 */
export function ManageModelsScreen() {
  const query = useAdminGridParams({ searchFields: AI_MODEL_SEARCH_FIELDS, defaultSort: AI_MODEL_DEFAULT_SORT });
  const lifecycleRules = useMemo(() => query.queryState.filters.filter((rule) => rule.id === LIFECYCLE_COLUMN_ID), [query.queryState.filters]);
  // The request never carries the lifecycle filter — see `matchesLifecycleFilter`.
  const serverParams = useMemo(
    () =>
      lifecycleRules.length === 0
        ? query.listParams
        : toListParams({ ...query.queryState, filters: query.queryState.filters.filter((rule) => rule.id !== LIFECYCLE_COLUMN_ID) }, { searchFields: AI_MODEL_SEARCH_FIELDS }),
    [lifecycleRules, query.listParams, query.queryState],
  );
  const { data, isLoading, isFetching, error, refetch } = useModelsPaginated(serverParams);
  const { rows: pageRows, total } = normalizeList<AiModel>(data);
  // The task grouping is the reading of the DEFAULT sort only; once the operator sorts a column the server order stands (TASK-1080 F25).
  const defaultSortActive = query.queryState.sorting.map((rule) => `${rule.id}:${rule.desc ? 'desc' : 'asc'}`).join(',') === DEFAULT_SORT_KEY;
  const rows = (defaultSortActive ? orderByPipelineTag(pageRows) : pageRows).filter((row) => lifecycleRules.every((rule) => matchesLifecycleFilter(rule, row.lifecycle?.status)));
  const lifecycleFiltered = lifecycleRules.length > 0;
  const totalCount = lifecycleFiltered ? rows.length : (total ?? 0);

  const [sheetOpen, setSheetOpen] = useState(false);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [unregisteredOpen, setUnregisteredOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // The Register model sheet is remounted per open (`registerKey`) so every open starts from a clean form.
  const [registerOpen, setRegisterOpen] = useState(false);
  const [registerKey, setRegisterKey] = useState(0);
  const [registerLocalPath, setRegisterLocalPath] = useState('');
  const [unregisterTarget, setUnregisterTarget] = useState<AiModel | null>(null);
  const [defaultTarget, setDefaultTarget] = useState<AiModel | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [availabilityTarget, setAvailabilityTarget] = useState<AiModel | null>(null);
  const [cancelTarget, setCancelTarget] = useState<CancelDownloadTarget | null>(null);
  const [jobsOpen, setJobsOpen] = useState(false);
  const activeJobCount = (usePublisherJobs().data ?? []).filter(isActiveJob).length;
  const downloadMissing = useDownloadMissingModels();
  const [downloadConfirmOpen, setDownloadConfirmOpen] = useState(false);
  const inventoryMutation = useRunModelInventory();
  const lastInventory = useLastInventoryReport();
  // TASK-890 §3.7 Risk 6 — a catalogue row naming no provider this platform can
  // serve is HIDDEN from every picker. Counted here (a super-admin-only field on
  // the catalogue payload) so the person who can assign a provider can see that
  // the rows exist at all; `undefined` means the field was not served, which is
  // not the same answer as zero, so neither renders a badge.
  const unassignedProviderCount = useModelCatalogue().data?.unassignedProviderCount ?? 0;

  const openRegister = (localPath = '') => {
    setRegisterLocalPath(localPath);
    setRegisterKey((key) => key + 1);
    setRegisterOpen(true);
  };

  // F05 — what the registry on screen says is missing; the server decides the final list, so this is a preview, not a promise.
  const missingModels = pageRows.filter((row) => row.availability === 'MISSING' && row.deploymentKind === 'SELF_HOSTED');
  const missingBytes = missingModels.reduce((sum, row) => sum + (row.memorySizeMb ?? 0) * 1024 * 1024, 0);

  const clearFilters = useCallback(() => query.setQueryState({ ...query.queryState, globalSearch: undefined, filters: [] }), [query]);

  function runDownloadMissing() {
    setDownloadConfirmOpen(false);
    downloadMissing.mutate(undefined, {
      onSuccess: ({ enqueued, skipped }) => {
        toast.success(
          enqueued.length === 0
            ? `Nothing to download${skipped.length > 0 ? ` · ${skipped.length} skipped` : ''}`
            : `Download missing: ${enqueued.length} enqueued${skipped.length > 0 ? ` · ${skipped.length} skipped` : ''}`,
        );
      },
      onError: (err) => toast.error(err.message),
    });
  }

  function runInventory() {
    inventoryMutation.mutate(undefined, {
      onSuccess: (report) => {
        const { available, missing, partial, notApplicable } = report.counts;
        toast.success(`Inventory: ${available} available · ${missing} missing · ${partial} partial · ${notApplicable} not applicable`);
        if (report.unregistered.length > 0) setUnregisteredOpen(true);
      },
      onError: (err) => toast.error(err.message),
    });
  }

  function registerFromBucket(prefix: UnregisteredBucketPrefix) {
    setUnregisteredOpen(false);
    openRegister(prefix.bucketPrefix);
  }

  const columns = useMemo<ColumnDef<AiModel>[]>(
    () => [
      {
        accessorKey: 'name',
        header: 'Model',
        meta: { label: 'Model' },
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col">
            <button
              type="button"
              className="focus-visible:ring-ring w-fit max-w-full truncate rounded-sm text-left font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none"
              aria-label={`Open ${row.original.name}`}
              onClick={() => setDetailId(row.original.id)}
            >
              {row.original.name}
            </button>
            <span className="text-muted-foreground flex items-center gap-1 font-mono text-xs">
              {row.original.slug}
              <CopyButton value={row.original.slug} label={`Copy slug ${row.original.slug}`} />
            </span>
          </span>
        ),
        size: 260,
        minSize: 180,
      },
      {
        accessorKey: 'pipelineTag',
        header: 'Task',
        enableSorting: false,
        meta: { label: 'Task' },
        cell: ({ row }) => <Badge variant="secondary">{row.original.pipelineTag}</Badge>,
        size: 210,
      },
      {
        accessorKey: 'libraryName',
        header: 'Library',
        enableSorting: false,
        meta: { label: 'Library', variant: 'multiSelect', options: LIBRARY_FILTER_OPTIONS },
        cell: ({ row }) => (
          <Badge variant="outline" className="font-mono">
            {row.original.libraryName}
          </Badge>
        ),
        size: 150,
      },
      {
        accessorKey: 'servedBy',
        header: 'Served by',
        enableSorting: false,
        meta: { label: 'Served by', variant: 'multiSelect', options: SERVED_BY_FILTER_OPTIONS },
        cell: ({ row }) => <span className="font-mono text-xs">{row.original.servedBy}</span>,
        size: 110,
      },
      {
        accessorKey: 'deploymentKind',
        header: 'Deployment',
        enableSorting: false,
        meta: { label: 'Deployment', variant: 'multiSelect', options: DEPLOYMENT_FILTER_OPTIONS },
        cell: ({ row }) => (
          <span className="flex items-center gap-1.5">
            <span>{DEPLOYMENT_KIND_LABELS[row.original.deploymentKind]}</span>
            {row.original.wireModelId ? <span className="text-muted-foreground font-mono text-xs">{row.original.wireModelId}</span> : null}
          </span>
        ),
        size: 170,
      },
      {
        id: 'availableTo',
        header: 'Available to',
        enableSorting: false,
        meta: { label: 'Available to' },
        cell: ({ row }) =>
          row.original.limitedToPlans ? (
            <span data-available-to className="whitespace-normal" title={availabilityLabel(row.original.limitedToPlans)}>
              {availabilityLabel(row.original.limitedToPlans)}
            </span>
          ) : (
            <span className="text-muted-foreground" title="Open the model to see which plans can use it">
              —
            </span>
          ),
        size: 170,
      },
      {
        id: LIFECYCLE_COLUMN_ID,
        header: 'Lifecycle',
        enableSorting: false,
        meta: { label: 'Lifecycle', variant: 'multiSelect', options: LIFECYCLE_FILTER_OPTIONS },
        cell: ({ row }) => <LifecycleCell model={row.original} />,
        size: 300,
        minSize: 200,
      },
      {
        accessorKey: 'availability',
        header: 'Availability',
        enableSorting: false,
        meta: { label: 'Availability', variant: 'multiSelect', options: AVAILABILITY_FILTER_OPTIONS },
        cell: ({ row }) => <AvailabilityBadge availability={row.original.availability} checkedAt={row.original.availabilityCheckedAt} servedByProvider={isProviderServed(row.original)} />,
        size: 210,
      },
      {
        id: 'platformDefault',
        header: 'Platform default for',
        enableSorting: false,
        meta: { label: 'Platform default for' },
        // Single line — wrapping badges outgrow the fixed-height grid row.
        cell: ({ row }) =>
          row.original.isPlatformDefaultFor.length > 0 ? (
            <span className="flex items-center gap-1 overflow-hidden">
              {row.original.isPlatformDefaultFor.map((task) => (
                <Badge key={task} variant="default">
                  {TASK_KIND_LABELS[task] ?? task}
                </Badge>
              ))}
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
        size: 220,
      },
      {
        id: 'licence',
        header: 'Licence',
        enableSorting: false,
        meta: { label: 'Licence' },
        cell: ({ row }) => (
          <span className="flex items-center gap-1.5">
            <span className="font-mono text-xs">{row.original.license ?? '—'}</span>
            {row.original.gated ? <Badge variant="outline">Gated</Badge> : null}
          </span>
        ),
        size: 150,
      },
      {
        accessorKey: 'resourceStatus',
        header: 'Status',
        enableSorting: false,
        meta: { label: 'Status', variant: 'multiSelect', options: STATUS_OPTIONS },
        cell: ({ row }) => <ResourceStatusBadge status={row.original.resourceStatus} />,
        size: 130,
      },
      {
        accessorKey: 'updatedAt',
        header: 'Updated',
        meta: { label: 'Updated' },
        cell: ({ row }) => <span className="text-muted-foreground">{formatRelativeTime(row.original.updatedAt)}</span>,
        size: 150,
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        meta: { label: 'Actions' },
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        size: 160,
        minSize: 160,
        cell: ({ row }) => (
          <ModelRowActions
            model={row.original}
            onEdit={() => {
              setEditingId(row.original.id);
              setSheetOpen(true);
            }}
            onAvailability={() => setAvailabilityTarget(row.original)}
            onPlatformDefault={() => setDefaultTarget(row.original)}
            onDelete={() => setUnregisterTarget(row.original)}
            onCancelDownload={() => setCancelTarget({ id: row.original.id, name: row.original.name })}
          />
        ),
      },
    ],
    [setUnregisterTarget, setDefaultTarget, setEditingId, setSheetOpen, setCancelTarget, setDetailId, setAvailabilityTarget],
  );

  return (
    <>
      <ScreenTemplate
        contentMode="fill"
        header={
          <PageHeader
            title="Model registry"
            meta={
              data ? (
                <span className="flex flex-wrap items-center gap-2">
                  <span>
                    {lifecycleFiltered
                      ? `${formatNumber(rows.length)} of ${formatNumber(pageRows.length)} models on this page match the lifecycle filter`
                      : `${formatNumber(totalCount)} ${totalCount === 1 ? 'model' : 'models'} in the platform catalogue`}
                  </span>
                  {unassignedProviderCount > 0 ? (
                    <Badge
                      variant="outline"
                      title="These rows name no provider this platform can serve, so no picker lists them. Set a provider on each row to make it selectable."
                    >
                      {formatNumber(unassignedProviderCount)} with no provider
                    </Badge>
                  ) : null}
                </span>
              ) : null
            }
            actions={
              <>
                <Button variant="outline" onClick={() => setJobsOpen(true)}>
                  <IconListDetails aria-hidden />
                  Download jobs
                  {activeJobCount > 0 ? <Badge variant="secondary">{activeJobCount}</Badge> : null}
                </Button>
                {/*
                  The report is FETCHED on mount (TASK-890 J1 MINOR-7), so this
                  is actionable on a fresh load; it used to be disabled until the
                  operator re-ran a full bucket sweep in this very tab. `?.` on
                  `unregistered` because one optional panel must not be able to
                  take the whole registry screen down over a payload shape.
                */}
                <Button variant="outline" onClick={() => setUnregisteredOpen(true)} disabled={!lastInventory.data}>
                  <IconDatabaseSearch aria-hidden />
                  In bucket, not registered
                  {(lastInventory.data?.unregistered?.length ?? 0) > 0 ? (
                    <Badge variant="secondary">{lastInventory.data!.unregistered.length}</Badge>
                  ) : null}
                </Button>
                {/* TASK-1080 F41 — the less frequent actions live in one overflow menu. */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" aria-label="More actions">
                      {inventoryMutation.isPending || downloadMissing.isPending ? <Spinner /> : <IconDots aria-hidden />}
                      More
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setDiscoveryOpen(true)}>
                      <IconRadar aria-hidden />
                      Loaded on engines
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={inventoryMutation.isPending} onSelect={runInventory}>
                      <IconCpu aria-hidden />
                      Run inventory
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={downloadMissing.isPending} onSelect={() => setDownloadConfirmOpen(true)}>
                      <IconCloudDownload aria-hidden />
                      Download missing
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button onClick={() => openRegister()}>
                  <IconPlus aria-hidden />
                  Register models
                </Button>
              </>
            }
          />
        }
        statusBanner={<TenantModelsPanel />}
        footer={
          <StatusFooter
            start={<span>{isFetching && !isLoading ? 'Refreshing' : 'Up to date'}</span>}
            end={
              <span aria-hidden className="font-mono">
                Platform model registry
              </span>
            }
          />
        }
      >
        <AdminDataGrid<AiModel>
          gridId="ai-models"
          keyColumnId="name"
          aria-label="AI models"
          columns={columns}
          rows={rows}
          total={totalCount}
          queryState={query.queryState}
          onQueryStateChange={query.setQueryState}
          isLoading={isLoading}
          isBusy={isFetching && !isLoading}
          error={error}
          onRetry={() => void refetch()}
          emptyState={
            <EmptyState
              icon={IconCpu}
              title="No models registered yet"
              description="Agents and workflows fall back to platform defaults until a model is registered."
              action={
                <Button onClick={() => openRegister()}>
                  <IconPlus aria-hidden />
                  Register models
                </Button>
              }
            />
          }
          emptyFilteredState={
            <EmptyState
              icon={IconFilterOff}
              title="No models match your filters"
              description="Try a different search or clear the filters."
              action={
                <Button variant="outline" onClick={clearFilters} aria-label="Clear filters and show all rows">
                  <IconFilterOff aria-hidden />
                  Clear filters
                </Button>
              }
            />
          }
        />
      </ScreenTemplate>
      <ConfirmDialog
        open={downloadConfirmOpen}
        onOpenChange={setDownloadConfirmOpen}
        title="Download missing models?"
        description="Queues a download for every self-hosted model whose weights are not in the bucket."
        body={
          <div className="flex flex-col gap-2 text-sm">
            {missingModels.length > 0 ? (
              <>
                <p>
                  {formatNumber(missingModels.length)} model{missingModels.length === 1 ? '' : 's'} on this page {missingModels.length === 1 ? 'is' : 'are'} missing
                  {missingBytes > 0 ? ` (about ${formatBytes(missingBytes)} in total)` : ''}:
                </p>
                <ul aria-label="Missing models" className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-md border p-2">
                  {missingModels.map((row) => (
                    <li key={row.id}>{row.name}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>No model on this page is marked missing; the server may still find some on other pages.</p>
            )}
            <p className="text-muted-foreground">
              Downloads share the node disk with the database and the image store. A large batch can put the node under disk pressure, so run it when
              there is room.
            </p>
          </div>
        }
        confirmLabel="Download missing"
        isPending={downloadMissing.isPending}
        onConfirm={runDownloadMissing}
      />
      <DiscoveryDrawer open={discoveryOpen} onOpenChange={setDiscoveryOpen} />
      <DownloadJobsDrawer open={jobsOpen} onOpenChange={setJobsOpen} />
      <CancelDownloadDialog target={cancelTarget} open={cancelTarget !== null} onOpenChange={(open) => !open && setCancelTarget(null)} />
      <UnregisteredPrefixesDrawer
        open={unregisteredOpen}
        onOpenChange={setUnregisteredOpen}
        report={lastInventory.data}
        onRegister={registerFromBucket}
      />
      <ModelDetailDrawer
        modelId={detailId}
        open={detailId !== null}
        onOpenChange={(open) => !open && setDetailId(null)}
        actions={{
          onEdit: (model) => {
            setDetailId(null);
            setEditingId(model.id);
            setSheetOpen(true);
          },
          onChangeAvailability: (model) => setAvailabilityTarget(model),
          onUnregister: (model) => {
            setDetailId(null);
            setUnregisterTarget(model);
          },
        }}
      />
      <AvailabilityDialog
        model={availabilityTarget}
        open={availabilityTarget !== null}
        onOpenChange={(open) => {
          if (!open) setAvailabilityTarget(null);
        }}
      />
      <ModelEditSheet
        open={sheetOpen}
        onOpenChange={(open) => {
          setSheetOpen(open);
          if (!open) setEditingId(null);
        }}
        modelId={editingId}
      />
      <RegisterModelSheet key={registerKey} open={registerOpen} onOpenChange={setRegisterOpen} initialLocalPath={registerLocalPath} />
      <PlatformDefaultDialog
        model={defaultTarget}
        open={defaultTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDefaultTarget(null);
        }}
      />
      <UnregisterModelDialog
        model={unregisterTarget}
        open={unregisterTarget !== null}
        onOpenChange={(open) => {
          if (!open) setUnregisterTarget(null);
        }}
      />
    </>
  );
}
