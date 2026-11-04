'use client';

import { useId, useMemo, useRef, useState } from 'react';
import { IconPlus, IconServerOff, IconServerCog } from '@tabler/icons-react';
import { parseAsString, useQueryState } from 'nuqs';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useProviderConnections } from '../api/hooks';
import { TENANT_SELF_HOST_PROVIDER_ID, connectionSlugOf, type ProviderConnection, type ProviderService } from '../api/types';
import { CustomEndpointCard } from './custom-endpoint-card';
import { EndpointFormDialog } from './endpoint-form-dialog';
import { PLATFORM_BUILT_IN_LABELS, TENANT_SELF_HOST_SERVICES } from './provider-meta';
import { SELF_HOST_SERVICE_LABEL } from './self-host-labels';
import { useSelfHostedAvailable } from './use-self-hosted-available';

function rowsOf(data: unknown): ProviderConnection[] {
  return Array.isArray(data) ? (data as ProviderConnection[]) : [];
}

function ServicePanelSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <Skeleton className="h-5 w-48" />
      <div className="grid gap-2 sm:grid-cols-2">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </div>
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

/**
 * One service of the Self-hosted half: the platform's own services (read-only), then the tenant's.
 *
 * The three lists are read together because the endpoint form edits an endpoint across services, and
 * the duplicate-slug check has to know every service's slugs. Each is the same cached read the other
 * tabs share.
 */
function SelfHostedServicePanel({ service, tenantId, enabled }: { service: ProviderService; tenantId?: string; enabled: boolean }) {
  const uid = useId();
  const llm = useProviderConnections('llm', tenantId, enabled);
  const stt = useProviderConnections('stt', tenantId, enabled);
  const tts = useProviderConnections('tts', tenantId, enabled);
  const lists: Record<'llm' | 'stt' | 'tts', typeof llm> = { llm, stt, tts };
  const current = lists[service as 'llm' | 'stt' | 'tts'];

  const [formOpen, setFormOpen] = useState(false);
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  const endpointsOf = (list: typeof llm) => rowsOf(list.data).filter((row) => row.provider === TENANT_SELF_HOST_PROVIDER_ID && row.managedBy === undefined);
  const rows = rowsOf(current.data);
  const builtIns = rows.filter((row) => row.managedBy === 'platform');
  const endpoints = endpointsOf(current);

  const takenSlugs = useMemo(
    () => [...new Set([llm, stt, tts].flatMap((list) => endpointsOf(list).map((row) => connectionSlugOf(row))))],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [llm.data, stt.data, tts.data],
  );

  const editing = useMemo(() => {
    if (!editingSlug) return undefined;
    const byService: Partial<Record<ProviderService, ProviderConnection>> = {};
    for (const svc of TENANT_SELF_HOST_SERVICES) {
      const found = endpointsOf(lists[svc as 'llm' | 'stt' | 'tts']).find((row) => connectionSlugOf(row) === editingSlug);
      if (found) byService[svc] = found;
    }
    return { slug: editingSlug, rows: byService };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingSlug, llm.data, stt.data, tts.data]);

  if (current.isPending) return <ServicePanelSkeleton />;
  if (current.error) return <ErrorState title={`The ${SELF_HOST_SERVICE_LABEL[service as 'llm']} endpoints could not be read`} error={current.error} onRetry={() => void current.refetch()} />;

  const labels = PLATFORM_BUILT_IN_LABELS[service] ?? {};

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby={`${uid}-platform`} className="flex flex-col gap-2">
        <div>
          <h3 id={`${uid}-platform`} className="text-sm font-medium">
            Managed by platform
          </h3>
          <p className="text-muted-foreground text-xs">
            Run by the platform for every organization. You can pick them for an agent. Their address and settings are not shown.
          </p>
        </div>
        {builtIns.length === 0 ? (
          <p className="text-muted-foreground text-xs italic">The platform has no built-in service for this capability.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {builtIns.map((row) => (
              <li key={row.provider} className="flex items-center justify-between gap-2 rounded-md border p-3">
                <span className="text-sm font-medium">{labels[row.provider] ?? row.provider}</span>
                <Badge variant={row.enabled ? 'secondary' : 'outline'}>{row.enabled ? 'Available' : 'Turned off'}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby={`${uid}-custom`} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 id={`${uid}-custom`} className="text-sm font-medium">
              Custom endpoints
            </h3>
            <p className="text-muted-foreground text-xs">Servers your organization runs that follow the OpenAI API.</p>
          </div>
          <Button
            ref={addRef}
            variant="outline"
            size="sm"
            onClick={() => {
              triggerRef.current = addRef.current;
              setEditingSlug(null);
              setFormOpen(true);
            }}
          >
            <IconPlus aria-hidden />
            Add custom endpoint
          </Button>
        </div>
        {endpoints.length === 0 ? (
          <EmptyState
            icon={IconServerCog}
            title="No custom endpoints yet"
            description={`Add a server to use your own models for ${(SELF_HOST_SERVICE_LABEL[service as 'llm'] ?? service).toLowerCase()}.`}
          />
        ) : (
          <div className="flex flex-col gap-3">
            {endpoints.map((row) => (
              <CustomEndpointCard
                key={connectionSlugOf(row)}
                service={service}
                row={row}
                tenantId={tenantId}
                siblingCount={endpoints.length}
                onEdit={(trigger) => {
                  triggerRef.current = trigger;
                  setEditingSlug(connectionSlugOf(row));
                  setFormOpen(true);
                }}
              />
            ))}
          </div>
        )}
      </section>

      <EndpointFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        tenantId={tenantId}
        initialService={service}
        takenSlugs={takenSlugs}
        editing={editing}
        returnFocusTo={triggerRef}
      />
    </div>
  );
}

function SelfHostedTabs({ tenantId, enabled }: { tenantId?: string; enabled: boolean }) {
  const fallback = TENANT_SELF_HOST_SERVICES[0]!;
  const [svcParam, setSvcParam] = useQueryState('psvc', parseAsString.withDefault(fallback));
  const service = (TENANT_SELF_HOST_SERVICES as readonly string[]).includes(svcParam) ? (svcParam as ProviderService) : fallback;

  return (
    <Tabs className="flex min-h-0 flex-1 flex-col gap-4" value={service} onValueChange={(next) => void setSvcParam(next === fallback ? null : next)}>
      <TabsList variant="line" className="max-w-full overflow-x-auto">
        {TENANT_SELF_HOST_SERVICES.map((svc) => (
          <TabsTrigger key={svc} value={svc}>
            {SELF_HOST_SERVICE_LABEL[svc as 'llm']}
          </TabsTrigger>
        ))}
      </TabsList>
      {TENANT_SELF_HOST_SERVICES.map((svc) => (
        <TabsContent key={svc} value={svc}>
          <SelfHostedServicePanel service={svc} tenantId={tenantId} enabled={enabled} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

/**
 * TASK-1150 AC-34/35 — the Self-hosted half of `/ai-providers`, for a tenant admin.
 *
 * Withdrawn by the platform (A-1) it is replaced by a plain explanation, and nothing is read: an
 * empty list would look like the tenant had simply configured nothing.
 */
export function SelfHostedPanel({ tenantId, enabled = true }: { tenantId?: string; enabled?: boolean }) {
  const { available, isLoading } = useSelfHostedAvailable();

  if (isLoading) return <ServicePanelSkeleton />;
  if (!available) {
    return (
      <EmptyState
        icon={IconServerOff}
        title="Self-hosted inference is not available"
        description="A platform administrator has turned this off for your organization. The platform’s own models still work in your agents. Ask a platform administrator if you need your own endpoint."
      />
    );
  }
  return <SelfHostedTabs tenantId={tenantId} enabled={enabled} />;
}
