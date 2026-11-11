'use client';

import { IconHistory } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useVllmPlacement } from '../../api/hooks';
import { useOperationsFeed } from '../../api/operations';
import type { ResidencyHistoryEntry, VllmPlacementRequest } from '../../api/types';
import { formatHistoryTime, historyActionLabel, historyActorLabel, historyOutcomeLabel } from '../residency-history-display';
import { VllmPlacementStepper } from '../vllm-placement-status';

const IN_FLIGHT = new Set(['requested', 'committed', 'merged', 'synced']);

/** Actions beyond the per-model audit set (the gateway's history mapping, TASK-1178): placement — which carries new
 *  instances, removals and replica changes — pools and autoscale. */
const FEED_ACTION_LABEL: Record<string, string> = {
  'model-residency.autoscale.update': 'Autoscale policy',
  'model-residency.vllm.placement.apply': 'Placement change',
  'model-residency.vllm.pool.upsert': 'Pool changed',
  'model-residency.vllm.pool.delete': 'Pool removed',
};

function actionLabel(action: string): string {
  return FEED_ACTION_LABEL[action] ?? historyActionLabel(action);
}

/** Pool-level operations name the pool in `device` (gateway history mapping). */
const POOL_ACTION = /^model-residency\.(vllm|autoscale)\./;

function targetLabel(entry: ResidencyHistoryEntry): string {
  if (POOL_ACTION.test(entry.action) && entry.device) return `vLLM · ${entry.device}`;
  const parts = [entry.modelKey, entry.service].filter(Boolean);
  const text = parts.join(' · ');
  return entry.device ? `${text || '—'} on ${entry.device}` : text || '—';
}

function LinkCell({ entry, request }: { entry: ResidencyHistoryEntry; request: VllmPlacementRequest | null }) {
  if (request && entry.operationId === request.requestId && request.mergeRequestUrl) {
    return (
      <a href={request.mergeRequestUrl} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">
        MR !{request.mergeRequestIid}
      </a>
    );
  }
  return entry.operationId ? <span className="font-mono text-xs">{entry.operationId}</span> : <span className="text-muted-foreground">—</span>;
}

function Skeletons() {
  return (
    <div className="flex flex-col gap-3" aria-hidden data-slot="operations-skeleton">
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

/** TASK-1178 AC-11 — what is changing now (placement stepper) and everything that changed (audit feed). */
export function OperationsTab() {
  const placement = useVllmPlacement();
  const feed = useOperationsFeed();
  const request = placement.data?.request ?? null;
  const inFlight = request && IN_FLIGHT.has(request.status) ? request : null;
  const entries = feed.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <section aria-label="Operations" className="flex flex-col gap-6" data-slot="operations-tab">
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">In progress</h3>
        {placement.isPending ? (
          <Skeleton className="h-16" />
        ) : inFlight ? (
          <Card className="flex flex-col gap-3 p-4">
            <p className="text-sm">
              Placement request <span className="font-mono">{inFlight.requestId}</span>
              {inFlight.reason ? <span className="text-muted-foreground"> — {inFlight.reason}</span> : null}
            </p>
            <VllmPlacementStepper request={inFlight} />
            {inFlight.mergeRequestUrl ? (
              <a href={inFlight.mergeRequestUrl} target="_blank" rel="noreferrer" className="w-fit text-sm font-medium underline underline-offset-2">
                Merge request !{inFlight.mergeRequestIid}
              </a>
            ) : null}
          </Card>
        ) : (
          <p className="text-muted-foreground text-sm">Nothing in progress.</p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">History</h3>
        {feed.isPending ? (
          <Skeletons />
        ) : feed.error ? (
          <ErrorState title="Couldn’t load the history" error={feed.error} onRetry={() => void feed.refetch()} />
        ) : entries.length === 0 ? (
          <EmptyState icon={IconHistory} title="No operations yet" description="Loads, unloads, scaling and policy changes appear here." />
        ) : (
          <>
            <Card className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Target</TableHead>
                    <TableHead>By</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead>Result</TableHead>
                    <TableHead>Link</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((entry) => {
                    const when = formatHistoryTime(entry.at);
                    const outcome = historyOutcomeLabel(entry.outcome);
                    return (
                      <TableRow key={entry.id}>
                        <TableCell className="align-top whitespace-nowrap">
                          <time dateTime={entry.at} title={when.absolute}>
                            {when.primary}
                          </time>
                        </TableCell>
                        <TableCell className="align-top font-medium">{actionLabel(entry.action)}</TableCell>
                        <TableCell className="align-top">{targetLabel(entry)}</TableCell>
                        <TableCell className="align-top">{historyActorLabel(entry.actor)}</TableCell>
                        <TableCell className="max-w-72 align-top break-words whitespace-pre-wrap">
                          {entry.reason ?? <span className="text-muted-foreground">—</span>}
                          {entry.detail ? <span className="text-destructive block text-xs">{entry.detail}</span> : null}
                        </TableCell>
                        <TableCell className="align-top whitespace-nowrap">
                          <Badge variant={outcome.tone}>{outcome.label}</Badge>
                        </TableCell>
                        <TableCell className="align-top">
                          <LinkCell entry={entry} request={request} />
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Card>
            {feed.hasNextPage ? (
              <Button variant="outline" size="sm" className="w-fit" disabled={feed.isFetchingNextPage} onClick={() => void feed.fetchNextPage()}>
                Load more
              </Button>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
