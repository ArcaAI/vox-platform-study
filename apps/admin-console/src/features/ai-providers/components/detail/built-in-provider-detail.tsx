'use client';

import { IconPlugConnectedX } from '@tabler/icons-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@arcaai/ui/components/shadcn/empty';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { publishScopeOfRows } from '@/shared/ai-platform/publish-scope';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import { formatNumber, formatRelativeTime } from '@/shared/format';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { testProviderConnection } from '../../api/client';
import { useActivityWindow, useAllProviderConnections, useProviderActivity } from '../../api/provider-plane-hooks';
import { capabilityLabel, findProviderGroup, groupProviders, hasRuntimeTab, hostOf, providerHref, type ProviderGroup } from '../../model/provider-catalogue';
import { RuntimeTab } from '../runtime/runtime-tab';
import { ProviderStatusBadge } from '../shared/provider-badges';
import { ListError } from '../platform/built-in-providers-tab';
import { ActivityPanel, ActivityStats, ConnectionCard } from './provider-overview';
import { ProviderModelsTab } from './provider-models-tab';
import { ProviderSettingsTab } from './provider-settings-tab';
import { useGroupActivity, type GroupActivity } from './use-group-activity';

const TABS = ['overview', 'models', 'runtime', 'activity', 'settings'] as const;
type DetailTab = (typeof TABS)[number];

export function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-4 p-4" aria-hidden data-testid="provider-detail-skeleton">
      <Skeleton className="h-8 w-64 max-w-full" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <Skeleton className="h-8 w-80 max-w-full" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full" />
        ))}
      </div>
      <Skeleton className="h-48 w-full" />
    </div>
  );
}

export function ProviderNotFound({ id }: { id: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <IconPlugConnectedX aria-hidden />
        </EmptyMedia>
        <EmptyTitle>Provider not found</EmptyTitle>
        <EmptyDescription>
          No provider is registered as <span className="font-mono">{id}</span>. It may have been deleted.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button asChild variant="outline">
          <Link href="/ai-providers">Back to Providers</Link>
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/**
 * A route id that names no built-in may be a TENANT endpoint's connection id: the Overview and Inference
 * activity screens link every provider by connection id, without its tenant. The last week's activity
 * names the tenant and slug of every endpoint that served requests, so the page moves on to that
 * endpoint's own route; anything else is not found.
 */
function ResolveTenantEndpoint({ id }: { id: string }) {
  const router = useRouter();
  const week = useActivityWindow(24 * 7);
  const activity = useProviderActivity(week);
  const match = activity.data?.data.find((row) => row.connectionId === id && row.kind === 'tenant' && row.tenantId && row.slug);
  useEffect(() => {
    if (match?.tenantId && match.slug) router.replace(providerHref(match.slug, match.tenantId));
  }, [match, router]);
  if (activity.isLoading || match) return <DetailSkeleton />;
  return <ProviderNotFound id={id} />;
}

/** "Test connection" in a detail header: the stored settings, probed once per capability's first row. */
export function useTestGroup(group: ProviderGroup | undefined, tenantId: string) {
  const [testing, setTesting] = useState(false);
  async function run() {
    if (!group) return;
    setTesting(true);
    try {
      const first = group.rows[0]!;
      const result = await testProviderConnection(first.service, group.slug, {}, tenantId);
      if (result.ok) toast.success(`${group.name}: ${result.message}`);
      else toast.error(`${group.name}: ${result.message}`);
    } catch (error) {
      toast.error(`Couldn’t test ${group.name}. ${error instanceof Error ? error.message : ''}`);
    } finally {
      setTesting(false);
    }
  }
  return { testing, run };
}

function HealthBanner({ group, activity }: { group: ProviderGroup; activity: GroupActivity }) {
  if (group.status !== 'degraded' && group.status !== 'unreachable') return null;
  const summary = activity.summary;
  return (
    <div role="status" aria-label="Provider alert" className={`${group.status === 'unreachable' ? 'bg-destructive/10' : 'bg-warning/10'} flex flex-wrap items-center gap-3 rounded-md px-4 py-2 text-sm`}>
      <ProviderStatusBadge status={group.status} />
      <span className="min-w-0 flex-1">
        {group.status === 'unreachable' ? 'Not answering' : 'Answering slowly or with errors'}
        {group.healthCheckedAt ? ` at the last check (${formatRelativeTime(group.healthCheckedAt)})` : ''}.
        {summary && summary.failurePct !== null ? ` ${summary.failurePct}% of requests failed in the last 24 h; ${summary.fallbackServedPct ?? 0}% were served by a fallback.` : ''}
      </span>
    </div>
  );
}

/** One built-in provider (boards `AIProviders-Detail*`): Overview · Models · Runtime · Activity · Settings. */
export function BuiltInProviderDetail({ id, initialTab }: { id: string; initialTab?: string }) {
  const connections = useAllProviderConnections(SYSTEM_TENANT_ID);
  const groups = useMemo(() => groupProviders(connections.rows.filter((row) => row.tenantId === SYSTEM_TENANT_ID)), [connections.rows]);
  const group = findProviderGroup(groups, id);
  const runtime = group ? hasRuntimeTab(group.providerType) : false;
  const [tab, setTab] = useState<DetailTab>(() => (TABS as readonly string[]).includes(initialTab ?? '') ? (initialTab as DetailTab) : 'overview');
  const day = useActivityWindow(24);
  const activity = useGroupActivity(group?.rows ?? [], day, Boolean(group));
  const providers = useProviderActivity(day, Boolean(group));
  const tester = useTestGroup(group, SYSTEM_TENANT_ID);

  const attempts24h = useMemo(() => {
    if (!group || !providers.data) return undefined;
    const ids = new Set(group.rows.map((row) => row.id));
    return providers.data.data.filter((row) => (row.connectionId ? ids.has(row.connectionId) : row.kind === 'built-in' && row.provider === group.provider)).reduce((sum, row) => sum + row.attempts, 0);
  }, [group, providers.data]);

  if (connections.isError) return <ListError title="Provider didn’t load" onRetry={connections.refetch} />;
  if (connections.isLoading) return <DetailSkeleton />;
  if (!group) return <ResolveTenantEndpoint id={id} />;

  const activeTab = tab === 'runtime' && !runtime ? 'overview' : tab;
  const host = group.kind === 'cloud' ? null : hostOf(group.baseUrl);

  return (
    <Tabs value={activeTab} onValueChange={(value) => setTab(value as DetailTab)} className="contents">
      <ScreenTemplate
        header={
          <PageHeader
            title={
              <span className="inline-flex flex-wrap items-center gap-2">
                {group.name}
                <ProviderStatusBadge status={group.status} />
              </span>
            }
            meta={
              <span>
                {group.typeLabel} · {group.kind === 'cloud' ? 'Cloud' : 'Self-hosted'}
                {/* TASK-1188 C-3 — who it is published to, from the platform admin's SYSTEM read. */}
                {publishScopeOfRows(group.rows) ? ` · ${publishScopeOfRows(group.rows)}` : ''}
                {host ? (
                  <>
                    {' · '}
                    <span className="font-mono">{host}</span>
                  </>
                ) : null}
              </span>
            }
            actions={
              <>
                <Button asChild variant="outline" size="sm">
                  <Link href={`/ai-activity?provider=${encodeURIComponent(group.provider)}`}>View in Inference activity</Link>
                </Button>
                <Button size="sm" variant="outline" disabled={tester.testing} onClick={() => void tester.run()}>
                  {tester.testing ? <Spinner /> : null}
                  Test connection
                </Button>
              </>
            }
          />
        }
        tabs={
          <TabsList variant="line">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="models">Models</TabsTrigger>
            {runtime ? <TabsTrigger value="runtime">Runtime</TabsTrigger> : null}
            <TabsTrigger value="activity">Activity</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
        }
        statusBanner={activeTab === 'overview' ? <HealthBanner group={group} activity={activity} /> : null}
        footer={<StatusFooter start={<span className="font-mono">Provider: {group.slug}</span>} end={<span>{group.capabilities.map(capabilityLabel).join(' · ')}</span>} />}
      >
        <TabsContent value="overview" className="flex flex-col gap-4">
          <ActivityStats activity={activity} />
          <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <ActivityPanel activity={activity} />
            <ConnectionCard group={group} />
          </div>
        </TabsContent>
        <TabsContent value="models">{activeTab === 'models' ? <ProviderModelsTab group={group} tenantId={SYSTEM_TENANT_ID} /> : null}</TabsContent>
        {runtime ? <TabsContent value="runtime">{activeTab === 'runtime' ? <RuntimeTab group={group} /> : null}</TabsContent> : null}
        <TabsContent value="activity" className="flex flex-col gap-4">
          <ActivityStats activity={activity} />
          <ActivityPanel activity={activity} />
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="outline">{attempts24h !== undefined ? `${formatNumber(attempts24h)} attempts in 24 h` : 'Attempts loading'}</Badge>
            <Link href={`/ai-activity?provider=${encodeURIComponent(group.provider)}`} className="underline underline-offset-4">
              Open every request in Inference activity
            </Link>
          </div>
        </TabsContent>
        <TabsContent value="settings">{activeTab === 'settings' ? <ProviderSettingsTab group={group} tenantId={SYSTEM_TENANT_ID} attempts24h={attempts24h} /> : null}</TabsContent>
      </ScreenTemplate>
    </Tabs>
  );
}
