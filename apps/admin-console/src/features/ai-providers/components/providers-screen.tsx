'use client';

import { PlatformProvidersView } from './platform/platform-providers-view';
import { ScopeSkeleton } from './shared/scope-skeleton';
import { TenantProvidersView } from './tenant/tenant-providers-view';
import { useProviderScope } from './use-provider-scope';

/**
 * Providers (`/ai-providers`, TASK-1166 D-1). The session decides the view: a platform admin with no
 * working tenant sees the platform tabs (Built-in · Tenant endpoints); a tenant admin, or a platform
 * admin acting as a tenant, sees that tenant's tabs (Built-in · Your endpoints). Nothing renders until
 * the session has hydrated, so one view never flashes before the other.
 */
export function ProvidersScreen() {
  const scope = useProviderScope();
  if (scope.isLoading) return <ScopeSkeleton />;
  return scope.tier === 'platform' ? <PlatformProvidersView /> : <TenantProvidersView scope={scope} />;
}
