'use client';

import Link from 'next/link';
import { IconPlugConnected } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { HealthBadge } from '@/shared/ai-platform/badges';
import { formatLatency, formatPercent } from '@/shared/ai-platform/format';
import { providerTypeLabel, type ProviderEntry } from '@/shared/ai-platform/use-provider-directory';
import { formatNumber } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { useActivityProviders } from '../api/hooks';
import { capabilityLabel, isInProcessProvider, providerDisplayName } from '../api/labels';
import type { ActivityWindow, InferenceActivityProvider } from '../api/types';

function nameOf(row: InferenceActivityProvider, entry: ProviderEntry | undefined): string {
  if (isInProcessProvider(row.provider)) return providerDisplayName(row.provider);
  return entry?.name ?? row.name ?? providerDisplayName(row.provider);
}

/**
 * Health of every provider in scope: built-in and, for a platform admin, every tenant endpoint. Status is
 * the connection's persisted probe result (TASK-1166 L4), so a tenant endpoint the caller's own
 * directory does not hold still shows it; idle connections come with zero attempts.
 */
export function ProvidersTab({ window, showTenant, directory }: { window: ActivityWindow; showTenant: boolean; directory: ReadonlyMap<string, ProviderEntry> }) {
  const query = useActivityProviders(window);
  const rows = query.data?.data ?? [];

  if (query.isPending) {
    return (
      <div role="status" aria-label="Loading providers" className="flex flex-col gap-2">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-11 w-full" />
        ))}
      </div>
    );
  }
  if (query.error) {
    return (
      <div role="alert" className="border-destructive/40 flex flex-col items-start gap-2 rounded-md border p-4">
        <p className="font-medium">Providers could not load</p>
        <p className="text-muted-foreground text-sm">{query.error.message}</p>
        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={IconPlugConnected}
        title="No providers in this scope"
        description="Providers appear here once they are registered or a request has used them."
        action={
          <Button asChild variant="outline">
            <Link href="/ai-providers">Open Providers</Link>
          </Button>
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="bg-card overflow-x-auto rounded-lg border">
        <Table aria-label="Provider health">
          <TableHeader>
            <TableRow>
              <TableHead>Provider</TableHead>
              <TableHead>Capability</TableHead>
              {showTenant ? <TableHead>Tenant</TableHead> : null}
              {showTenant ? null : <TableHead>Kind</TableHead>}
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Attempts</TableHead>
              <TableHead className="text-right">Failed</TableHead>
              <TableHead className="text-right">p95</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => {
              const entry = row.connectionId ? directory.get(row.connectionId) : undefined;
              const name = nameOf(row, entry);
              return (
                <TableRow key={row.connectionId ?? `${row.provider}:${row.service ?? ''}`}>
                  <TableCell>
                    <div className="flex flex-col">
                      {row.connectionId ? (
                        <Link href={`/ai-providers/${encodeURIComponent(row.connectionId)}`} className="text-foreground underline-offset-4 hover:underline">
                          {name}
                        </Link>
                      ) : (
                        <span>{name}</span>
                      )}
                      <span className="text-muted-foreground text-xs">{entry && !isInProcessProvider(row.provider) ? providerTypeLabel(entry) : providerDisplayName(row.provider)}</span>
                    </div>
                  </TableCell>
                  <TableCell>{capabilityLabel(row.service)}</TableCell>
                  {showTenant ? <TableCell>{row.kind === 'built-in' ? 'Built-in' : (row.tenantName ?? row.tenantId ?? '—')}</TableCell> : null}
                  {showTenant ? null : <TableCell>{row.kind === 'built-in' ? 'Built-in' : 'Your provider'}</TableCell>}
                  <TableCell>
                    {row.healthStatus ? (
                      <HealthBadge status={row.healthStatus} suspended={row.suspended} off={row.enabled === false} />
                    ) : (
                      <span className="text-muted-foreground">{'—'}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(row.attempts)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <span>{formatNumber(row.errors)}</span> <span className="text-muted-foreground">{formatPercent(row.errorRatePct)}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatLatency(row.p95LatencyMs)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <p className="text-muted-foreground text-xs">Attempts here count every call. Requests counts a window-by-window safety scan as one request.</p>
      {query.data?.truncated ? <p className="text-muted-foreground text-xs">Showing the busiest 500 providers. Narrow the time range to see the rest.</p> : null}
    </div>
  );
}
