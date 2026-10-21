'use client';

/**
 * TASK-1080 F-06 — "Recent test runs": this workflow's latest sandbox runs (any version), newest
 * first. Opening one replays its trace from the start in every panel of the Test tab, so a run
 * started earlier — or by another admin — can be debugged here without starting a new one.
 */
import { IconHistory } from '@tabler/icons-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Skeleton,
} from '@arcaai/ui';
import { formatRelativeTime } from '@/shared/format';
import type { RecentTestRun } from '../../api/run-actions';

const STATUS_LABEL: Record<string, string> = {
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
  CANCELED: 'Cancelled',
  TIMED_OUT: 'Timed out',
};

export function RecentRunsMenu({
  runs,
  loading,
  failed,
  currentRunId,
  onOpen,
}: {
  runs: readonly RecentTestRun[];
  loading: boolean;
  failed: boolean;
  currentRunId: string | null;
  onOpen: (runId: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <IconHistory aria-hidden="true" />
          Recent test runs
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
        <DropdownMenuLabel>Open a recent test run</DropdownMenuLabel>
        {loading ? (
          <div className="flex flex-col gap-1.5 p-2" aria-hidden="true">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : failed ? (
          <DropdownMenuItem disabled>The recent runs could not be read.</DropdownMenuItem>
        ) : runs.length === 0 ? (
          <DropdownMenuItem disabled>No test runs yet.</DropdownMenuItem>
        ) : (
          runs.map((run) => (
            <DropdownMenuItem key={run.runId} onSelect={() => onOpen(run.runId)} disabled={run.runId === currentRunId}>
              <span className="flex min-w-0 flex-col">
                <span>
                  {STATUS_LABEL[run.status] ?? run.status} · v{run.workflowVersionNumber}
                  {run.runId === currentRunId ? ' · showing' : ''}
                </span>
                <span className="text-muted-foreground text-xs">{formatRelativeTime(run.startedAt)}</span>
              </span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
