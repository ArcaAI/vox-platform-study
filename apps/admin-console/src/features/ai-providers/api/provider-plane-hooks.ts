'use client';

import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { MODEL_CATALOGUE_QUERY_KEY } from '@/shared/catalog/hooks';
import { listProviderConnections } from './client';
import { providerConnectionKeys } from './keys';
import {
  deleteProviderConnectionWithReason,
  discoverProviderModels,
  getActivitySummary,
  getOptOuts,
  getProviderActivity,
  listConnectionActions,
  putOptOut,
  registerModelsFromProvider,
  restoreProviderConnection,
  suspendProviderConnection,
  type ActivityWindow,
  type OptOutChange,
  type RegisterFromProviderRequest,
} from './provider-plane';
import type { ProviderConnection, ProviderService } from './types';

/** The capabilities the Providers screens list: inference only. Rerank, vector and the weight store are platform services. */
export const INFERENCE_SERVICES = ['llm', 'stt', 'tts', 'embeddings'] as const satisfies readonly ProviderService[];
export type InferenceService = (typeof INFERENCE_SERVICES)[number];

export interface ConnectionsByService {
  rows: ProviderConnection[];
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

/**
 * Every inference capability's connection rows for one tenant, read in parallel and flattened.
 * Each service list is its own cache entry (the per-service key), so a save that invalidates one
 * capability refreshes exactly that part. A service the caller may not read (403/404) is an error
 * for the whole read: a list that silently drops a capability would undercount the providers.
 */
export function useAllProviderConnections(tenantId: string | undefined, enabled = true, services: readonly ProviderService[] = INFERENCE_SERVICES): ConnectionsByService {
  const results = useQueries({
    queries: services.map((service) => ({
      queryKey: providerConnectionKeys.list(service, tenantId),
      queryFn: () => listProviderConnections(service, tenantId),
      enabled,
    })),
  });
  const failed = results.find((result) => result.isError);
  return {
    rows: results.flatMap((result) => result.data ?? []),
    isLoading: results.some((result) => result.isLoading),
    isError: failed !== undefined,
    error: failed?.error,
    refetch: () => results.forEach((result) => void result.refetch()),
  };
}

/** A stable `[now - hours, now]` window, fixed at mount so the query key does not change every render. */
export function useActivityWindow(hours = 24, tenantId?: string): ActivityWindow {
  const [window] = useState(() => {
    const to = new Date();
    const from = new Date(to.getTime() - hours * 3_600_000);
    return { from: from.toISOString(), to: to.toISOString() };
  });
  return tenantId ? { ...window, tenantId } : window;
}

export function useProviderActivity(window: ActivityWindow, enabled = true) {
  return useQuery({ queryKey: providerConnectionKeys.activity(window), queryFn: () => getProviderActivity(window), enabled });
}

export function useActivitySummary(window: ActivityWindow & { connectionId?: string; provider?: string }, enabled = true) {
  return useQuery({ queryKey: providerConnectionKeys.activitySummary(window), queryFn: () => getActivitySummary(window), enabled });
}

/** Discovery probes the live provider, so it never runs on its own: the caller opts in. */
export function useDiscoverProviderModels(service: ProviderService, slug: string, tenantId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: providerConnectionKeys.discover(service, slug, tenantId),
    queryFn: () => discoverProviderModels(service, slug, tenantId),
    enabled,
    staleTime: 0,
  });
}

export function useConnectionActions(service: ProviderService, slug: string, tenantId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: providerConnectionKeys.actions(service, slug, tenantId),
    queryFn: () => listConnectionActions(service, slug, tenantId),
    enabled,
  });
}

export function useRegisterModelsFromProvider() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: RegisterFromProviderRequest) => registerModelsFromProvider(body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: providerConnectionKeys.root });
      void queryClient.invalidateQueries({ queryKey: MODEL_CATALOGUE_QUERY_KEY });
    },
  });
}

type GovernanceVariables = { service: ProviderService; slug: string; tenantId: string; reason: string };

export function useSuspendProviderConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ service, slug, tenantId, reason }: GovernanceVariables) => suspendProviderConnection(service, slug, tenantId, reason),
    onSuccess: (_data, { tenantId }) => queryClient.invalidateQueries({ queryKey: providerConnectionKeys.tenant(tenantId) }),
  });
}

export function useRestoreProviderConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ service, slug, tenantId, reason }: GovernanceVariables) => restoreProviderConnection(service, slug, tenantId, reason),
    onSuccess: (_data, { tenantId }) => queryClient.invalidateQueries({ queryKey: providerConnectionKeys.tenant(tenantId) }),
  });
}

/** Delete one or more rows of a provider (one per capability), each with the same reason. */
export function useDeleteProviderRows() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ rows, tenantId, reason }: { rows: readonly { service: ProviderService; slug: string }[]; tenantId?: string; reason?: string }) => {
      for (const row of rows) await deleteProviderConnectionWithReason(row.service, row.slug, tenantId, reason);
    },
    onSuccess: (_data, { tenantId }) => {
      void queryClient.invalidateQueries({ queryKey: providerConnectionKeys.tenant(tenantId) });
      void queryClient.invalidateQueries({ queryKey: MODEL_CATALOGUE_QUERY_KEY });
    },
  });
}

export function useOptOuts(tenantId: string | undefined, enabled = true) {
  return useQuery({ queryKey: providerConnectionKeys.optOuts(tenantId), queryFn: () => getOptOuts(tenantId), enabled });
}

export function usePutOptOut(tenantId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (change: OptOutChange) => putOptOut(change, tenantId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: providerConnectionKeys.optOuts(tenantId) }),
  });
}
