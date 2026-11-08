'use client';

import { BuiltInProviderDetail } from './detail/built-in-provider-detail';
import { TenantEndpointDetail } from './detail/tenant-endpoint-detail';
import { ScopeSkeleton } from './shared/scope-skeleton';
import { YourEndpointDetail } from './tenant/your-endpoint-detail';
import { useProviderScope } from './use-provider-scope';

export interface ProviderDetailScreenProps {
  /** The provider's slug (or a legacy engine id, from `/ai-services/<engine>`). */
  id: string;
  /** Set when a platform admin opens a tenant endpoint. */
  tenantId?: string;
  initialTab?: string;
}

/**
 * `/ai-providers/[id]`. A platform admin sees a built-in provider, or (with `?tenantId=`) a tenant's
 * endpoint with the "Acting on" banner; a tenant admin sees their own endpoint or a built-in, read-only.
 */
export function ProviderDetailScreen({ id, tenantId, initialTab }: ProviderDetailScreenProps) {
  const scope = useProviderScope();
  if (scope.isLoading) return <ScopeSkeleton />;
  if (scope.tier === 'platform') {
    return tenantId ? <TenantEndpointDetail id={id} tenantId={tenantId} /> : <BuiltInProviderDetail id={id} initialTab={initialTab} />;
  }
  return <YourEndpointDetail id={id} scope={scope} initialTab={initialTab} />;
}
