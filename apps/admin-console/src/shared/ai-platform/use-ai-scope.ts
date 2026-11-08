'use client';

import { useSession } from '@/shared/auth';
import { SYSTEM_TENANT_ID, useTenantNames } from '@/shared/catalog';

export type AiScopeTier = 'platform' | 'tenant';

export interface AiScope {
  /** `platform` = a platform admin with no working tenant (every tenant, the SYSTEM defaults). `tenant` = one tenant. */
  tier: AiScopeTier;
  /** The tenant every read and write is parameterised by (the SYSTEM id on the platform tier). */
  tenantId: string;
  label: string;
  elevated: boolean;
  /** True until the session has arrived, so a screen never flashes the wrong view. */
  isLoading: boolean;
}

/**
 * TASK-1166 — the AI Platform screens that differ for a platform admin and a tenant admin read
 * the same projection of the session: an elevated caller with no working tenant is the platform
 * view; a working tenant (or a tenant-bound caller) is that tenant's view. Tenancy is never a
 * toggle on the screen (`ResolvedProviderScope`, TASK-932 R-12).
 */
export function useAiScope(): AiScope {
  const session = useSession();
  const tenantNames = useTenantNames();
  const isLoading = session.data === undefined && !session.isError;
  const elevated = session.data?.effectiveIsElevated ?? false;
  const scopedTenantId = session.data?.effectiveTenantId ?? session.data?.effectiveUser.tenantId ?? null;
  if (elevated && !scopedTenantId) {
    return { tier: 'platform', tenantId: SYSTEM_TENANT_ID, label: 'All tenants', elevated, isLoading };
  }
  const tenantId = scopedTenantId ?? SYSTEM_TENANT_ID;
  return { tier: 'tenant', tenantId, label: session.data?.workingTenantName ?? tenantNames.get(tenantId) ?? tenantId, elevated, isLoading };
}
