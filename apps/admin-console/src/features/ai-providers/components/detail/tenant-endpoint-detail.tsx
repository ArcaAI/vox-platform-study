'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { useTenantNames } from '@/shared/catalog';
import { formatDateTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { putProviderConnection } from '../../api/client';
import { useProviderConnection } from '../../api/hooks';
import { providerConnectionKeys } from '../../api/keys';
import { GOVERNANCE_REASON_MIN, type ConnectionAction } from '../../api/provider-plane';
import { useActivityWindow, useAllProviderConnections, useConnectionActions } from '../../api/provider-plane-hooks';
import { capabilityLabel, findProviderGroup, groupProviders, type ProviderGroup } from '../../model/provider-catalogue';
import { baseUrlProblem } from '../../model/register-provider';
import { DeleteEndpointDialog, RestoreEndpointDialog, SuspendEndpointDialog, type GovernedEndpoint } from '../shared/endpoint-governance-dialogs';
import { ProviderStatusBadge } from '../shared/provider-badges';
import { ReasonConfirmDialog } from '../shared/reason-confirm-dialog';
import { ListError } from '../platform/built-in-providers-tab';
import { DetailSkeleton, ProviderNotFound, useTestGroup } from './built-in-provider-detail';
import { ActivityPanel, ActivityStats, ConnectionCard } from './provider-overview';
import { useGroupActivity } from './use-group-activity';

const ACTION_WORDS: Record<ConnectionAction['action'], string> = {
  SUSPEND: 'Suspended',
  RESTORE: 'Restored',
  EDIT: 'Edited',
  DELETE: 'Deleted',
};

function PlatformActions({ actions, isLoading }: { actions: ConnectionAction[] | undefined; isLoading: boolean }) {
  return (
    <Card role="region" aria-label="Platform actions on this endpoint">
      <CardHeader>
        <CardTitle className="text-sm">Platform actions on this endpoint</CardTitle>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-muted-foreground text-sm">Loading…</p>
        ) : !actions || actions.length === 0 ? (
          <p className="text-muted-foreground text-sm">No platform admin has acted on this endpoint.</p>
        ) : (
          <ul className="flex flex-col gap-3 text-sm">
            {actions.map((action) => (
              <li key={action.id} className="flex flex-col gap-0.5">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    {ACTION_WORDS[action.action]}
                    {action.changedFields.length > 0 ? ` · ${action.changedFields.join(', ')}` : ''}
                  </span>
                  <span className="text-muted-foreground text-xs">{formatDateTime(action.createdAt)}</span>
                </span>
                <span className="text-muted-foreground">
                  By {action.actorName}. Reason: “{action.reason}”
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-foreground mt-3 text-xs">The tenant sees these on their endpoint page; their admins are notified of each one.</p>
      </CardContent>
    </Card>
  );
}

function EditEndpointDialog({ group, endpoint, open, onOpenChange }: { group: ProviderGroup; endpoint: GovernedEndpoint; open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const urlId = useId();
  const timeoutId = useId();
  const first = group.rows[0]!;
  const [baseUrl, setBaseUrl] = useState(group.baseUrl ?? '');
  const [timeout, setTimeoutValue] = useState(first.timeoutS === null ? '' : String(first.timeoutS));
  const [busy, setBusy] = useState(false);
  const urlChanged = baseUrl !== (group.baseUrl ?? '');
  const timeoutChanged = timeout !== (first.timeoutS === null ? '' : String(first.timeoutS));
  const urlProblem = urlChanged && group.kind === 'self-hosted' ? baseUrlProblem(baseUrl) : null;

  async function save(reason: string) {
    setBusy(true);
    try {
      for (const row of group.rows) {
        const body: Parameters<typeof putProviderConnection>[2] = { reason };
        if (urlChanged) body.baseUrl = baseUrl.trim();
        if (timeoutChanged) body.timeoutS = timeout.trim() ? Math.floor(Number(timeout)) : null;
        await putProviderConnection(row.service, group.slug, body, row.version > 0 ? `"${row.version}"` : null, endpoint.tenantId);
      }
      void queryClient.invalidateQueries({ queryKey: providerConnectionKeys.tenant(endpoint.tenantId) });
      toast.success(`${group.name} is saved. ${endpoint.tenantName}’s admins were notified.`);
      onOpenChange(false);
    } catch (error) {
      toast.error(`Couldn’t save ${group.name}. ${error instanceof Error ? error.message : ''}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ReasonConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Edit ${group.name}`}
      subtitle={`Tenant endpoint · ${endpoint.tenantName}`}
      actingOn={endpoint.tenantName}
      impactTitle="Patient data"
      impact={group.kind === 'self-hosted' ? ['This endpoint receives raw patient data with no pseudonymization.'] : ['This endpoint receives pseudonymized text.']}
      canConfirm={(urlChanged || timeoutChanged) && urlProblem === null}
      reasonHelp={`${endpoint.tenantName} admins see this reason and your name.`}
      notified={`${endpoint.tenantName}’s tenant admins, in the console`}
      confirmLabel="Save changes"
      disabledHint={`Change a value and enter a reason (at least ${GOVERNANCE_REASON_MIN} characters)`}
      pending={busy}
      onConfirm={(reason) => void save(reason)}
    >
      {group.kind === 'self-hosted' ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={urlId}>Base URL</Label>
          <Input id={urlId} value={baseUrl} aria-invalid={urlProblem ? true : undefined} onChange={(event) => setBaseUrl(event.target.value)} />
          <p className={urlProblem ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
            {urlProblem ?? (urlChanged ? 'Address changed. The gateway checks it before saving: public HTTPS, or on the allow-list.' : 'The OpenAI-compatible address, ending in /v1.')}
          </p>
        </div>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={timeoutId}>Timeout (s)</Label>
        <Input id={timeoutId} inputMode="numeric" value={timeout} placeholder="No limit" onChange={(event) => setTimeoutValue(event.target.value)} />
      </div>
    </ReasonConfirmDialog>
  );
}

/** A tenant's endpoint, opened by a platform admin (board `AIProviders-TenantEndpoint`, D-2). */
export function TenantEndpointDetail({ id, tenantId }: { id: string; tenantId: string }) {
  const router = useRouter();
  const tenantNames = useTenantNames();
  const tenantName = tenantNames.get(tenantId) ?? tenantId;
  const connections = useAllProviderConnections(tenantId);
  const groups = useMemo(() => groupProviders(connections.rows.filter((row) => row.tenantId === tenantId && row.managedBy === undefined)), [connections.rows, tenantId]);
  const listed = findProviderGroup(groups, id);
  const first = listed?.rows[0];
  const single = useProviderConnection(first?.service ?? 'llm', listed?.slug ?? id, tenantId, Boolean(first));
  const governance = single.data?.data.governance ?? first?.governance ?? null;
  const group = useMemo(() => (listed ? groupProviders(listed.rows.map((row, index) => (index === 0 ? { ...row, governance } : row)))[0] : undefined), [listed, governance]);
  const day = useActivityWindow(24, tenantId);
  const activity = useGroupActivity(group?.rows ?? [], day, Boolean(group));
  const actions = useConnectionActions(first?.service ?? 'llm', listed?.slug ?? id, tenantId, Boolean(first));
  const tester = useTestGroup(group, tenantId);
  const [dialog, setDialog] = useState<'edit' | 'suspend' | 'restore' | 'delete' | null>(null);

  if (connections.isError) return <ListError title="Endpoint didn’t load" onRetry={connections.refetch} />;
  if (connections.isLoading) return <DetailSkeleton />;
  if (!group) return <ProviderNotFound id={id} />;

  const suspended = group.status === 'suspended' || actions.data?.[0]?.action === 'SUSPEND';
  const summary = activity.summary;
  const endpoint: GovernedEndpoint = {
    tenantId,
    tenantName,
    name: group.name,
    rows: group.rows.map((row) => ({ service: row.service, slug: group.slug })),
    attempts24h: summary?.attempts,
    failedPct: summary?.failurePct ?? null,
  };
  const models = single.data?.data.models ?? [];

  return (
    <ScreenTemplate
      header={
        <PageHeader
          title={
            <span className="inline-flex flex-wrap items-center gap-2">
              {group.name}
              <ProviderStatusBadge status={suspended ? 'suspended' : group.status} />
            </span>
          }
          meta={
            <span>
              Tenant endpoint · {tenantName} · {group.typeLabel} · {group.kind === 'cloud' ? 'Cloud' : 'Self-hosted'}
            </span>
          }
          actions={
            <>
              <Button asChild variant="outline" size="sm">
                <Link href={`/ai-activity?tenantId=${encodeURIComponent(tenantId)}&connectionId=${encodeURIComponent(first?.id ?? '')}`}>View in Inference activity</Link>
              </Button>
              <Button size="sm" variant="outline" disabled={tester.testing} onClick={() => void tester.run()}>
                {tester.testing ? <Spinner /> : null}
                Test connection
              </Button>
            </>
          }
        />
      }
      statusBanner={
        <div className="flex flex-col gap-2">
          <div role="note" aria-label={`Acting on ${tenantName}`} className="bg-muted flex flex-wrap items-center gap-2 rounded-md px-4 py-2 text-sm">
            <Badge>Acting on: {tenantName}</Badge>
            <span className="min-w-0 flex-1">Every change needs a reason, is audited, and notifies {tenantName}’s admins with your name and reason.</span>
            <Link href="/ai-providers?tab=tenant-endpoints" className="underline underline-offset-4">
              Back to all tenant endpoints
            </Link>
          </div>
          {group.kind === 'self-hosted' ? (
            <div role="note" className="bg-warning/10 flex flex-wrap items-center gap-2 rounded-md px-4 py-2 text-sm">
              <Badge variant="outline">Raw patient data</Badge>
              <span>This endpoint receives raw patient data with no pseudonymization. It is the tenant’s own self-hosted server.</span>
            </div>
          ) : null}
        </div>
      }
      footer={<StatusFooter start={<span className="font-mono">Tenant: {tenantName} · {group.slug}</span>} end={<span>{group.capabilities.map(capabilityLabel).join(' · ')}</span>} />}
    >
      <div className="flex flex-col gap-4">
        {suspended && governance ? (
          <div role="status" className="bg-destructive/10 rounded-md p-3 text-sm">
            <span className="font-medium">Suspended</span> by {governance.actorName} on {formatDateTime(governance.at)}. Reason: “{governance.reason}”. The tenant can edit it but can’t
            resume it.
          </div>
        ) : null}
        <ActivityStats activity={activity} />
        <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <ActivityPanel activity={activity} />
          <ConnectionCard group={group} title="Endpoint" />
        </div>
        <section className="flex flex-col gap-2" aria-labelledby="endpoint-models">
          <h2 id="endpoint-models" className="text-sm font-medium">
            Models
          </h2>
          {models.length === 0 ? (
            <p className="text-muted-foreground text-sm">{single.isLoading ? 'Loading models…' : 'The tenant has declared no models on this endpoint.'}</p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <Table aria-label="Models on this endpoint">
                <TableHeader>
                  <TableRow>
                    <TableHead>Model</TableHead>
                    <TableHead>Capability</TableHead>
                    <TableHead>Context</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {models.map((model) => (
                    <TableRow key={model.id}>
                      <TableCell className="font-mono text-xs">{model.wireModelId}</TableCell>
                      <TableCell>{model.taskType}</TableCell>
                      <TableCell>{model.capabilities.contextLength ?? '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </section>
        <PlatformActions actions={actions.data} isLoading={actions.isLoading} />
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Act on this endpoint</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <Button variant="outline" className="w-fit" onClick={() => setDialog('edit')}>
                Edit…
              </Button>
              <span className="text-muted-foreground text-xs">Change the address or timeout.</span>
            </div>
            <div className="flex flex-col gap-1">
              {suspended ? (
                <Button variant="outline" className="w-fit" onClick={() => setDialog('restore')}>
                  Restore…
                </Button>
              ) : (
                <Button variant="outline" className="w-fit" onClick={() => setDialog('suspend')}>
                  Suspend…
                </Button>
              )}
              <span className="text-muted-foreground text-xs">
                {suspended ? 'Sends requests to it again.' : `Stops all requests to it. ${tenantName}’s requests go to their fallbacks. Can be resumed.`}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <Button variant="destructive" className="w-fit" onClick={() => setDialog('delete')}>
                Delete…
              </Button>
              <span className="text-muted-foreground text-xs">Removes it and its stored key. Can’t be undone.</span>
            </div>
            <p className="text-muted-foreground text-xs sm:col-span-3">Each action asks for a reason and notifies {tenantName}’s tenant admins.</p>
          </CardContent>
        </Card>
      </div>
      {dialog === 'edit' ? <EditEndpointDialog group={group} endpoint={endpoint} open onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === 'suspend' ? <SuspendEndpointDialog endpoint={endpoint} open onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === 'restore' ? <RestoreEndpointDialog endpoint={endpoint} open onOpenChange={(open) => !open && setDialog(null)} /> : null}
      {dialog === 'delete' ? (
        <DeleteEndpointDialog endpoint={endpoint} open onOpenChange={(open) => !open && setDialog(null)} onDone={() => router.push('/ai-providers?tab=tenant-endpoints')} />
      ) : null}
    </ScreenTemplate>
  );
}
