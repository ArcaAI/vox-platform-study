'use client';

import { useState } from 'react';
import { IconHistory } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { formatDateTime } from '@/shared/format';
import { formatCostEstimate, formatLatency } from '@/shared/run-metrics';
import { useAgentRuns } from '../api/hooks';
import { AGENT_RUN_STATUSES, type AgentRunHistoryFilters, type AgentRunHistoryItem, type AgentRunKind, type AgentRunStatus } from '../api/types';
import { AgentRunDetailView } from './agent-run-detail';
import { AgentRunGuardrailBadge, AgentRunStatusBadge, agentRunStatusLabel, callerLabel, tokensLabel } from './agent-run-labels';

export interface AgentRunsTabProps {
  slug: string;
  /** The run the deep link (`?tab=runs&run=<id>`) names; `null` shows the list. */
  runId: string | null;
  /** Told when a run is opened or closed, so the screen keeps `?run=` in the URL. */
  onRunChange: (runId: string | null) => void;
}

/**
 * TASK-1086 — the agent drawer's Runs tab: every run of this lineage in the tenant (the async run
 * resource AND every synchronous invocation, test or real), newest first. A row carries no input or
 * output; opening one shows them masked, with an audited Reveal.
 */
export function AgentRunsTab({ slug, runId, onRunChange }: AgentRunsTabProps) {
  if (runId) return <AgentRunDetailView slug={slug} runId={runId} onBack={() => onRunChange(null)} />;
  return <AgentRunsList slug={slug} onOpen={(id) => onRunChange(id)} />;
}

function AgentRunsList({ slug, onOpen }: { slug: string; onOpen: (runId: string) => void }) {
  const [filters, setFilters] = useState<AgentRunHistoryFilters>({});
  const runs = useAgentRuns(slug, filters);
  const rows = runs.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="agent-runs-status">Status</Label>
          <NativeSelect
            id="agent-runs-status"
            value={filters.status ?? ''}
            onChange={(event) => setFilters((previous) => ({ ...previous, status: (event.target.value || undefined) as AgentRunStatus | undefined }))}
          >
            <NativeSelectOption value="">All statuses</NativeSelectOption>
            {AGENT_RUN_STATUSES.map((status) => (
              <NativeSelectOption key={status} value={status}>
                {agentRunStatusLabel(status)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="agent-runs-kind">Kind</Label>
          <NativeSelect
            id="agent-runs-kind"
            value={filters.kind ?? ''}
            onChange={(event) => setFilters((previous) => ({ ...previous, kind: (event.target.value || undefined) as AgentRunKind | undefined }))}
          >
            <NativeSelectOption value="">Test and real</NativeSelectOption>
            <NativeSelectOption value="real">Real runs</NativeSelectOption>
            <NativeSelectOption value="test">Test runs</NativeSelectOption>
          </NativeSelect>
        </div>
        <p className="text-sm text-muted-foreground">Inputs and outputs are hidden here; open a run to see them.</p>
      </div>

      {runs.isPending ? (
        <RunsSkeleton />
      ) : runs.isError ? (
        <p role="alert" className="text-sm text-destructive">
          The run history could not be loaded. Try again in a moment.
        </p>
      ) : rows.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconHistory aria-hidden />
            </EmptyMedia>
            <EmptyTitle>No runs yet</EmptyTitle>
            <EmptyDescription>
              {filters.status || filters.kind
                ? 'No run matches these filters.'
                : 'Runs appear here once the agent is called — by an integration, a workflow’s caller, or the Test run tab.'}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <h3 className="text-sm font-medium">
            Runs ({rows.length}
            {runs.hasNextPage ? '+' : ''})
          </h3>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Started</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Latency</TableHead>
                <TableHead>Tokens</TableHead>
                <TableHead className="text-right">Cost (est.)</TableHead>
                <TableHead>Guardrail</TableHead>
                <TableHead>Caller</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <RunRow key={row.runId} row={row} onOpen={onOpen} />
              ))}
            </TableBody>
          </Table>
          {runs.hasNextPage ? (
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                aria-label="Load more runs"
                disabled={runs.isFetchingNextPage}
                onClick={() => void runs.fetchNextPage()}
              >
                {runs.isFetchingNextPage ? <Spinner aria-hidden /> : null}
                Load more
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

function RunRow({ row, onOpen }: { row: AgentRunHistoryItem; onOpen: (runId: string) => void }) {
  return (
    <TableRow className="cursor-pointer" onClick={() => onOpen(row.runId)}>
      <TableCell>
        <button
          type="button"
          className="rounded-sm text-left underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={`Open run ${row.runId}`}
          onClick={(event) => {
            event.stopPropagation();
            onOpen(row.runId);
          }}
        >
          {formatDateTime(row.at)}
        </button>
      </TableCell>
      <TableCell>
        <Badge variant={row.kind === 'test' ? 'secondary' : 'outline'}>{row.kind === 'test' ? 'Test' : 'Real'}</Badge>
      </TableCell>
      <TableCell className="font-mono text-xs">v{row.versionNumber}</TableCell>
      <TableCell>
        <div className="flex flex-col gap-0.5">
          <AgentRunStatusBadge status={row.status} />
          {row.errorCode ? <span className="font-mono text-xs text-muted-foreground">{row.errorCode}</span> : null}
        </div>
      </TableCell>
      <TableCell className="text-right tabular-nums">{formatLatency(row.latencyMs)}</TableCell>
      <TableCell className="tabular-nums">{tokensLabel(row.tokens)}</TableCell>
      <TableCell className="text-right tabular-nums">{formatCostEstimate(row.costEstimate)}</TableCell>
      <TableCell>
        <AgentRunGuardrailBadge outcome={row.guardrailOutcome} />
      </TableCell>
      <TableCell className="max-w-40 truncate" title={row.caller?.id}>
        {callerLabel(row.caller)}
      </TableCell>
    </TableRow>
  );
}

function RunsSkeleton() {
  return (
    <div className="flex flex-col gap-2" aria-hidden>
      <Skeleton className="h-4 w-24" />
      {Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} className="h-9 w-full" />
      ))}
    </div>
  );
}
