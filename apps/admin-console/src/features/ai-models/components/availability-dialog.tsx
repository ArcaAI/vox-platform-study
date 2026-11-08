'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { pluralize } from '@/shared/ai-platform/format';
import { GatewayError } from '@/shared/api';
import { useApplyAvailability, useAvailabilityImpact } from '../api/platform-hooks';
import { AI_PLANS, AI_PLAN_LABEL, availabilityLabel, planLabel, type AiPlan } from '../api/platform-models';
import type { AiModel } from '../api/types';
import { AvailabilityField, availabilityChoiceError, choiceFromPlans, plansOfChoice, type AvailabilityChoice } from './availability-field';

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((plan) => b.includes(plan));

/**
 * D-3 — who can use a built-in model: every tenant, or only tenants on chosen plans. The API's dry run
 * says which tenants and agents lose the model BEFORE anything is written, and that text stays on screen
 * next to the button that applies it. A first dry run with no plans is the read of the current setting
 * (the list does not carry it): its `previousLimitedToPlans` seeds the form.
 */
export function AvailabilityDialog({ model, open, onOpenChange }: { model: AiModel | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const active = open && model !== null;
  const probe = useAvailabilityImpact(active ? model.id : null, [], active);
  const current = probe.data?.previousLimitedToPlans ?? null;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  const [choice, setChoice] = useState<AvailabilityChoice>(choiceFromPlans([]));

  const seedKey = active && current ? `${model.id}:${current.join(',')}` : null;
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    if (current) setChoice(choiceFromPlans(current));
  }

  const plans = plansOfChoice(choice);
  const choiceError = availabilityChoiceError(choice);
  const unchanged = current !== null && same(plans, current);
  const impact = useAvailabilityImpact(active && current && !choiceError && !unchanged ? model.id : null, plans, true);
  const apply = useApplyAvailability();
  const change = impact.data;
  const losing = change?.losingPlans ?? [];
  const tenantCount = change?.impact.tenantCount ?? 0;
  const agentCount = change?.impact.agentCount ?? 0;

  function save() {
    if (!model || choiceError || unchanged) return;
    apply.mutate(
      { id: model.id, plans },
      {
        onSuccess: (result) => {
          toast.success(`${model.name} is now available to ${availabilityLabel(result.limitedToPlans)}`);
          onOpenChange(false);
        },
        onError: (error) =>
          toast.error(error instanceof GatewayError && error.isVersionConflict ? 'The model changed while you were editing. Close this and try again.' : error.message),
      },
    );
  }

  const blockReason = choiceError ?? (unchanged ? 'Pick a different setting to save.' : impact.isFetching || impact.isPending ? 'Checking who is affected…' : impact.isError ? 'Could not check the impact.' : null);
  const label = choice.mode === 'all' ? 'Make available to all tenants' : losing.length > 0 ? 'Limit anyway' : `Limit to ${plans.map(planLabel).join(', ')}`;

  return (
    <Dialog open={open} onOpenChange={(next) => !apply.isPending && onOpenChange(next)}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Availability of {model?.name}</DialogTitle>
          <DialogDescription>
            Built-in model · {model?.servedBy}
            {current ? ` · today: ${availabilityLabel(current)}` : ''}
          </DialogDescription>
        </DialogHeader>
        {probe.isPending ? (
          <div role="status" aria-label="Reading the current availability" className="flex flex-col gap-2">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-5 w-3/4" />
          </div>
        ) : probe.isError ? (
          <p role="alert" className="text-destructive text-sm">
            Could not read this model&apos;s availability: {probe.error.message}
          </p>
        ) : (
          <>
            <AvailabilityField value={choice} onChange={setChoice} legend="Who can use this model" />
            {!choiceError && !unchanged ? (
              <section aria-label="Impact" aria-live="polite" className="bg-muted/40 flex flex-col gap-2 rounded-md border p-3 text-sm">
                {impact.isPending || impact.isFetching ? (
                  <Skeleton className="h-5 w-2/3" />
                ) : change ? (
                  losing.length === 0 ? (
                    <p>No tenant loses access.</p>
                  ) : (
                    <>
                      <p className="font-medium">
                        {pluralize(tenantCount, 'tenant')} on {losing.map(planLabel).join(' and ')} {tenantCount === 1 ? 'loses' : 'lose'} this model
                      </p>
                      <ul className="flex list-disc flex-col gap-1 pl-5">
                        <li>{pluralize(agentCount, 'agent')} in those tenants use it, as the selected model or a fallback.</li>
                        <li>Their requests move to the next candidate in the inference order.</li>
                        <li>Their tenant admins see &ldquo;Not in your plan&rdquo;.</li>
                      </ul>
                      {change.impact.tenants.length > 0 ? (
                        <table aria-label="Tenants that lose access" className="text-xs">
                          <thead>
                            <tr className="text-left">
                              <th className="pr-4 font-medium">Plan</th>
                              <th className="font-medium">Tenant</th>
                            </tr>
                          </thead>
                          <tbody>
                            {AI_PLANS.flatMap((plan) =>
                              change.impact.tenants
                                .filter((tenant) => tenant.plan === plan)
                                .map((tenant) => (
                                  <tr key={tenant.id}>
                                    <td className="pr-4">{AI_PLAN_LABEL[plan as AiPlan]}</td>
                                    <td>{tenant.name ?? tenant.id}</td>
                                  </tr>
                                )),
                            )}
                          </tbody>
                        </table>
                      ) : null}
                    </>
                  )
                ) : null}
              </section>
            ) : null}
          </>
        )}
        <DialogFooter className="sm:items-center">
          {blockReason ? <p className="text-muted-foreground mr-auto text-xs">{blockReason}</p> : null}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={apply.isPending}>
            Cancel
          </Button>
          <Button
            type="button"
            variant={losing.length > 0 ? 'destructive' : 'default'}
            onClick={save}
            disabled={apply.isPending || blockReason !== null}
          >
            {apply.isPending ? <Spinner /> : null}
            {label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
