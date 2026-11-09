'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { IconPlugConnectedX } from '@tabler/icons-react';
import { toast } from 'sonner';
import type { AiModelServingProfile } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Progress } from '@arcaai/ui/components/shadcn/progress';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { StatusBadge, type StatusColorRole } from '@arcaai/ui/components/shared/status-badge';
import { formatBytes, formatDateTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { asModelResidencyConflict, isTerminalResidencyOperation, useModelResidencyOperation, type ModelResidencyOperation } from '@/shared/residency';
import { engineIdOf } from '../../api/runtime-client';
import { useLmStudioRuntime, useLoadLmStudioModelViaResidency, useRuntimeArtifacts, useRuntimeDiscovery } from '../../api/runtime-hooks';
import type { LmStudioDevice, LmStudioLoadedModel } from '../../api/runtime-types';
import { BYTES_PER_MIB } from './serving-estimate';
import { toResidencyLoadOptions } from './residency-options';
import { RuntimeInlineError } from './runtime-inline-error';
import { ServingProfileDrawer } from './serving-profile-drawer';

/** The engine id the LM Studio reads are keyed on, from `@arcaai/types`. */
const ENGINE_ID = engineIdOf('lm-studio') ?? 'lm-studio';

/** One model row: the running instance when there is one, otherwise a model the provider lists. */
interface ServingRow {
  modelKey: string;
  loaded: LmStudioLoadedModel | undefined;
}

function mergeRows(loaded: LmStudioLoadedModel[], catalogueModelKeys: string[]): ServingRow[] {
  const rows: ServingRow[] = loaded.map((instance) => ({ modelKey: instance.modelKey, loaded: instance }));
  const seen = new Set(rows.map((row) => row.modelKey));
  for (const modelKey of catalogueModelKeys) {
    if (!seen.has(modelKey)) {
      seen.add(modelKey);
      rows.push({ modelKey, loaded: undefined });
    }
  }
  return rows;
}

type LoadState = 'loaded' | 'loading' | 'not-loaded' | 'failed';

const LOAD_STATE: Readonly<Record<LoadState, { label: string; role: StatusColorRole }>> = {
  loaded: { label: 'Loaded', role: 'success' },
  loading: { label: 'Loading', role: 'warning' },
  'not-loaded': { label: 'Not loaded', role: 'neutral' },
  failed: { label: 'Failed', role: 'destructive' },
};

/** The operation in flight (or just finished) for this model wins over what the runtime last reported. */
function loadStateOf(row: ServingRow, operation: ModelResidencyOperation | undefined, pendingModel: string | null): LoadState {
  if (pendingModel === row.modelKey) {
    if (!operation || !isTerminalResidencyOperation(operation.status)) return 'loading';
    if (operation.status !== 'succeeded') return 'failed';
  }
  return row.loaded ? 'loaded' : 'not-loaded';
}

function DeviceRow({ device }: { device: LmStudioDevice }) {
  const percent = device.totalMib > 0 ? Math.round((device.usedMib / device.totalMib) * 100) : 0;
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium">
          GPU {device.index} — {device.name}
        </span>
        <span className="text-muted-foreground font-mono text-xs">
          {formatBytes(device.usedMib * BYTES_PER_MIB)} used · {formatBytes(device.freeMib * BYTES_PER_MIB)} free of{' '}
          {formatBytes(device.totalMib * BYTES_PER_MIB)} · Measured
        </span>
      </div>
      <Progress value={percent} aria-label={`GPU ${device.index} memory used`} />
    </li>
  );
}

function profileSummary(profile: AiModelServingProfile): string {
  const parts: string[] = [];
  if (profile.contextLength !== undefined) parts.push(`${profile.contextLength} ctx`);
  if (profile.parallel !== undefined) parts.push(`${profile.parallel} parallel`);
  if (profile.flashAttention !== undefined) parts.push(`flash attention ${profile.flashAttention ? 'on' : 'off'}`);
  if (profile.kvCacheQuant?.k || profile.kvCacheQuant?.v) parts.push(`KV ${profile.kvCacheQuant.k ?? '—'}/${profile.kvCacheQuant.v ?? '—'}`);
  if (profile.gpuSplit?.strategy) parts.push(`split ${profile.gpuSplit.strategy}`);
  if (profile.gpuSplit?.disabledGpus?.length) parts.push(`GPU ${profile.gpuSplit.disabledGpus.join(',')} disabled`);
  return parts.length > 0 ? parts.join(' · ') : 'No opinion — the platform default applies';
}

/** The file name under the engine prefix (`lm-studio/qwen3-8b-Q4_K_M.gguf` → `qwen3-8b-Q4_K_M.gguf`). */
function fileNameOf(key: string): string {
  return key.startsWith(`${ENGINE_ID}/`) ? key.slice(ENGINE_ID.length + 1) : key;
}

/** A skeleton table: a header row and `rows` body rows of `columns` cells. */
function TableSkeleton({ columns, rows }: { columns: number; rows: number }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-4 border-b pb-2">
        {Array.from({ length: columns }, (_, index) => (
          <Skeleton key={index} className="h-4 flex-1" />
        ))}
      </div>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className="flex items-center gap-4">
          {Array.from({ length: columns }, (_, index) => (
            <Skeleton key={index} className={index === 1 ? 'h-5 flex-1 rounded-full' : 'h-4 flex-1'} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Shaped like the loaded tab: the GPU card, the models table, the profile and the artifacts table. */
export function RuntimeSkeleton() {
  return (
    <div data-slot="runtime-skeleton" className="flex flex-col gap-4" aria-hidden>
      <Card className="gap-3 p-4">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-64 max-w-full" />
        <Skeleton className="h-2 w-full" />
      </Card>
      <Card className="gap-3 p-4">
        <Skeleton className="h-4 w-44" />
        <TableSkeleton columns={5} rows={3} />
      </Card>
      <Card className="gap-3 p-4">
        <Skeleton className="h-4 w-36" />
        <TableSkeleton columns={3} rows={2} />
      </Card>
    </div>
  );
}

function ArtifactsSection() {
  const artifacts = useRuntimeArtifacts(ENGINE_ID);
  const files = artifacts.data ?? [];
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  return (
    <Card className="gap-3 p-4" role="region" aria-labelledby="runtime-artifacts-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="runtime-artifacts-heading" className="text-sm font-medium">
          Artifacts in the weight store
        </h2>
        {artifacts.data ? (
          <span className="text-muted-foreground font-mono text-xs">
            {files.length} files · {formatBytes(totalBytes)} under {ENGINE_ID}/
          </span>
        ) : null}
      </div>
      {artifacts.isPending ? (
        <div aria-hidden>
          <TableSkeleton columns={3} rows={2} />
        </div>
      ) : artifacts.error ? (
        <RuntimeInlineError title="Couldn’t read the weight store" error={artifacts.error} onRetry={() => void artifacts.refetch()} />
      ) : files.length === 0 ? (
        <p className="text-muted-foreground text-sm">No weight files are stored for this provider. Uploads go through the storage browser.</p>
      ) : (
        <Table aria-label="Artifacts in the weight store">
          <TableHeader>
            <TableRow>
              <TableHead>File</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Last changed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {files.map((file) => (
              <TableRow key={file.key}>
                <TableCell className="font-mono">{fileNameOf(file.key)}</TableCell>
                <TableCell className="font-mono">{formatBytes(file.size)}</TableCell>
                <TableCell>{file.lastModified ? formatDateTime(file.lastModified, 'date') : '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

/**
 * LM Studio's Runtime tab (TASK-996 serving control, moved by TASK-1166 from the retired
 * `/ai-services/lm-studio` screen).
 *
 * Since TASK-1005 §5.1, "Apply & reload" goes through the model-residency plane
 * (`admin/model-residency/load`) — ASYNCHRONOUS: the POST only admits it (202 + `operationId`, or
 * 200 `already_loaded`), and this tab polls the operation to learn when it settles, then refreshes
 * the runtime read.
 *
 * Honesty constraints that shape the tab:
 *  - Only `contextLength`/`flashAttention` reach the provider through a reload — the rest of the
 *    drawer (parallel, KV quantization, GPU split) is restart-only, and the drawer says so.
 *  - Unload lives on Model residency (TASK-1080 F01): the engine's own unload route skips the
 *    in-flight / live-path / reason checks, so this tab only links there with the model preselected.
 *  - VRAM exists per DEVICE and per MODEL, not per thread (D-5). The per-model KV figure is derived
 *    from context × parallel and is labelled as the estimate it is.
 */
export function LmStudioRuntime() {
  const runtime = useLmStudioRuntime();
  const discovery = useRuntimeDiscovery(ENGINE_ID);
  const load = useLoadLmStudioModelViaResidency();

  const [editing, setEditing] = useState<ServingRow | null>(null);
  const [pendingOperationId, setPendingOperationId] = useState<string | null>(null);
  const [pendingModel, setPendingModel] = useState<string | null>(null);
  const operation = useModelResidencyOperation(pendingOperationId);

  // Poll the reload to a terminal state, then refresh the runtime read so the applied profile (and
  // the newly measured VRAM) show up. `refetchInterval` stops polling on its own once terminal.
  useEffect(() => {
    const current = operation.data;
    if (!current || !isTerminalResidencyOperation(current.status)) return;
    void runtime.refetch();
    if (current.status === 'succeeded') {
      toast.success(`${current.modelRef} reloaded.`);
    } else {
      toast.error(current.error?.message || `Reloading ${current.modelRef} failed.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `runtime` is stable per render cycle; re-running on its identity would refetch on every poll tick.
  }, [operation.data]);

  if (runtime.isPending) return <RuntimeSkeleton />;
  if (runtime.error) {
    return <RuntimeInlineError title="Couldn’t read the LM Studio runtime" error={runtime.error} onRetry={() => void runtime.refetch()} />;
  }

  const data = runtime.data;

  // No provider, no controls. An "Unload" button that can only fail is worse than an explanation.
  if (!data.engine.reachable) {
    return (
      <EmptyState
        icon={IconPlugConnectedX}
        title="The provider did not answer"
        description="Loading, unloading and GPU memory all come from the running LM Studio server. Bring it up through Argo CD, then test the connection again."
      />
    );
  }

  const rows = mergeRows(
    data.loaded,
    (discovery.data?.entries ?? []).map((entry) => entry.modelName),
  );

  function startLoad(row: ServingRow, profile: AiModelServingProfile, force: boolean, reason?: string) {
    const { options } = toResidencyLoadOptions(profile);
    load.mutate(
      { service: 'lm-studio', modelRef: row.modelKey, replace: true, force, reason: force ? reason : undefined, options },
      {
        onSuccess: (response) => {
          if (response.outcome === 'already_loaded') {
            toast.success(`${row.modelKey} is already loaded with that profile.`);
            return;
          }
          setPendingOperationId(response.operationId ?? null);
          setPendingModel(row.modelKey);
          toast.success(`Reloading ${row.modelKey}…`);
        },
        onError: (error) => {
          const conflict = asModelResidencyConflict(error);
          toast.error(conflict ? conflict.message || `Refused: ${conflict.code}.` : `Couldn't reload ${row.modelKey}.`);
        },
      },
    );
  }

  function applyProfile(profile: AiModelServingProfile) {
    if (!editing) return;
    load.reset();
    startLoad(editing, profile, false);
  }

  function forceApplyProfile(profile: AiModelServingProfile, reason: string) {
    if (!editing) return;
    startLoad(editing, profile, true, reason);
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-3 p-4">
        <h2 className="text-sm font-medium">GPU memory</h2>
        <ul className="flex flex-col gap-3" aria-label="GPU memory">
          {data.devices.map((device) => (
            <DeviceRow key={device.index} device={device} />
          ))}
        </ul>
        <p className="text-muted-foreground text-xs">
          Memory is shown per GPU and per model. A finer breakdown, such as per thread, is not available: the GPU reports memory per running
          program.
        </p>
      </Card>

      <Card className="gap-3 p-4">
        <h2 className="text-sm font-medium">Models on the runtime</h2>
        <p className="text-muted-foreground text-xs">
          Weights are measured. KV cache figures are derived from context × parallel (LM Studio gives every parallel slot the full context), so they
          are an estimate.
        </p>
        <p className="text-muted-foreground text-xs">
          To unload, pin or set residency policies across every service, use{' '}
          <Link href="/model-residency" className="text-foreground underline underline-offset-4">
            Model residency
          </Link>
          .
        </p>
        {rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">This provider holds no model and lists none. Register a model on it first.</p>
        ) : (
          <Table aria-label="Models on the runtime">
            <TableHeader>
              <TableRow>
                <TableHead>Model</TableHead>
                <TableHead>Load state</TableHead>
                <TableHead>Memory</TableHead>
                <TableHead>Context</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const state = LOAD_STATE[loadStateOf(row, operation.data, pendingModel)];
                return (
                  <TableRow key={row.modelKey}>
                    <TableCell className="font-mono">{row.modelKey}</TableCell>
                    <TableCell>
                      <StatusBadge label={state.label} colorRole={state.role} />
                    </TableCell>
                    <TableCell className="text-muted-foreground font-mono text-xs">
                      {row.loaded ? (
                        <span className="flex flex-col">
                          <span>{formatBytes(row.loaded.weightsBytes)} weights · Measured</span>
                          <span>KV cache (estimate) {formatBytes(row.loaded.kvCacheEstimateBytes)}</span>
                        </span>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell className="font-mono">{row.loaded?.effective.contextLength?.toLocaleString('en-US') ?? '—'}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Serving profile for ${row.modelKey}`}
                          onClick={() => {
                            load.reset();
                            setPendingOperationId(null);
                            setPendingModel(null);
                            setEditing(row);
                          }}
                        >
                          {row.loaded ? 'Serving profile' : 'Load…'}
                        </Button>
                        {row.loaded ? (
                          <Button asChild variant="outline" size="sm">
                            <Link
                              href={`/model-residency?service=lm-studio&unload=${encodeURIComponent(row.modelKey)}`}
                              aria-label={`Unload ${row.loaded.identifier} on the residency screen`}
                            >
                              Unload…
                            </Link>
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <Card className="gap-2 p-4" role="region" aria-labelledby="runtime-profile-heading">
        <h2 id="runtime-profile-heading" className="text-sm font-medium">
          Serving profile
        </h2>
        <span className="text-muted-foreground text-sm">{profileSummary(data.platformDefault)}</span>
        <p className="text-muted-foreground text-xs">
          The platform default. A model that sets nothing of its own uses it at its next load. Change one model with its Serving profile button.
        </p>
      </Card>

      <ArtifactsSection />

      {editing ? (
        <ServingProfileDrawer
          key={editing.modelKey}
          open
          onOpenChange={(next) => {
            if (!next) setEditing(null);
          }}
          modelKey={editing.modelKey}
          loaded={editing.loaded}
          devices={data.devices}
          platformDefault={data.platformDefault}
          isPending={load.isPending}
          onApply={applyProfile}
          onForceApply={forceApplyProfile}
          operationStatus={pendingOperationId ? (operation.data?.status ?? 'running') : null}
          operationError={operation.data?.error?.message ?? null}
          error={load.error}
        />
      ) : null}
    </div>
  );
}
