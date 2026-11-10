'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { IconCloud, IconPlus, IconServer2 } from '@tabler/icons-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@arcaai/ui/components/shadcn/alert-dialog';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { ErrorState } from '@/shared/state/error-state';
import { usePlatformDefaults } from '../../api/hooks';
import { useActivityWindow, useAllProviderConnections, useOptOuts, useProviderActivity, usePutOptOut } from '../../api/provider-plane-hooks';
import type { PlatformDefaultResolution, ProviderService } from '../../api/types';
import { groupProviders, hostOf, maskedKey, providerHref, type ProviderGroup } from '../../model/provider-catalogue';
import { ProviderScopeNotice } from '../provider-scope-notice';
import type { ResolvedProviderScope } from '../use-provider-scope';
import {
  PatientDataBadge,
  ProviderStatusBadge,
  RawPatientDataNotice,
  activityOf,
  attemptsText,
  capabilitiesText,
  failedPct,
  splitTenantProviders,
  statusDetail,
} from './tenant-parts';

/** The platform-default verdict of a cloud built-in, in the tenant's words. */
const RESOLUTION_COPY: Readonly<Record<PlatformDefaultResolution, string>> = {
  inherited: 'Used for your hospital',
  overridden: 'Replaced by your provider',
  vetoed: 'Off for your hospital',
  'not-entitled': 'Not enabled for your hospital',
  'not-configured': 'Not available yet',
  off: 'Turned off by HOPE',
};

type CloudResolution = { state: 'loading' } | { state: 'known'; resolution: PlatformDefaultResolution } | { state: 'unknown' };

const CLOUD_DEFAULT_SERVICES = ['llm', 'stt', 'tts', 'embeddings'] as const satisfies readonly ProviderService[];

function lastChecked(groups: readonly ProviderGroup[]): string | null {
  const latest = groups.reduce<string | null>((acc, group) => (group.healthCheckedAt && (!acc || group.healthCheckedAt > acc) ? group.healthCheckedAt : acc), null);
  return latest ? formatRelativeTime(latest) : null;
}

function modelsText(count: number | null): string {
  if (count === null) return 'Listed by HOPE';
  return `${count} ${count === 1 ? 'model' : 'models'}`;
}

/**
 * TASK-1166 W5-C1-T — the tenant admin's Providers list (boards `AIProviders-Tenant`,
 * `AIProviders-Tenant-Endpoints`). Built-in shows the platform's providers by name, type, status and
 * models with the per-tenant "Use for" switch (OD-11) on a self-hosted one; Your endpoints lists the
 * tenant's own endpoints with what patient data each receives and its last 24 hours.
 */
export function TenantProvidersView({ scope }: { scope: ResolvedProviderScope }) {
  const connections = useAllProviderConnections(scope.tenantId);
  const groups = useMemo(() => groupProviders(connections.rows), [connections.rows]);
  const { builtIn, own } = useMemo(() => splitTenantProviders(groups), [groups]);
  const ready = !connections.isLoading && !connections.isError;

  return (
    <Tabs defaultValue="built-in" className="flex min-h-0 flex-1 flex-col">
      <ScreenTemplate
        header={
          <PageHeader
            title="Providers"
            meta={
              <span>
                Where {scope.label}’s AI requests are sent. Built-in providers are ready to use. Add your own endpoint only for something they don’t
                cover.
              </span>
            }
            actions={
              <>
                <Button asChild variant="outline">
                  <Link href="/task-defaults">Task defaults</Link>
                </Button>
                <Button asChild>
                  <Link href="/ai-providers/new">
                    <IconPlus aria-hidden />
                    Add provider
                  </Link>
                </Button>
              </>
            }
          />
        }
        statusBanner={scope.elevated ? <ProviderScopeNotice scope={scope} /> : undefined}
        tabs={
          <TabsList variant="line">
            <TabsTrigger value="built-in">
              Built-in <span className="text-muted-foreground tabular-nums">{ready ? builtIn.length : ''}</span>
            </TabsTrigger>
            <TabsTrigger value="endpoints">
              Your providers <span className="text-muted-foreground tabular-nums">{ready ? own.length : ''}</span>
            </TabsTrigger>
          </TabsList>
        }
      >
        {connections.isLoading ? (
          <TableSkeleton />
        ) : connections.isError ? (
          <ErrorState title="Couldn’t load your providers" error={connections.error} onRetry={connections.refetch} />
        ) : (
          <>
            <TabsContent value="built-in">
              <BuiltInTab scope={scope} builtIn={builtIn} own={own} />
            </TabsContent>
            <TabsContent value="endpoints">
              <EndpointsTab scope={scope} own={own} />
            </TabsContent>
          </>
        )}
      </ScreenTemplate>
    </Tabs>
  );
}

function TableSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden data-testid="tenant-providers-skeleton">
      <div className="grid gap-3 md:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-24 w-full" />
        ))}
      </div>
      <Skeleton className="h-9 w-full" />
      {Array.from({ length: 6 }, (_, index) => (
        <Skeleton key={index} className="h-12 w-full" />
      ))}
    </div>
  );
}

// ── Built-in ──────────────────────────────────────────────────────────────────

function BuiltInTab({ scope, builtIn, own }: { scope: ResolvedProviderScope; builtIn: ProviderGroup[]; own: ProviderGroup[] }) {
  const optOuts = useOptOuts(scope.tenantId);
  const putOptOut = usePutOptOut(scope.tenantId);
  const [confirming, setConfirming] = useState<ProviderGroup | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  // A cloud built-in's verdict comes from the platform-default read of each capability it serves.
  const cloudServices = new Set(builtIn.filter((group) => group.kind === 'cloud').flatMap((group) => group.capabilities));
  const defaults = {
    llm: usePlatformDefaults('llm', scope.tenantId, cloudServices.has('llm')),
    stt: usePlatformDefaults('stt', scope.tenantId, cloudServices.has('stt')),
    tts: usePlatformDefaults('tts', scope.tenantId, cloudServices.has('tts')),
    embeddings: usePlatformDefaults('embeddings', scope.tenantId, cloudServices.has('embeddings')),
  };

  function resolutionOf(group: ProviderGroup): CloudResolution {
    for (const service of CLOUD_DEFAULT_SERVICES) {
      if (!group.capabilities.includes(service)) continue;
      const query = defaults[service];
      if (query.isLoading) return { state: 'loading' };
      const entry = query.data?.connections?.find((connection) => connection.provider === group.provider);
      if (entry) return { state: 'known', resolution: entry.resolution };
    }
    return { state: 'unknown' };
  }

  function isOptedOut(group: ProviderGroup): boolean {
    const ids = optOuts.data?.connectionIds;
    return Boolean(ids && group.rows.some((row) => row.id && ids.has(row.id)));
  }

  async function setUse(group: ProviderGroup, use: boolean) {
    setPendingId(group.id);
    try {
      for (const row of group.rows) {
        if (row.id) await putOptOut.mutateAsync({ connectionId: row.id, optedOut: !use });
      }
      toast.success(use ? `${group.name} is on for ${scope.label}` : `${group.name} is off for ${scope.label}`);
      setConfirming(null);
    } catch (error) {
      toast.error(`Couldn’t change ${group.name}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setPendingId(null);
    }
  }

  const checked = lastChecked(builtIn);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 md:grid-cols-3">
        <ExplainerCard title="Included for your hospital">
          HOPE runs, updates and watches these providers. You never need an address or a key for them, and you can’t change their settings.
        </ExplainerCard>
        <ExplainerCard title="Self-hosted built-in">Run by HOPE inside the platform. On for you by default and billed to your hospital.</ExplainerCard>
        <ExplainerCard title="Cloud built-in">
          Used only when HOPE has enabled them for your hospital. They receive pseudonymized text, never names or record numbers.
        </ExplainerCard>
      </div>

      {builtIn.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No built-in providers</EmptyTitle>
            <EmptyDescription>HOPE has not registered a provider for your hospital yet.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table aria-label="Built-in providers">
            <TableHeader>
              <TableRow>
                <TableHead>Provider</TableHead>
                <TableHead>Capabilities</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Models</TableHead>
                <TableHead>Use for {scope.label}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {builtIn.map((group) => {
                const detail = group.capabilityDetail ?? statusDetail(group.status, true);
                return (
                  <TableRow key={`${group.tenantId}:${group.id}`}>
                    <TableCell>
                      <p className="font-medium">{group.name}</p>
                      <p className="text-muted-foreground text-xs">
                        {group.typeLabel} · {group.kind === 'cloud' ? 'Cloud' : 'Self-hosted'}
                      </p>
                    </TableCell>
                    <TableCell>{capabilitiesText(group)}</TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <ProviderStatusBadge status={group.status} />
                        {detail ? <span className="text-muted-foreground text-xs">{detail}</span> : null}
                      </div>
                    </TableCell>
                    <TableCell>{modelsText(group.modelCount)}</TableCell>
                    <TableCell>
                      {group.kind === 'self-hosted' ? (
                        <UseSwitch
                          group={group}
                          tenantLabel={scope.label}
                          on={!isOptedOut(group)}
                          disabled={scope.elevated || optOuts.isLoading || pendingId === group.id}
                          lockedReason={scope.elevated ? `Only ${scope.label}’s admins can switch this` : undefined}
                          onChange={(use) => (use ? void setUse(group, true) : setConfirming(group))}
                        />
                      ) : (
                        <CloudState group={group} own={own} resolution={resolutionOf(group)} />
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <div className="text-muted-foreground flex flex-wrap justify-between gap-2 text-xs">
        <span>
          {builtIn.length} built-in {builtIn.length === 1 ? 'provider' : 'providers'}
          {checked ? ` · Health checked ${checked}` : ''}
        </span>
        <span>Addresses and keys of built-in providers are managed by HOPE</span>
      </div>

      <TurnOffDialog
        group={confirming}
        tenantLabel={scope.label}
        pending={confirming !== null && pendingId === confirming.id}
        onCancel={() => setConfirming(null)}
        onConfirm={(group) => void setUse(group, false)}
      />
    </div>
  );
}

function ExplainerCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
        <CardDescription>{children}</CardDescription>
      </CardHeader>
    </Card>
  );
}

function UseSwitch({
  group,
  tenantLabel,
  on,
  disabled,
  lockedReason,
  onChange,
}: {
  group: ProviderGroup;
  tenantLabel: string;
  on: boolean;
  disabled: boolean;
  /**
   * Why the switch is locked. The gateway refuses a platform admin acting as a tenant (403): a
   * switch-off on a tenant's behalf would need the reason flow (D-2), which this route does not take.
   */
  lockedReason?: string;
  onChange: (use: boolean) => void;
}) {
  return (
    <span className="flex min-h-8 flex-wrap items-center gap-2">
      <Switch checked={on} disabled={disabled} aria-label={`Use ${group.name} for ${tenantLabel}`} onCheckedChange={onChange} />
      <span className="text-sm" aria-hidden>
        {on ? 'On' : 'Off'}
      </span>
      {lockedReason ? <span className="text-muted-foreground text-xs">{lockedReason}</span> : null}
    </span>
  );
}

function CloudState({
  group,
  own,
  resolution,
}: {
  group: ProviderGroup;
  own: ProviderGroup[];
  resolution: CloudResolution;
}) {
  const replacement = own.find((candidate) => candidate.provider === group.provider);
  if (replacement) {
    return (
      <span className="text-sm">
        Replaced by your provider{' '}
        <Link href={providerHref(replacement.id)} className="underline underline-offset-4">
          {replacement.name}
        </Link>
      </span>
    );
  }
  if (resolution.state === 'loading') return <Skeleton className="h-4 w-32" />;
  if (resolution.state === 'unknown') return <span className="text-muted-foreground text-sm">Managed by HOPE</span>;
  return <span className="text-sm">{RESOLUTION_COPY[resolution.resolution]}</span>;
}

function TurnOffDialog({
  group,
  tenantLabel,
  pending,
  onCancel,
  onConfirm,
}: {
  group: ProviderGroup | null;
  tenantLabel: string;
  pending: boolean;
  onCancel: () => void;
  onConfirm: (group: ProviderGroup) => void;
}) {
  const capabilities = group ? capabilitiesText(group) : '';
  const count = group?.capabilities.length ?? 0;
  return (
    <AlertDialog open={group !== null} onOpenChange={(open) => !open && !pending && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Turn off {group?.name} for {tenantLabel}?
          </AlertDialogTitle>
          <AlertDialogDescription>Off stops every request from your hospital to this provider, fallbacks included.</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="bg-muted/50 flex flex-col gap-2 rounded-md p-3 text-sm">
          <p className="font-medium">What stops</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              {count} {count === 1 ? 'capability' : 'capabilities'} ({capabilities}) stop sending requests to {group?.name}.
            </li>
            {group?.modelCount !== null && group?.modelCount !== undefined ? (
              <li>
                {group.modelCount} built-in {group.modelCount === 1 ? 'model' : 'models'} on it can’t be used by your agents or task defaults.
              </li>
            ) : null}
            <li>Tasks that used it move to the next step of the inference order. Check Task defaults first.</li>
          </ul>
          <p className="text-muted-foreground text-xs">You can turn it back on at any time.</p>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={pending || group === null} onClick={() => group && onConfirm(group)}>
            {pending ? <Spinner /> : null}
            Turn off
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ── Your endpoints ────────────────────────────────────────────────────────────

function EndpointsTab({ scope, own }: { scope: ResolvedProviderScope; own: ProviderGroup[] }) {
  const window = useActivityWindow(24, scope.tenantId);
  const activity = useProviderActivity(window, own.length > 0);

  if (own.length === 0) return <EndpointsEmpty />;

  const checked = lastChecked(own);
  return (
    <div className="flex flex-col gap-4">
      {own.some((group) => group.kind === 'self-hosted') ? <RawPatientDataNotice variant="list" /> : null}
      <div className="overflow-x-auto rounded-md border">
        <Table aria-label="Your providers">
          <TableHeader>
            <TableRow>
              <TableHead>Provider</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Capability and models</TableHead>
              <TableHead>Patient data sent</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Last 24 h</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {own.map((group) => {
              const totals = activityOf(group, activity.data?.data);
              const detail = group.capabilityDetail ?? statusDetail(group.status, false);
              return (
                <TableRow key={group.id}>
                  <TableCell>
                    <p className="font-medium">{group.name}</p>
                    <p className="text-muted-foreground font-mono text-xs">
                      {group.kind === 'cloud' ? `Key: ${maskedKey(group.hasKey, group.keyVersion)}` : (hostOf(group.baseUrl) ?? 'No address')}
                    </p>
                  </TableCell>
                  <TableCell>
                    <p>{group.typeLabel}</p>
                    <p className="text-muted-foreground text-xs">{group.kind === 'cloud' ? 'Cloud' : 'Self-hosted'}</p>
                  </TableCell>
                  <TableCell>
                    <p>{capabilitiesText(group)}</p>
                    {group.modelCount !== null ? <p className="text-muted-foreground text-xs">{modelsText(group.modelCount)}</p> : null}
                  </TableCell>
                  <TableCell>
                    <PatientDataBadge kind={group.kind} />
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col items-start gap-1">
                      <ProviderStatusBadge status={group.status} />
                      {detail ? <span className="text-muted-foreground text-xs">{detail}</span> : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    {activity.isLoading ? (
                      <Skeleton className="h-8 w-24" />
                    ) : totals && totals.attempts > 0 ? (
                      <div className="flex flex-col">
                        <span className="tabular-nums">{attemptsText(totals.attempts)}</span>
                        <span className="text-muted-foreground text-xs tabular-nums">{failedPct(totals)}</span>
                      </div>
                    ) : totals ? (
                      <span className="text-muted-foreground text-sm">No attempts</span>
                    ) : (
                      <span className="text-muted-foreground text-sm">Not available</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button asChild variant="outline" size="sm">
                      <Link href={providerHref(group.id)} aria-label={`Open ${group.name}`}>
                        Open
                      </Link>
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <div className="text-muted-foreground flex flex-wrap justify-between gap-2 text-xs">
        <span>
          {own.length} {own.length === 1 ? 'provider' : 'providers'}
          {checked ? ` · Health checked ${checked}` : ''}
        </span>
        <span>Embeddings are always provided by HOPE. Only {scope.label} can use these providers.</span>
      </div>
    </div>
  );
}

function EndpointsEmpty() {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>No providers yet</EmptyTitle>
        <EmptyDescription>
          Your hospital already uses every built-in provider. Add an endpoint only if you run your own model server or have your own cloud account.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="max-w-2xl">
        <div className="grid w-full gap-3 text-left sm:grid-cols-2">
          <Card size="sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <IconServer2 aria-hidden className="size-4" />
                Your own model server
              </CardTitle>
              <CardDescription>Ollama, LM Studio, vLLM or any OpenAI-compatible server. For LLM, Speech-to-text or Text-to-speech.</CardDescription>
            </CardHeader>
            <CardContent>
              <StatusBadge label="Raw patient data" colorRole="warning" />
            </CardContent>
          </Card>
          <Card size="sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <IconCloud aria-hidden className="size-4" />
                Your own cloud account
              </CardTitle>
              <CardDescription>Azure OpenAI, OpenAI, Anthropic, AWS Bedrock or Google Vertex AI, on your key and your bill.</CardDescription>
            </CardHeader>
            <CardContent>
              <StatusBadge label="Pseudonymized" colorRole="success" />
            </CardContent>
          </Card>
        </div>
        <Button asChild>
          <Link href="/ai-providers/new">
            <IconPlus aria-hidden />
            Add provider
          </Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
