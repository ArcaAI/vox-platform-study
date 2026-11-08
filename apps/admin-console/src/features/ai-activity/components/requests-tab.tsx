'use client';

import Link from 'next/link';
import { IconActivity } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { StatCard, MetricChart } from '@arcaai/ui/components/metrics';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { StatusBadge } from '@/shared/ai-platform/badges';
import { formatLatency, formatPercent, pluralize } from '@/shared/ai-platform/format';
import { formatNumber } from '@/shared/format';
import type { ProviderEntry } from '@/shared/ai-platform/use-provider-directory';
import { EmptyState } from '@/shared/state/empty-state';
import { useActivityProviders, useActivitySummary, useInferenceRequests } from '../api/hooks';
import { agentLabel, statusLabel, statusTone, taskLabel, tierLabel, windowLabel } from '../api/labels';
import type { ActivityWindow, InferenceRequest, InferenceActivitySummary, RequestFilters } from '../api/types';

function bucketNoun(seconds: number): string {
  if (seconds <= 300) return `${Math.round(seconds / 60)} minutes`;
  if (seconds <= 3600) return 'hour';
  return `${Math.round(seconds / 3600)} hours`;
}

function SummaryStats({ summary, pending }: { summary: InferenceActivitySummary | undefined; pending: boolean }) {
  const perRequest = summary && summary.requests > 0 ? (summary.attempts / summary.requests).toFixed(2) : null;
  return (
    <section aria-label="Activity summary" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <StatCard label="Requests" value={summary ? formatNumber(summary.requests) : null} hint={window ? 'In the chosen time range' : undefined} isLoading={pending} />
      <StatCard label="Attempts" value={summary ? formatNumber(summary.attempts) : null} hint={perRequest ? `${perRequest} per request` : undefined} isLoading={pending} />
      <StatCard
        label="Failed requests"
        value={summary ? formatPercent(summary.failurePct) : null}
        hint={summary ? `${formatNumber(summary.failedRequests)} after every candidate was tried` : undefined}
        isLoading={pending}
      />
      <StatCard label="Served by a fallback tier" value={summary ? formatPercent(summary.fallbackServedPct) : null} hint="Of requests that were served" isLoading={pending} />
      <StatCard label="p95 latency" value={summary ? formatLatency(summary.p95LatencyMs) : null} hint="95% of requests were faster" isLoading={pending} />
    </section>
  );
}

function RequestsChart({ summary, pending }: { summary: InferenceActivitySummary | undefined; pending: boolean }) {
  const noun = summary ? bucketNoun(summary.bucketSeconds) : 'hour';
  const data = (summary?.buckets ?? []).map((bucket) => ({
    label: new Date(bucket.bucketStart).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }),
    requests: bucket.requests,
    failed: bucket.failedRequests,
  }));
  return (
    <div className="bg-card flex flex-col gap-2 rounded-lg border p-4">
      <h2 className="text-sm font-medium">Requests per {noun}</h2>
      <MetricChart
        kind="bar"
        aria-label={`Requests per ${noun}, with failed requests`}
        data={data}
        xKey="label"
        height={200}
        series={[
          { key: 'requests', label: 'Requests' },
          { key: 'failed', label: 'Failed requests', colorVar: 'var(--destructive)' },
        ]}
        showLegend
        isLoading={pending}
        valueFormatter={(value) => formatNumber(value)}
      />
    </div>
  );
}

function FailingProviders({ window, tenantId, directory }: { window: ActivityWindow; tenantId?: string; directory: ReadonlyMap<string, ProviderEntry> }) {
  const providers = useActivityProviders({ ...window, ...(tenantId ? { tenantId } : {}) });
  const rows = [...(providers.data?.data ?? [])].filter((row) => row.errors > 0).sort((a, b) => b.errors - a.errors).slice(0, 6);
  const max = Math.max(1, ...rows.map((row) => row.errors));
  return (
    <div className="bg-card flex flex-col gap-2 rounded-lg border p-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium">Failed attempts by provider</h2>
        <Link href="?tab=providers" className="text-foreground text-xs underline-offset-4 hover:underline">
          All providers
        </Link>
      </div>
      {providers.isPending ? (
        <div role="status" aria-label="Loading failed attempts by provider" className="flex flex-col gap-2">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-5 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">No failed attempts in this time range.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((row) => (
            <li key={`${row.connectionId ?? row.provider}`} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate">{(row.connectionId ? directory.get(row.connectionId)?.name : null) ?? row.name ?? row.provider}</span>
                <span className="tabular-nums">{formatNumber(row.errors)}</span>
              </div>
              <div aria-hidden className="bg-muted h-1.5 overflow-hidden rounded-full">
                <div className="bg-destructive h-full" style={{ width: `${(row.errors / max) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const startedAt = (iso: string) => new Date(iso).toLocaleTimeString('en-GB');

function providerName(request: InferenceRequest, directory: ReadonlyMap<string, ProviderEntry>): string | null {
  return (request.connectionId ? directory.get(request.connectionId)?.name : null) ?? request.provider;
}

export function RequestsTable({
  rows,
  showTenant,
  directory,
  onOpen,
}: {
  rows: readonly InferenceRequest[];
  showTenant: boolean;
  directory: ReadonlyMap<string, ProviderEntry>;
  onOpen: (request: InferenceRequest) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <Table aria-label="Inference requests">
        <TableHeader>
          <TableRow>
            <TableHead>Request</TableHead>
            {showTenant ? <TableHead>Tenant</TableHead> : null}
            <TableHead>Agent and task</TableHead>
            <TableHead>Served by</TableHead>
            <TableHead>Tier</TableHead>
            <TableHead className="text-right">Attempts</TableHead>
            <TableHead className="text-right">Latency</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((request) => (
            <TableRow key={`${request.tenantId}:${request.requestId}`}>
              <TableCell>
                <div className="flex flex-col">
                  <Button variant="link" className="h-auto justify-start p-0 font-mono text-xs" onClick={() => onOpen(request)} aria-label={`Open request ${request.requestId}`}>
                    {request.requestId}
                  </Button>
                  <span className="text-muted-foreground text-xs" title={request.startedAt}>
                    {startedAt(request.startedAt)}
                  </span>
                </div>
              </TableCell>
              {showTenant ? <TableCell>{request.tenantName ?? request.tenantId}</TableCell> : null}
              <TableCell>
                <div className="flex flex-col">
                  <span className={request.agentSlug ? 'font-mono text-sm' : 'text-muted-foreground'}>{agentLabel(request.agentSlug)}</span>
                  <span className="text-muted-foreground text-xs">
                    {taskLabel(request.service)} · {request.operation}
                  </span>
                </div>
              </TableCell>
              <TableCell>
                {request.model ? (
                  <div className="flex flex-col">
                    <span className="font-mono text-sm">{request.model}</span>
                    <span className="text-muted-foreground text-xs">{providerName(request, directory)}</span>
                  </div>
                ) : (
                  <span className="text-muted-foreground">Not served</span>
                )}
              </TableCell>
              <TableCell>{tierLabel(request.servingTier)}</TableCell>
              <TableCell className="text-right tabular-nums">{request.attemptCount}</TableCell>
              <TableCell className="text-right tabular-nums">{formatLatency(request.totalLatencyMs)}</TableCell>
              <TableCell>
                <StatusBadge tone={statusTone(request.status)}>{statusLabel(request.status)}</StatusBadge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export interface RequestsTabProps {
  filters: RequestFilters;
  windowValue: string;
  showTenant: boolean;
  filtered: boolean;
  tenantId?: string;
  directory: ReadonlyMap<string, ProviderEntry>;
  onOpen: (request: InferenceRequest) => void;
  onClear: () => void;
  onWiden: () => void;
}

export function RequestsTab({ filters, windowValue, showTenant, filtered, tenantId, directory, onOpen, onClear, onWiden }: RequestsTabProps) {
  const summary = useActivitySummary(filters);
  const requests = useInferenceRequests(filters);
  const rows = requests.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <SummaryStats summary={summary.data} pending={summary.isPending} />
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <RequestsChart summary={summary.data} pending={summary.isPending} />
        <FailingProviders window={{ from: filters.from, to: filters.to }} tenantId={tenantId} directory={directory} />
      </div>

      <section aria-label="Requests" className="bg-card flex flex-col gap-3 rounded-lg border p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <h2 className="text-sm font-medium">
            Requests{rows.length > 0 ? ` (${rows.length}${requests.hasNextPage ? '+' : ''})` : ''}
            <span className="text-muted-foreground ml-2 text-xs font-normal">newest first · select a request to see every attempt</span>
          </h2>
          <span className="text-muted-foreground text-xs">Time: {windowLabel(windowValue)}</span>
        </div>
        {requests.isPending ? (
          <div role="status" aria-label="Loading requests" className="flex flex-col gap-2">
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-11 w-full" />
            ))}
          </div>
        ) : requests.error ? (
          <div role="alert" className="border-destructive/40 flex flex-col items-start gap-2 rounded-md border p-4">
            <p className="font-medium">Activity could not load</p>
            <p className="text-muted-foreground text-sm">{requests.error.message}</p>
            <Button size="sm" variant="outline" onClick={() => void requests.refetch()}>
              Try again
            </Button>
          </div>
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState
              icon={IconActivity}
              title="No requests match these filters"
              description="The filters stay visible so they can be changed."
              action={
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={onClear}>
                    Clear filters
                  </Button>
                  {windowValue !== '7d' ? (
                    <Button variant="outline" onClick={onWiden}>
                      Widen to last 7 days
                    </Button>
                  ) : null}
                </div>
              }
            />
          ) : (
            <EmptyState
              icon={IconActivity}
              title="No inference requests yet"
              description="Requests show here when an agent or workflow calls a model. Check that providers are registered and each task has a default."
              action={
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline">
                    <Link href="/ai-providers">Open Providers</Link>
                  </Button>
                  <Button asChild variant="outline">
                    <Link href="/task-defaults">Open Task defaults</Link>
                  </Button>
                </div>
              }
            />
          )
        ) : (
          <>
            <RequestsTable rows={rows} showTenant={showTenant} directory={directory} onOpen={onOpen} />
            <div className="flex items-center justify-between gap-2 px-1 text-xs">
              <span className="text-muted-foreground">{pluralize(rows.length, 'request')} loaded</span>
              {requests.hasNextPage ? (
                <Button size="sm" variant="outline" onClick={() => void requests.fetchNextPage()} disabled={requests.isFetchingNextPage}>
                  {requests.isFetchingNextPage ? <Spinner /> : null}
                  Load more
                </Button>
              ) : null}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
