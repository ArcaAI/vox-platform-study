'use client';

import Link from 'next/link';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { StatusFooter } from '@/shared/page/status-footer';
import { ErrorState } from '@/shared/state/error-state';
import { useAiScope } from '@/shared/ai-platform/use-ai-scope';
import { usePlatformDefaults, useRoutingRows } from '../api/hooks';
import { PlatformView } from './platform-view';
import { TenantView } from './tenant-view';
import { useCandidates } from './use-candidates';

function ScreenSkeleton() {
  return (
    <div role="status" aria-label="Loading task defaults" className="flex flex-col gap-3">
      <Skeleton className="h-10 w-full" />
      {Array.from({ length: 4 }, (_, index) => (
        <Skeleton key={index} className="h-14 w-full" />
      ))}
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

/**
 * `/task-defaults` — the model each task uses when an agent's own models can't (TASK-1166 AC-F1,
 * AC-F2). The platform view edits the SYSTEM defaults every tenant inherits; the tenant view edits
 * the tenant's own default over them. The working tenant picks the view, never a toggle.
 */
export function TaskDefaultsScreen() {
  const scope = useAiScope();
  const candidates = useCandidates();
  const platform = scope.tier === 'platform';
  const ownRows = useRoutingRows(scope.tenantId, !scope.isLoading);
  // A tenant admin cannot read the SYSTEM rows; it reads the platform defaults by name instead.
  // When even that cannot be read, the view says "Set by HOPE".
  const platformDefaults = usePlatformDefaults(!scope.isLoading && !platform);

  const loading = scope.isLoading || ownRows.isPending;
  return (
    <ScreenTemplate
      header={
        <PageHeader
          title="Task defaults"
          meta={
            <span>
              {platform
                ? 'The model each task uses when a tenant has no default of its own.'
                : 'Which model handles each task when an agent’s own models can’t. Leave a task on the platform default to get the model HOPE recommends.'}
            </span>
          }
          actions={
            <Button asChild variant="outline" size="sm">
              <Link href="/ai-models">{platform ? 'Model registry' : 'Models'}</Link>
            </Button>
          }
        />
      }
      footer={
        <StatusFooter
          start={<span>{platform ? 'Platform defaults · applies to every tenant that has none of its own' : `${scope.label} · tenant defaults`}</span>}
          end={<span className="font-mono">{platform ? 'Scope: SYSTEM' : `Scope: ${scope.label}`}</span>}
        />
      }
    >
      {loading ? (
        <ScreenSkeleton />
      ) : ownRows.error ? (
        <ErrorState title="Could not load task defaults" error={ownRows.error} onRetry={() => void ownRows.refetch()} />
      ) : platform ? (
        <PlatformView rows={ownRows.data ?? []} candidates={candidates} />
      ) : (
        <TenantView
          tenantId={scope.tenantId}
          tenantLabel={scope.label}
          ownRows={ownRows.data ?? []}
          platformDefaults={platformDefaults.data ?? null}
          candidates={candidates}
          readOnlyReason={scope.elevated ? 'Only a tenant admin can change this for their hospital' : null}
        />
      )}
    </ScreenTemplate>
  );
}
