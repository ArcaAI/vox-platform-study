'use client';

import { useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { useTenantNames } from '@/shared/catalog';
import { formatDateTime, formatNumber } from '@/shared/format';
import { ErrorState } from '@/shared/state/error-state';
import { StatusBadge, type StatusTone } from './badges';
import { formatLatency, formatPercent } from './format';
import { LATENCY_PAGE_SIZE, useByoActivity, useProviderLatency, type InferenceQualitySource } from './inference-quality';

const DECISION: Record<string, { tone: StatusTone; label: string }> = {
  ALLOW: { tone: 'ok', label: 'Allowed' },
  WARN: { tone: 'warn', label: 'Warned' },
  BLOCK: { tone: 'bad', label: 'Blocked' },
  UNVERIFIED: { tone: 'neutral', label: 'Not verified' },
};

/** A guardrail verdict as words (never colour alone); `null` = no evaluation was recorded for that direction. */
function DecisionBadge({ decision }: { decision: string | null }) {
  if (!decision) return <span className="text-muted-foreground text-xs">Not checked</span>;
  const entry = DECISION[decision] ?? { tone: 'neutral' as const, label: decision };
  return <StatusBadge tone={entry.tone}>{entry.label}</StatusBadge>;
}

function OutcomeBadge({ status, errorClass }: { status: string; errorClass: string | null }) {
  if (status === 'ok') return <StatusBadge tone="ok">Succeeded</StatusBadge>;
  if (status === 'timeout') return <StatusBadge tone="bad">Timed out</StatusBadge>;
  if (status === 'error') return <StatusBadge tone="bad">{errorClass ? `Failed · ${errorClass}` : 'Failed'}</StatusBadge>;
  return <StatusBadge tone="neutral">{status}</StatusBadge>;
}

/** The tenant list is a platform-admin read: only the cross-tenant table asks for it, never a tenant's own view. */
function TenantCell({ tenantId }: { tenantId: string }) {
  const names = useTenantNames();
  return <TableCell>{names.get(tenantId) ?? <span className="font-mono text-xs">{tenantId}</span>}</TableCell>;
}

function TableSkeleton({ label, columns }: { label: string; columns: number }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2">
      {Array.from({ length: 4 }, (_, row) => (
        <div key={row} className="grid gap-3" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }, (_, column) => (
            <Skeleton key={column} className="h-5" />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * G3 / H4 — latency (p50/p95, total and first token) and error rate per provider over the last 7 days. With
 * `showTenant` (the platform admin's cross-tenant table) a tenant column is added and the table pages by 50.
 */
export function ProviderLatencyCard({
  source,
  showTenant = false,
  enabled = true,
  title = showTenant ? 'Latency and errors by tenant and provider' : 'Latency and errors by provider',
}: {
  source: InferenceQualitySource;
  showTenant?: boolean;
  enabled?: boolean;
  title?: string;
}) {
  const [offset, setOffset] = useState(0);
  const query = useProviderLatency(source, offset, enabled);
  const rows = query.data?.rows ?? [];

  return (
    <Card className="gap-4" data-slot="provider-latency-card">
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
        <CardDescription>Last 7 days. A retried call counts as several attempts.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {query.isPending ? (
          <TableSkeleton label="Loading latency and errors" columns={showTenant ? 7 : 6} />
        ) : query.isError ? (
          <ErrorState title="Latency and errors could not load" error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">No inference calls in the last 7 days.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table aria-label={title}>
              <TableHeader>
                <TableRow>
                  {showTenant ? <TableHead>Tenant</TableHead> : null}
                  <TableHead>Provider</TableHead>
                  <TableHead className="text-right">Attempts</TableHead>
                  <TableHead className="text-right">Failed</TableHead>
                  <TableHead className="text-right">p50</TableHead>
                  <TableHead className="text-right">p95</TableHead>
                  <TableHead className="text-right">First token p95</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={`${row.tenantId}:${row.provider}`}>
                    {showTenant ? <TenantCell tenantId={row.tenantId} /> : null}
                    <TableCell className="font-mono text-xs">{row.provider}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatNumber(row.attempts)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatNumber(row.errors)} <span className="text-muted-foreground">({formatPercent(row.errorRatePct)})</span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatLatency(row.p50LatencyMs)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatLatency(row.p95LatencyMs)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatLatency(row.p95TtftMs)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {source.scope === 'admin' && (offset > 0 || query.data?.hasMore) ? (
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" disabled={offset === 0 || query.isFetching} onClick={() => setOffset((current) => Math.max(0, current - LATENCY_PAGE_SIZE))}>
              Previous
            </Button>
            <Button variant="outline" size="sm" disabled={!query.data?.hasMore || query.isFetching} onClick={() => setOffset((current) => current + LATENCY_PAGE_SIZE)}>
              Next
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

/**
 * H6 — every call made with the tenant's own key or endpoint, newest first, with the input and output safety
 * check of its request. Ids and numbers only, never content.
 */
export function ByoActivityCard({ source, enabled = true }: { source: InferenceQualitySource; enabled?: boolean }) {
  const query = useByoActivity(source, enabled);
  const items = query.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <Card className="gap-4" data-slot="byo-activity-card">
      <CardHeader>
        <CardTitle className="text-sm">Calls on the tenant’s own providers</CardTitle>
        <CardDescription>Last 7 days. Calls made with the tenant’s own keys or endpoints, with the safety check of each request.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {query.isPending ? (
          <TableSkeleton label="Loading calls on own providers" columns={6} />
        ) : query.isError ? (
          <ErrorState title="Calls on own providers could not load" error={query.error} onRetry={() => void query.refetch()} />
        ) : items.length === 0 ? (
          <p className="text-muted-foreground text-sm">No calls on the tenant’s own providers in the last 7 days.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table aria-label="Calls on the tenant’s own providers">
              <TableHeader>
                <TableRow>
                  <TableHead>Time</TableHead>
                  <TableHead>Call</TableHead>
                  <TableHead>Provider and model</TableHead>
                  <TableHead>Agent</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead className="text-right">Latency</TableHead>
                  <TableHead>Input check</TableHead>
                  <TableHead>Output check</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-nowrap tabular-nums">{formatDateTime(item.startedAt)}</TableCell>
                    <TableCell>
                      {item.service} · {item.operation}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-mono text-xs">{item.provider}</span>
                        <span className="text-muted-foreground font-mono text-xs">{item.model ?? '—'}</span>
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{item.agentSlug ?? '—'}</TableCell>
                    <TableCell>
                      <OutcomeBadge status={item.status} errorClass={item.errorClass} />
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{formatLatency(item.totalMs)}</TableCell>
                    <TableCell>
                      <DecisionBadge decision={item.inboundDecision} />
                    </TableCell>
                    <TableCell>
                      <DecisionBadge decision={item.outboundDecision} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {query.hasNextPage ? (
          <div className="flex justify-center">
            <Button variant="outline" size="sm" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              {query.isFetchingNextPage ? <Spinner /> : null}
              Load more
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
