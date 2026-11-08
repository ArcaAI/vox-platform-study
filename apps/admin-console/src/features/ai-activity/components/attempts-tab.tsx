'use client';

import { IconListDetails } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { StatusBadge } from '@/shared/ai-platform/badges';
import { formatLatency, pluralize } from '@/shared/ai-platform/format';
import type { ProviderEntry } from '@/shared/ai-platform/use-provider-directory';
import { EmptyState } from '@/shared/state/empty-state';
import { useInferenceAttempts } from '../api/hooks';
import { agentLabel, errorClassLabel, retryLabel, statusLabel, statusTone, taskLabel, tierLabel, windowLabel } from '../api/labels';
import type { InferenceAttemptRow, RequestFilters } from '../api/types';

const startedAt = (iso: string) => new Date(iso).toLocaleTimeString('en-GB');

function providerName(row: InferenceAttemptRow, directory: ReadonlyMap<string, ProviderEntry>): string {
  return (row.connectionId ? directory.get(row.connectionId)?.name : null) ?? row.provider;
}

export interface AttemptsTabProps {
  filters: RequestFilters;
  windowValue: string;
  showTenant: boolean;
  filtered: boolean;
  directory: ReadonlyMap<string, ProviderEntry>;
  onOpen: (row: InferenceAttemptRow) => void;
  onClear: () => void;
}

/**
 * Every try at a model, newest first (TASK-1166 L3). The shared filters match the attempt itself: the
 * Tier filter is the attempt's chain position and Status is how the attempt ended. Ids, names and
 * numbers only, like the request list.
 */
export function AttemptsTab({ filters, windowValue, showTenant, filtered, directory, onOpen, onClear }: AttemptsTabProps) {
  const attempts = useInferenceAttempts(filters);
  const rows = attempts.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <section aria-label="Attempts" className="bg-card flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <h2 className="text-sm font-medium">
          Attempts{rows.length > 0 ? ` (${rows.length}${attempts.hasNextPage ? '+' : ''})` : ''}
          <span className="text-muted-foreground ml-2 text-xs font-normal">newest first · each try at a model, retries included</span>
        </h2>
        <span className="text-muted-foreground text-xs">Time: {windowLabel(windowValue)}</span>
      </div>
      {attempts.isPending ? (
        <div role="status" aria-label="Loading attempts" className="flex flex-col gap-2">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-11 w-full" />
          ))}
        </div>
      ) : attempts.error ? (
        <div role="alert" className="border-destructive/40 flex flex-col items-start gap-2 rounded-md border p-4">
          <p className="font-medium">Attempts could not load</p>
          <p className="text-muted-foreground text-sm">{attempts.error.message}</p>
          <Button size="sm" variant="outline" onClick={() => void attempts.refetch()}>
            Try again
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={IconListDetails}
          title={filtered ? 'No attempts match these filters' : 'No attempts in this time range'}
          description={filtered ? 'The filters stay visible so they can be changed.' : 'Attempts show here when an agent or workflow calls a model.'}
          action={
            filtered ? (
              <Button variant="outline" onClick={onClear}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <div className="overflow-x-auto">
            <Table aria-label="Inference attempts">
              <TableHeader>
                <TableRow>
                  <TableHead>Request</TableHead>
                  {showTenant ? <TableHead>Tenant</TableHead> : null}
                  <TableHead>Agent and task</TableHead>
                  <TableHead>Model</TableHead>
                  <TableHead>Tier</TableHead>
                  <TableHead>Try</TableHead>
                  <TableHead className="text-right">Latency</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Error</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={`${row.tenantId}:${row.id}`}>
                    <TableCell>
                      <div className="flex flex-col">
                        <Button
                          variant="link"
                          className="h-auto justify-start p-0 font-mono text-xs"
                          onClick={() => onOpen(row)}
                          aria-label={`Open request ${row.requestId}`}
                        >
                          {row.requestId}
                        </Button>
                        <span className="text-muted-foreground text-xs" title={row.startedAt}>
                          {startedAt(row.startedAt)}
                        </span>
                      </div>
                    </TableCell>
                    {showTenant ? <TableCell>{row.tenantName ?? row.tenantId}</TableCell> : null}
                    <TableCell>
                      <div className="flex flex-col">
                        <span className={row.agentSlug ? 'font-mono text-sm' : 'text-muted-foreground'}>{agentLabel(row.agentSlug)}</span>
                        <span className="text-muted-foreground text-xs">
                          {taskLabel(row.service)} · {row.operation}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-mono text-sm">{row.model ?? '—'}</span>
                        <span className="text-muted-foreground text-xs">{providerName(row, directory)}</span>
                      </div>
                    </TableCell>
                    <TableCell>{tierLabel(row.candidateKind)}</TableCell>
                    <TableCell>{retryLabel(row.attempt)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatLatency(row.totalMs)}</TableCell>
                    <TableCell>
                      <StatusBadge tone={statusTone(row.status)}>{statusLabel(row.status)}</StatusBadge>
                    </TableCell>
                    <TableCell>
                      {row.status === 'ok' ? <span className="text-muted-foreground">{'—'}</span> : errorClassLabel(row.errorClass, row.httpStatus)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center justify-between gap-2 px-1 text-xs">
            <span className="text-muted-foreground">{pluralize(rows.length, 'attempt')} loaded</span>
            {attempts.hasNextPage ? (
              <Button size="sm" variant="outline" onClick={() => void attempts.fetchNextPage()} disabled={attempts.isFetchingNextPage}>
                {attempts.isFetchingNextPage ? <Spinner /> : null}
                Load more
              </Button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
