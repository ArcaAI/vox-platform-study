'use client';

import { useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { GatewayError } from '@/shared/api';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { useReplaceTaskDefaults, useTaskDefaults } from '../api/hooks';
import { MAX_TIER_CANDIDATES, optionValue, type CandidateOption, type OrderedCandidate, type TaskDefaults, type TaskInfo } from '../api/types';
import { OrderList } from './order-list';
import type { Candidates } from './use-candidates';

export interface TaskDefaultEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: TaskInfo;
  /** `platform` writes the SYSTEM defaults; `tenant` writes this tenant's own. */
  tier: 'platform' | 'tenant';
  tenantId: string;
  candidates: Candidates;
  /** What a request falls to after this tier, in words (the platform default when editing a tenant default). */
  belowTier?: string;
  /** Tenant only (TASK-1168): platform defaults may not serve this task, so nothing runs after this tier. */
  platformDefaultsOff?: boolean;
  /** Platform only: who inherits and who overrides. */
  affected?: { overriding: string[]; inheriting: string[]; turnedOff?: string[] | null } | null;
  retrySummary: { live: string; batch: string };
}

/** The save is one atomic replace, so a failure always means nothing was saved. */
function failureMessage(error: unknown): string {
  if (error instanceof GatewayError && error.status === 412) {
    return 'Nothing was saved: this default changed since you opened it. Close and reopen to see the current order.';
  }
  return `Nothing was saved. ${error instanceof Error ? error.message : 'The request failed.'}`;
}

export function TaskDefaultEditor(props: TaskDefaultEditorProps) {
  // Re-mount per open so the draft always starts from what is saved.
  return props.open ? <EditorLoader {...props} /> : null;
}

/** Reads the tier (its rows and version) when the drawer opens, then hands it to the editor. */
function EditorLoader(props: TaskDefaultEditorProps) {
  const tier = props.tier === 'platform' ? 'system' : 'tenant';
  const saved = useTaskDefaults(props.task.key, tier, props.tenantId);
  if (saved.data) return <EditorBody {...props} saved={saved.data} />;
  const tierLabel = props.tier === 'platform' ? 'platform default' : 'your default';
  return (
    <DetailDrawer open={props.open} onOpenChange={props.onOpenChange} size="md" title={`${props.task.label}: ${tierLabel}`}>
      {saved.error ? (
        <p role="alert" className="text-destructive text-sm">
          Could not load this default. {saved.error instanceof Error ? saved.error.message : ''}
        </p>
      ) : (
        <div role="status" aria-label="Loading the saved order" className="flex flex-col gap-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-12 w-full" />
        </div>
      )}
    </DetailDrawer>
  );
}

function EditorBody({ open, onOpenChange, task, tier, tenantId, saved, candidates, belowTier, platformDefaultsOff, affected, retrySummary }: TaskDefaultEditorProps & { saved: TaskDefaults }) {
  const uid = useId();
  const apply = useReplaceTaskDefaults();
  const options = useMemo(() => candidates.forTask(task), [candidates, task]);
  const [list, setList] = useState<OrderedCandidate[]>(() => saved.candidates.map((row) => candidates.optionFor(row)));
  const [pendingAdd, setPendingAdd] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [failure, setFailure] = useState<string | null>(null);

  const primary = list[0];
  const fallbacks = list.slice(1);
  const known = new Set(list.map((item) => optionValue(item)));
  const addable = options.filter((option) => !known.has(optionValue(option)));
  const full = list.length >= MAX_TIER_CANDIDATES;

  // Keep the saved choice selectable even when the catalogue no longer lists it.
  const primaryOptions: CandidateOption[] = primary && !options.some((option) => optionValue(option) === optionValue(primary)) ? [primary, ...options] : options;

  function setPrimary(value: string) {
    const picked = primaryOptions.find((option) => optionValue(option) === value);
    if (!picked) return;
    // The same model cannot also be a fallback.
    setList([picked, ...fallbacks.filter((item) => optionValue(item) !== value)]);
  }

  function addFallback() {
    const picked = options.find((option) => optionValue(option) === pendingAdd);
    if (picked && !full) setList([...list, picked]);
    setPendingAdd('');
  }

  function move(from: number, to: number) {
    const next = [...fallbacks];
    const [item] = next.splice(from, 1);
    if (!item) return;
    next.splice(to, 0, item);
    setList([...(primary ? [primary] : []), ...next]);
    setAnnouncement(`${item.modelName ?? item.label} moved to position ${to + 1} of ${next.length}.`);
  }

  function remove(index: number) {
    const item = fallbacks[index];
    setList(list.filter((_, position) => position !== index + 1));
    if (item) setAnnouncement(`${item.modelName ?? item.label} removed.`);
  }

  function save() {
    if (!primary) return;
    setFailure(null);
    apply.mutate(
      { tenantId, taskKey: task.key, tier: tier === 'platform' ? 'system' : 'tenant', version: saved.version, desired: list },
      {
        onSuccess: () => {
          toast.success(`${task.label} default saved`);
          onOpenChange(false);
        },
        onError: (error) => setFailure(failureMessage(error)),
      },
    );
  }

  const tierLabel = tier === 'platform' ? 'platform default' : 'your default';
  return (
    <DetailDrawer
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      closeBlockedReason={apply.isPending ? 'Saving' : undefined}
      title={`${task.label}: ${tierLabel}`}
      meta={
        <span>
          {task.capability} · <span className="font-mono">{task.key}</span>
        </span>
      }
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <p className="text-muted-foreground text-xs">Applies to new requests within 1 minute · recorded in the audit log</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={apply.isPending}>
              Cancel
            </Button>
            <Button onClick={save} disabled={!primary || apply.isPending} aria-describedby={primary ? undefined : `${uid}-why`}>
              {apply.isPending ? <Spinner /> : null}
              Save
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-2" aria-labelledby={`${uid}-primary`}>
          <h3 id={`${uid}-primary`} className="text-sm font-medium">
            Primary model
          </h3>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-model`}>Model</Label>
            <NativeSelect id={`${uid}-model`} value={primary ? optionValue(primary) : ''} onChange={(event) => setPrimary(event.target.value)}>
              {primary ? null : <NativeSelectOption value="">Choose a model</NativeSelectOption>}
              {primaryOptions.map((option) => (
                <NativeSelectOption key={optionValue(option)} value={optionValue(option)}>
                  {option.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <p className="text-muted-foreground text-xs">Only {task.capability} models that can serve this task are listed.</p>
            {primary ? null : (
              <p id={`${uid}-why`} className="text-muted-foreground text-xs">
                Choose a primary model to save.
              </p>
            )}
          </div>
        </section>

        <section className="flex flex-col gap-2" aria-labelledby={`${uid}-fallbacks`}>
          <div>
            <h3 id={`${uid}-fallbacks`} className="text-sm font-medium">
              Fallbacks, in order
            </h3>
            <p className="text-muted-foreground text-xs">Tried after the primary, top to bottom. Use Move up and Move down.</p>
          </div>
          <OrderList items={fallbacks} onMove={move} onRemove={remove} />
          <p role="status" className="text-muted-foreground min-h-4 text-xs">
            {announcement}
          </p>
          {full ? (
            <p className="text-muted-foreground text-xs">A tier holds up to three models: one primary and two fallbacks.</p>
          ) : addable.length > 0 && primary ? (
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-48 flex-1 flex-col gap-1.5">
                <Label htmlFor={`${uid}-add`}>Add a fallback</Label>
                <NativeSelect id={`${uid}-add`} value={pendingAdd} onChange={(event) => setPendingAdd(event.target.value)}>
                  <NativeSelectOption value="">Choose a model</NativeSelectOption>
                  {addable.map((option) => (
                    <NativeSelectOption key={optionValue(option)} value={optionValue(option)}>
                      {option.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              <Button type="button" variant="outline" onClick={addFallback} disabled={!pendingAdd}>
                Add
              </Button>
            </div>
          ) : null}
        </section>

        <section className="flex flex-col gap-1.5" aria-label="Retries and time budget">
          <h3 className="text-sm font-medium">Retries and time budget</h3>
          <p className="text-sm">
            <span className="text-muted-foreground mr-2 text-xs font-medium">Live</span>
            {retrySummary.live}
          </p>
          <p className="text-sm">
            <span className="text-muted-foreground mr-2 text-xs font-medium">Batch</span>
            {retrySummary.batch}
          </p>
          <p className="text-muted-foreground text-xs">Retries follow the path a request runs on, not the task. Change them from Edit retries on the Task defaults page.</p>
        </section>

        {tier === 'platform' ? (
          <>
            <section className="flex flex-col gap-1.5" aria-label="What a tenant without its own default gets">
              <h3 className="text-sm font-medium">What a tenant without its own default gets</h3>
              <ol className="list-decimal pl-5 text-sm">
                <li>The agent&rsquo;s selected model</li>
                <li>The agent&rsquo;s own fallbacks</li>
                <li>
                  Tenant default for {task.label} <span className="text-muted-foreground">· none set, skipped</span>
                </li>
                <li>{list.length > 0 ? list.map((item) => item.modelName ?? item.label).join(', then ') : 'No platform default yet'}</li>
              </ol>
            </section>
            {affected ? (
              <section className="flex flex-col gap-1.5" aria-label="Who is affected">
                <h3 className="text-sm font-medium">Who is affected</h3>
                <dl className="flex flex-col divide-y text-sm">
                  <div className="flex flex-wrap justify-between gap-2 py-1.5">
                    <dt>Inherit this default</dt>
                    <dd className="text-muted-foreground">{affected.inheriting.join(', ') || 'None'}</dd>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 py-1.5">
                    <dt>Have their own default</dt>
                    <dd className="text-muted-foreground">{affected.overriding.join(', ') || 'None'}</dd>
                  </div>
                  {affected.turnedOff !== undefined ? (
                    <div className="flex flex-wrap justify-between gap-2 py-1.5">
                      <dt>Turned platform defaults off</dt>
                      <dd className="text-muted-foreground">{affected.turnedOff === null ? '—' : affected.turnedOff.join(', ') || 'None'}</dd>
                    </div>
                  ) : null}
                </dl>
              </section>
            ) : null}
          </>
        ) : platformDefaultsOff ? (
          <p className="text-muted-foreground text-sm">If every model here fails, the request stops: platform defaults are off for {task.label}. The doctor can retry.</p>
        ) : belowTier ? (
          <p className="text-muted-foreground text-sm">If every model here fails, the platform default runs: {belowTier}.</p>
        ) : null}

        {failure ? (
          <p role="alert" className="text-destructive text-sm">
            {failure}
          </p>
        ) : null}
      </div>
    </DetailDrawer>
  );
}
