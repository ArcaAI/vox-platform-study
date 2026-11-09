'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { IconPlugConnected, IconServer } from '@tabler/icons-react';
import { StatCard } from '@arcaai/ui/components/metrics';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { HealthBadge, StatusBadge, healthRank } from '@/shared/ai-platform/badges';
import { formatLatency, formatPercent, pluralize } from '@/shared/ai-platform/format';
import { CAPABILITY_LABEL, providerKindLabel, providerTypeLabel, useProviderDirectory, type ProviderEntry } from '@/shared/ai-platform/use-provider-directory';
import { useAiScope } from '@/shared/ai-platform/use-ai-scope';
import { formatNumber } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { useOverviewProviders, useOverviewSummary, usePlatformTaskDefaults, type OverviewProviderRow } from '../api/hooks';
import { SetupChecklist } from './setup-checklist';

interface Attention {
  key: string;
  tone: 'bad' | 'warn';
  label: string;
  rank: number;
  name: string;
  detail: string;
  kind: string;
  href: string;
  action: string;
}

/**
 * Built-in providers and tenant endpoints that are Unreachable or Degraded, most severe first. A tenant
 * endpoint's status is its persisted probe result from the activity read (TASK-1166 L4); the platform
 * directory only holds built-ins.
 */
function attentionItems(builtIn: readonly ProviderEntry[], activity: readonly OverviewProviderRow[]): Attention[] {
  const byId = new Map(activity.filter((row) => row.connectionId).map((row) => [row.connectionId as string, row]));
  const items: Attention[] = [];
  for (const entry of builtIn) {
    if (entry.healthStatus !== 'UNREACHABLE' && entry.healthStatus !== 'DEGRADED') continue;
    const row = byId.get(entry.id);
    const unreachable = entry.healthStatus === 'UNREACHABLE';
    items.push({
      key: entry.id,
      tone: unreachable ? 'bad' : 'warn',
      label: unreachable ? 'Unreachable' : 'Degraded',
      rank: healthRank(entry.healthStatus),
      name: entry.name,
      kind: `Built-in · ${providerTypeLabel(entry)}`,
      detail: row && row.errors > 0 ? `${formatNumber(row.errors)} failed attempts in 24 h (${formatPercent(row.errorRatePct)}).` : 'The last health check failed.',
      href: `/ai-providers/${encodeURIComponent(entry.id)}`,
      action: 'Open provider',
    });
  }
  for (const row of activity) {
    if (row.kind !== 'tenant' || row.suspended || (row.healthStatus !== 'UNREACHABLE' && row.healthStatus !== 'DEGRADED')) continue;
    const unreachable = row.healthStatus === 'UNREACHABLE';
    items.push({
      key: `${row.connectionId ?? row.provider}-health`,
      tone: unreachable ? 'bad' : 'warn',
      label: unreachable ? 'Unreachable' : 'Degraded',
      rank: healthRank(row.healthStatus),
      name: row.name ?? row.provider,
      kind: `Tenant endpoint · ${row.tenantName ?? row.tenantId ?? 'Unknown tenant'}`,
      detail: row.errors > 0 ? `${formatNumber(row.errors)} failed attempts in 24 h (${formatPercent(row.errorRatePct)}).` : 'The last health check failed.',
      href: `/ai-activity?tab=providers${row.tenantId ? `&tenant=${encodeURIComponent(row.tenantId)}` : ''}`,
      action: 'Open endpoint',
    });
  }
  return items.sort((a, b) => a.rank - b.rank);
}

function Loading() {
  return (
    <div role="status" aria-label="Loading AI Platform" className="flex flex-col gap-4">
      <Skeleton className="h-44 w-full" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full" />
        ))}
      </div>
      <Skeleton className="h-56 w-full" />
    </div>
  );
}

function FailedCell({ errors, pct, attempts }: { errors: number; pct: number; attempts: number }) {
  if (attempts === 0) return <>{'—'}</>;
  return (
    <>
      <span>{formatNumber(errors)}</span> <span className="text-muted-foreground">{formatPercent(pct)}</span>
    </>
  );
}

/** `/ai-platform` — what is unhealthy now, activity over 24 hours, providers, endpoints and setup (platform admins). */
export function AiPlatformOverviewScreen() {
  const scope = useAiScope();
  const router = useRouter();
  const platform = scope.tier === 'platform';
  useEffect(() => {
    // The Overview is a platform admin's page; a tenant admin starts at Providers.
    if (!scope.isLoading && !platform) router.replace('/ai-providers');
  }, [scope.isLoading, platform, router]);

  const directory = useProviderDirectory(scope.tenantId, platform);
  const summary = useOverviewSummary(platform);
  const activity = useOverviewProviders(platform);
  const defaults = usePlatformTaskDefaults(platform);

  const builtIn = directory.entries.filter((entry) => entry.kind === 'built-in');
  const activityRows = activity.data?.data ?? [];
  const byId = new Map(activityRows.filter((row) => row.connectionId).map((row) => [row.connectionId as string, row]));
  const tenantEndpoints = activityRows.filter((row) => row.kind === 'tenant');
  const attention = attentionItems(builtIn, activityRows);
  const unreachable = builtIn.filter((entry) => entry.healthStatus === 'UNREACHABLE').length;
  const degraded = builtIn.filter((entry) => entry.healthStatus === 'DEGRADED').length;
  // Providers as the Providers screen groups them: one per slug (an endpoint serving two capabilities is two rows).
  const providerCount = new Set(builtIn.filter((entry) => entry.provider !== 'built-in').map((entry) => entry.slug)).size;
  // An Off provider is shown as Off, so it is not named as "Not tested"; one provider is named once.
  const notTested = [...new Map(builtIn.filter((entry) => entry.healthStatus === 'NOT_TESTED' && entry.enabled).map((entry) => [entry.slug, entry])).values()];
  const setup: [boolean, boolean, boolean] = [builtIn.length > 0, defaults.anyModelRegistered, defaults.allSet];
  const loading = scope.isLoading || !platform || directory.isPending;

  const healthMeta = [unreachable > 0 && `${unreachable} Unreachable`, degraded > 0 && `${degraded} Degraded`].filter(Boolean).join(' · ');

  return (
    <ScreenTemplate
      header={
        <PageHeader
          title="AI Platform"
          meta={<span>{loading ? 'Loading provider health' : builtIn.length === 0 ? 'Nothing is set up yet' : healthMeta || 'Every built-in provider is healthy'}</span>}
          actions={
            <>
              <Button asChild variant="outline" size="sm">
                <Link href="/ai-activity">Inference activity</Link>
              </Button>
              <Button asChild size="sm">
                <Link href="/ai-providers">Register provider</Link>
              </Button>
            </>
          }
        />
      }
      footer={<StatusFooter start={<span>Last 24 hours · all tenants</span>} end={<span className="font-mono">Scope: all tenants</span>} />}
    >
      {loading ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-4">
          {setup.every(Boolean) ? null : <SetupChecklist done={setup} />}

          {builtIn.length > 0 ? (
            <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
              <section aria-label="Needs attention" className="bg-card flex flex-col gap-3 rounded-lg border p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <h2 className="text-sm font-medium">Needs attention</h2>
                  <Button asChild variant="outline" size="sm">
                    <Link href="/ai-activity">Open Inference activity</Link>
                  </Button>
                </div>
                {attention.length === 0 ? (
                  <p className="text-muted-foreground text-sm">Nothing needs attention</p>
                ) : (
                  <ul className="flex flex-col divide-y">
                    {attention.map((item) => (
                      <li key={item.key} className="flex flex-wrap items-start justify-between gap-3 py-3">
                        <div className="flex min-w-0 flex-1 gap-3">
                          <StatusBadge tone={item.tone}>{item.label}</StatusBadge>
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="text-sm font-medium">{item.name}</span>
                            <span className="text-muted-foreground text-xs">{item.kind}</span>
                            <p className="text-sm">{item.detail}</p>
                          </div>
                        </div>
                        <Button asChild variant="outline" size="sm">
                          <Link href={item.href}>{item.action}</Link>
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                {notTested.length > 0 ? (
                  <p className="text-muted-foreground border-t pt-2 text-xs">
                    Also: {notTested.map((entry) => entry.name).join(', ')} {notTested.length === 1 ? 'is' : 'are'} Not tested.
                  </p>
                ) : null}
              </section>

              <section aria-label="Platform task defaults" className="bg-card flex flex-col gap-3 rounded-lg border p-4">
                <h2 className="text-sm font-medium">Platform task defaults</h2>
                {defaults.isPending ? (
                  <div role="status" aria-label="Loading task defaults" className="flex flex-col gap-2">
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                  </div>
                ) : (
                  <ul className="flex flex-col divide-y">
                    {defaults.defaults.map((entry) => (
                      <li key={entry.key} className="flex items-start justify-between gap-2 py-2">
                        <div className="flex min-w-0 flex-col">
                          <span className="text-sm font-medium">{entry.label}</span>
                          {entry.model ? (
                            <>
                              <span className="truncate font-mono text-xs">{entry.model}</span>
                              {entry.provider ? <span className="text-muted-foreground truncate text-xs">{entry.provider}</span> : null}
                            </>
                          ) : null}
                        </div>
                        {entry.model ? <StatusBadge tone="ok">Set</StatusBadge> : <StatusBadge tone="warn">Not set</StatusBadge>}
                      </li>
                    ))}
                  </ul>
                )}
                <Button asChild variant="outline" size="sm" className="self-start">
                  <Link href="/task-defaults">Open Task defaults</Link>
                </Button>
              </section>
            </div>
          ) : null}

          {summary.error ? (
            <div role="alert" className="border-destructive/40 flex flex-col items-start gap-2 rounded-md border p-4">
              <p className="font-medium">Activity could not load</p>
              <p className="text-muted-foreground text-sm">{summary.error.message}</p>
              <Button size="sm" variant="outline" onClick={() => void summary.refetch()}>
                Try again
              </Button>
            </div>
          ) : builtIn.length === 0 && !summary.isPending && (summary.data?.requests ?? 0) === 0 ? (
            <EmptyState icon={IconServer} title="No requests yet" description="Requests, failures and fallbacks across all tenants show here once models are in use." />
          ) : (
            <section aria-label="Activity, last 24 hours" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <StatCard label="Requests" value={summary.data ? formatNumber(summary.data.requests) : null} hint="All tenants, 24 h" isLoading={summary.isPending} />
              <StatCard
                label="Attempts"
                value={summary.data ? formatNumber(summary.data.attempts) : null}
                hint={summary.data && summary.data.requests > 0 ? `${(summary.data.attempts / summary.data.requests).toFixed(2)} per request` : undefined}
                isLoading={summary.isPending}
              />
              <StatCard label="Failed requests" value={summary.data ? formatPercent(summary.data.failurePct) : null} hint={summary.data ? pluralize(summary.data.failedRequests, 'request') : undefined} isLoading={summary.isPending} />
              <StatCard label="Served by a fallback tier" value={summary.data ? formatPercent(summary.data.fallbackServedPct) : null} hint="Of requests that were served" isLoading={summary.isPending} />
              <StatCard label="p95 latency" value={summary.data ? formatLatency(summary.data.p95LatencyMs) : null} hint="95% of requests were faster" isLoading={summary.isPending} />
            </section>
          )}

          <section aria-label="Built-in providers" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-medium">
                Built-in providers <span className="text-muted-foreground font-normal">{providerCount}</span>
              </h2>
              <Button asChild variant="outline" size="sm">
                <Link href="/ai-providers">All providers</Link>
              </Button>
            </div>
            {builtIn.length === 0 ? (
              <div className="bg-card rounded-lg border">
                <EmptyState icon={IconPlugConnected} title="No providers yet" description="Health, latency and errors show here after you register one." />
              </div>
            ) : (
              <div className="bg-card overflow-x-auto rounded-lg border">
                <Table aria-label="Built-in providers">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Provider</TableHead>
                      <TableHead>Capabilities</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Attempts</TableHead>
                      <TableHead className="text-right">Failed</TableHead>
                      <TableHead className="text-right">p95</TableHead>
                      <TableHead className="text-right">Models</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[...builtIn]
                      .sort((a, b) => healthRank(a.healthStatus, a.suspended) - healthRank(b.healthStatus, b.suspended))
                      .map((entry) => {
                        const row = byId.get(entry.id);
                        return (
                          <TableRow key={entry.id}>
                            <TableCell>
                              <div className="flex flex-col">
                                <Link href={`/ai-providers/${encodeURIComponent(entry.id)}`} className="text-foreground underline-offset-4 hover:underline">
                                  {entry.name}
                                </Link>
                                <span className="text-muted-foreground text-xs">
                                  {providerTypeLabel(entry)} · {providerKindLabel(entry)}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell>{CAPABILITY_LABEL[entry.service]}</TableCell>
                            <TableCell>
                              <HealthBadge status={entry.healthStatus} suspended={entry.suspended} off={!entry.enabled} />
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{formatNumber(row?.attempts ?? 0)}</TableCell>
                            <TableCell className="text-right tabular-nums">
                              <FailedCell errors={row?.errors ?? 0} pct={row?.errorRatePct ?? 0} attempts={row?.attempts ?? 0} />
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{formatLatency(row?.p95LatencyMs ?? null)}</TableCell>
                            <TableCell className="text-right tabular-nums">{entry.modelCount ?? '—'}</TableCell>
                          </TableRow>
                        );
                      })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>

          <section aria-label="Tenant endpoints" className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-sm font-medium">
                Tenant endpoints <span className="text-muted-foreground font-normal">{tenantEndpoints.length}</span>
              </h2>
              <Button asChild variant="outline" size="sm">
                <Link href="/ai-activity?tab=providers">All tenant endpoints</Link>
              </Button>
            </div>
            {activity.isPending ? (
              <Skeleton className="h-24 w-full" />
            ) : tenantEndpoints.length === 0 ? (
              <div className="bg-card rounded-lg border">
                <EmptyState
                  icon={IconPlugConnected}
                  title="No tenant endpoints"
                  description="Tenant admins can add their own servers and vendor accounts from Providers. They show here with their tenant and health once added."
                />
              </div>
            ) : (
              <div className="bg-card overflow-x-auto rounded-lg border">
                <Table aria-label="Tenant endpoints">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Endpoint</TableHead>
                      <TableHead>Tenant</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Attempts</TableHead>
                      <TableHead className="text-right">Failed</TableHead>
                      <TableHead className="text-right">p95</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {tenantEndpoints.map((row) => (
                      <TableRow key={row.connectionId ?? `${row.tenantId}-${row.provider}`}>
                        <TableCell>
                          <div className="flex flex-col">
                            <span>{row.name ?? row.provider}</span>
                            <span className="text-muted-foreground text-xs">{row.provider}</span>
                          </div>
                        </TableCell>
                        <TableCell>{row.tenantName ?? row.tenantId ?? '—'}</TableCell>
                        <TableCell>
                          {row.healthStatus ? <HealthBadge status={row.healthStatus} suspended={row.suspended} off={row.enabled === false} /> : <span className="text-muted-foreground">{'—'}</span>}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(row.attempts)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          <FailedCell errors={row.errors} pct={row.errorRatePct} attempts={row.attempts} />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatLatency(row.p95LatencyMs)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
        </div>
      )}
    </ScreenTemplate>
  );
}
