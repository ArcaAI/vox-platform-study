'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { MODEL_CATALOGUE_QUERY_KEY } from '@/shared/catalog/hooks';
import { aiModelKeys } from './keys';
import {
  changeModelAvailability,
  discoverProviderModels,
  listTenantOptOuts,
  registerFromProvider,
  setTenantOptOut,
  type AiPlan,
  type RegisterFromProviderRequest,
} from './platform-models';

/** Every registry-shaped read, plus the catalogue the agent pickers read. */
function useInvalidateRegistryAndCatalogue() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: aiModelKeys.root }),
      queryClient.invalidateQueries({ queryKey: MODEL_CATALOGUE_QUERY_KEY }),
    ]);
}

/** The provider's `/v1/models`, flagged registered or discovered. Fired when a provider is picked, never on mount. */
export function useDiscoverProviderModels(service: string | null, slug: string | null) {
  return useQuery({
    queryKey: aiModelKeys.providerDiscovery(service ?? '', slug ?? ''),
    queryFn: () => discoverProviderModels(service as string, slug as string),
    enabled: !!service && !!slug,
    retry: false,
    staleTime: 0,
  });
}

export function useRegisterFromProvider() {
  const invalidate = useInvalidateRegistryAndCatalogue();
  return useMutation({ mutationFn: (body: RegisterFromProviderRequest) => registerFromProvider(body), onSuccess: invalidate });
}

/**
 * The dry run: who loses the model if it were limited to `plans` (and, TASK-1188 C-3, published to `tenants`;
 * omitted = unchanged). Writes nothing.
 */
export function useAvailabilityImpact(id: string | null, plans: readonly AiPlan[], enabled = true, tenants?: readonly string[]) {
  return useQuery({
    queryKey: aiModelKeys.availabilityImpact(id ?? '', plans, tenants),
    queryFn: () => changeModelAvailability(id as string, [...plans], true, tenants === undefined ? {} : { limitedToTenants: tenants }),
    enabled: !!id && enabled,
    retry: false,
    staleTime: 0,
  });
}

/** The write. `version` is the row version read when the editor opened: a change made since is a 412, not an overwrite. */
export function useApplyAvailability() {
  const invalidate = useInvalidateRegistryAndCatalogue();
  return useMutation({
    mutationFn: ({ id, plans, tenants, version }: { id: string; plans: AiPlan[]; tenants?: readonly string[]; version?: number }) =>
      changeModelAvailability(id, plans, false, { limitedToTenants: tenants, expectedVersion: version }),
    onSuccess: invalidate,
  });
}

export function useTenantOptOuts(enabled = true) {
  return useQuery({ queryKey: aiModelKeys.optOuts(), queryFn: listTenantOptOuts, enabled, retry: false });
}

/** Switch a built-in model off or on for the caller's own tenant. Refreshes the catalogue so every picker agrees. */
export function useSetTenantOptOut() {
  const invalidate = useInvalidateRegistryAndCatalogue();
  return useMutation({
    mutationFn: ({ modelId, optedOut }: { modelId: string; optedOut: boolean }) => setTenantOptOut({ modelId }, optedOut),
    onSuccess: invalidate,
  });
}

// ── Last-7-days usage of one model (inference activity summary) ─────────────────────────────────────

export interface ModelUsage7d {
  attempts: number;
  failurePct: number | null;
  p95LatencyMs: number | null;
  fallbackServed: number;
  buckets: number[];
  from: string;
  to: string;
}

interface ActivitySummary {
  attempts: number;
  failurePct: number | null;
  p95LatencyMs?: number | null;
  buckets: { attempts: number; fallbackServed: number }[];
}

/** `GET admin/inference-activity/summary` for the model over the last 7 days (the API's hard window cap). */
export function useModelUsage7d(model: string | null) {
  return useQuery({
    queryKey: aiModelKeys.usage7d(model ?? ''),
    enabled: !!model,
    retry: false,
    queryFn: async (): Promise<ModelUsage7d> => {
      const to = new Date();
      const from = new Date(to.getTime() - 7 * 24 * 3600 * 1000);
      const summary = await getJson<ActivitySummary & { p95LatencyMs?: number | null }>('admin/inference-activity/summary', {
        from: from.toISOString(),
        to: to.toISOString(),
        model: model as string,
      });
      return {
        attempts: summary.attempts,
        failurePct: summary.failurePct,
        p95LatencyMs: summary.p95LatencyMs ?? null,
        fallbackServed: summary.buckets.reduce((sum, bucket) => sum + bucket.fallbackServed, 0),
        buckets: summary.buckets.map((bucket) => bucket.attempts),
        from: from.toISOString(),
        to: to.toISOString(),
      };
    },
  });
}
