'use client';

import { toast } from 'sonner';
import { formatNumber, formatPercent } from '@/shared/format';
import { useDeleteProviderRows, useRestoreProviderConnection, useSuspendProviderConnection } from '../../api/provider-plane-hooks';
import type { ProviderService } from '../../api/types';
import { ReasonConfirmDialog } from './reason-confirm-dialog';

/** A tenant's endpoint as the platform acts on it: one row per capability, all sharing a slug. */
export interface GovernedEndpoint {
  tenantId: string;
  tenantName: string;
  name: string;
  rows: readonly { service: ProviderService; slug: string }[];
  /** Attempts in the last 24 h, when known. */
  attempts24h?: number;
  /** Failed share of those attempts, 0–100, when known. */
  failedPct?: number | null;
}

interface DialogProps {
  endpoint: GovernedEndpoint;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone?: () => void;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'The request failed.';
}

function attemptsLine(endpoint: GovernedEndpoint): string | null {
  if (endpoint.attempts24h === undefined) return null;
  const failed = endpoint.failedPct !== undefined && endpoint.failedPct !== null ? `, ${formatPercent(endpoint.failedPct)} failed` : '';
  return `${formatNumber(endpoint.attempts24h)} attempts in the last 24 h${failed}`;
}

/** Suspend (D-2, AC-E1): every capability row of the endpoint, one reason. */
export function SuspendEndpointDialog({ endpoint, open, onOpenChange, onDone }: DialogProps) {
  const suspend = useSuspendProviderConnection();
  const attempts = attemptsLine(endpoint);

  async function confirm(reason: string) {
    try {
      for (const row of endpoint.rows) await suspend.mutateAsync({ service: row.service, slug: row.slug, tenantId: endpoint.tenantId, reason });
      toast.success(`${endpoint.name} is suspended. ${endpoint.tenantName}’s admins were notified.`);
      onOpenChange(false);
      onDone?.();
    } catch (error) {
      toast.error(`Couldn’t suspend ${endpoint.name}. ${errorText(error)}`);
    }
  }

  return (
    <ReasonConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Suspend ${endpoint.name}?`}
      subtitle={`Tenant endpoint · ${endpoint.tenantName}`}
      actingOn={endpoint.tenantName}
      impactTitle="What happens"
      impact={[
        attempts ? `HOPE stops sending requests to it at once (${attempts}).` : 'HOPE stops sending requests to it at once.',
        'Requests that used it go to the next step of the inference order: the agent’s fallback models, then the task defaults, where fallback is on.',
        `${endpoint.tenantName}’s admins can edit it but can’t resume it; only a platform admin can.`,
      ]}
      impactNote="Nothing is deleted. Restore it any time."
      reasonHelp={`${endpoint.tenantName} admins see this reason and your name.`}
      notified={`${endpoint.tenantName}’s tenant admins, in the console`}
      confirmLabel="Suspend endpoint"
      disabledHint="Enter a reason to suspend"
      destructive
      pending={suspend.isPending}
      onConfirm={(reason) => void confirm(reason)}
    />
  );
}

/** Restore a suspended endpoint, with a reason. */
export function RestoreEndpointDialog({ endpoint, open, onOpenChange, onDone }: DialogProps) {
  const restore = useRestoreProviderConnection();

  async function confirm(reason: string) {
    try {
      for (const row of endpoint.rows) await restore.mutateAsync({ service: row.service, slug: row.slug, tenantId: endpoint.tenantId, reason });
      toast.success(`${endpoint.name} is serving again. ${endpoint.tenantName}’s admins were notified.`);
      onOpenChange(false);
      onDone?.();
    } catch (error) {
      toast.error(`Couldn’t restore ${endpoint.name}. ${errorText(error)}`);
    }
  }

  return (
    <ReasonConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Restore ${endpoint.name}?`}
      subtitle={`Tenant endpoint · ${endpoint.tenantName}`}
      actingOn={endpoint.tenantName}
      impactTitle="What happens"
      impact={[
        'HOPE sends requests to it again on the next request, exactly as the tenant left it.',
        `${endpoint.tenantName}’s agents that select its models use it again.`,
      ]}
      reasonHelp={`${endpoint.tenantName} admins see this reason and your name.`}
      notified={`${endpoint.tenantName}’s tenant admins, in the console`}
      confirmLabel="Restore endpoint"
      disabledHint="Enter a reason to restore"
      pending={restore.isPending}
      onConfirm={(reason) => void confirm(reason)}
    />
  );
}

/** Delete a tenant's endpoint: a reason and the typed name. */
export function DeleteEndpointDialog({ endpoint, open, onOpenChange, onDone }: DialogProps) {
  const remove = useDeleteProviderRows();
  const attempts = attemptsLine(endpoint);

  async function confirm(reason: string) {
    try {
      await remove.mutateAsync({ rows: endpoint.rows, tenantId: endpoint.tenantId, reason });
      toast.success(`${endpoint.name} was deleted. ${endpoint.tenantName}’s admins were notified.`);
      onOpenChange(false);
      onDone?.();
    } catch (error) {
      toast.error(`Couldn’t delete ${endpoint.name}. ${errorText(error)}`);
    }
  }

  return (
    <ReasonConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${endpoint.name}?`}
      subtitle={`Tenant endpoint · ${endpoint.tenantName} · This can’t be undone`}
      actingOn={endpoint.tenantName}
      impactTitle="What is removed"
      impact={[
        `The endpoint and its stored key are destroyed (${endpoint.rows.length} ${endpoint.rows.length === 1 ? 'capability' : 'capabilities'}).`,
        ...(attempts ? [`It served ${attempts}.`] : []),
        'Agents that selected its models use their fallbacks from the next request.',
        `${endpoint.tenantName}’s admins can add it again with a new key.`,
      ]}
      reasonHelp={`${endpoint.tenantName} admins see this reason and your name.`}
      notified={`${endpoint.tenantName}’s tenant admins, in the console`}
      typeToConfirm={endpoint.name}
      confirmLabel="Delete endpoint"
      disabledHint="Enter a reason and the name to delete"
      destructive
      pending={remove.isPending}
      onConfirm={(reason) => void confirm(reason)}
    />
  );
}
