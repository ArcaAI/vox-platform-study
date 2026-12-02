'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { pluralize } from '@/shared/ai-platform/format';
import {
  publishChoiceError,
  publishChoiceFromTenants,
  publishScopeLabel,
  sameTenantSet,
  tenantsOfPublishChoice,
  type PublishChoice,
} from '@/shared/ai-platform/publish-scope';
import { PublishImpactDetails, TenantPublishField } from '@/shared/ai-platform/publish-scope-field';
import { GatewayError } from '@/shared/api';
import { OccConflictAlert } from '@/shared/occ/occ-alert';
import { useApplyAvailability, useAvailabilityImpact } from '../api/platform-hooks';
import { AI_PLANS, availabilityLabel, planLabel } from '../api/platform-models';
import type { AiModel } from '../api/types';
import { AvailabilityField, availabilityChoiceError, choiceFromPlans, plansOfChoice, type AvailabilityChoice } from './availability-field';

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((plan) => b.includes(plan));

/**
 * D-3 — who can use a built-in model: every tenant, or only tenants on chosen plans; TASK-1188 C-3 — and which
 * tenants it is published to (none ticked = every tenant). The API's dry run says which tenants, agents and
 * workflows lose the model BEFORE anything is written, and that text stays on screen next to the button that
 * applies it. A first dry run with no plans is the read of the current setting (the list does not carry it):
 * its `previousLimitedToPlans` / `previousLimitedToTenants` seed the form, and its `version` is the If-Match of
 * the write, so a change someone else made meanwhile is a 412 the dialog explains rather than an overwrite.
 */
export function AvailabilityDialog({ model, open, onOpenChange }: { model: AiModel | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const active = open && model !== null;
  const probe = useAvailabilityImpact(active ? model.id : null, [], active);
  const current = probe.data?.previousLimitedToPlans ?? null;
  const currentTenants = probe.data ? (probe.data.previousLimitedToTenants ?? []) : null;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  const [choice, setChoice] = useState<AvailabilityChoice>(choiceFromPlans([]));
  const [publish, setPublish] = useState<PublishChoice>(publishChoiceFromTenants([]));

  const seedKey = active && current && currentTenants ? `${model.id}:${current.join(',')}:${currentTenants.join(',')}:${probe.data?.version ?? ''}` : null;
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    if (current) setChoice(choiceFromPlans(current));
    if (currentTenants) setPublish(publishChoiceFromTenants(currentTenants));
  }

  const plans = plansOfChoice(choice);
  const tenants = tenantsOfPublishChoice(publish);
  const choiceError = availabilityChoiceError(choice) ?? publishChoiceError(publish);
  const plansUnchanged = current !== null && same(plans, current);
  const tenantsUnchanged = currentTenants !== null && sameTenantSet(tenants, currentTenants);
  const unchanged = plansUnchanged && tenantsUnchanged;
  // Only a tenant change sends `limitedToTenants`; a plan-only edit leaves the publish list exactly as it is.
  const tenantsToSend = tenantsUnchanged ? undefined : tenants;
  const impact = useAvailabilityImpact(active && current && !choiceError && !unchanged ? model.id : null, plans, true, tenantsToSend);
  const apply = useApplyAvailability();
  const change = impact.data;
  const losing = change?.losingPlans ?? [];
  const tenantCount = change?.impact.tenantCount ?? 0;
  const conflict = apply.error instanceof GatewayError && apply.error.isVersionConflict;

  function save() {
    if (!model || choiceError || unchanged) return;
    apply.mutate(
      { id: model.id, plans, tenants: tenantsToSend, version: probe.data?.version },
      {
        onSuccess: (result) => {
          const scope = result.limitedToTenants && result.limitedToTenants.length > 0 ? `, published to ${publishScopeLabel(result.limitedToTenants)}` : '';
          toast.success(`${model.name} is now available to ${availabilityLabel(result.limitedToPlans)}${scope}`);
          onOpenChange(false);
        },
        onError: (error) => {
          if (!(error instanceof GatewayError && error.isVersionConflict)) toast.error(error.message);
        },
      },
    );
  }

  function reload() {
    apply.reset();
    setSeededFor(null);
    void probe.refetch();
  }

  const blockReason =
    choiceError ??
    (unchanged ? 'Pick a different setting to save.' : impact.isFetching || impact.isPending ? 'Checking who is affected…' : impact.isError ? 'Could not check the impact.' : null);
  const label =
    losing.length > 0 || tenantCount > 0
      ? 'Limit anyway'
      : publish.mode === 'chosen' && (publish.tenantIds.length === 0 || !tenantsUnchanged)
        ? 'Publish to chosen tenants'
        : choice.mode === 'all'
          ? 'Make available to all tenants'
          : `Limit to ${plans.map(planLabel).join(', ')}`;

  return (
    <Dialog open={open} onOpenChange={(next) => !apply.isPending && onOpenChange(next)}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Availability of {model?.name}</DialogTitle>
          <DialogDescription>
            Built-in model · {model?.servedBy}
            {current ? ` · today: ${availabilityLabel(current)}` : ''}
            {currentTenants && currentTenants.length > 0 ? `, published to ${publishScopeLabel(currentTenants)}` : ''}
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
            {conflict ? <OccConflictAlert error={apply.error} onReload={reload} /> : null}
            <AvailabilityField value={choice} onChange={setChoice} legend="Who can use this model" />
            <TenantPublishField value={publish} onChange={setPublish} />
            {!choiceError && !unchanged ? (
              <section aria-label="Impact" aria-live="polite" className="bg-muted/40 flex flex-col gap-2 rounded-md border p-3 text-sm">
                {impact.isPending || impact.isFetching ? (
                  <Skeleton className="h-5 w-2/3" />
                ) : change ? (
                  <PublishImpactDetails
                    impact={change.impact}
                    subject="this model"
                    planLabel={planLabel}
                    planOrder={AI_PLANS}
                    headline={
                      tenantsUnchanged && losing.length > 0 ? (
                        <>
                          {pluralize(tenantCount, 'tenant')} on {losing.map(planLabel).join(' and ')} {tenantCount === 1 ? 'loses' : 'lose'} this model
                        </>
                      ) : undefined
                    }
                    consequence={
                      tenantsUnchanged ? 'Their tenant admins see “Not in your plan”.' : 'Their tenant admins no longer see this model in their lists or pickers.'
                    }
                  />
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
            variant={losing.length > 0 || tenantCount > 0 ? 'destructive' : 'default'}
            onClick={save}
            disabled={apply.isPending || blockReason !== null || conflict}
          >
            {apply.isPending ? <Spinner /> : null}
            {label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
