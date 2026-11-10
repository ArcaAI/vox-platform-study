'use client';

import { IconExternalLink } from '@tabler/icons-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import { useEffect, useMemo } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import { formatNumber, formatPercent, formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import type { ProviderActivity } from '../../api/provider-plane';
import { useActivityWindow, useAllProviderConnections, useProviderActivity } from '../../api/provider-plane-hooks';
import { DEPLOYMENT_REPOSITORY_SECTION_ID } from '../provider-meta';
import { groupProviders, providerHref, type ProviderGroup } from '../../model/provider-catalogue';
import { ProviderStatusBadge } from '../shared/provider-badges';
import { StatCard, StatRow } from '../shared/stat-card';
import { BuiltInProvidersTab } from './built-in-providers-tab';
import { HopeServicesSection } from './hope-services-section';
import { TenantEndpointsTab, foldTenantEndpoints } from './tenant-endpoints-tab';

const TABS = ['built-in', 'tenant-endpoints'] as const;

/**
 * Attempts per built-in provider. An attempt names its connection when it ran on one; a platform
 * engine call that named none is grouped per provider id, so it is matched to the engine's group.
 */
export function attemptsByGroup(groups: readonly ProviderGroup[], activity: readonly ProviderActivity[]): Map<string, number> {
  const byConnection = new Map<string, string>();
  for (const group of groups) for (const row of group.rows) if (row.id) byConnection.set(row.id, group.id);
  const totals = new Map<string, number>();
  for (const row of activity) {
    if (row.kind !== 'built-in') continue;
    const groupId = (row.connectionId && byConnection.get(row.connectionId)) || groups.find((group) => group.provider === row.provider)?.id;
    if (!groupId) continue;
    totals.set(groupId, (totals.get(groupId) ?? 0) + row.attempts);
  }
  return totals;
}

function sum<T>(items: readonly T[], pick: (item: T) => number): number {
  return items.reduce((total, item) => total + pick(item), 0);
}

/** The platform Providers page (boards `AIProviders`, `AIProviders-TenantEndpoints`). */
export function PlatformProvidersView() {
  const [tab, setTab] = useQueryState('tab', parseAsStringLiteral(TABS).withDefault('built-in'));
  const connections = useAllProviderConnections(SYSTEM_TENANT_ID);
  const day = useActivityWindow(24);
  const week = useActivityWindow(24 * 7);
  const activity24h = useProviderActivity(day);
  const inventory = useProviderActivity(week, tab === 'tenant-endpoints');

  const router = useRouter();
  // TASK-1168 (OD-6): the credential cards moved to Platform credentials; an old
  // `/ai-providers#deployment-repository` link lands there. (`?tab=platform-services` is redirected by the page.)
  useEffect(() => {
    if (window.location.hash === `#${DEPLOYMENT_REPOSITORY_SECTION_ID}`) router.replace(`/platform-credentials#${DEPLOYMENT_REPOSITORY_SECTION_ID}`);
  }, [router]);

  const groups = useMemo(() => groupProviders(connections.rows.filter((row) => row.tenantId === SYSTEM_TENANT_ID)), [connections.rows]);
  const attempts = useMemo(() => (activity24h.data ? attemptsByGroup(groups, activity24h.data.data) : undefined), [groups, activity24h.data]);
  const endpoints = useMemo(() => foldTenantEndpoints(inventory.data?.data ?? [], activity24h.data?.data), [inventory.data, activity24h.data]);

  const unreachable = groups.find((group) => group.status === 'unreachable');
  const healthy = groups.filter((group) => group.status === 'healthy').length;
  const builtInActivity = activity24h.data?.data.filter((row) => row.kind === 'built-in') ?? [];
  const builtInAttempts = sum(builtInActivity, (row) => row.attempts);
  const builtInErrors = sum(builtInActivity, (row) => row.errors);
  const endpointAttempts = sum(endpoints, (endpoint) => endpoint.attempts24h);
  const endpointErrors = sum(endpoints, (endpoint) => endpoint.errors24h);
  const attention = endpoints.filter((endpoint) => (endpoint.failedPct ?? 0) >= 5);
  const lastChecked = groups.reduce<string | null>((latest, group) => (group.healthCheckedAt && (!latest || group.healthCheckedAt > latest) ? group.healthCheckedAt : latest), null);

  const stats =
    tab === 'built-in' && !connections.isLoading && !connections.isError && groups.length > 0 ? (
      <StatRow>
        <StatCard
          label="Built-in providers"
          value={groups.length}
          detail={`${groups.filter((group) => group.kind === 'self-hosted').length} self-hosted · ${groups.filter((group) => group.kind === 'cloud').length} cloud`}
        />
        <StatCard
          label="Healthy"
          value={`${healthy} of ${groups.length}`}
          detail={(['degraded', 'unreachable', 'not-tested', 'off'] as const)
            .map((key) => [key, groups.filter((group) => group.status === key).length] as const)
            .filter(([, count]) => count > 0)
            .map(([key, count]) => `${count} ${key === 'not-tested' ? 'not tested' : key}`)
            .join(' · ')}
        />
        <StatCard label="Attempts, last 24 h" value={activity24h.data ? formatNumber(builtInAttempts) : '—'} detail="Built-in providers only" />
        <StatCard
          label="Failed attempts"
          value={activity24h.data ? formatPercent(builtInAttempts ? Math.round((builtInErrors / builtInAttempts) * 1000) / 10 : null) : '—'}
          detail={activity24h.data ? `${formatNumber(builtInErrors)} in the last 24 h` : undefined}
        />
      </StatRow>
    ) : tab === 'tenant-endpoints' && inventory.data && endpoints.length > 0 ? (
      <StatRow>
        <StatCard
          label="Tenant providers"
          value={endpoints.length}
          detail={`In ${new Set(endpoints.map((endpoint) => endpoint.tenantId)).size} tenants`}
        />
        <StatCard label="Need attention" value={attention.length} detail="5% or more of attempts failed" />
        <StatCard label="Attempts, last 24 h" value={formatNumber(endpointAttempts)} detail={`${formatPercent(endpointAttempts ? Math.round((endpointErrors / endpointAttempts) * 1000) / 10 : null)} failed across all tenant providers`} />
        <StatCard label="Tenants" value={new Set(endpoints.map((endpoint) => endpoint.tenantId)).size} detail="With an endpoint that served requests this week" />
      </StatRow>
    ) : null;

  const banner =
    tab === 'built-in' && unreachable ? (
      <div role="status" aria-label="Provider alert" className="bg-destructive/10 flex flex-wrap items-center gap-3 rounded-md px-4 py-2 text-sm">
        <ProviderStatusBadge status="unreachable" />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{unreachable.name} is not answering</span>
          {unreachable.healthCheckedAt ? ` (last checked ${formatRelativeTime(unreachable.healthCheckedAt)})` : ''}. Requests for it go to the next candidate in each task’s
          fallback order.
        </span>
        <Button asChild variant="outline" size="sm">
          <Link href={providerHref(unreachable.id)}>Open {unreachable.name}</Link>
        </Button>
      </div>
    ) : tab === 'tenant-endpoints' ? (
      <div role="note" className="bg-muted flex flex-wrap gap-x-3 gap-y-1 rounded-md px-4 py-2 text-sm">
        <span className="font-medium">You act on the tenant’s behalf.</span>
        <span>Suspending, editing or deleting a tenant provider needs a reason. Every action is audited, and that tenant’s admins are notified with your name and reason.</span>
      </div>
    ) : null;

  return (
    <Tabs value={tab} onValueChange={(value) => void setTab(value as (typeof TABS)[number])} className="contents">
      <ScreenTemplate
        header={
          <PageHeader
            title="Providers"
            meta={<span>Endpoints and vendor accounts that serve inference. Built-in providers serve every tenant.</span>}
            actions={
              <>
                <Button asChild variant="outline" size="sm">
                  <Link href="/ai-activity">
                    Inference activity
                    <IconExternalLink aria-hidden />
                  </Link>
                </Button>
                <Button asChild size="sm">
                  <Link href="/ai-providers/new">Register provider</Link>
                </Button>
              </>
            }
          />
        }
        tabs={
          <TabsList variant="line">
            <TabsTrigger value="built-in">
              Built-in <span className="text-muted-foreground ml-1 tabular-nums">{connections.isLoading ? '' : groups.length}</span>
            </TabsTrigger>
            <TabsTrigger value="tenant-endpoints">
              Tenant providers <span className="text-muted-foreground ml-1 tabular-nums">{inventory.data ? endpoints.length : ''}</span>
            </TabsTrigger>
          </TabsList>
        }
        stats={stats}
        statusBanner={banner}
        footer={
          <StatusFooter
            start={<span>Scope: platform (SYSTEM)</span>}
            end={<span>{lastChecked ? `Health last checked ${formatRelativeTime(lastChecked)}` : 'Health not checked yet'}</span>}
          />
        }
      >
        <TabsContent value="built-in" className="flex flex-col gap-3">
          <HopeServicesSection />
          <BuiltInProvidersTab
            groups={groups}
            isLoading={connections.isLoading}
            isError={connections.isError}
            onRetry={connections.refetch}
            attemptsByProvider={attempts}
          />
          {groups.length > 0 ? (
            <p className="text-muted-foreground text-xs">Tenants see built-in providers by name, type, status and models. They never see a host or key, and cannot edit them.</p>
          ) : null}
        </TabsContent>
        <TabsContent value="tenant-endpoints">
          <TenantEndpointsTab
            endpoints={endpoints}
            isLoading={inventory.isLoading}
            isError={inventory.isError}
            onRetry={() => void inventory.refetch()}
          />
        </TabsContent>
      </ScreenTemplate>
    </Tabs>
  );
}
