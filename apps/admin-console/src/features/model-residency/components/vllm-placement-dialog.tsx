'use client';

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { toastResidencyError } from '@/shared/residency';
import { useApplyVllmPlacement, VLLM_PLACEMENT_IN_FLIGHT } from '../api';
import type { VllmPlacementApplyResponse, VllmPlacementConfig, VllmPlacementView, VllmPoolResidency, VllmResidencyView } from '../api/types';
import { asVllmControlRefusal, mibToGiB, placementCredentialProblem, type VllmControlRefusal } from './vllm-control-display';
import { VllmControlRefusalAlert } from './vllm-control-refusal';
import { placementRepoName, VllmPlacementCredentialCallout } from './vllm-placement-status';

/** C-4: replicas per instance is 0..4; the editor offers 1..4 (an unchecked card is "no instance"). */
const MAX_REPLICAS = 4;

interface CardChoice {
  gpu: number;
  label: string;
  detail: string | null;
}

/** The cards DCGM / the heartbeats report, plus any GPU the current placement names that is not seen. */
function cardChoices(view: VllmResidencyView, placed: number[]): CardChoice[] {
  const seen = view.cards.map((card) => ({
    gpu: card.index,
    label: `GPU ${card.index} · ${card.name}`,
    detail: `${mibToGiB(card.freeMiB)} of ${mibToGiB(card.totalMiB)} GiB free`,
  }));
  const unseen = placed.filter((gpu) => !seen.some((card) => card.gpu === gpu)).map((gpu) => ({ gpu, label: `GPU ${gpu} (not reported)`, detail: null }));
  return [...seen, ...unseen].sort((a, b) => a.gpu - b.gpu);
}

function replicasError(value: string): string | null {
  const replicas = Number(value);
  return value.trim() !== '' && Number.isInteger(replicas) && replicas >= 1 && replicas <= MAX_REPLICAS ? null : `Replicas must be a whole number from 1 to ${MAX_REPLICAS}.`;
}

export interface VllmPlacementDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pool: VllmPoolResidency;
  view: VllmResidencyView;
  placement: VllmPlacementView;
  onApplied: (response: VllmPlacementApplyResponse) => void;
}

/**
 * TASK-1165 AC-3 — choose the GPUs a pool runs on and how many replicas each, from the known cards.
 * Applying writes the WHOLE placement (this pool changed, the others as they are) as one commit and
 * an auto-merged merge request in the deployment repo; the status card then follows it.
 */
export function VllmPlacementDialog({ open, onOpenChange, pool, view, placement, onApplied }: VllmPlacementDialogProps) {
  const uid = useId();
  const apply = useApplyVllmPlacement();
  const current = placement.placement[pool.pool]?.instances ?? [];
  const [chosen, setChosen] = useState<Record<number, string>>(() => Object.fromEntries(current.map((instance) => [instance.gpu, String(instance.replicas)])));
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<VllmControlRefusal | null>(null);

  const choices = cardChoices(
    view,
    current.map((instance) => instance.gpu),
  );
  const errors = Object.fromEntries(Object.entries(chosen).map(([gpu, value]) => [gpu, replicasError(value)]));
  const invalid = Object.values(errors).some(Boolean);
  const placing = Object.keys(chosen).length > 0;
  const inFlight = placement.request && VLLM_PLACEMENT_IN_FLIGHT.has(placement.request.status) ? placement.request : null;
  const noService = placing && !placement.servicePools.includes(pool.pool);
  const credentialProblem = placementCredentialProblem(placement.credential);
  const blocked = credentialProblem ?? (inFlight ? `A placement change is still ${inFlight.status}; only one can run at a time.` : null);
  const pending = apply.isPending;
  const trimmed = reason.trim();
  const armed = !invalid && !noService && !blocked && !pending;

  function toggle(gpu: number, checked: boolean) {
    setRefusal(null);
    setChosen((now) => {
      const next = { ...now };
      if (checked) next[gpu] = now[gpu] ?? '1';
      else delete next[gpu];
      return next;
    });
  }

  function setReplicas(gpu: number, value: string) {
    setRefusal(null);
    setChosen((now) => ({ ...now, [gpu]: value }));
  }

  async function submit(force: boolean) {
    setRefusal(null);
    const instances = Object.entries(chosen)
      .map(([gpu, replicas]) => ({ gpu: Number(gpu), replicas: Number(replicas) }))
      .sort((a, b) => a.gpu - b.gpu);
    const next: VllmPlacementConfig = { ...placement.placement, [pool.pool]: { instances } };
    try {
      const response = await apply.mutateAsync({ placement: next, ...(force ? { force: true } : {}), ...(trimmed ? { reason: trimmed } : {}) });
      if (response.outcome === 'unchanged') toast.success('The deployment repo already holds this placement; nothing was committed.');
      else toast.success(`Placement of pool ${pool.pool} requested. Its merge request merges after CI; follow it under Placement.`);
      onApplied(response);
      onOpenChange(false);
    } catch (error) {
      const named = asVllmControlRefusal(error);
      if (named) setRefusal(named);
      else toastResidencyError(error, `Couldn't place pool ${pool.pool}`);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (pending ? undefined : onOpenChange(next))}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-lg">
        <DialogHeader className="shrink-0 border-b p-4">
          <DialogTitle>{`Place pool ${pool.pool}`}</DialogTitle>
          <DialogDescription>
            {`Applying opens a merge request in ${placementRepoName(placement.credential)}. It merges after the repo's CI passes and Argo syncs it, which takes several minutes. Nothing changes the cluster directly.`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (armed) void submit(false);
          }}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
            <fieldset className="flex flex-col gap-3" disabled={pending}>
              <legend className="mb-1 text-sm font-medium">GPUs and replicas</legend>
              {choices.length === 0 ? <p className="text-muted-foreground text-sm">No GPU is reported, so there is nothing to place the pool on.</p> : null}
              {choices.map((choice) => {
                const checked = chosen[choice.gpu] !== undefined;
                const error = errors[choice.gpu];
                const checkboxId = `${uid}-gpu-${choice.gpu}`;
                const replicasId = `${uid}-replicas-${choice.gpu}`;
                return (
                  <div key={choice.gpu} className="flex flex-col gap-2 rounded-md border p-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <Checkbox id={checkboxId} checked={checked} onCheckedChange={(next) => toggle(choice.gpu, next === true)} />
                      <Label htmlFor={checkboxId} className="min-w-0 flex-1 flex-col items-start gap-0 font-normal">
                        <span className="break-words">{choice.label}</span>
                        {choice.detail ? <span className="text-muted-foreground text-xs">{choice.detail}</span> : null}
                      </Label>
                      {checked ? (
                        <div className="flex items-center gap-2">
                          <Label htmlFor={replicasId} className="sr-only">{`Replicas on GPU ${choice.gpu}`}</Label>
                          <Input
                            id={replicasId}
                            type="number"
                            min={1}
                            max={MAX_REPLICAS}
                            step={1}
                            inputMode="numeric"
                            className="w-20"
                            value={chosen[choice.gpu]}
                            onChange={(event) => setReplicas(choice.gpu, event.target.value)}
                            aria-invalid={error ? true : undefined}
                            aria-describedby={error ? `${replicasId}-error` : undefined}
                          />
                          <span aria-hidden className="text-muted-foreground text-sm">
                            replicas
                          </span>
                        </div>
                      ) : null}
                    </div>
                    {error ? (
                      <p id={`${replicasId}-error`} className="text-destructive text-sm">
                        {error}
                      </p>
                    ) : null}
                  </div>
                );
              })}
            </fieldset>
            <p className="text-muted-foreground text-sm">{`Each placed GPU checks every pool's budget × replicas on it, plus other workloads and the headroom (${view.headroomGiB} GiB).`}</p>

            {noService ? (
              <p className="text-destructive text-sm">
                {`The deployment repo has no Service hope-vllm-${pool.pool}, so this pool cannot be placed. Add it to the repo base, then to vllm.placement.repo.servicePools.`}
              </p>
            ) : null}
            {credentialProblem ? (
              <VllmPlacementCredentialCallout credential={placement.credential} />
            ) : blocked ? (
              <p className="text-muted-foreground text-sm">{blocked}</p>
            ) : null}
            {refusal ? <VllmControlRefusalAlert refusal={refusal} /> : null}

            <div className="flex flex-col gap-2">
              <Label htmlFor={`${uid}-reason`}>{refusal?.forceable ? 'Reason (required to apply without a capacity check)' : 'Reason (optional)'}</Label>
              <Textarea id={`${uid}-reason`} rows={2} value={reason} onChange={(event) => setReason(event.target.value)} disabled={pending} />
              <p className="text-muted-foreground text-sm">Recorded on the audit event and in the merge request.</p>
            </div>
          </div>
          <DialogFooter className="shrink-0 flex-wrap items-center border-t p-4 sm:justify-end">
            <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            {refusal?.forceable ? (
              <Button type="button" variant="destructive" disabled={!armed || !trimmed} onClick={() => void submit(true)}>
                {pending ? <Spinner /> : null}
                Apply without a capacity check
              </Button>
            ) : null}
            <Button type="submit" disabled={!armed}>
              {pending ? <Spinner /> : null}
              Open merge request
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
