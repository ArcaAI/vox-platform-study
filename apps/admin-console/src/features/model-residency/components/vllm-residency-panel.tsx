'use client';

import { useState } from 'react';
import { IconAlertTriangle, IconServer } from '@tabler/icons-react';
import { toast } from 'sonner';
import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { toastResidencyError } from '@/shared/residency';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorBanner, ErrorState } from '@/shared/state/error-state';
import { usePinVllmModel } from '../api';
import type { VllmHeartbeat, VllmPoolModel, VllmPoolResidency, VllmReplicaModelStatus, VllmResidencyChangeResponse, VllmResidencyView } from '../api/types';
import { useVllmChangeWatch, type VllmChangeWatch } from './use-vllm-change-watch';
import { VllmLoadDialog } from './vllm-load-dialog';
import { asVllmRefusal, formatGiB, VLLM_CONVERGENCE_DEADLINE_MS, VLLM_STATUS_WORDS, vllmConvergence, type VllmTarget } from './vllm-residency-display';
import { VllmUnloadDialog } from './vllm-unload-dialog';

const STATUS_CLASS: Record<VllmReplicaModelStatus['status'], string> = {
  loaded: 'border-success-strong/40 text-success-strong',
  loading: 'text-foreground',
  unloading: 'text-foreground',
  absent: 'text-muted-foreground',
};

const DEADLINE_SECONDS = VLLM_CONVERGENCE_DEADLINE_MS / 1000;

/** Rule 10 — mirrors the loaded layout: a pool card, then its models table. */
export function VllmResidencySkeleton() {
  return (
    <div data-testid="vllm-residency-skeleton" aria-hidden className="flex flex-col gap-3 rounded-xl border p-4">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-4 w-64" />
      {Array.from({ length: 2 }, (_, index) => (
        <Skeleton key={index} className="h-4 w-3/4" />
      ))}
      {Array.from({ length: 3 }, (_, index) => (
        <Skeleton key={index} className="h-10 w-full" />
      ))}
    </div>
  );
}

function ReplicaStatuses({ label, replicas, heartbeat }: { label: string; replicas: VllmReplicaModelStatus[]; heartbeat: VllmHeartbeat }) {
  if (heartbeat === 'unavailable') return <span className="text-muted-foreground text-xs">Unknown on every replica</span>;
  if (replicas.length === 0) return <span className="text-muted-foreground text-xs">No live replica</span>;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-1">
      {replicas.map((replica) => (
        <li key={replica.pod}>
          <Badge variant="outline" className={cn('font-normal whitespace-normal break-all', STATUS_CLASS[replica.status])}>
            {`${replica.pod}: ${VLLM_STATUS_WORDS[replica.status]}`}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

function residencyLabel(model: VllmPoolModel): string {
  if (model.pinned) return 'Pinned';
  if (model.evicted) return 'Evicted';
  return 'Resident, not pinned';
}

interface ModelActions {
  busy: boolean;
  onPin: (pool: string, model: VllmPoolModel, pinned: boolean) => void;
  onLoad: (pool: string, model: VllmPoolModel) => void;
  onUnload: (pool: string, model: VllmPoolModel) => void;
}

function ModelRow({ pool, model, heartbeat, busy, onPin, onLoad, onUnload }: { pool: string; model: VllmPoolModel; heartbeat: VllmHeartbeat } & ModelActions) {
  return (
    <TableRow>
      <TableCell className="px-4 align-top whitespace-normal">
        <span className="font-mono text-sm break-all">{model.modelRef}</span>
        {model.aiModelId === null ? <span className="text-muted-foreground block text-xs">Not in the model catalogue</span> : null}
      </TableCell>
      <TableCell className="align-top whitespace-normal">
        <Badge variant={model.pinned ? 'secondary' : 'outline'}>{residencyLabel(model)}</Badge>
      </TableCell>
      <TableCell className="align-top whitespace-normal">
        <ReplicaStatuses label={`Replicas for ${model.modelRef} in pool ${pool}`} replicas={model.replicas} heartbeat={heartbeat} />
      </TableCell>
      <TableCell className="px-4 align-top">
        <span className="flex flex-wrap items-center justify-end gap-2">
          {model.evicted && !model.pinned ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onLoad(pool, model)}>
              Load<span className="sr-only"> {model.modelRef}</span>
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onPin(pool, model, !model.pinned)}>
            {model.pinned ? 'Unpin' : 'Pin'}
            <span className="sr-only"> {model.modelRef}</span>
          </Button>
          {model.pinned || !model.evicted ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => onUnload(pool, model)}>
              Unload<span className="sr-only"> {model.modelRef}</span>
            </Button>
          ) : null}
        </span>
      </TableCell>
    </TableRow>
  );
}

function PoolCard({ pool, heartbeat, ...actions }: { pool: VllmPoolResidency; heartbeat: VllmHeartbeat } & ModelActions) {
  const headingId = `vllm-pool-${pool.pool}`;
  return (
    <Card role="article" aria-labelledby={headingId} className="gap-0 overflow-hidden p-0">
      <div className="flex flex-col gap-2 border-b p-4">
        <h3 id={headingId} className="text-sm font-medium">
          Pool {pool.pool}
        </h3>
        <p className="text-muted-foreground text-sm">
          {`Accepts ${pool.acceptedKinds.join(', ')} · budget ${formatGiB(pool.vramBudgetGiB)} GiB · up to ${pool.maxResidentEngines} engines`}
        </p>
        {heartbeat === 'unavailable' ? (
          <p className="text-muted-foreground text-sm">Replica state unknown.</p>
        ) : pool.replicas.length === 0 ? (
          <p className="text-muted-foreground text-sm">No replica has a live heartbeat.</p>
        ) : (
          <ul aria-label={`Replicas in pool ${pool.pool}`} className="flex flex-col gap-1 text-sm">
            {pool.replicas.map((replica) => (
              <li key={replica.pod} className="flex flex-wrap items-baseline gap-x-2">
                <span className="min-w-0 font-mono text-xs break-all">{replica.pod}</span>
                <span className="tabular-nums">{`${formatGiB(replica.residentGiB)} of ${formatGiB(replica.vramBudgetGiB)} GiB`}</span>
                <span className="text-muted-foreground text-xs">
                  {`${replica.loaded.length} loaded · ${replica.loading.length} loading · ${replica.unloading.length} unloading`}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm break-words">{`Pinned: ${pool.pins.length > 0 ? pool.pins.join(', ') : 'none'}`}</p>
        <p className="text-sm break-words">{`Evicted: ${pool.evict.length > 0 ? pool.evict.join(', ') : 'none'}`}</p>
      </div>
      {pool.models.length === 0 ? (
        <p className="text-muted-foreground p-4 text-sm">No model is pinned, evicted or resident in this pool.</p>
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={`Models in pool ${pool.pool}`}>
            <TableHeader>
              <TableRow>
                <TableHead className="px-4">Model</TableHead>
                <TableHead>Residency</TableHead>
                <TableHead>Replicas</TableHead>
                <TableHead className="px-4 text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pool.models.map((model) => (
                <ModelRow key={model.modelRef} pool={pool.pool} model={model} heartbeat={heartbeat} {...actions} />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Card>
  );
}

const VERB: Record<VllmTarget, { ing: string; done: string; prep: string }> = {
  loaded: { ing: 'Loading', done: 'loaded', prep: 'on' },
  absent: { ing: 'Unloading', done: 'unloaded', prep: 'from' },
};

function ChangeLine({ watch, view, onDismiss }: { watch: VllmChangeWatch; view: VllmResidencyView | undefined; onDismiss: () => void }) {
  const verb = VERB[watch.target];
  const live = vllmConvergence(view, watch);
  const replicas = watch.settled ? watch.settled.replicas : live.replicas;
  let text: string;
  if (watch.settled?.result === 'converged') {
    text = `${watch.modelRef} is ${verb.done} ${verb.prep} all ${replicas.length} replicas of pool ${watch.pool}.`;
  } else if (watch.settled?.result === 'timed_out') {
    text = `${watch.modelRef} did not finish ${verb.ing.toLowerCase()} on every replica of pool ${watch.pool} within ${DEADLINE_SECONDS} s.`;
  } else if (view?.heartbeat === 'unavailable') {
    text = `${verb.ing} ${watch.modelRef} ${verb.prep} pool ${watch.pool}: replica state unknown while heartbeats are unavailable.`;
  } else {
    text = `${verb.ing} ${watch.modelRef} ${verb.prep} pool ${watch.pool}: ${live.reached} of ${live.replicas.length} replicas ${verb.done}.`;
  }
  return (
    <li className={cn('flex flex-col gap-1 rounded-md border p-3 text-sm', watch.settled?.result === 'timed_out' && 'border-warning-strong/50')}>
      <div className="flex items-start gap-2">
        {watch.settled ? null : <Spinner className="mt-0.5 shrink-0" />}
        {watch.settled?.result === 'timed_out' ? <IconAlertTriangle aria-hidden className="text-warning-strong mt-0.5 size-4 shrink-0" /> : null}
        <span className="min-w-0 flex-1 break-words">{text}</span>
        {watch.settled ? (
          <Button size="sm" variant="ghost" onClick={onDismiss} className="shrink-0">
            Dismiss<span className="sr-only"> {watch.modelRef}</span>
          </Button>
        ) : null}
      </div>
      {replicas.length > 0 ? (
        <ul aria-label={`Replicas for ${watch.modelRef}`} className="flex flex-wrap gap-1">
          {replicas.map((replica) => (
            <li key={replica.pod}>
              <Badge variant="outline" className={cn('font-normal whitespace-normal break-all', STATUS_CLASS[replica.status])}>
                {`${replica.pod}: ${VLLM_STATUS_WORDS[replica.status]}`}
              </Badge>
            </li>
          ))}
        </ul>
      ) : watch.settled ? (
        <p className="text-muted-foreground text-xs">No replica reported a heartbeat.</p>
      ) : null}
    </li>
  );
}

type Dialog = { kind: 'load'; target: { modelRef: string; pool: string } | null } | { kind: 'unload'; pool: string; model: VllmPoolModel } | null;

/**
 * TASK-1164 lane C (AC-3 / AC-4) — the shared vLLM pools on the residency screen. Residency is
 * DECLARATIVE: Load / Pin / Unload write the pool's `pins` / `evict`, and each replica converges on
 * its next heartbeat. After a change the panel polls fast until every replica reports the target
 * (or 60 s pass) and then shows where each replica stands — it never claims "done" on the write.
 */
export function VllmResidencyPanel() {
  const { view, watches, start, dismiss } = useVllmChangeWatch();
  const pin = usePinVllmModel();
  const [dialog, setDialog] = useState<Dialog>(null);
  const data = view.data;

  function track(response: VllmResidencyChangeResponse) {
    const target: VllmTarget | null =
      response.outcome === 'pinned' || response.outcome === 'already_pinned' ? 'loaded' : response.outcome === 'evicted' || response.outcome === 'already_evicted' ? 'absent' : null;
    if (target) start({ pool: response.pool, modelRef: response.modelRef, target });
  }

  async function handlePin(pool: string, model: VllmPoolModel, pinned: boolean) {
    const verb = pinned ? 'pin' : 'unpin';
    try {
      const response = await pin.mutateAsync({ modelRef: model.modelRef, pool, pinned });
      if (response.outcome === 'unpinned') toast.success(`${model.modelRef} unpinned. It stays loaded until the pool evicts it.`);
      else if (response.outcome === 'not_pinned') toast.success(`${model.modelRef} was not pinned.`);
      track(response);
    } catch (error) {
      const refusal = asVllmRefusal(error, model.modelRef);
      if (refusal) toast.error(`Couldn't ${verb} ${model.modelRef}: ${refusal.title.toLowerCase()}`, { description: refusal.detail });
      else toastResidencyError(error, `Couldn't ${verb} ${model.modelRef}`);
    }
  }

  const actions: ModelActions = {
    busy: pin.isPending,
    onPin: (pool, model, pinned) => void handlePin(pool, model, pinned),
    onLoad: (pool, model) => setDialog({ kind: 'load', target: { modelRef: model.modelRef, pool } }),
    onUnload: (pool, model) => setDialog({ kind: 'unload', pool, model }),
  };

  return (
    <section aria-labelledby="residency-vllm-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="residency-vllm-heading" className="text-base font-medium">
          vLLM pools
        </h2>
        {data?.heartbeat === 'live' ? <Badge variant="outline">{`Heartbeats live · replicas drop out after ${data.heartbeatTtlSeconds} s`}</Badge> : null}
        {data ? (
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => setDialog({ kind: 'load', target: null })}>
            Load model
          </Button>
        ) : null}
      </div>

      {view.isLoading ? <VllmResidencySkeleton /> : null}
      {view.error && !data ? <ErrorState title="Couldn’t load the vLLM pools" error={view.error} onRetry={() => void view.refetch()} /> : null}
      {view.error && data ? <ErrorBanner error={view.error} onRetry={() => void view.refetch()} /> : null}

      {data?.heartbeat === 'unavailable' ? (
        <div role="alert" className="border-warning-strong/50 bg-warning/10 flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
          <IconAlertTriangle aria-hidden className="text-warning-strong mt-0.5 size-4 shrink-0" />
          <span>
            <span className="font-medium">Replica state unknown.</span> Replica heartbeats could not be read, so whether each replica has loaded a
            model is unknown. Pins and evictions below are the configured state.
          </span>
        </div>
      ) : null}

      {/* Always mounted so a change is announced when its line appears. */}
      <div role="status" aria-live="polite" data-testid="vllm-changes">
        {watches.length > 0 ? (
          <ul aria-label="vLLM changes" className="flex flex-col gap-2">
            {watches.map((watch) => (
              <ChangeLine key={`${watch.pool}|${watch.modelRef}`} watch={watch} view={data} onDismiss={() => dismiss(watch)} />
            ))}
          </ul>
        ) : null}
      </div>

      {data && data.pools.length === 0 ? (
        <Card className="p-4">
          <EmptyState icon={IconServer} title="No vLLM pool configured" description="vllm.pools declares no pool, so there is nothing to load models into." />
        </Card>
      ) : null}
      {data?.pools.map((pool) => (
        <PoolCard key={pool.pool} pool={pool} heartbeat={data.heartbeat} {...actions} />
      ))}

      {dialog?.kind === 'load' && data ? (
        <VllmLoadDialog
          open
          onOpenChange={(next) => {
            if (!next) setDialog(null);
          }}
          pools={data.pools}
          target={dialog.target}
          onLoaded={track}
        />
      ) : null}
      {dialog?.kind === 'unload' ? (
        <VllmUnloadDialog
          open
          onOpenChange={(next) => {
            if (!next) setDialog(null);
          }}
          pool={dialog.pool}
          model={dialog.model}
          onUnloaded={track}
        />
      ) : null}
    </section>
  );
}
