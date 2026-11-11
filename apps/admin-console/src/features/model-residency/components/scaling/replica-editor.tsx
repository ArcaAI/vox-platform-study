'use client';

/**
 * TASK-1178 AC-6 — manual replicas per card for one vLLM pool: a stepper per card, the fit check
 * before → after on each, a reason, and ONE placement request (`PUT vllm/placement`). A card the
 * change cannot fit on blocks the apply; the gateway's GPU_CAPACITY_EXCEEDED shows inline.
 */

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { IconMinus, IconPlus } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { toastResidencyError } from '@/shared/residency';
import { useApplyVllmPlacement, useVllmPlacement, useVllmResidency } from '../../api';
import type { VllmPlacementConfig, VllmPlacementInstance, VllmPlacementRequest } from '../../api/types';
import { asVllmControlRefusal, type VllmControlRefusal } from '../vllm-control-display';
import { VllmControlRefusalAlert } from '../vllm-control-refusal';
import { VllmPlacementStepper } from '../vllm-placement-status';
import { formatGiB } from '../vllm-residency-display';
import { beforeAfter, cardFit, FitBadge, FitMeter } from '../new-instance/card-fit';

const MAX_PER_CARD = 16;

/** The pool's instances with `counts` applied, empty cards dropped, in GPU order. */
export function withReplicas(counts: Record<number, number>): VllmPlacementInstance[] {
  return Object.entries(counts)
    .map(([gpu, replicas]) => ({ gpu: Number(gpu), replicas }))
    .filter((i) => i.replicas > 0)
    .sort((a, b) => a.gpu - b.gpu);
}

export function countsOf(instances: VllmPlacementInstance[] | undefined): Record<number, number> {
  return Object.fromEntries((instances ?? []).map((i) => [i.gpu, i.replicas]));
}

export function ReplicaEditor({ pool }: { pool: string }) {
  const uid = useId();
  const vllm = useVllmResidency();
  const placement = useVllmPlacement();
  const apply = useApplyVllmPlacement();
  const [edits, setEdits] = useState<Record<number, number>>({});
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<VllmControlRefusal | null>(null);
  const [request, setRequest] = useState<VllmPlacementRequest | null>(null);

  const heading = `${uid}-heading`;
  if (vllm.isPending || placement.isPending) {
    return (
      <section aria-labelledby={heading} aria-busy="true" className="flex flex-col gap-2">
        <h3 id={heading} className="text-sm font-medium">
          Replicas per card
        </h3>
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </section>
    );
  }

  const poolRow = vllm.data?.pools.find((p) => p.pool === pool) ?? null;
  const cards = vllm.data?.cards ?? [];
  const current = countsOf(placement.data?.placement[pool]?.instances);
  const desired = { ...current, ...edits };
  const perReplicaMiB = (poolRow?.vramBudgetGiB ?? 0) * 1024;
  const sum = (c: Record<number, number>) => Object.values(c).reduce((a, b) => a + b, 0);
  const before = sum(current);
  const after = sum(desired);
  const changed = cards.some((card) => (desired[card.index] ?? 0) !== (current[card.index] ?? 0));
  const fits = cards.map((card) => ({
    card,
    fit: cardFit(card, vllm.data?.headroomGiB ?? 0, ((desired[card.index] ?? 0) - (current[card.index] ?? 0)) * perReplicaMiB),
    count: desired[card.index] ?? 0,
  }));
  const blocked = fits.some((f) => f.fit.verdict === 'does-not-fit');
  const why = reason.trim();

  function step(index: number, by: number) {
    setRefusal(null);
    setEdits((e) => ({ ...e, [index]: Math.min(MAX_PER_CARD, Math.max(0, (desired[index] ?? 0) + by)) }));
  }

  async function save() {
    if (!placement.data) return;
    setRefusal(null);
    const next: VllmPlacementConfig = { ...placement.data.placement, [pool]: { instances: withReplicas(desired) } };
    try {
      const response = await apply.mutateAsync({ placement: next, reason: why });
      setRequest(response.request);
      setEdits({});
      setReason('');
      toast.success(response.outcome === 'unchanged' ? 'The deployment repo already holds these replicas.' : `Placement request opened: vLLM · ${pool}, replicas ${before} → ${after}.`);
    } catch (error) {
      const named = asVllmControlRefusal(error);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't change the replicas of vLLM · ${pool}`);
    }
  }

  const liveRequest = placement.data?.request && request && placement.data.request.requestId === request.requestId ? placement.data.request : request;

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-3">
      <div>
        <h3 id={heading} className="text-sm font-medium">
          Replicas per card
        </h3>
        <p className="text-muted-foreground text-sm">{`One replica reserves ${formatGiB(perReplicaMiB / 1024)} GiB. A change is a merge request on the deployment repository; Argo syncs it after the merge.`}</p>
      </div>
      {cards.length === 0 ? <p className="text-muted-foreground text-sm">No GPU card is reported, so replicas cannot be placed now.</p> : null}
      <ul className="flex flex-col gap-2">
        {fits.map(({ card, fit, count }) => (
          <li key={card.index} data-testid={`replica-card-${card.index}`} className="flex flex-col gap-2 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 text-sm font-medium">{`GPU ${card.index} · ${card.name}`}</span>
              <div className="flex items-center gap-1">
                <Button size="icon" variant="outline" className="size-8" disabled={count === 0 || apply.isPending} onClick={() => step(card.index, -1)} aria-label={`Remove a replica on GPU ${card.index}`}>
                  <IconMinus aria-hidden />
                </Button>
                <span className="w-8 text-center font-mono text-sm" aria-live="polite">
                  {count}
                </span>
                <Button size="icon" variant="outline" className="size-8" disabled={count >= MAX_PER_CARD || apply.isPending} onClick={() => step(card.index, 1)} aria-label={`Add a replica on GPU ${card.index}`}>
                  <IconPlus aria-hidden />
                </Button>
              </div>
              <FitBadge verdict={fit.verdict} />
            </div>
            <span className="text-muted-foreground font-mono text-xs">{beforeAfter(fit)}</span>
            <FitMeter fit={fit} />
          </li>
        ))}
      </ul>
      {changed ? <p className="text-sm font-medium">{`Replicas ${before} → ${after}`}</p> : null}
      {refusal ? <VllmControlRefusalAlert refusal={refusal} /> : null}
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${uid}-reason`}>Reason for the change (required)</Label>
        <Textarea id={`${uid}-reason`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} disabled={apply.isPending} />
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {changed ? (
          <Button variant="outline" disabled={apply.isPending} onClick={() => setEdits({})}>
            Discard
          </Button>
        ) : null}
        <Button disabled={!changed || blocked || why === '' || apply.isPending} onClick={() => void save()}>
          {apply.isPending ? <Spinner /> : null}
          Apply replicas
        </Button>
      </div>
      {liveRequest ? <VllmPlacementStepper request={liveRequest} /> : null}
    </section>
  );
}
