'use client';

import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { formatDurationMs, formatNumber, formatPercent, formatRelativeTime } from '@/shared/format';
import { authModeOf } from '../../api/types';
import { maskedKey, type ProviderGroup } from '../../model/provider-catalogue';
import { CapabilityBadges, ProviderStatusBadge } from '../shared/provider-badges';
import { StatCard, StatRow } from '../shared/stat-card';
import { ActivityChart } from './activity-chart';
import type { GroupActivity } from './use-group-activity';

/** Requests · Failed · p95 · Served by a fallback, for the last 24 hours. */
export function ActivityStats({ activity }: { activity: GroupActivity }) {
  if (activity.isLoading && !activity.summary) {
    return (
      <StatRow>
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full" />
        ))}
      </StatRow>
    );
  }
  const summary = activity.summary;
  if (!summary) {
    return <p className="text-muted-foreground text-sm">{activity.isError ? 'Activity didn’t load.' : 'No activity in the last 24 h.'}</p>;
  }
  return (
    <StatRow>
      <StatCard label="Requests, 24 h" value={formatNumber(summary.requests)} detail={`${formatNumber(summary.attempts)} attempts`} />
      <StatCard label="Failed requests" value={formatPercent(summary.failurePct)} detail={`${formatNumber(summary.failedRequests)} in 24 h`} />
      <StatCard label="p95 latency" value={formatDurationMs(summary.p95LatencyMs)} detail="Whole request, last 24 h" />
      <StatCard label="Served by a fallback" value={formatPercent(summary.fallbackServedPct)} detail="Of served requests" />
    </StatRow>
  );
}

export function ActivityPanel({ activity }: { activity: GroupActivity }) {
  return (
    <Card>
      <CardContent>
        {activity.isLoading && !activity.summary ? <Skeleton className="h-40 w-full" /> : <ActivityChart title="Attempts per hour, last 24 h" buckets={activity.summary?.buckets ?? []} />}
      </CardContent>
    </Card>
  );
}

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right break-all">{children}</dd>
    </div>
  );
}

/** The Connection card: address, key, capabilities, last check — the masked key, never a value. */
export function ConnectionCard({ group, title = 'Connection', extra }: { group: ProviderGroup; title?: string; extra?: ReactNode }) {
  const auth = group.kind === 'self-hosted' ? authModeOf(group.rows[0] ?? { extraJson: null }) : 'bearer';
  return (
    <Card role="region" aria-label={title}>
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="divide-y">
          <DetailRow label="Base URL">{group.baseUrl ? <span className="font-mono text-xs">{group.baseUrl}</span> : group.kind === 'cloud' ? 'Vendor endpoint' : '—'}</DetailRow>
          <DetailRow label={group.kind === 'self-hosted' ? 'Authentication' : 'API key'}>
            {group.kind === 'self-hosted' && auth === 'none' ? 'None' : <span className="font-mono text-xs">{maskedKey(group.hasKey, group.keyVersion)}</span>}
          </DetailRow>
          <DetailRow label="Capabilities">
            <CapabilityBadges capabilities={group.capabilities} />
          </DetailRow>
          <DetailRow label="Last check">
            <span className="inline-flex items-center gap-2">
              {group.healthCheckedAt ? formatRelativeTime(group.healthCheckedAt) : 'Never'}
              <ProviderStatusBadge status={group.status} />
            </span>
          </DetailRow>
          {extra}
        </dl>
        <p className="text-muted-foreground mt-2 text-xs">
          {group.kind === 'self-hosted' ? 'Self-hosted: requests carry raw patient data.' : 'Cloud: requests carry pseudonymized text.'}
        </p>
      </CardContent>
    </Card>
  );
}
