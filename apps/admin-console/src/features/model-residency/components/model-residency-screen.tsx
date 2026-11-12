'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { IconAlertTriangle, IconClock, IconPlayerPause, IconPlus } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { toast } from 'sonner';
import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import {
  isTerminalResidencyOperation,
  RESIDENCY_OPERATION_TIMEOUT_MS,
  residencyErrorToast,
  useModelResidencyOperation,
  type LmStudioResidencyLoadOptions,
  type LoadModelResidencyResponse,
  type ModelResidencyOperation,
} from '@/shared/residency';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { ErrorBanner, ErrorState } from '@/shared/state/error-state';
import {
  modelResidencyKeys,
  ResidencyPollingPausedProvider,
  useLoadResidencyModel,
  useModelResidencyCatalogue,
  useModelResidencyReadiness,
  useVllmPlacement,
  VLLM_PLACEMENT_IN_FLIGHT,
} from '../api';
import { useModelResidencyServices } from '../api/services';
import type { ModelResidencyCatalogueResponse, ResidencyCatalogueModel, ResidencyServiceGroup } from '../api/types';
import { AttentionStrip } from './attention-strip';
import { CpuSummaryPanel } from './cpu-summary-panel';
import { GpuSummaryPanel } from './gpu-summary-panel';
import { LinkInstanceDialog } from './link-instance-dialog';
import { LoadPreviewDialog } from './load-preview-dialog';
import { ModelDetailDrawer } from './model-detail-drawer';
import { ModelsTable, pendingKey } from './models-table';
import { NewInstanceSheet } from './new-instance/new-instance-sheet';
import { OperationsTab } from './operations/operations-tab';
import { OverviewTab } from './overview/overview-tab';
import { deriveAttentionItems, formatDataAge, formatReportingServices } from './residency-display';
import { ReloadConfirmDialog, type ReloadConfirmInput } from './reload-confirm-dialog';
import { ServicesTab } from './services/services-tab';
import { SuggestionsPanel } from './suggestions-panel';
import { UnloadDialog } from './unload-dialog';
import { VllmResidencyPanel } from './vllm-residency-panel';
import { WorkloadTab } from './workload/workload-tab';

/** A row addressed by its stable keys — resolved against the LATEST catalogue on every render. */
type RowKey = { service: string; modelRef: string };
type Resolved = { service: ResidencyServiceGroup; model: ResidencyCatalogueModel };
type PendingOperation = { operationId: string; name: string; action: 'load' | 'reload' };

/** F28 — admitted load operations survive leaving and re-entering the screen (per browser tab). */
const STATUS_WORDS: Record<string, string> = { loaded: 'loaded', loading: 'loading', unloading: 'unloading', not_loaded: 'not loaded', failed: 'failed', unknown: 'unknown' };

const PENDING_STORAGE_KEY = 'residency-pending-ops';

function readStoredPending(): Record<string, PendingOperation> {
  try {
    const raw = typeof window === 'undefined' ? null : window.sessionStorage.getItem(PENDING_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, PendingOperation>) : {};
  } catch {
    return {};
  }
}

const READINESS_HREF = '/model-residency/readiness';

/** TASK-1178 OD-2 — one page, five tabs, in this order. */
const RESIDENCY_TABS = ['overview', 'services', 'models', 'workload', 'operations'] as const;
type ResidencyTab = (typeof RESIDENCY_TABS)[number];

/** The read each tab polls, named in the footer (the C3 tabs carry their own). */
const FOOTER_SOURCE: Record<ResidencyTab, string | null> = {
  overview: 'GET /admin/model-residency/capacity',
  services: 'GET /admin/model-residency/services',
  models: 'GET /admin/model-residency/catalogue',
  workload: null,
  operations: null,
};
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function resolve(data: ModelResidencyCatalogueResponse, key: RowKey | null): Resolved | null {
  if (!key) return null;
  const service = data.services.find((candidate) => candidate.service === key.service);
  const model = service?.models.find((candidate) => candidate.modelRef === key.modelRef);
  return service && model ? { service, model } : null;
}

/** The row a deep link names: the preferred service first, then any service that carries the model. */
function findByModelRef(data: ModelResidencyCatalogueResponse, modelRef: string, preferredService: string | null): Resolved | null {
  const ordered = [...data.services].sort((a, b) => Number(b.service === preferredService) - Number(a.service === preferredService));
  for (const service of ordered) {
    const model = service.models.find((candidate) => candidate.modelRef === modelRef);
    if (model) return { service, model };
  }
  return null;
}

function toKey(service: ResidencyServiceGroup, model: ResidencyCatalogueModel): RowKey {
  return { service: service.service, modelRef: model.modelRef };
}

/**
 * Polls ONE admitted load to a terminal state. One watcher per pending model
 * (C-a): a second load no longer overwrites the first one's operation id.
 */
function OperationWatcher({
  operationId,
  onTerminal,
  onLost,
}: {
  operationId: string;
  onTerminal: (operation: ModelResidencyOperation) => void;
  /** The poll errored (e.g. 404 after a gateway restart) or never finished within the timeout. */
  onLost: () => void;
}) {
  const query = useModelResidencyOperation(operationId);
  const operation = query.data;
  const terminal = operation ? isTerminalResidencyOperation(operation.status) : false;
  useEffect(() => {
    if (operation && isTerminalResidencyOperation(operation.status)) onTerminal(operation);
  }, [operation, onTerminal]);
  // Held in a ref so a parent re-render (the catalogue polls) never restarts the timeout.
  const lostRef = useRef(onLost);
  useEffect(() => {
    lostRef.current = onLost;
  }, [onLost]);
  useEffect(() => {
    if (query.isError && !terminal) lostRef.current();
  }, [query.isError, terminal]);
  useEffect(() => {
    if (terminal) return;
    const timer = setTimeout(() => lostRef.current(), RESIDENCY_OPERATION_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [terminal]);
  return null;
}

/** Body skeleton shared with the route's `loading.tsx` (rule 10: mirrors the loaded layout). */
export function ModelResidencySkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden>
      <div className="flex flex-col gap-2 rounded-xl border p-4">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Skeleton className="h-5 w-32" />
          <div className="grid gap-3 sm:grid-cols-2">
            {Array.from({ length: 2 }, (_, index) => (
              <div key={index} className="flex flex-col gap-3 rounded-xl border p-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-6 w-40" />
                <Skeleton className="h-4 w-full" />
                {Array.from({ length: 3 }, (__, line) => (
                  <Skeleton key={line} className="h-3 w-3/4" />
                ))}
              </div>
            ))}
          </div>
          <Skeleton className="h-5 w-40" />
          <div className="flex flex-col gap-3 rounded-xl border p-4">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-4 w-full" />
            {Array.from({ length: 3 }, (_, line) => (
              <Skeleton key={line} className="h-3 w-3/4" />
            ))}
          </div>
          <div className="flex flex-col gap-3 rounded-xl border p-4">
            <Skeleton className="h-5 w-28" />
            <div className="flex gap-4">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-6 w-28" />
              ))}
            </div>
            <div className="flex gap-2">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-8 w-24 rounded-full" />
              ))}
            </div>
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-3 rounded-xl border p-4">
          <Skeleton className="h-5 w-40" />
          {Array.from({ length: 2 }, (_, index) => (
            <div key={index} className="flex flex-col gap-2">
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-8 w-40" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function ReadinessLink({ label }: { label: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      <Link href={READINESS_HREF}>{label}</Link>
    </Button>
  );
}

/**
 * Model residency workspace (TASK-1178 OD-2): one page, five tabs — Overview
 * (capacity, C-1), Services (C-2), Models, Workload and Operations (lane C3
 * seams) — the open tab in `?tab=`. Platform-admin only (D-11), no tenant scope.
 *
 * The Models tab is the TASK-1051 catalogue (artboard 01), unchanged: every
 * model each service can run — loaded or not — in ONE table grouped by
 * service, with what needs attention first, the GPU memory picture, and the
 * shadow-mode recommendations beside the content. One
 * `GET admin/model-residency/catalogue` read, polled every 10 s; it also feeds
 * the header's mode badge and the Models count, so it runs on every tab.
 *
 * Load / unload / link go through lane C2's dialogs (each toasts its own
 * outcome); the screen tracks the async load OPERATIONS they admit, one per
 * model, and toasts each terminal state exactly once.
 */
export function ModelResidencyScreen() {
  // F-5 — Pause on the live indicator: one flag every residency read takes its polling interval from.
  const [paused, setPaused] = useState(false);
  return (
    <ResidencyPollingPausedProvider value={paused}>
      <ModelResidencyWorkspace paused={paused} onPausedChange={setPaused} />
    </ResidencyPollingPausedProvider>
  );
}

function ModelResidencyWorkspace({ paused, onPausedChange }: { paused: boolean; onPausedChange: (paused: boolean) => void }) {
  const catalogue = useModelResidencyCatalogue();
  const queryClient = useQueryClient();
  const reload = useLoadResidencyModel();
  const readiness = useModelResidencyReadiness();
  const [reloadTarget, setReloadTarget] = useState<{ key: RowKey; options: LmStudioResidencyLoadOptions } | null>(null);

  const [drawerKey, setDrawerKey] = useState<RowKey | null>(null);
  const [loadKey, setLoadKey] = useState<RowKey | null>(null);
  const [unloadKey, setUnloadKey] = useState<RowKey | null>(null);
  // Deep link from Serving control (TASK-1080 F01): `?unload=<modelRef>` opens the unload dialog for that model.
  const [unloadParam, setUnloadParam] = useQueryState('unload');
  const [serviceParam] = useQueryState('service');
  const [linkKey, setLinkKey] = useState<RowKey | null>(null);
  const [newInstanceOpen, setNewInstanceOpen] = useState(false);
  /** The GPU card "Place instance here" came from; the wizard's Placement step starts on it. */
  const [newInstanceCard, setNewInstanceCard] = useState<number | undefined>(undefined);
  const placement = useVllmPlacement();
  // TASK-1178 OD-2 — the open tab lives in the URL so every tab is linkable. A Serving-control
  // unload deep link (`?unload=`) with no tab lands on Models, where that model lives.
  const [tabParam, setTabParam] = useQueryState('tab', parseAsStringLiteral(RESIDENCY_TABS));
  const activeTab: ResidencyTab = tabParam ?? (unloadParam ? 'models' : 'overview');
  const servicesOverview = useModelResidencyServices();

  // C-a: pending operations keyed per model; C-b: ids already toasted.
  const [pending, setPending] = useState<Record<string, PendingOperation>>(readStoredPending);
  useEffect(() => {
    try {
      window.sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify(pending));
    } catch {
      // Storage can be unavailable (private window); the catalogue's own `loading` state still marks the row busy.
    }
  }, [pending]);
  const toasted = useRef(new Set<string>());

  const track = useCallback((service: string, modelRef: string, operationId: string, name: string, action: 'load' | 'reload' = 'load') => {
    setPending((current) => ({ ...current, [pendingKey(service, modelRef)]: { operationId, name, action } }));
  }, []);

  const handleTerminal = useCallback(
    (key: string, pendingOp: PendingOperation, operation: ModelResidencyOperation) => {
      if (toasted.current.has(operation.id)) return;
      toasted.current.add(operation.id);
      const { name, action } = pendingOp;
      if (operation.status === 'succeeded') toast.success(`${name} ${action === 'reload' ? 'reloaded' : 'loaded'}.`);
      else {
        // R3-3 — the model and the engine's words in the title, the code only in the description.
        const failure = residencyErrorToast(operation.error, `Couldn't ${action} ${name}`);
        if (failure.description) toast.error(failure.title, { description: failure.description });
        else toast.error(failure.title);
      }
      setPending((current) => {
        if (current[key]?.operationId !== operation.id) return current;
        return Object.fromEntries(Object.entries(current).filter(([candidate]) => candidate !== key));
      });
      void queryClient.invalidateQueries({ queryKey: modelResidencyKeys.catalogue() });
    },
    [queryClient],
  );

  const handleLost = useCallback(
    (key: string, name: string, operationId: string, action: 'load' | 'reload') => {
      if (toasted.current.has(operationId)) return;
      toasted.current.add(operationId);
      toast.error(`Couldn’t confirm the ${action} of ${name}. Check its row below — the list is refreshing.`);
      setPending((current) => {
        if (current[key]?.operationId !== operationId) return current;
        return Object.fromEntries(Object.entries(current).filter(([candidate]) => candidate !== key));
      });
      void queryClient.invalidateQueries({ queryKey: modelResidencyKeys.catalogue() });
    },
    [queryClient],
  );

  // F29 — announce state transitions to assistive tech. Derived during render from the previous catalogue read.
  const statusSnapshot = useMemo(() => {
    const map: Record<string, { name: string; status: string }> = {};
    for (const service of catalogue.data?.services ?? []) {
      for (const model of service.models) map[pendingKey(service.service, model.modelRef)] = { name: model.name, status: model.status };
    }
    return map;
  }, [catalogue.data]);
  const attentionItems = useMemo(() => (catalogue.data ? deriveAttentionItems(catalogue.data) : []), [catalogue.data]);
  const [announcedFrom, setAnnouncedFrom] = useState<typeof statusSnapshot | null>(null);
  const [announcedAttention, setAnnouncedAttention] = useState<ReadonlySet<string> | null>(null);
  const [announcement, setAnnouncement] = useState('');
  if (catalogue.data && announcedFrom !== statusSnapshot) {
    setAnnouncedFrom(statusSnapshot);
    const changes: string[] = [];
    if (announcedFrom) {
      changes.push(
        ...Object.entries(statusSnapshot)
          .filter(([key, now]) => announcedFrom[key] && announcedFrom[key].status !== now.status)
          .map(([, now]) => `${now.name} is now ${STATUS_WORDS[now.status] ?? now.status}.`),
      );
    }
    // TASK-1094 R2-D — a late alert is added below the rows on screen and said once here, not inserted above them.
    const attentionKeys = new Set(attentionItems.map((item) => item.key));
    if (announcedAttention) {
      const arrived = attentionItems.filter((item) => !announcedAttention.has(item.key));
      if (arrived.length > 0) changes.push(`${arrived.length === 1 ? 'A new alert needs' : `${arrived.length} new alerts need`} attention: ${arrived.map((item) => item.title).join('; ')}.`);
    }
    setAnnouncedAttention(attentionKeys);
    if (changes.length > 0) setAnnouncement(changes.join(' '));
  }

  const pendingKeys = useMemo(() => new Set(Object.keys(pending)), [pending]);

  const openLoad = useCallback((service: ResidencyServiceGroup, model: ResidencyCatalogueModel) => setLoadKey(toKey(service, model)), []);
  const openUnload = useCallback((service: ResidencyServiceGroup, model: ResidencyCatalogueModel) => setUnloadKey(toKey(service, model)), []);
  const openLink = useCallback((service: ResidencyServiceGroup, model: ResidencyCatalogueModel) => setLinkKey(toKey(service, model)), []);
  const openDrawer = useCallback((service: ResidencyServiceGroup, model: ResidencyCatalogueModel) => setDrawerKey(toKey(service, model)), []);

  function handleAdmitted(target: Resolved, response: LoadModelResidencyResponse) {
    setLoadKey(null);
    // The dialog toasts only its failures; an accepted load is followed to its terminal state, an already-resident one is said here.
    if (response.outcome === 'accepted' && response.operationId) {
      track(target.service.service, target.model.modelRef, response.operationId, target.model.name);
    } else if (response.outcome === 'already_loaded') {
      toast.success(`${target.model.name} is already loaded.`);
    }
  }

  function handleReload(service: ResidencyServiceGroup, model: ResidencyCatalogueModel, options: LmStudioResidencyLoadOptions) {
    setReloadTarget({ key: toKey(service, model), options });
  }

  /** The dialog awaits this and handles a refusal itself (409 LIVE_PATH_REASON_REQUIRED / IN_FLIGHT, or a toast). */
  async function confirmReload(
    service: ResidencyServiceGroup,
    model: ResidencyCatalogueModel,
    options: LmStudioResidencyLoadOptions,
    { reason, force }: ReloadConfirmInput,
  ) {
    const response = await reload.mutateAsync({
      service: service.service,
      modelRef: model.modelRef,
      replace: true,
      options,
      ...(force ? { force: true } : {}),
      ...(reason ? { reason } : {}),
    });
    setReloadTarget(null);
    if (response.outcome === 'already_loaded') {
      toast.success(`${model.name} is already resident on that profile.`);
      return;
    }
    if (response.operationId) track(service.service, model.modelRef, response.operationId, model.name, 'reload');
  }

  const readinessData = readiness.isError ? undefined : readiness.data;
  const readinessLabel = readinessData ? `Enforce readiness · ${readinessData.passed} of ${readinessData.total}` : 'Enforce readiness';
  const shadowReviewMissing = readinessData?.checks.some((check) => check.id === 'shadow_review_recorded' && !check.passed) ?? false;

  const data = catalogue.data;
  const now = new Date();
  const modelCount = data ? data.services.reduce((acc, service) => acc + service.models.length, 0) : null;
  const serviceCount = servicesOverview.data?.data.length ?? null;
  const placementStatus = placement.data?.request?.status;
  const operationsInFlight = placementStatus && VLLM_PLACEMENT_IN_FLIGHT.has(placementStatus) ? 1 : 0;
  const openNewInstance = (card?: number) => {
    setNewInstanceCard(card);
    setNewInstanceOpen(true);
  };

  const drawer = data ? resolve(data, drawerKey) : null;
  const loadTarget = data ? resolve(data, loadKey) : null;
  const linkedUnload = data && unloadParam && !unloadKey ? findByModelRef(data, unloadParam, serviceParam) : null;
  const unloadTarget = (data ? resolve(data, unloadKey) : null) ?? linkedUnload;
  const linkTarget = data ? resolve(data, linkKey) : null;
  const reloadResolved = data ? resolve(data, reloadTarget?.key ?? null) : null;

  const header = (
    <PageHeader
      title="Model residency"
      meta={
        <>
          <span>Compute, models and workload for every HOPE inference service</span>
          {data ? (
            <Badge variant="secondary">
              <IconClock aria-hidden />
              {data.mode === 'shadow' ? 'Shadow mode — recommends, never acts' : 'Automatic'}
            </Badge>
          ) : null}
          <span className="inline-flex items-center gap-1">
            <Badge variant="outline" data-testid="residency-live">
              <span aria-hidden className={cn('size-1.5 rounded-full', paused ? 'bg-muted-foreground' : 'bg-success')} />
              {paused ? 'Paused' : 'Live · refreshes every 10 s'}
            </Badge>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2"
              aria-label="Pause live refresh"
              aria-pressed={paused}
              onClick={() => onPausedChange(!paused)}
            >
              <IconPlayerPause aria-hidden />
              Pause
            </Button>
          </span>
          {shadowReviewMissing ? (
            <Badge variant="outline" className="border-warning-strong/50 text-warning-strong">
              <IconAlertTriangle aria-hidden />
              Shadow review not recorded
            </Badge>
          ) : null}
        </>
      }
      actions={
        <>
          <ReadinessLink label={readinessLabel} />
          <Button size="sm" onClick={() => openNewInstance()}>
            <IconPlus aria-hidden />
            New vLLM instance
          </Button>
        </>
      }
    />
  );

  const tabs = (
    <TabsList variant="line" aria-label="Model residency sections">
      {/* Named beyond its label so it stays distinct from the AI Platform nav's "Overview" link (WCAG 2.5.3 label-in-name). */}
      <TabsTrigger value="overview" aria-label="Residency overview">
        Overview
      </TabsTrigger>
      <TabsTrigger value="services">
        Services
        {serviceCount !== null ? <Badge variant="secondary"> {serviceCount}</Badge> : null}
      </TabsTrigger>
      <TabsTrigger value="models">
        Models
        {modelCount !== null ? <Badge variant="secondary"> {modelCount}</Badge> : null}
      </TabsTrigger>
      <TabsTrigger value="workload">Workload</TabsTrigger>
      <TabsTrigger value="operations">
        Operations
        {operationsInFlight > 0 ? <Badge variant="secondary"> {operationsInFlight}</Badge> : null}
      </TabsTrigger>
    </TabsList>
  );

  const footerSource = FOOTER_SOURCE[activeTab];
  const footer = (
    <StatusFooter
      start={
        <span>
          {paused ? 'auto-refresh paused' : 'auto-refresh every 10 s'}
          {activeTab === 'models' && data ? <> &middot; catalogue observed {timeFormat.format(new Date(data.reportedAt))}</> : null}
        </span>
      }
      end={
        footerSource ? (
          <span aria-hidden className="font-mono">
            {footerSource}
          </span>
        ) : undefined
      }
    />
  );

  function modelsContent() {
    if (catalogue.isLoading) return <ModelResidencySkeleton />;
    if (catalogue.error && !data) return <ErrorState error={catalogue.error} onRetry={() => void catalogue.refetch()} />;
    if (!data) return null;
    const stale = data.freshness.staleServices;
    const staleLabels = stale.map((id) => data.services.find((service) => service.service === id)?.label ?? id);
    const freshness = [
      formatReportingServices(data.services, stale),
      formatDataAge(data.freshness.oldestReportAt, now),
      ...(stale.length > 0 ? [`stale: ${staleLabels.join(', ')}`] : []),
    ].join(' · ');
    return (
      <div className="flex flex-col gap-4">
        {catalogue.error ? <ErrorBanner error={catalogue.error} onRetry={() => void catalogue.refetch()} /> : null}
        <div>
          <Badge
            variant="outline"
            data-testid="residency-freshness"
            data-stale={stale.length > 0 ? 'true' : 'false'}
            className={cn('whitespace-normal', stale.length > 0 && 'border-warning-strong/50 text-warning-strong')}
          >
            {stale.length > 0 ? <IconAlertTriangle aria-hidden /> : null}
            {freshness}
          </Badge>
        </div>
        <div role="status" aria-live="polite" data-testid="residency-announcer" className="sr-only">
          {announcement}
        </div>
        <AttentionStrip items={attentionItems} onLink={openLink} onLoad={openLoad} />
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="flex min-w-0 flex-col gap-4">
            <GpuSummaryPanel devices={data.devices} services={data.services} />
            <CpuSummaryPanel cpu={data.cpu} />
            <ModelsTable
              services={data.services}
              devices={data.devices}
              pendingKeys={pendingKeys}
              onLoad={openLoad}
              onUnload={openUnload}
              onLink={openLink}
              onOpenDrawer={openDrawer}
            />
            {/* TASK-1164 — the shared vLLM pools: declarative residency, its own read (`GET admin/model-residency/vllm`). */}
            <VllmResidencyPanel />
          </div>
          <SuggestionsPanel suggestions={data.suggestions} services={data.services} onApplyLoad={openLoad} onApplyUnload={openUnload} now={now} />
        </div>
      </div>
    );
  }

  return (
    <>
      <Tabs value={activeTab} onValueChange={(next) => void setTabParam(next as ResidencyTab)} className="flex min-h-0 flex-1 flex-col gap-0">
        <ScreenTemplate header={header} tabs={tabs} footer={footer}>
          <TabsContent value="overview">
            <OverviewTab onPlaceInstance={openNewInstance} />
          </TabsContent>
          <TabsContent value="services">
            <ServicesTab />
          </TabsContent>
          <TabsContent value="models">{modelsContent()}</TabsContent>
          <TabsContent value="workload">
            <WorkloadTab />
          </TabsContent>
          <TabsContent value="operations">
            <OperationsTab />
          </TabsContent>
        </ScreenTemplate>
      </Tabs>

      <NewInstanceSheet open={newInstanceOpen} onOpenChange={setNewInstanceOpen} initialCard={newInstanceCard} />

      {Object.entries(pending).map(([key, operation]) => (
        <OperationWatcher
          key={operation.operationId}
          operationId={operation.operationId}
          onTerminal={(result) => handleTerminal(key, operation, result)}
          onLost={() => handleLost(key, operation.name, operation.operationId, operation.action)}
        />
      ))}

      {drawer && data ? (
        <ModelDetailDrawer
          open
          onOpenChange={(next) => {
            if (!next) setDrawerKey(null);
          }}
          service={drawer.service}
          model={drawer.model}
          devices={data.devices}
          actionPending={reload.isPending}
          mode={data.mode}
          onLoad={openLoad}
          onUnload={openUnload}
          onReload={handleReload}
          onLink={openLink}
        />
      ) : null}

      {reloadTarget && reloadResolved ? (
        <ReloadConfirmDialog
          open
          onOpenChange={(next) => {
            if (!next) setReloadTarget(null);
          }}
          service={reloadResolved.service}
          model={reloadResolved.model}
          options={reloadTarget.options}
          isPending={reload.isPending}
          onConfirm={(input) => confirmReload(reloadResolved.service, reloadResolved.model, reloadTarget.options, input)}
        />
      ) : null}

      {loadTarget ? (
        <LoadPreviewDialog
          open
          onOpenChange={(next) => {
            if (!next) setLoadKey(null);
          }}
          service={loadTarget.service}
          model={loadTarget.model}
          onAdmitted={(response) => handleAdmitted(loadTarget, response)}
        />
      ) : null}

      {unloadTarget ? (
        <UnloadDialog
          open
          onOpenChange={(next) => {
            if (!next) {
              setUnloadKey(null);
              void setUnloadParam(null);
            }
          }}
          service={unloadTarget.service}
          model={unloadTarget.model}
          onUnloaded={() => {
            setUnloadKey(null);
            void setUnloadParam(null);
          }}
        />
      ) : null}

      {linkTarget ? (
        <LinkInstanceDialog
          open
          onOpenChange={(next) => {
            if (!next) setLinkKey(null);
          }}
          service={linkTarget.service}
          model={linkTarget.model}
          onLinked={() => {
            setLinkKey(null);
            setDrawerKey(null);
          }}
        />
      ) : null}
    </>
  );
}
