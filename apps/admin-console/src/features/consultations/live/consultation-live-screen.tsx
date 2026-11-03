'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { IconBuilding, IconFilterOff, IconStethoscope } from '@tabler/icons-react';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { StatusDot } from '@arcaai/ui/components/metrics/status-dot';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { TabsContent } from '@arcaai/ui/components/shadcn/tabs';
import { cn } from '@arcaai/ui';
import { formatNumber } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorBanner, ErrorState } from '@/shared/state/error-state';
import { RestrictedCard } from '../components/activity/activity-states';
import { maskPatientId } from '../lib/mask-patient-id';
import { formatClock } from './live-format';
import { LIVE_GROUPS, groupSessions, type LiveFeedEntry, type LiveGroupKey } from './live-model';
import { LIVE_GROUP_TITLE, LiveSessionsTable } from './live-sessions-table';
import { useConsultationsView } from './use-consultations-view';
import { useLiveAnnouncer } from './use-live-announcer';
import { useLiveMonitor, type UseLiveMonitorResult } from './use-live-monitor';
import { useNow } from './use-now';

const FEED_FRESH_MS = 4_000;
const groupParser = parseAsStringLiteral(LIVE_GROUPS);

const TILE_LABEL: Record<LiveGroupKey, string> = { attention: 'Need attention', session: LIVE_GROUP_TITLE.session, after: LIVE_GROUP_TITLE.after };

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

function Tile({ count, label, pressed, onClick }: { count: number; label: string; pressed: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className="bg-card hover:bg-accent focus-visible:ring-ring aria-pressed:border-foreground aria-pressed:bg-accent/50 flex min-h-16 flex-col items-start gap-0.5 rounded-md border px-3.5 py-2.5 text-left focus-visible:ring-2 focus-visible:outline-none"
    >
      <span className="text-lg font-semibold tabular-nums">{formatNumber(count)}</span>
      <span className="text-muted-foreground text-xs">{label}</span>
    </button>
  );
}

function LatestChanges({ feed, now, waiting }: { feed: readonly LiveFeedEntry[]; now: number; waiting: number }) {
  return (
    <aside aria-label="Latest changes" className="bg-card flex min-w-0 flex-col gap-2 self-start rounded-md border p-3">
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

function Banner({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <Card className="flex-row flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-64 text-sm">{children}</div>
      {action}
    </Card>
  );
}

function ConnectionBanner({ live }: { live: UseLiveMonitorResult }) {
  const { connection, paused, pausedAt, waiting, resume, tryAgain } = live;
  if (connection.status === 'lost') {
    return (
      <Banner
        action={
          <Button type="button" variant="outline" size="sm" onClick={tryAgain}>
            Try again
          </Button>
        }
      >
        <p className="font-medium">Live updates stopped at {formatClock(connection.staleSince ?? Date.now())}.</p>
        <p className="text-muted-foreground">Nothing here is current. Sessions may have started or ended since.</p>
      </Banner>
    );
  }
  if (connection.status === 'reconnecting') {
    return (
      <Banner>
        <p className="font-medium">Reconnecting to live updates.</p>
        <p className="text-muted-foreground">
          States below are from {formatClock(connection.staleSince ?? Date.now())} and may be out of date. Attempt {connection.attempt}.
        </p>
      </Banner>
    );
  }
  if (paused) {
    return (
      <Banner
        action={
          <Button type="button" size="sm" onClick={resume}>
            Resume updates
          </Button>
        }
      >
        <p className="font-medium">
          Paused at {formatClock(pausedAt ?? Date.now())}. {waiting} {plural(waiting, 'update', 'updates')} waiting.
        </p>
      </Banner>
    );
  }
  return null;
}

function LiveState({ live }: { live: UseLiveMonitorResult }) {
  const { connection, paused, pausedAt } = live;
  const current = connection.status === 'open' && !paused;
  const label = paused
    ? `Paused at ${formatClock(pausedAt ?? Date.now())}`
    : connection.status === 'lost'
      ? 'Disconnected'
      : connection.status === 'open'
        ? 'Live'
        : 'Connecting';
  return <StatusDot size="sm" colorRole={current ? 'success' : 'neutral'} pulse={current} label={label} />;
}

function LiveSkeleton() {
  return (
    <div role="status" aria-label="Loading live sessions" className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-16 w-full" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex flex-col gap-2 rounded-md border p-3">
          {Array.from({ length: 6 }, (_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
        <Skeleton className="h-48 w-full" />
      </div>
    </div>
  );
}

/** Says what changed, politely and rate-limited. Never who: a patient id read aloud helps nobody. */
function useLiveAnnouncements(live: UseLiveMonitorResult, attentionCount: number): string {
  const { message, announce } = useLiveAnnouncer();
  const latest = live.feed[0];
  const latestSeq = latest?.seq;
  const latestText = latest?.text;
  const heard = useRef(latestSeq);
  useEffect(() => {
    if (latestText !== undefined && latestSeq !== heard.current) announce(latestText);
    heard.current = latestSeq;
  }, [latestSeq, latestText, announce]);

  const knownAttention = useRef<number | null>(null);
  useEffect(() => {
    if (!live.joined) return;
    const known = knownAttention.current;
    knownAttention.current = attentionCount;
    if (known !== null && attentionCount > known) {
      const more = attentionCount - known;
      announce(`${more} ${plural(more, 'session needs', 'sessions need')} attention`);
    }
  }, [attentionCount, live.joined, announce]);

  const status = live.connection.status;
  const heardStatus = useRef(status);
  useEffect(() => {
    if (status === heardStatus.current) return;
    if (status === 'lost') announce('Live updates stopped');
    else if (status === 'reconnecting') announce('Reconnecting to live updates');
    else if (status === 'open' && heardStatus.current !== 'connecting') announce('Live updates are back');
    heardStatus.current = status;
  }, [status, announce]);

  return message;
}

/**
 * Consultations > Live (TASK-1143): the working tenant's active sessions as they change. Read-only and
 * state only, so the patient shows as the same masked id the list uses: a consultation has no patient
 * name, and that is why this view has no "Hide patient names" control.
 */
export function ConsultationLiveScreen({ tenantId, tabs }: { tenantId: string | null; tabs: (liveCount?: number) => ReactNode }) {
  const live = useLiveMonitor({ tenantId });
  const [filter, setFilter] = useQueryState('group', groupParser);
  const [, setView] = useConsultationsView();
  const now = useNow(live.pausedAt);

  const groups = groupSessions(live.rows, now, live.silentAfterMs);
  const message = useLiveAnnouncements(live, groups.attention.length);
  const count = live.rows.length;
  const total = live.truncated ? live.total : count;
  const current = live.connection.status === 'open' && !live.paused;
  const noTenant = tenantId === null || live.refusal === 'no-tenant';

  const header = (meta?: ReactNode, actions?: ReactNode) => <PageHeader title="Consultations" meta={meta} actions={actions} />;
  const footer = (end?: ReactNode) => <StatusFooter start={<span>Read-only. Shows session state only, never clinical content.</span>} end={end} />;

  if (noTenant || live.refusal === 'forbidden' || (!live.joined && live.error)) {
    return (
      <ScreenTemplate header={header()} tabs={tabs()} footer={footer()}>
        <TabsContent value="live">
          {noTenant ? (
            <EmptyState icon={IconBuilding} title="Select a working tenant" description="Live monitoring runs one tenant at a time." />
          ) : live.refusal === 'forbidden' ? (
            <RestrictedCard />
          ) : (
            <ErrorState title={'Couldn’t load the live sessions'} error={live.error} onRetry={live.tryAgain} />
          )}
        </TabsContent>
      </ScreenTemplate>
    );
  }

  if (!live.joined) {
    return (
      <ScreenTemplate header={header(<Skeleton className="h-4 w-48" />)} tabs={tabs()} footer={footer()}>
        <TabsContent value="live">
          <LiveSkeleton />
        </TabsContent>
      </ScreenTemplate>
    );
  }

  const attention = groups.attention.length;
  const banners = (
    <>
      <ConnectionBanner live={live} />
      {live.readError ? <ErrorBanner error={live.readError} /> : null}
      {live.truncated ? (
        <Banner>
          Showing {formatNumber(count)} of {formatNumber(live.total)} active sessions: the most recently active ones. Tiles and groups count only these.
        </Banner>
      ) : null}
    </>
  );

  return (
    <ScreenTemplate
      header={header(
        <span>
          {formatNumber(total)} active {plural(total, 'session', 'sessions')} · {attention} {plural(attention, 'needs', 'need')} attention
        </span>,
        <>
          <LiveState live={live} />
          {live.paused ? null : (
            <Button type="button" variant="outline" size="sm" onClick={live.pause}>
              Pause updates
            </Button>
          )}
        </>,
      )}
      statusBanner={banners}
      tabs={tabs(total)}
      footer={footer(<span>{live.paused ? `${live.waiting} ${plural(live.waiting, 'update', 'updates')} waiting` : `Updated ${formatClock(live.connection.staleSince ?? now)}`}</span>)}
    >
      <TabsContent value="live" className="flex flex-col gap-4">
        <p data-testid="live-announcer" role="status" aria-live="polite" className="sr-only">
          {message}
        </p>
        {count === 0 ? (
          <EmptyState
            icon={IconStethoscope}
            title="No active sessions right now"
            description="A session appears here as soon as a doctor opens it. This page keeps listening."
            action={
              <Button type="button" variant="outline" onClick={() => void setView(null)}>
                See all consultations
              </Button>
            }
          />
        ) : (
          <>
            <div role="group" aria-label="Filter sessions" className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Tile count={count} label="Active now" pressed={filter === null} onClick={() => void setFilter(null)} />
              {LIVE_GROUPS.map((group) => (
                <Tile
                  key={group}
                  count={groups[group].length}
                  label={TILE_LABEL[group]}
                  pressed={filter === group}
                  onClick={() => void setFilter(filter === group ? null : group)}
                />
              ))}
            </div>
            <div className={cn('grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]')}>
              {filter !== null && groups[filter].length === 0 ? (
                <EmptyState
                  icon={IconFilterOff}
                  title="No sessions in this group"
                  description="Sessions move between groups as they change. Choose Active now to see them all."
                />
              ) : (
                <LiveSessionsTable groups={groups} filter={filter} now={now} current={current} />
              )}
              <LatestChanges feed={live.feed} now={now} waiting={live.waiting} />
            </div>
          </>
        )}
      </TabsContent>
    </ScreenTemplate>
  );
}
