'use client';

import { useMemo } from 'react';
import { IconRefresh } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { useProviderDirectory } from '@/shared/ai-platform/use-provider-directory';
import { SYSTEM_TENANT_ID, useTenantCatalog } from '@/shared/catalog';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { useActivityProviders, useInferenceRequests } from '../api/hooks';
import { providerTypeLabel } from '@/shared/ai-platform/use-provider-directory';
import { providerTypeLabelOf } from '../../ai-providers/model/provider-catalogue';
import { isInProcessProvider, providerDisplayName } from '../api/labels';
import { AttemptsTab } from './attempts-tab';
import { FiltersBar } from './filters-bar';
import { ProvidersTab } from './providers-tab';
import { RequestDrawer } from './request-drawer';
import { RequestsTab } from './requests-tab';
import { useActivityFilters, type ActivityTab } from './use-activity-filters';

function ScreenSkeleton() {
  return (
    <div role="status" aria-label="Loading requests" className="flex flex-col gap-3">
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

/** A provider in the filter. The directory's label wins only when it is more than the raw id. */
export function providerFilterLabel(provider: string, directoryLabel: string | null): string {
  if (directoryLabel && directoryLabel !== provider) return directoryLabel;
  return isInProcessProvider(provider) ? providerDisplayName(provider) : providerTypeLabelOf({ provider, providerType: null });
}

/**
 * `/ai-activity` — every request and its attempts (TASK-1166 AC-F4). A platform admin with no
 * working tenant reads every tenant and may filter by one; a tenant admin reads their own tenant.
 */
export function AiActivityScreen() {
  const f = useActivityFilters();
  const { scope } = f;
  const platform = scope.tier === 'platform';
  const tenants = useTenantCatalog();
  // The directory only names providers; the platform view needs the built-ins, a tenant view its own too.
  const directory = useProviderDirectory(scope.tenantId, !scope.isLoading);
  const providerWindow = { from: f.filters.from, to: f.filters.to, ...(f.filters.tenantId ? { tenantId: f.filters.tenantId } : {}) };
  const providerList = useActivityProviders(providerWindow, !scope.isLoading);

  const tenantOptions = useMemo(
    () => (tenants.data ?? []).filter((tenant) => tenant.id !== SYSTEM_TENANT_ID).map((tenant) => ({ value: tenant.id, label: tenant.name })),
    [tenants.data],
  );
  const providerOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of providerList.data?.data ?? []) {
      if (!seen.has(row.provider)) {
        const entry = row.connectionId ? directory.byId.get(row.connectionId) : undefined;
        seen.set(row.provider, providerFilterLabel(row.provider, entry ? providerTypeLabel(entry) : null));
      }
    }
    return [...seen].map(([value, label]) => ({ value, label }));
  }, [providerList.data, directory.byId]);

  // Agent options: the slugs on the latest requests in scope, ignoring the agent filter itself (the
  // same query as the Requests tab when no agent is chosen, so no extra read), plus the chosen one.
  const { agentSlug: _chosen, ...withoutAgent } = f.filters;
  const recent = useInferenceRequests(withoutAgent, !scope.isLoading);
  const agentOptions = useMemo(() => {
    const slugs = new Set<string>();
    for (const page of recent.data?.pages ?? []) for (const row of page.data) if (row.agentSlug) slugs.add(row.agentSlug);
    if (f.state.agent && f.state.agent !== '-') slugs.add(f.state.agent);
    return [...slugs].sort().map((slug) => ({ value: slug, label: slug }));
  }, [recent.data, f.state.agent]);

  const filtered = f.activeCount > 0;
  const selected = f.state.request || null;

  return (
    <ScreenTemplate
      header={
        <PageHeader
          title="Inference activity"
          meta={
            <span>
              {platform
                ? 'Every request and its attempts, across all tenants.'
                : `Requests from ${scope.label} only. A request is one piece of work; each try at a model is an attempt.`}
            </span>
          }
          actions={
            <Button variant="outline" size="sm" onClick={f.refresh}>
              <IconRefresh aria-hidden />
              Refresh
            </Button>
          }
        />
      }
      footer={
        <StatusFooter
          start={<span>{platform ? 'All tenants' : `${scope.label} only`} · times in your browser&rsquo;s time zone</span>}
          end={<span className="font-mono">{platform ? 'Scope: all tenants' : `Scope: ${scope.label}`}</span>}
        />
      }
    >
      {scope.isLoading ? (
        <ScreenSkeleton />
      ) : (
        <Tabs value={f.state.tab} onValueChange={(tab) => f.set({ tab: tab as ActivityTab })} className="flex flex-col gap-4">
          <TabsList variant="line">
            <TabsTrigger value="requests">Requests</TabsTrigger>
            <TabsTrigger value="attempts">Attempts</TabsTrigger>
            <TabsTrigger value="providers">Providers</TabsTrigger>
          </TabsList>

          <FiltersBar
            state={f.state}
            onChange={(patch) => f.set(patch)}
            tenants={tenantOptions}
            providers={providerOptions}
            agents={agentOptions}
            showTenant={platform}
            activeCount={f.activeCount}
            onClear={f.clear}
          />

          <TabsContent value="requests">
            <RequestsTab
              filters={f.filters}
              windowValue={f.state.window}
              showTenant={platform}
              filtered={filtered}
              tenantId={f.filters.tenantId}
              directory={directory.byId}
              onOpen={(request) => f.set({ request: request.requestId, requestTenant: request.tenantId })}
              onClear={f.clear}
              onWiden={() => f.set({ window: '7d' })}
            />
          </TabsContent>
          <TabsContent value="attempts">
            <AttemptsTab
              filters={f.filters}
              windowValue={f.state.window}
              showTenant={platform}
              filtered={filtered}
              directory={directory.byId}
              onOpen={(attempt) => f.set({ request: attempt.requestId, requestTenant: attempt.tenantId })}
              onClear={f.clear}
            />
          </TabsContent>
          <TabsContent value="providers">
            <ProvidersTab window={providerWindow} showTenant={platform} directory={directory.byId} />
          </TabsContent>
        </Tabs>
      )}

      <RequestDrawer
        requestId={selected}
        tenantId={f.state.requestTenant || undefined}
        onClose={() => f.set({ request: null, requestTenant: null })}
      />
    </ScreenTemplate>
  );
}
