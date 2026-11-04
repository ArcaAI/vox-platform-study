'use client';

import type { ReactNode } from 'react';
import { StatusDot } from '@arcaai/ui/components/metrics/status-dot';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { maskPatientId } from '../lib/mask-patient-id';
import { formatClock } from './live-format';
import type { LiveFeedEntry } from './live-model';
import type { UseLiveMonitorResult } from './use-live-monitor';

const FEED_FRESH_MS = 4_000;

export const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

export function LatestChanges({ feed, now, waiting }: { feed: readonly LiveFeedEntry[]; now: number; waiting: number }) {
  return (
    <aside aria-label="Latest changes" className="bg-card flex max-h-48 min-w-0 shrink-0 flex-col gap-2 overflow-y-auto rounded-md border p-3 lg:max-h-none lg:w-72">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Latest changes</h2>
        {waiting > 0 ? <span className="text-muted-foreground text-xs tabular-nums">{waiting} waiting</span> : null}
      </div>
      {feed.length === 0 ? (
        <p className="text-muted-foreground text-sm">Changes appear here as they happen.</p>
      ) : (
        <ol className="flex flex-col">
          {feed.map((entry) => (
            <li
              key={entry.seq}
              data-changed={now - Date.parse(entry.at) < FEED_FRESH_MS || undefined}
              className="data-[changed]:bg-accent/50 grid grid-cols-[4.5rem_minmax(0,1fr)] gap-2 rounded-sm border-b px-1 py-1.5 last:border-b-0"
            >
              <span className="text-muted-foreground font-mono text-xs tabular-nums">{formatClock(entry.at)}</span>
              <span className="min-w-0">
                <span className="block font-mono text-xs">{entry.patientId ? maskPatientId(entry.patientId) : '—'}</span>
                <span className="text-muted-foreground block text-xs">{entry.text}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}

export function Banner({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <Card className="flex-row flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-64 text-sm">{children}</div>
      {action}
    </Card>
  );
}

export function ConnectionBanner({ live, now }: { live: UseLiveMonitorResult; now: number }) {
  const { connection, tryAgain } = live;
  if (connection.status === 'lost') {
    return (
      <Banner
        action={
          <Button type="button" variant="outline" size="sm" onClick={tryAgain}>
            Try again
          </Button>
        }
      >
        <p className="font-medium">Live updates stopped at {formatClock(connection.staleSince ?? now)}.</p>
        <p className="text-muted-foreground">Nothing here is current. Sessions may have started or ended since.</p>
      </Banner>
    );
  }
  if (connection.status === 'reconnecting') {
    return (
      <Banner>
        <p className="font-medium">Reconnecting to live updates.</p>
        <p className="text-muted-foreground">
          States below are from {formatClock(connection.staleSince ?? now)} and may be out of date. Attempt {connection.attempt}.
        </p>
      </Banner>
    );
  }
  return null;
}

export function PausedBanner({ live, now }: { live: UseLiveMonitorResult; now: number }) {
  const { pausedAt, waiting } = live;
  return (
    <Banner>
      <p className="font-medium">
        Paused at {formatClock(pausedAt ?? now)}. {waiting} {plural(waiting, 'update', 'updates')} waiting.
      </p>
    </Banner>
  );
}

export function LiveState({ live, now }: { live: UseLiveMonitorResult; now: number }) {
  const { connection, paused, pausedAt } = live;
  const current = connection.status === 'open' && !paused;
  const label = paused
    ? `Paused at ${formatClock(pausedAt ?? now)}`
    : connection.status === 'lost'
      ? 'Disconnected'
      : connection.status === 'open'
        ? 'Live'
        : connection.status === 'reconnecting'
          ? 'Reconnecting'
          : 'Connecting';
  return <StatusDot size="sm" colorRole={current ? 'success' : 'neutral'} pulse={current} label={label} />;
}
