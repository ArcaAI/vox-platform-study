'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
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
import { useApplyConnectionPublish, useConnectionPublishImpact } from '../../api/connection-availability-hooks';
import { providerConnectionKeys } from '../../api/keys';
import type { ProviderConnection } from '../../api/types';
import { capabilityLabel } from '../../model/provider-catalogue';

/**
 * TASK-1188 C-3 / J5 — publish one platform (SYSTEM) connection, and so every built-in model served on it, to
 * chosen tenants (none ticked = every tenant). A first dry run with `[]` reads today's list and version; every
 * narrowing is dry-run so the tenants, agents and workflows that lose the models are on screen before the button
 * that applies it, and the write's If-Match is the version read on open (a 412 is explained, not overwritten).
 */
export function ConnectionAvailabilityDialog({
  connection,
  providerName,
  open,
  onOpenChange,
}: {
  connection: ProviderConnection | null;
  providerName: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const connectionId = open && connection?.id ? connection.id : null;
  // A platform admin's SYSTEM read carries the list and the version; only an older gateway needs the read-only dry run.
  const fromRow = connection?.limitedToTenants;
  const probe = useConnectionPublishImpact(connectionId, [], connection?.version ?? 1, open && fromRow === undefined);
  const current = fromRow ?? probe.data?.previousLimitedToTenants ?? null;
  const readVersion = fromRow !== undefined ? (connection?.version ?? null) : (probe.data?.version ?? null);
  const reading = fromRow === undefined && probe.isPending;
  const readError = fromRow === undefined && probe.isError ? probe.error : null;
  const [seededFor, setSeededFor] = useState<string | null>(null);
  const [publish, setPublish] = useState<PublishChoice>(publishChoiceFromTenants([]));

  const seedKey = connectionId && current ? `${connectionId}:${current.join(',')}:${readVersion ?? ''}` : null;
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    if (current) setPublish(publishChoiceFromTenants(current));
  }

  const tenants = tenantsOfPublishChoice(publish);
  const choiceError = publishChoiceError(publish);
  const unchanged = current !== null && sameTenantSet(tenants, current);
  const impact = useConnectionPublishImpact(connectionId && current && !choiceError && !unchanged ? connectionId : null, tenants, readVersion ?? 1);
  const apply = useApplyConnectionPublish();
  const queryClient = useQueryClient();
  const change = impact.data;
  const tenantCount = change?.impact.tenantCount ?? 0;
  const conflict = apply.error instanceof GatewayError && apply.error.isVersionConflict;
  const capability = connection ? capabilityLabel(connection.service) : '';
  const models = probe.data?.models ?? impact.data?.models ?? null;

  function save() {
    if (!connectionId || readVersion === null || choiceError || unchanged) return;
    apply.mutate(
      { connectionId, tenants, version: readVersion },
      {
        onSuccess: (result) => {
          toast.success(`${providerName} (${capability}) is now published to ${publishScopeLabel(result.limitedToTenants)}.`);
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
    if (fromRow === undefined) void probe.refetch();
    else void queryClient.invalidateQueries({ queryKey: providerConnectionKeys.root });
  }

  const blockReason =
    choiceError ??
    (unchanged ? 'Pick a different setting to save.' : impact.isFetching || impact.isPending ? 'Checking who is affected…' : impact.isError ? 'Could not check the impact.' : null);
  const label = tenantCount > 0 ? 'Limit anyway' : publish.mode === 'all' ? 'Publish to every tenant' : 'Publish to chosen tenants';

  return (
    <Dialog open={open} onOpenChange={(next) => !apply.isPending && onOpenChange(next)}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Publish {providerName} to tenants</DialogTitle>
          <DialogDescription>
            Platform provider · {capability}
            {current ? ` · today: published to ${publishScopeLabel(current)}` : ''}
          </DialogDescription>
        </DialogHeader>
        {reading ? (
          <div role="status" aria-label="Reading who it is published to" className="flex flex-col gap-2">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-5 w-3/4" />
          </div>
        ) : readError ? (
          <p role="alert" className="text-destructive text-sm">
            Could not read who this provider is published to: {readError.message}
          </p>
        ) : (
          <>
            {conflict ? <OccConflictAlert error={apply.error} onReload={reload} /> : null}
            <p className="text-muted-foreground text-sm">
              {models === null
                ? 'Applies to every built-in model served on it, now and later.'
                : models.length === 0
                  ? 'No built-in model is served on it yet. The list applies to every model registered on it later.'
                  : `Applies to ${models.length === 1 ? 'its built-in model' : `its ${models.length} built-in models`}: ${models.map((model) => model.slug).join(', ')}.`}
            </p>
            <TenantPublishField value={publish} onChange={setPublish} />
            {!choiceError && !unchanged ? (
              <section aria-label="Impact" aria-live="polite" className="bg-muted/40 flex flex-col gap-2 rounded-md border p-3 text-sm">
                {impact.isPending || impact.isFetching ? (
                  <Skeleton className="h-5 w-2/3" />
                ) : change ? (
                  <PublishImpactDetails impact={change.impact} subject="these models" consequence="Their tenant admins no longer see these models in their lists or pickers." />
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
          <Button type="button" variant={tenantCount > 0 ? 'destructive' : 'default'} onClick={save} disabled={apply.isPending || blockReason !== null || conflict}>
            {apply.isPending ? <Spinner /> : null}
            {label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
