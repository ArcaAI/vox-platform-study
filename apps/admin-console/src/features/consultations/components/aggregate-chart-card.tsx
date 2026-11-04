'use client';

import { useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { cn } from '@arcaai/ui';
import { formatNumber } from '@/shared/format';
import { useConsultationAggregate } from '../api';

/** The window the totals cover: the last ~90 days (the server rolls >70d up to months). */
const RANGE_DAYS = 90;

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function defaultAggregateRange(now: Date = new Date()): { from: string; to: string } {
  return { from: isoDay(new Date(now.getTime() - RANGE_DAYS * 86_400_000)), to: isoDay(now) };
}

type GranularityChoice = 'day' | 'month' | undefined;

function GranularityToggle({ value, onChange }: { value: GranularityChoice; onChange: (next: GranularityChoice) => void }) {
  return (
    <div role="group" aria-label="Aggregate granularity" className="ml-auto flex items-center gap-1">
      {(['day', 'month'] as const).map((option) => (
        <Button
          key={option}
          type="button"
          variant={value === option ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={value === option}
          onClick={() => onChange(value === option ? undefined : option)}
        >
          {option === 'day' ? 'Day' : 'Month'}
        </Button>
      ))}
    </div>
  );
}

interface Bucket {
  key: string;
  label: string;
  newVisits: number;
  revisits: number;
}

/** Stacked bars, new at the base. The totals beside them are the legend, and a hidden table the text view. */
function Bars({ buckets }: { buckets: readonly Bucket[] }) {
  const tallest = Math.max(1, ...buckets.map((bucket) => bucket.newVisits + bucket.revisits));
  const height = (value: number) => `${(value / tallest) * 100}%`;
  return (
    <>
      <div role="img" aria-label="New vs revisit consultations" className="hidden h-8 min-w-16 flex-1 items-stretch gap-0.5 sm:flex">
        {buckets.map((bucket) => (
          <div
            key={bucket.key}
            title={`${bucket.label}: ${formatNumber(bucket.newVisits)} new, ${formatNumber(bucket.revisits)} revisit`}
            className="flex max-w-3 min-w-0 flex-1 flex-col justify-end gap-0.5"
          >
            {bucket.revisits > 0 ? <span className="bg-chart-2 block rounded-t-xs" style={{ height: height(bucket.revisits) }} /> : null}
            {bucket.newVisits > 0 ? <span className="bg-chart-1 block rounded-t-xs" style={{ height: height(bucket.newVisits) }} /> : null}
          </div>
        ))}
      </div>
      <table className="sr-only">
        <caption>New vs revisit consultations by period</caption>
        <thead>
          <tr>
            <th scope="col">Period</th>
            <th scope="col">New</th>
            <th scope="col">Revisit</th>
          </tr>
        </thead>
        <tbody>
          {buckets.map((bucket) => (
            <tr key={bucket.key}>
              <th scope="row">{bucket.label}</th>
              <td>{bucket.newVisits}</td>
              <td>{bucket.revisits}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function Total({ swatch, children }: { swatch: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-sm tabular-nums whitespace-nowrap">
      <span aria-hidden className={cn('size-2 rounded-xs', swatch)} />
      <span>{children}</span>
    </span>
  );
}

/**
 * New-vs-revisit over the last ~90 days, as a thin strip (TASK-1149 AC-7). Granularity is the server's
 * unless the toggle forces one; a failed refetch keeps the last loaded numbers, and a failed first read
 * says so in the strip without taking the page with it.
 */
export function AggregateStrip({ className }: { className?: string }) {
  // Computed once per mount so the query key stays stable across renders.
  const [range] = useState(() => defaultAggregateRange());
  const [granularity, setGranularity] = useState<GranularityChoice>(undefined);
  const aggregate = useConsultationAggregate({ ...range, ...(granularity ? { granularity } : {}) });
  const data = aggregate.data;

  return (
    <section aria-label="New vs revisit aggregate" className={cn('bg-card flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border px-3 py-2', className)}>
      <span className="text-muted-foreground text-xs whitespace-nowrap" title={`Last ${RANGE_DAYS} days`}>
        New vs revisit
      </span>
      {data ? (
        <>
          <Total swatch="bg-chart-1">{formatNumber(data.totals.newVisits)} new</Total>
          <Total swatch="bg-chart-2">{formatNumber(data.totals.revisits)} revisit</Total>
          <Bars buckets={data.buckets} />
        </>
      ) : aggregate.isError ? (
        <span className="text-muted-foreground flex items-center gap-2 text-sm">
          Couldn’t load these totals.
          <Button type="button" variant="ghost" size="sm" onClick={() => void aggregate.refetch()}>
            Try again
          </Button>
        </span>
      ) : (
        <Skeleton className="h-8 min-w-32 flex-1" />
      )}
      <GranularityToggle value={granularity} onChange={setGranularity} />
    </section>
  );
}
