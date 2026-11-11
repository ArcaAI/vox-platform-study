'use client';

/**
 * TASK-1178 AC-5 (C-5 seam `release/release-dialogs`) — the release confirms: remove an instance
 * (one card of a vLLM pool), scale a pool down, unload a model. Each states the memory freed and
 * who is affected (the C-2 rows whose `uses` names the service) and needs a reason. Writes are the
 * existing ones: `PUT vllm/placement` for instances and replicas (a merge request), `POST
 * vllm/unload` or `POST unload` for a model (applies now).
 */

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@arcaai/ui/components/shadcn/alert-dialog';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup } from '@arcaai/ui/components/shadcn/radio-group';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { toastResidencyError } from '@/shared/residency';
import { useApplyVllmPlacement, useUnloadResidencyModel, useUnloadVllmModel, useVllmPlacement, useVllmResidency } from '../../api';
import { residencyServiceFor } from '../../api/registry';
import { useModelResidencyServices } from '../../api/services';
import type { VllmPlacementConfig } from '../../api/types';
import { vllmPoolOf, type ReleaseTarget, type ServiceKey, type ServiceRow } from '../../api/workspace-types';
import { asVllmControlRefusal, type VllmControlRefusal } from '../vllm-control-display';
import { VllmControlRefusalAlert } from '../vllm-control-refusal';
import { formatGiB } from '../vllm-residency-display';
import { beforeAfter, cardFit } from '../new-instance/card-fit';
import { ChoiceOption } from '../new-instance/choice-option';
import { countsOf, withReplicas } from '../scaling/replica-editor';

export interface ReleaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: ReleaseTarget | null;
}

export function ReleaseDialog({ open, onOpenChange, target }: ReleaseDialogProps) {
  return (
    <AlertDialog open={open && target !== null} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-h-[90vh] overflow-y-auto">{target ? <ReleaseConfirm target={target} onClose={() => onOpenChange(false)} /> : null}</AlertDialogContent>
    </AlertDialog>
  );
}

/** The C-2 row's name, or one derived from the key while the overview loads. */
export function serviceName(key: ServiceKey, rows: ServiceRow[]): string {
  const row = rows.find((r) => r.key === key);
  if (row) return row.name;
  const pool = vllmPoolOf(key);
  return pool ? `vLLM · ${pool}` : key;
}

/** Names of the services whose `uses` includes `key`. */
export function consumersOf(key: ServiceKey, rows: ServiceRow[]): string[] {
  return rows.filter((r) => r.uses.includes(key)).map((r) => r.name);
}

/** Remove `count` replicas, starting on `first`, then on the other cards in GPU order. */
export function removeReplicas(counts: Record<number, number>, count: number, first: number): Record<number, number> {
  const next = { ...counts };
  let left = count;
  const order = [first, ...Object.keys(next).map(Number).filter((g) => g !== first).sort((a, b) => a - b)];
  for (const gpu of order) {
    const take = Math.min(left, next[gpu] ?? 0);
    next[gpu] = (next[gpu] ?? 0) - take;
    left -= take;
  }
  return next;
}

function ReleaseConfirm({ target, onClose }: { target: ReleaseTarget; onClose: () => void }) {
  const uid = useId();
  const pool = vllmPoolOf(target.serviceKey);
  const services = useModelResidencyServices();
  const vllm = useVllmResidency(false, pool !== null);
  const placement = useVllmPlacement(pool !== null && target.kind !== 'unload');
  const apply = useApplyVllmPlacement();
  const unloadVllm = useUnloadVllmModel();
  const unload = useUnloadResidencyModel();
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<VllmControlRefusal | null>(null);

  const rows = services.data?.data ?? [];
  const row = rows.find((r) => r.key === target.serviceKey) ?? null;
  const name = serviceName(target.serviceKey, rows);
  const consumers = consumersOf(target.serviceKey, rows);
  const poolRow = vllm.data?.pools.find((p) => p.pool === pool) ?? null;
  const budgetGiB = poolRow?.vramBudgetGiB ?? null;
  const counts = pool ? countsOf(placement.data?.placement[pool]?.instances) : {};
  const totalReplicas = Object.values(counts).reduce((a, b) => a + b, 0);
  const placedCards = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([gpu]) => Number(gpu));
  const [firstCard, setFirstCard] = useState<string>('');
  const why = reason.trim();
  const pending = apply.isPending || unloadVllm.isPending || unload.isPending;

  let title: string;
  let action: string;
  let frees: string | null = null;
  let fitLine: string | null = null;
  let how: string;
  let impact: string | null = null;
  let nextCounts: Record<number, number> | null = null;

  if (target.kind === 'instance') {
    title = `Remove instance ${name}`;
    action = 'Remove instance';
    const onCard = counts[target.cardIndex] ?? 0;
    const card = vllm.data?.cards.find((c) => c.index === target.cardIndex);
    if (budgetGiB !== null && placement.data) {
      frees = `Frees ${formatGiB(onCard * budgetGiB)} GiB on GPU ${target.cardIndex}`;
      if (card) fitLine = beforeAfter(cardFit(card, vllm.data?.headroomGiB ?? 0, -onCard * budgetGiB * 1024));
    }
    nextCounts = { ...counts, [target.cardIndex]: 0 };
    how = 'Opens a merge request on the deployment repository; Argo removes the instance after the merge.';
    impact = onCard > 0 && totalReplicas - onCard === 0 ? `This removes the last replica: ${name} stops serving.` : null;
  } else if (target.kind === 'scale-down') {
    title = `Scale down ${name}`;
    action = 'Scale down';
    const count = Math.max(0, totalReplicas - target.toReplicas);
    if (budgetGiB !== null && placement.data) frees = `Frees ${formatGiB(count * budgetGiB)} GiB`;
    const first = firstCard !== '' ? Number(firstCard) : placedCards[0];
    nextCounts = first === undefined ? null : removeReplicas(counts, count, first);
    how = 'Opens a merge request on the deployment repository; Argo applies it after the merge. Sessions on a removed replica finish first.';
    impact = row?.load ? `Load now: ${row.load.value} ${row.load.unit}${row.load.limit !== null ? ` of a measured ${row.load.limit} ${row.load.unit}` : ''}.` : null;
  } else {
    title = `Unload ${target.modelKey}`;
    action = 'Unload';
    if (pool) {
      const gib = (poolRow?.replicas ?? []).flatMap((r) => r.loaded).filter((e) => e.slug === target.modelKey).reduce((a, e) => a + e.vramGiB, 0);
      frees = gib > 0 ? `Frees ${formatGiB(gib)} GiB across the pool's replicas` : "Frees the engine's memory on every replica (not measured)";
    } else {
      const only = row && row.models.length === 1 && row.resources.vramReservedMiB !== null ? row.resources.vramReservedMiB : null;
      const card = row?.resources.cards[0]?.index;
      frees = only !== null ? `Frees about ${formatGiB(only / 1024)} GiB${card !== undefined ? ` on GPU ${card}` : ''}` : 'Frees the memory the model holds (not measured)';
    }
    how = 'Applies now; no merge request.';
    impact = `Its requests wait for a cold load until ${target.modelKey} is loaded again.`;
  }

  const ready =
    why !== '' &&
    !pending &&
    (target.kind === 'unload' || (placement.data !== undefined && nextCounts !== null && (target.kind !== 'scale-down' || totalReplicas > target.toReplicas)));

  async function confirm() {
    setRefusal(null);
    try {
      if (target.kind === 'unload') {
        if (pool) await unloadVllm.mutateAsync({ modelRef: target.modelKey, pool, force: poolRow?.pins.includes(target.modelKey) ?? false, reason: why });
        else await unload.mutateAsync({ service: residencyServiceFor(target.serviceKey), modelRef: target.modelKey, reason: why });
        toast.success(`${target.modelKey} unloaded from ${name}.`);
      } else if (pool && placement.data && nextCounts) {
        const next: VllmPlacementConfig = { ...placement.data.placement, [pool]: { instances: withReplicas(nextCounts) } };
        const response = await apply.mutateAsync({ placement: next, reason: why });
        toast.success(response.outcome === 'unchanged' ? 'The deployment repo already holds this placement.' : `Placement request opened for ${name}.`);
      }
      onClose();
    } catch (error) {
      const named = asVllmControlRefusal(error, target.kind === 'unload' ? target.modelKey : undefined);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't ${action.toLowerCase()} ${target.kind === 'unload' ? target.modelKey : name}`);
    }
  }

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{how}</AlertDialogDescription>
      </AlertDialogHeader>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-sm">
        {target.kind === 'scale-down' && placement.data ? (
          <>
            <dt className="text-muted-foreground">Replicas</dt>
            <dd className="font-mono">{`Replicas ${totalReplicas} → ${target.toReplicas}`}</dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Frees</dt>
        <dd data-testid="release-frees">{frees ?? '…'}</dd>
        {fitLine ? (
          <>
            <dt className="text-muted-foreground">{`GPU ${target.kind === 'instance' ? target.cardIndex : ''}`}</dt>
            <dd data-testid="release-fit" className="font-mono">
              {fitLine}
            </dd>
          </>
        ) : null}
        <dt className="text-muted-foreground">Used by</dt>
        <dd data-testid="release-affected">{services.isPending ? '…' : consumers.length > 0 ? consumers.join(', ') : `No other service depends on ${name}.`}</dd>
      </dl>
      {impact ? <p className="text-sm">{impact}</p> : null}
      {target.kind === 'scale-down' && placedCards.length > 1 ? (
        <RadioGroup value={firstCard !== '' ? firstCard : String(placedCards[0])} onValueChange={setFirstCard} aria-label="Replica to remove" className="gap-2">
          {placedCards.map((gpu) => {
            const card = vllm.data?.cards.find((c) => c.index === gpu);
            return (
              <ChoiceOption key={gpu} id={`${uid}-gpu-${gpu}`} value={String(gpu)} label={`GPU ${gpu}${card ? ` · ${card.name}` : ''}`}>
                <span>{`${counts[gpu]} replica${counts[gpu] === 1 ? '' : 's'} here${budgetGiB !== null ? ` · frees ${formatGiB(budgetGiB)} GiB each` : ''}`}</span>
              </ChoiceOption>
            );
          })}
        </RadioGroup>
      ) : null}
      {refusal ? <VllmControlRefusalAlert refusal={refusal} /> : null}
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${uid}-reason`}>Reason (required)</Label>
        <Textarea id={`${uid}-reason`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} disabled={pending} aria-describedby={`${uid}-reason-hint`} />
        {why === '' ? (
          <p id={`${uid}-reason-hint`} className="text-muted-foreground text-sm">
            Enter a reason to continue.
          </p>
        ) : null}
      </div>
      <AlertDialogFooter>
        <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
        {/* A plain button, not AlertDialogAction: a refusal must keep the dialog open. */}
        <Button variant="destructive" disabled={!ready} onClick={() => void confirm()}>
          {pending ? <Spinner /> : null}
          {action}
        </Button>
      </AlertDialogFooter>
    </>
  );
}
