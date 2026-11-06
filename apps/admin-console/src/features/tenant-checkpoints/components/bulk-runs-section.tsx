'use client';

import { useState } from 'react';
import { IconArchive, IconPlayerPlay } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Switch } from '@arcaai/ui/components/shadcn/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { formatDateTime, formatRelativeTime } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useBulkRuns, useStartBulkRun } from '../api/hooks';
import { isBulkItemSkipped, type BulkRun } from '../api/types';
import { BulkRunDrawer, BulkRunStatusBadge } from './bulk-run-drawer';

const BUSY_MESSAGE = 'A run is already in progress. Wait for it to finish, then start another.';

function outcomeCounts(run: BulkRun) {
  const skipped = run.items.filter(isBulkItemSkipped).length;
  const failed = run.items.filter((item) => item.status === 'FAILED').length;
  return { total: run.items.length, skipped, failed };
}

function StartRunDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const start = useStartBulkRun();
  const [includesMedia, setIncludesMedia] = useState(true);
  const [error, setError] = useState<string | null>(null);

  function handleOpenChange(next: boolean) {
    if (!next) {
      setIncludesMedia(true);
      setError(null);
      start.reset();
    }
    onOpenChange(next);
  }

  function handleConfirm() {
    setError(null);
    start.mutate(
      { includesMedia },
      {
        onSuccess: (started) => {
          toast.success(`Run started: ${started.queued} queued, ${started.skipped} skipped`);
          handleOpenChange(false);
        },
        onError: (mutationError) => {
          setError(mutationError instanceof GatewayError && mutationError.status === 409 ? BUSY_MESSAGE : mutationError.message);
        },
      },
    );
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={handleOpenChange}
      title="Checkpoint all tenants"
      description="Queues one checkpoint for every tenant except SYSTEM. Exports run one at a time, so a large deployment takes a while. A tenant that is busy is skipped and recorded."
      confirmLabel="Start run"
      isPending={start.isPending}
      onConfirm={handleConfirm}
      body={
        <div className="flex flex-col gap-3">
          <div className="flex items-start gap-3 rounded-md border p-3">
            <Switch id="bulk-include-media" checked={includesMedia} onCheckedChange={setIncludesMedia} disabled={start.isPending} className="mt-0.5" />
            <div className="flex flex-col gap-1">
              <Label htmlFor="bulk-include-media">Include media</Label>
              <p className="text-muted-foreground text-xs">Adds audio and documents as well as database rows. This takes more time and storage.</p>
            </div>
          </div>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
        </div>
      }
    />
  );
}

function RunsTableSkeleton() {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-3">
      {Array.from({ length: 4 }, (_, index) => (
        <Skeleton key={index} className="h-9 w-full" />
      ))}
    </div>
  );
}

/** Section "Runs": start a checkpoint of every tenant, see recent runs and open one for its per-tenant outcome. */
export function BulkRunsSection() {
  const runs = useBulkRuns();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  return (
    <section aria-labelledby="bulk-runs-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="bulk-runs-heading" className="text-lg font-medium">
            Runs
          </h2>
          <p className="text-muted-foreground text-sm">Checkpoint every tenant before a deploy. The schedule starts runs of its own.</p>
        </div>
        <Button onClick={() => setConfirmOpen(true)}>
          <IconPlayerPlay aria-hidden />
          Checkpoint all tenants
        </Button>
      </div>
      {runs.isLoading ? (
        <RunsTableSkeleton />
      ) : runs.isError ? (
        <ErrorState title="Couldn’t load runs" error={runs.error} onRetry={() => void runs.refetch()} />
      ) : (runs.data ?? []).length === 0 ? (
        <EmptyState icon={IconArchive} title="No runs yet" description="Start a run to checkpoint every tenant, or wait for the schedule." />
      ) : (
        <Table aria-label="Recent runs">
          <TableHeader>
            <TableRow>
              <TableHead>Started</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Media</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Tenants</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(runs.data ?? []).map((run) => {
              const counts = outcomeCounts(run);
              return (
                <TableRow key={run.bulkRunId}>
                  <TableCell>
                    <Button variant="link" className="h-auto p-0" onClick={() => setSelectedRunId(run.bulkRunId)} title={formatDateTime(run.startedAt)}>
                      Run started {formatRelativeTime(run.startedAt)}
                    </Button>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">{run.kind === 'SCHEDULED' ? 'Scheduled' : 'Manual'}</Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{run.includesMedia ? 'With media' : 'No media'}</TableCell>
                  <TableCell>
                    <BulkRunStatusBadge status={run.status} />
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    {counts.total} tenants
                    {counts.skipped > 0 ? `, ${counts.skipped} skipped` : ''}
                    {counts.failed > 0 ? `, ${counts.failed} failed` : ''}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <StartRunDialog open={confirmOpen} onOpenChange={setConfirmOpen} />
      <BulkRunDrawer runId={selectedRunId} onClose={() => setSelectedRunId(null)} />
    </section>
  );
}
