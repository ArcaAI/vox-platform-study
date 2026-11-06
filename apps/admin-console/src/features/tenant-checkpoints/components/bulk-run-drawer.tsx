'use client';

import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { formatBytes, formatDateTime } from '@/shared/format';
import { ErrorState } from '@/shared/state/error-state';
import { useBulkRun } from '../api/hooks';
import { isBulkItemSkipped, type BulkRunItem, type BulkRunStatus } from '../api/types';

const RUN_STATUS_LABELS: Record<BulkRunStatus, string> = {
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  COMPLETED_WITH_FAILURES: 'Completed with failures',
};

export function BulkRunStatusBadge({ status }: { status: BulkRunStatus }) {
  if (status === 'COMPLETED') return <Badge>{RUN_STATUS_LABELS.COMPLETED}</Badge>;
  if (status === 'COMPLETED_WITH_FAILURES') return <Badge variant="destructive">{RUN_STATUS_LABELS.COMPLETED_WITH_FAILURES}</Badge>;
  return <Badge variant="secondary">{RUN_STATUS_LABELS.RUNNING}</Badge>;
}

/** A skipped tenant is not a failure: the badge is neutral and the reason is stated. */
function ItemOutcome({ item }: { item: BulkRunItem }) {
  if (isBulkItemSkipped(item)) return <Badge variant="outline">Skipped</Badge>;
  if (item.status === 'READY') return <Badge>Ready</Badge>;
  if (item.status === 'FAILED') return <Badge variant="destructive">Failed</Badge>;
  if (item.status === 'CANCELLED') return <Badge variant="outline">Cancelled</Badge>;
  return <Badge variant="secondary">{item.status.charAt(0) + item.status.slice(1).toLowerCase()}</Badge>;
}

function ItemDetail({ item }: { item: BulkRunItem }) {
  if (isBulkItemSkipped(item)) {
    return (
      <span className="text-muted-foreground">
        An export or restore was already running (<span className="font-mono">{item.failureReason}</span>)
      </span>
    );
  }
  if (item.failureReason) return <span className="text-destructive font-mono text-xs">{item.failureReason}</span>;
  if (item.sizeBytes !== null) return <span className="text-muted-foreground tabular-nums">{formatBytes(Number(item.sizeBytes))}</span>;
  return <span className="text-muted-foreground">—</span>;
}

/** Per-tenant outcome of one run. Polls while the run is still RUNNING. */
export function BulkRunDrawer({ runId, onClose }: { runId: string | null; onClose: () => void }) {
  const run = useBulkRun(runId);
  const data = run.data;

  return (
    <DetailDrawer
      open={runId !== null}
      onOpenChange={(open) => !open && onClose()}
      title="Run details"
      badges={data ? <BulkRunStatusBadge status={data.status} /> : null}
      meta={data ? <span>Started {formatDateTime(data.startedAt)}</span> : null}
    >
      {run.isError ? (
        <ErrorState title="Couldn’t load this run" error={run.error} onRetry={() => void run.refetch()} />
      ) : data ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tenant</TableHead>
              <TableHead>Outcome</TableHead>
              <TableHead>Detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.items.map((item) => (
              <TableRow key={item.checkpointId}>
                <TableCell className="font-medium">{item.tenantName ?? item.tenantId}</TableCell>
                <TableCell>
                  <ItemOutcome item={item} />
                </TableCell>
                <TableCell>
                  <ItemDetail item={item} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 5 }, (_, index) => (
            <Skeleton key={index} className="h-9 w-full" />
          ))}
        </div>
      )}
    </DetailDrawer>
  );
}
