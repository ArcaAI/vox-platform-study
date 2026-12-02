'use client';

import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { IconArchive, IconArrowLeft, IconDatabaseExport, IconLock, IconPlayerPause, IconRefresh, IconRestore, IconTrash } from '@tabler/icons-react';
import { parseAsString, useQueryState } from 'nuqs';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { GatewayError } from '@/shared/api';
import { CopyButton } from '@/shared/copy-button';
import { formatDateTime, formatRelativeTime } from '@/shared/format';
import { useTrailingBreadcrumb } from '@/shared/navigation/breadcrumb-store';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { ErrorState } from '@/shared/state/error-state';
import { ResourceStatusBadge } from '@/shared/status/resource-status-badge';
import { useSession } from '@/shared/auth';
import { useTenant } from '../api/hooks';
import type { Tenant } from '../api/types';
import { isReservedTenant, RESERVED_TENANT_REASON } from '../reserved';
import { ChangePlanDialog } from './change-plan-dialog';
import { ReferenceSetSyncDialog } from './reference-set-sync-dialog';
import { TenantPlanBadge } from './plan-badge';
import { TenantConfigsTab } from './tenant-configs-tab';
import { TenantFrontendConfigTab } from './tenant-frontend-config-tab';
import { TenantLifecycleDialogs, type LifecycleRequest } from './tenant-lifecycle-dialogs';
import { TenantTagsTab } from './tenant-tags-tab';
import { TenantUsageTab } from './tenant-usage-tab';

const TAB_VALUES = ['overview', 'usage', 'configs', 'tags', 'frontend-config'] as const;

/** Route-level loading.tsx mirrors this shape (rule 10). */
export function TenantDetailSkeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-4 w-80" />
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-9 w-24" />
          <Skeleton className="h-9 w-24" />
          <Skeleton className="h-9 w-24" />
        </div>
      </div>
      <Skeleton className="h-9 w-96" />
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

function OverviewFact({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={wide ? 'flex min-w-0 flex-col gap-1 sm:col-span-2' : 'flex min-w-0 flex-col gap-1'}>
      <dt className="text-muted-foreground text-xs font-medium">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1 text-sm [&>:first-child]:min-w-0 [&>:first-child]:break-all">{children}</dd>
    </div>
  );
}

function OverviewTab({ tenant }: { tenant: Tenant }) {
  return (
    <Card className="p-6">
      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        <OverviewFact label="Tenant ID">
          <span className="truncate font-mono text-xs">{tenant.id}</span>
          <CopyButton value={tenant.id} label="Copy tenant ID" />
        </OverviewFact>
        <OverviewFact label="Key">
          <span className="font-mono text-xs">{tenant.key}</span>
          <CopyButton value={tenant.key} label="Copy tenant key" />
        </OverviewFact>
        <OverviewFact label="Plan">
          <TenantPlanBadge plan={tenant.plan} />
        </OverviewFact>
        <OverviewFact label="Status">
          <ResourceStatusBadge status={tenant.resourceStatus} />
        </OverviewFact>
        <OverviewFact label="Created">{formatDateTime(tenant.createdAt)}</OverviewFact>
        <OverviewFact label="Updated">
          {formatDateTime(tenant.updatedAt)}
          <span className="text-muted-foreground">({formatRelativeTime(tenant.updatedAt)})</span>
        </OverviewFact>
        <OverviewFact label="Version">
          <span className="font-mono text-xs">v{tenant.version}</span>
        </OverviewFact>
        <OverviewFact label="Description" wide>
          {tenant.description ? <span>{tenant.description}</span> : <span className="text-muted-foreground">{'\u2014'}</span>}
        </OverviewFact>
      </dl>
    </Card>
  );
}

/** Frame 12.1 — Tenant detail: header + lifecycle actions + URL-synced tabs. */
export function TenantDetailScreen({ id }: { id: string }) {
  const router = useRouter();
  const { data, isLoading, error, refetch } = useTenant(id);
  const tenant = data?.data;
  useTrailingBreadcrumb(tenant?.name);
  const [tabParam, setTabParam] = useQueryState('tab', parseAsString.withDefault('overview'));
  const [lifecycle, setLifecycle] = useState<LifecycleRequest | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  // TASK-986 W2 — `plan` is a SUPER_ADMIN-only field on the gateway (D-1), so
  // the editor is offered to nobody else. Menu visibility only; the server
  // remains the enforcement point.
  const session = useSession();
  const isElevated = session.data?.effectiveIsElevated ?? false;

  if (isLoading) {
    return <TenantDetailSkeleton />;
  }
  if (error instanceof GatewayError && error.isNotFound) {
    // 404-over-403 posture: cross-tenant and missing look identical.
    return (
      <div className="flex flex-col gap-4">
        <ErrorState title="Tenant not found" error={new Error('It may not exist or you may not have access.')} />
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => router.push('/tenants')}>
            <IconArrowLeft aria-hidden />
            Back to tenants
          </Button>
        </div>
      </div>
    );
  }
  if (error || !tenant) {
    return <ErrorState error={error ?? new Error('The tenant could not be loaded.')} onRetry={() => refetch()} />;
  }

  const tab = (TAB_VALUES as readonly string[]).includes(tabParam) ? tabParam : 'overview';
  const status = tenant.resourceStatus;
  const reserved = isReservedTenant(tenant.id);

  return (
    <Tabs value={tab} onValueChange={(next) => setTabParam(next === 'overview' ? null : next)} className="flex min-h-0 flex-1 flex-col">
      <ScreenTemplate
        header={
          <PageHeader
            title={tenant.name}
            meta={
              <>
                <span className="flex items-center gap-1">
                  <span className="font-mono text-xs">{tenant.key}</span>
                  <CopyButton value={tenant.key} label="Copy tenant key" />
                </span>
                <TenantPlanBadge plan={tenant.plan} />
                <ResourceStatusBadge status={status} />
                <span>created {formatDateTime(tenant.createdAt, 'date')}</span>
                <span>updated {formatRelativeTime(tenant.updatedAt)}</span>
              </>
            }
            actions={
              reserved ? (
                // TASK-986 W1 (owner ruling D-5) — the gateway refuses every
                // lifecycle transition AND every PATCH on the two reserved
                // rows with a 403. Withhold the actions and say why, rather
                // than offering a control that can only fail (rule 11 §7).
                <span className="text-muted-foreground flex items-center gap-2 text-sm">
                  <IconLock aria-hidden />
                  {RESERVED_TENANT_REASON}
                </span>
              ) : (
                <>
                  {session.data?.workingTenantId === tenant.id ? (
                    // Checkpoints is a tier 30-49 screen scoped to the working tenant,
                    // so the link is offered only while this tenant IS the working one.
                    <Button variant="outline" asChild>
                      <a href="/checkpoints">
                        <IconDatabaseExport aria-hidden />
                        Checkpoints
                      </a>
                    </Button>
                  ) : null}
                  {isElevated ? (
                    <Button variant="outline" onClick={() => setPlanOpen(true)}>
                      Change plan
                    </Button>
                  ) : null}
                  {isElevated ? (
                    // TASK-1188 J4 — `@CanManage('Tenant')` (platform admin) on the gateway; offered to nobody else.
                    <Button variant="outline" onClick={() => setSyncOpen(true)}>
                      <IconRefresh aria-hidden />
                      Sync platform content
                    </Button>
                  ) : null}
                  {status === 'ENABLED' ? (
                    <Button variant="outline" onClick={() => setLifecycle({ action: 'suspend', tenant })}>
                      <IconPlayerPause aria-hidden />
                      Suspend
                    </Button>
                  ) : null}
                  {status === 'SUSPENDED' || status === 'ARCHIVED' ? (
                    <Button variant="outline" onClick={() => setLifecycle({ action: 'restore', tenant })}>
                      <IconRestore aria-hidden />
                      Restore
                    </Button>
                  ) : null}
                  {status !== 'ARCHIVED' ? (
                    <Button variant="outline" onClick={() => setLifecycle({ action: 'archive', tenant })}>
                      <IconArchive aria-hidden />
                      Archive
                    </Button>
                  ) : null}
                  <Button variant="destructive" onClick={() => setLifecycle({ action: 'delete', tenant })}>
                    <IconTrash aria-hidden />
                    Delete
                  </Button>
                </>
              )
            }
          />
        }
        tabs={
          <TabsList variant="line">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="usage">Usage</TabsTrigger>
            <TabsTrigger value="configs">Configs</TabsTrigger>
            <TabsTrigger value="tags">Tags</TabsTrigger>
            <TabsTrigger value="frontend-config">Frontend config</TabsTrigger>
          </TabsList>
        }
        footer={
          <StatusFooter
            start={<ResourceStatusBadge status={status} />}
            end={
              <span aria-hidden className="font-mono">
                GET /admin/tenants/{tenant.id}
              </span>
            }
          />
        }
      >
        <TabsContent value="overview">
          <OverviewTab tenant={tenant} />
        </TabsContent>
        <TabsContent value="usage">
          <TenantUsageTab id={id} />
        </TabsContent>
        <TabsContent value="configs">
          <TenantConfigsTab id={id} />
        </TabsContent>
        <TabsContent value="tags">
          <TenantTagsTab id={id} />
        </TabsContent>
        <TabsContent value="frontend-config">
          <TenantFrontendConfigTab tenantId={id} />
        </TabsContent>
      </ScreenTemplate>
      <TenantLifecycleDialogs request={lifecycle} onOpenChange={(open) => !open && setLifecycle(null)} onDeleted={() => router.push('/tenants')} />
      {syncOpen ? <ReferenceSetSyncDialog tenantId={tenant.id} tenantName={tenant.name} open={syncOpen} onOpenChange={setSyncOpen} /> : null}
      {planOpen ? <ChangePlanDialog tenant={tenant} etag={data?.etag} open={planOpen} onOpenChange={setPlanOpen} /> : null}
    </Tabs>
  );
}
