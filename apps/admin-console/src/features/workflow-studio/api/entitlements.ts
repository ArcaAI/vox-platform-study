'use client';

/**
 * TASK-1080 F-12 — which plan features the working tenant holds, for the palette's entitlement
 * gating (a node type with an `entitlementKey` the tenant lacks renders disabled, with the reason).
 * Read from `GET tenants/me/entitlements` here rather than from the account feature (features never
 * import each other). Display only: the gateway still refuses a graph that uses an unentitled node.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { workflowStudioKeys } from './keys';

export interface StudioEntitlements {
  gated?: boolean;
  enforcementEnabled?: boolean;
  features?: Record<string, boolean>;
}

/** `undefined` = gate nothing (enforcement off, an ungated tenant, or not read yet). */
export function entitledFeatureKeysOf(capabilities: StudioEntitlements | undefined): Set<string> | undefined {
  if (!capabilities || capabilities.gated === false || capabilities.enforcementEnabled === false) return undefined;
  return new Set(Object.entries(capabilities.features ?? {}).flatMap(([key, on]) => (on === true ? [key] : [])));
}

export function useEntitledFeatureKeys(): Set<string> | undefined {
  const query = useQuery({
    queryKey: [...workflowStudioKeys.root, 'entitlements'] as const,
    queryFn: () => getJson<StudioEntitlements>('tenants/me/entitlements'),
    staleTime: 60_000,
  });
  return useMemo(() => entitledFeatureKeysOf(query.data), [query.data]);
}
