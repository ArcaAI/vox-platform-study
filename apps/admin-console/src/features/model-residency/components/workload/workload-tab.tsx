'use client';

import { useState } from 'react';
import { IconChartBar } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@arcaai/ui/components/shadcn/table';
import { ToggleGroup, ToggleGroupItem } from '@arcaai/ui/components/shadcn/toggle-group';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@arcaai/ui/components/shadcn/tooltip';
import { formatDurationMs, formatNumber } from '@/shared/format';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useWorkloadBreakdown } from '../../api/workload';
import type { WorkloadBreakdownResponse, WorkloadGroup, WorkloadGroupBy, WorkloadMeasure } from '../../api/workspace-types';

const GROUP_BY: Array<{ value: WorkloadGroupBy; label: string }> = [
  { value: 'service', label: 'Service' },
  { value: 'model', label: 'Model' },
  { value: 'operation', label: 'Task' },
  { value: 'tenant', label: 'Tenant' },
];
const MEASURES: Array<{ value: WorkloadMeasure; label: string }> = [
  { value: 'requests', label: 'Requests' },
  { value: 'gpuSeconds', label: 'GPU time' },
  { value: 'failures', label: 'Failures' },
];
const WINDOWS: Array<{ value: number; label: string }> = [
  { value: 24, label: '24 h' },
  { value: 72, label: '3 days' },
  { value: 168, label: '7 days' },
];
const SERIES_VARS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)'];
const OTHER_COLOR = 'var(--muted-foreground)';
const REMOTE_LABEL = 'Remote — no HOPE GPU';
const ESTIMATE_HINT = 'Upper bound under batching';
const HOUR_MS = 3_600_000;

function formatGpuTime(seconds: number | null): string {
  if (seconds === null) return '—';
  const hours = seconds / 3600;
  return hours >= 1 ? `${Number(hours.toFixed(1))} h` : `${Math.round(seconds / 60)} min`;
}

function EstimatedBadge() {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" tabIndex={0} aria-label={`Estimated — ${ESTIMATE_HINT.toLowerCase()}`}>
            Estimated
          </Badge>
        </TooltipTrigger>
        <TooltipContent>{ESTIMATE_HINT}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted-foreground text-xs">{label}</span>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        aria-label={label}
        value={String(value)}
        onValueChange={(next) => {
          const match = options.find((option) => String(option.value) === next);
          if (match) onChange(match.value);
        }}
      >
        {options.map((option) => (
          <ToggleGroupItem key={String(option.value)} value={String(option.value)}>
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

function Kpi({ label, value, badge }: { label: string; value: string; badge?: boolean }) {
  return (
    <Card className="flex flex-col gap-1 p-4" data-slot="workload-kpi">
      <span className="text-muted-foreground flex items-center gap-2 text-xs">
        {label}
        {badge ? <EstimatedBadge /> : null}
      </span>
      <span className="font-mono text-2xl tabular-nums">{value}</span>
    </Card>
  );
}

interface Series {
  key: string;
  label: string;
  color: string;
  values: Map<string, number>;
}

/** Top 5 groups by the plotted value, everything else (groups 6–8 and `other`) folded into one "Other" series. */
function buildSeries(data: WorkloadBreakdownResponse, metric: 'requests' | 'gpuSeconds'): { series: Series[]; starts: string[] } {
  const pick = (group: Pick<WorkloadGroup, 'buckets'>) => {
    const map = new Map<string, number>();
    for (const bucket of group.buckets) map.set(bucket.bucketStart, bucket[metric] ?? 0);
    return map;
  };
  const total = (map: Map<string, number>) => [...map.values()].reduce((a, b) => a + b, 0);
  const ranked = data.groups.map((group) => ({ key: group.key, label: group.label, values: pick(group) })).sort((a, b) => total(b.values) - total(a.values));
  const top = ranked.slice(0, 5);
  const rest = [...ranked.slice(5).map((entry) => entry.values), ...(data.other ? [pick(data.other)] : [])];
  const series: Series[] = top.map((entry, index) => ({ ...entry, color: SERIES_VARS[index] }));
  if (rest.length > 0) {
    const merged = new Map<string, number>();
    for (const map of rest) for (const [start, value] of map) merged.set(start, (merged.get(start) ?? 0) + value);
    if (total(merged) > 0) series.push({ key: '__other', label: 'Other', color: OTHER_COLOR, values: merged });
  }
  const starts = [...new Set(series.flatMap((entry) => [...entry.values.keys()]))].sort();
  return { series, starts };
}

function StackedChart({ data, metric }: { data: WorkloadBreakdownResponse; metric: 'requests' | 'gpuSeconds' }) {
  const { series, starts } = buildSeries(data, metric);
  const columnTotals = starts.map((start) => series.reduce((sum, entry) => sum + (entry.values.get(start) ?? 0), 0));
  const max = Math.max(1, ...columnTotals);
  const unit = metric === 'requests' ? 'requests' : 'GPU seconds';
  if (starts.length === 0) return <p className="text-muted-foreground text-sm">No hourly data in this window.</p>;
  return (
    <div className="flex flex-col gap-3">
      <div role="img" aria-label={`Stacked ${unit} per bucket, top groups and Other`} className="flex h-40 items-end gap-0.5">
        {starts.map((start, column) => (
          <div
            key={start}
            data-slot="workload-bucket"
            className="flex h-full min-w-1 flex-1 flex-col-reverse"
            title={`${new Date(start).toLocaleString()} — ${formatNumber(columnTotals[column])} ${unit}`}
          >
            {series.map((entry) => {
              const value = entry.values.get(start) ?? 0;
              return value > 0 ? <div key={entry.key} style={{ height: `${(value / max) * 100}%`, backgroundColor: entry.color }} /> : null;
            })}
          </div>
        ))}
      </div>
      <ul aria-label="Chart legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {series.map((entry) => (
          <li key={entry.key} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-sm" style={{ backgroundColor: entry.color }} />
            {entry.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ShareBar({ pct }: { pct: number | null }) {
  if (pct === null) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="flex items-center gap-2">
      <span aria-hidden className="bg-muted h-1.5 w-20 overflow-hidden rounded-full">
        <span className="bg-foreground/70 block h-full" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      </span>
      <span className="font-mono text-xs tabular-nums">{pct.toFixed(1)}%</span>
    </span>
  );
}

function GroupRow({ group, requestsTotal, name }: { group: Omit<WorkloadGroup, 'key'>; requestsTotal: number; name: string }) {
  const share = requestsTotal > 0 ? (group.requests / requestsTotal) * 100 : 0;
  return (
    <TableRow>
      <TableCell className="font-medium">{name}</TableCell>
      <TableCell className="text-right font-mono tabular-nums">{formatNumber(group.requests)}</TableCell>
      <TableCell>
        <ShareBar pct={share} />
      </TableCell>
      <TableCell className="text-right">
        {group.remote || group.gpuSeconds === null ? (
          <span className="text-muted-foreground text-xs">{REMOTE_LABEL}</span>
        ) : (
          <span className="font-mono tabular-nums">{formatGpuTime(group.gpuSeconds)}</span>
        )}
      </TableCell>
      <TableCell>
        <ShareBar pct={group.gpuSharePct} />
      </TableCell>
      <TableCell className="text-right font-mono tabular-nums">
        {formatNumber(group.failedRequests)} <span className="text-muted-foreground text-xs">({group.failurePct}%)</span>
      </TableCell>
      <TableCell className="text-right font-mono tabular-nums">{formatDurationMs(group.p95LatencyMs)}</TableCell>
    </TableRow>
  );
}

function LoadingSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden data-slot="workload-skeleton">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((tile) => (
          <Skeleton key={tile} className="h-20" />
        ))}
      </div>
      <Skeleton className="h-48" />
      <Skeleton className="h-64" />
    </div>
  );
}

/**
 * TASK-1178 AC-10 — volume by service, model, task or tenant over a window. GPU time is an ESTIMATE (attempt
 * processing time on HOPE-hosted engines, an upper bound under batching); remote models have none.
 */
/** Now, floored to the minute (epoch ms). */
function minuteFloor(): number {
  return Math.floor(Date.now() / 60_000) * 60_000;
}

export function WorkloadTab() {
  const [groupBy, setGroupBy] = useState<WorkloadGroupBy>('service');
  const [measure, setMeasure] = useState<WorkloadMeasure>('requests');
  const [hours, setHours] = useState(24);
  // The window end is taken when a control changes (never during render), so the query key is stable between renders.
  const [end, setEnd] = useState(minuteFloor);
  const window = { from: new Date(end - hours * HOUR_MS).toISOString(), to: new Date(end).toISOString() };
  const pick =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setEnd(minuteFloor());
    };
  const query = useWorkloadBreakdown({ groupBy, measure, ...window });
  const data = query.data;

  return (
    <section aria-label="Workload" className="flex flex-col gap-4" data-slot="workload-tab">
      <div className="flex flex-wrap items-end gap-4">
        <Segmented label="Group by" value={groupBy} options={GROUP_BY} onChange={pick(setGroupBy)} />
        <Segmented label="Measure" value={measure} options={MEASURES} onChange={pick(setMeasure)} />
        <Segmented label="Time window" value={hours} options={WINDOWS} onChange={pick(setHours)} />
      </div>

      {query.isPending ? (
        <LoadingSkeleton />
      ) : query.error ? (
        <ErrorState title="Couldn’t load the workload" error={query.error} onRetry={() => void query.refetch()} />
      ) : !data || data.totals.requests === 0 ? (
        <EmptyState icon={IconChartBar} title="No inference activity" description="Nothing was requested in this window." />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Requests" value={formatNumber(data.totals.requests)} />
            <Kpi label="GPU time" value={formatGpuTime(data.totals.gpuSeconds)} badge />
            <Kpi label="Failed" value={`${data.totals.failurePct}%`} />
            <Kpi label="p95 latency" value={formatDurationMs(data.totals.p95LatencyMs)} />
          </div>

          <Card className="flex flex-col gap-3 p-4">
            <h3 className="text-sm font-medium">{measure === 'gpuSeconds' ? 'GPU time' : 'Requests'} per hour</h3>
            <StackedChart data={data} metric={measure === 'gpuSeconds' ? 'gpuSeconds' : 'requests'} />
          </Card>

          <Card className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{GROUP_BY.find((option) => option.value === groupBy)?.label}</TableHead>
                  <TableHead className="text-right">Requests</TableHead>
                  <TableHead>Share</TableHead>
                  <TableHead className="text-right">
                    <span className="inline-flex items-center gap-2">
                      GPU time <EstimatedBadge />
                    </span>
                  </TableHead>
                  <TableHead>GPU share</TableHead>
                  <TableHead className="text-right">Failures</TableHead>
                  <TableHead className="text-right">p95</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.groups.map((group) => (
                  <GroupRow key={group.key} group={group} name={group.label} requestsTotal={data.totals.requests} />
                ))}
                {data.other ? <GroupRow group={data.other} name="Other" requestsTotal={data.totals.requests} /> : null}
              </TableBody>
            </Table>
          </Card>
        </>
      )}
    </section>
  );
}
