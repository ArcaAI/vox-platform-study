'use client';

import Link from 'next/link';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { HealthBadge } from '@/shared/ai-platform/badges';
import { formatLatency, formatPercent, pluralize } from '@/shared/ai-platform/format';
import { CAPABILITY_LABEL, providerTypeLabel, useProviderDirectory } from '@/shared/ai-platform/use-provider-directory';
import { formatNumber } from '@/shared/format';
import { useTenantAiProviders, useTenantAiSummary } from '../api/ai-usage';

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="gap-1 p-4">
      <div className="text-muted-foreground text-xs font-medium">{label}</div>
      <div className="text-2xl font-medium tabular-nums">{value}</div>
      {hint ? <div className="text-muted-foreground text-xs">{hint}</div> : null}
    </Card>
  );
}

/**
 * "AI usage" on the Tenancy Usage tab (TASK-1166): the tenant's own endpoints, its requests and
 * failure rate over the last 24 hours, and a link to Inference activity filtered to the tenant.
 */
export function TenantAiUsageSection({ tenantId }: { tenantId: string }) {
  const summary = useTenantAiSummary(tenantId);
  const attempts = useTenantAiProviders(tenantId);
  const directory = useProviderDirectory(tenantId);

  const endpoints = directory.entries.filter((entry) => entry.kind === 'tenant' && entry.tenantId === tenantId);
  const attemptsById = new Map((attempts.data?.data ?? []).filter((row) => row.connectionId).map((row) => [row.connectionId as string, row]));
  const pending = summary.isPending || directory.isPending;

  return (
    <section aria-label="AI usage" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-base font-medium">AI usage</h2>
          <p className="text-muted-foreground text-sm">Last 24 hours</p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href={`/ai-activity?tenant=${encodeURIComponent(tenantId)}`}>View in Inference activity</Link>
        </Button>
      </div>

      {pending ? (
        <div role="status" aria-label="Loading AI usage" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-24" />
          ))}
        </div>
      ) : summary.error ? (
        <div role="alert" className="border-destructive/40 flex flex-col items-start gap-2 rounded-md border p-4">
          <p className="font-medium">AI usage could not load</p>
          <p className="text-muted-foreground text-sm">{summary.error.message}</p>
          <Button size="sm" variant="outline" onClick={() => void summary.refetch()}>
            Try again
          </Button>
        </div>
      ) : summary.data && summary.data.requests === 0 ? (
        <p className="text-muted-foreground bg-card rounded-lg border p-4 text-sm">No inference requests in the last 24 hours</p>
      ) : summary.data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Tile label="Requests" value={formatNumber(summary.data.requests)} hint={`${formatNumber(summary.data.attempts)} attempts`} />
          <Tile label="Failed requests" value={formatPercent(summary.data.failurePct)} hint={`${formatNumber(summary.data.failedRequests)} requests`} />
          <Tile label="Served by a fallback tier" value={formatPercent(summary.data.fallbackServedPct)} hint="Of requests that were served" />
          <Tile label="p95 latency" value={formatLatency(summary.data.p95LatencyMs)} />
        </div>
      ) : null}

      {directory.isPending ? null : (
        <Card className="gap-2 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-medium">
              Tenant endpoints <span className="text-muted-foreground font-normal">{endpoints.length}</span>
            </h3>
            <Link href="/ai-providers" className="text-foreground text-sm underline-offset-4 hover:underline">
              Open in Providers
            </Link>
          </div>
          {endpoints.length === 0 ? (
            <p className="text-muted-foreground text-sm">No tenant endpoints</p>
          ) : (
            <div className="overflow-x-auto">
              <Table aria-label="Tenant endpoints">
                <TableHeader>
                  <TableRow>
                    <TableHead>Endpoint</TableHead>
                    <TableHead>Kind</TableHead>
                    <TableHead>Capabilities</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Attempts</TableHead>
                    <TableHead className="text-right">Failed</TableHead>
                    <TableHead className="text-right">p95</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {endpoints.map((endpoint) => {
                    const row = attemptsById.get(endpoint.id);
                    return (
                      <TableRow key={endpoint.id}>
                        <TableCell>
                          <div className="flex flex-col">
                            <span>{endpoint.name}</span>
                            <span className="text-muted-foreground text-xs">{providerTypeLabel(endpoint)}</span>
                          </div>
                        </TableCell>
                        <TableCell>{endpoint.provider === 'openai-compatible' ? 'Self-hosted' : 'Cloud'}</TableCell>
                        <TableCell>{CAPABILITY_LABEL[endpoint.service]}</TableCell>
                        <TableCell>
                          <HealthBadge status={endpoint.healthStatus} suspended={endpoint.suspended} off={!endpoint.enabled} />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatNumber(row?.attempts ?? 0)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row && row.attempts > 0 ? (
                            <>
                              <span>{formatNumber(row.errors)}</span> <span className="text-muted-foreground">{formatPercent(row.errorRatePct)}</span>
                            </>
                          ) : (
                            '—'
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatLatency(row?.p95LatencyMs ?? null)}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
          {endpoints.length > 0 ? <p className="text-muted-foreground text-xs">{pluralize(endpoints.length, 'endpoint')} owned by this tenant. Built-in providers are not listed.</p> : null}
        </Card>
      )}
    </section>
  );
}
