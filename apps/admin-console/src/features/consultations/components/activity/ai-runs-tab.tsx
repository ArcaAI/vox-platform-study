'use client';

import { useMemo, type ReactNode } from 'react';
import { IconFilterOff, IconRobot } from '@tabler/icons-react';
import type { ActivityItemEntry, RunSummary } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { cx } from '@/shared/cx';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { AI_RUN_KINDS, useConsultationActivity } from '../../api';
import { RunFilterBar, runFilterOptions, serverRunFilters, type ActivityFilterState } from './activity-filters';
import { formatDuration, formatRunCost, formatTokenPair, kindLabel } from './activity-format';
import { TimelineSkeleton } from './activity-states';

export type RunFilterState = Pick<ActivityFilterState, 'agent' | 'node' | 'outcome' | 'stop'>;

/** OD-2 — ASR output is a transcript, never an AI run (a belt for a gateway that still sends it). */
const NOT_AI_RUN_KINDS: ReadonlySet<string> = new Set(['TRANSCRIPT_SEGMENT', 'FULL_TRANSCRIPT', 'RECORDING']);

type RunRow = ActivityItemEntry & { run: RunSummary };

/** Grid columns from the container's `@3xl` up; below that each run is a stacked card. */
const COLUMNS =
  '@3xl:grid @3xl:grid-cols-[minmax(8rem,1.3fr)_minmax(6rem,1fr)_minmax(6rem,1fr)_minmax(7rem,1fr)_minmax(6rem,1fr)_4.5rem_6.5rem_5rem] @3xl:items-center @3xl:gap-3';

const HEADERS = ['Produced', 'Node', 'Agent', 'Model', 'Outcome', 'Took', 'Tokens in/out', 'Cost'] as const;

/** One cell: its column name is visible on the narrow card and screen-reader-only in the grid. */
function Cell({ label, children, className }: { label: (typeof HEADERS)[number]; children: ReactNode; className?: string }) {
  return (
    <span className={cx('flex min-w-0 items-baseline gap-1.5 @3xl:block', className)}>
      <span className="text-muted-foreground shrink-0 text-xs @3xl:sr-only">{label}</span>
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

function RunRowButton({ row, selected, onSelect }: { row: RunRow; selected: boolean; onSelect: (entry: ActivityItemEntry) => void }) {
  const { run } = row;
  return (
    <button
      type="button"
      data-item-id={row.id}
      aria-pressed={selected}
      onClick={() => onSelect(row)}
      className={cx(
        'hover:bg-accent aria-pressed:border-l-primary aria-pressed:bg-accent/50 focus-visible:ring-ring flex min-h-11 w-full flex-col gap-1 border-l-2 border-l-transparent px-3 py-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset motion-reduce:transition-none',
        COLUMNS,
      )}
    >
      <Cell label="Produced">
        <span className="font-medium">{kindLabel(row.kind)}</span>
        {row.encounterSeq !== null ? <span className="text-muted-foreground"> {`· E${row.encounterSeq}`}</span> : null}
      </Cell>
      <Cell label="Node">{run.nodeLabel ?? run.nodeId ?? '—'}</Cell>
      <Cell label="Agent">
        <span className="font-mono text-xs">{run.agentSlug || '—'}</span>
      </Cell>
      <Cell label="Model">
        <span className="font-mono text-xs">{run.model || '—'}</span>
      </Cell>
      <Cell label="Outcome">
        {run.outcome ?? '—'}
        {run.stopReason ? <span className="text-muted-foreground font-mono text-xs"> {run.stopReason}</span> : null}
      </Cell>
      <Cell label="Took" className="tabular-nums">
        {formatDuration(run.durationMs)}
      </Cell>
      <Cell label="Tokens in/out" className="tabular-nums">
        {formatTokenPair(run.tokensIn, run.tokensOut)}
      </Cell>
      <Cell label="Cost" className="tabular-nums">
        {formatRunCost(run.costMicros)}
      </Cell>
    </button>
  );
}

/**
 * TASK-1079 C1 (OD-1) — AI runs as their own tab: one row per AI-produced item with the run behind it
 * (node, agent, model, outcome / stop reason, time, tokens, cost), narrowed server-side by agent /
 * node / outcome / stop reason. ASR transcript output is not an AI run (OD-2). Selecting a run opens
 * the produced item's detail on its "AI run" tab.
 */
export function AiRunsTab({
  consultationId,
  filters,
  onFiltersChange,
  selectedItemId,
  onSelect,
}: {
  consultationId: string;
  filters: RunFilterState;
  onFiltersChange: (next: Partial<RunFilterState>) => void;
  selectedItemId: string | null;
  onSelect: (entry: ActivityItemEntry) => void;
}) {
  const feed = useConsultationActivity(consultationId, serverRunFilters(filters, AI_RUN_KINDS));
  const rows = useMemo(
    () =>
      (feed.data?.pages ?? [])
        .flatMap((page) => page.items)
        .filter((entry): entry is RunRow => entry.entryType === 'item' && !!entry.run && !NOT_AI_RUN_KINDS.has(entry.kind)),
    [feed.data],
  );
  const options = useMemo(() => runFilterOptions(rows, filters), [rows, filters]);
  const filtered = Boolean(filters.agent || filters.node || filters.outcome || filters.stop);

  let body: ReactNode;
  if (feed.isPending) {
    body = <TimelineSkeleton rows={5} label="Loading AI runs" />;
  } else if (feed.isError) {
    body = <ErrorState title={'Couldn’t load the AI runs'} error={feed.error} onRetry={() => void feed.refetch()} />;
  } else if (rows.length === 0) {
    body = filtered ? (
      <EmptyState
        icon={IconFilterOff}
        title="No runs match these filters"
        action={
          <Button type="button" variant="outline" onClick={() => onFiltersChange({ agent: null, node: null, outcome: null, stop: null })}>
            <IconFilterOff aria-hidden />
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={IconRobot}
        title="No AI runs yet"
        description="Runs appear here once a workflow step writes a note, pre-summary or other item."
      />
    );
  } else {
    body = (
      <div className="@container flex min-h-0 flex-col gap-2">
        <div className="bg-card min-h-0 overflow-y-auto rounded-md border">
          <div aria-hidden className={cx('text-muted-foreground bg-muted/50 hidden border-b px-3 py-1.5 text-xs font-semibold', COLUMNS)}>
            {HEADERS.map((header) => (
              <span key={header}>{header}</span>
            ))}
          </div>
          <ul aria-label={`AI runs (${rows.length}${feed.hasNextPage ? '+' : ''})`} data-slot="run-list" className="divide-y">
            {rows.map((row) => (
              <li key={row.id}>
                <RunRowButton row={row} selected={selectedItemId === row.id} onSelect={onSelect} />
              </li>
            ))}
          </ul>
        </div>
        {feed.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-center"
            disabled={feed.isFetchingNextPage}
            onClick={() => void feed.fetchNextPage()}
          >
            Load more
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {feed.isSuccess || filtered ? (
        <RunFilterBar state={filters} onChange={onFiltersChange} agents={options.agents} nodes={options.nodes} stopReasons={options.stops} />
      ) : null}
      {body}
    </div>
  );
}
