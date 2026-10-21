'use client';

import { IconHistory } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatNumber } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useResidencyHistory } from '../api/history';
import type { ResidencyDevice, ResidencyHistoryEntry } from '../api/types';
import { deviceShortLabel } from './residency-display';
import { formatDurationMs, formatHistoryTime, historyActionLabel, historyActorLabel, historyOutcomeLabel } from './residency-history-display';

export interface ResidencyHistoryTabProps {
  /** The residency service the model runs on (`stt`, `nlp`, `lm-studio`, `tts`). */
  service: string;
  /** The key the service holds the model under (`modelRef` of the catalogue row). */
  modelKey: string;
  /** Names a `gpu<N>` in words when given; the raw id otherwise. */
  devices?: ResidencyDevice[];
  /** Gate the fetch to when the tab is shown (the History tab is only mounted while active). */
  enabled?: boolean;
}

function HistoryRow({ entry, devices }: { entry: ResidencyHistoryEntry; devices: ResidencyDevice[] }) {
  const when = formatHistoryTime(entry.at);
  const outcome = historyOutcomeLabel(entry.outcome);
  const device = entry.device ? deviceShortLabel(entry.device, devices) : null;
  return (
    <TableRow>
      <TableCell className="align-top whitespace-nowrap">
        <time dateTime={entry.at} title={when.absolute} className="block">
          {when.primary}
        </time>
        <span className="text-muted-foreground block text-xs">{when.absolute}</span>
      </TableCell>
      <TableCell className="align-top">
        <span className="block font-medium">{historyActionLabel(entry.action)}</span>
        {device ? <span className="text-muted-foreground block text-xs">on {device}</span> : null}
      </TableCell>
      <TableCell className="align-top">{historyActorLabel(entry.actor)}</TableCell>
      <TableCell className="max-w-72 align-top break-words whitespace-pre-wrap">
        {entry.reason ? <span className="block">{entry.reason}</span> : null}
        {entry.detail ? <span className="text-destructive block text-xs">{entry.detail}</span> : null}
        {!entry.reason && !entry.detail ? <span className="text-muted-foreground">—</span> : null}
      </TableCell>
      <TableCell className="align-top whitespace-nowrap">
        <Badge variant={outcome.tone}>{outcome.label}</Badge>
        {entry.durationMs !== null ? <span className="text-muted-foreground block text-xs">{formatDurationMs(entry.durationMs)}</span> : null}
      </TableCell>
    </TableRow>
  );
}

/**
 * TASK-1084 — what was done to this model's residency: loads, unloads, pins, policy changes, by whom, why and how it
 * ended. Read-only; reasons are shown exactly as the operator wrote them.
 */
export function ResidencyHistoryTab({ service, modelKey, devices = [], enabled = true }: ResidencyHistoryTabProps) {
  const history = useResidencyHistory(service, modelKey, enabled);

  if (history.isPending) {
    return (
      <div className="flex flex-col gap-3" aria-hidden>
        {[0, 1, 2, 3].map((row) => (
          <div key={row} className="flex items-center justify-between gap-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-5 w-16 rounded-full" />
          </div>
        ))}
      </div>
    );
  }

  if (history.error) {
    return <ErrorState title="Couldn’t load the history" error={history.error} onRetry={() => void history.refetch()} />;
  }

  const entries = history.data.pages.flatMap((page) => page.data);
  if (entries.length === 0) {
    return (
      <EmptyState
        icon={IconHistory}
        title="No history yet"
        description="Loads, unloads, pins and keep-policy changes for this model are recorded in the audit log and appear here."
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-md border">
        <Table aria-label="Residency history">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">When</TableHead>
              <TableHead scope="col">Action</TableHead>
              <TableHead scope="col">By</TableHead>
              <TableHead scope="col">Reason</TableHead>
              <TableHead scope="col">Result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) => (
              <HistoryRow key={entry.id} entry={entry} devices={devices} />
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground text-xs">
          {formatNumber(entries.length)} {entries.length === 1 ? 'entry' : 'entries'}
          {history.hasNextPage ? ' so far' : ''}
        </p>
        {history.hasNextPage ? (
          <Button size="sm" variant="outline" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
            {history.isFetchingNextPage ? <Spinner /> : null}
            Load more
          </Button>
        ) : null}
      </div>
    </div>
  );
}
