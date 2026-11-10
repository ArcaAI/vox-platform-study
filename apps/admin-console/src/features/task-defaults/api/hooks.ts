'use client';

import { useMemo } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTenantCatalog, SYSTEM_TENANT_ID } from '@/shared/catalog';
import {
  getPlatformDefaults,
  getRetrySetting,
  getTaskDefaults,
  getPlatformDefaultsOff,
  getTenantOverrides,
  listAgentsOfTask,
  listRoutingRows,
  putRegistrySetting,
  putRetrySetting,
  replaceTaskDefaults,
  type RetryScope,
} from './client';
import { taskDefaultKeys } from './keys';
import {
  FOLLOW_OVERRIDE_KEYS,
  FOLLOW_PLATFORM_DEFAULTS_KEY,
  RETRY_FALLBACK,
  RETRY_KEYS,
  TASKS,
  TASK_KEYS,
  followsPlatformDefaults,
  isFollowOverride,
  type FollowOverride,
  type TaskKey,
  type AgentLite, type DefaultsTier, type OrderedCandidate, type RetryBudget, type RetryField } from './types';

/** Every routing revision of one tenant (the SYSTEM id reads the platform defaults). */
export function useRoutingRows(tenantId: string, enabled = true) {
  return useQuery({ queryKey: taskDefaultKeys.rows(tenantId), queryFn: () => listRoutingRows(tenantId), enabled, retry: false });
}

/** One tier's defaults for a task, read when the editor opens so the save carries its version. */
export function useTaskDefaults(taskKey: string, tier: DefaultsTier, tenantId: string, enabled = true) {
  return useQuery({
    queryKey: taskDefaultKeys.tier(tier === 'system' ? 'system' : tenantId, taskKey, tier),
    queryFn: () => getTaskDefaults(taskKey, tier, tenantId),
    enabled,
    retry: false,
    // The version must be the one the editor started from, never a background refresh of it.
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
}

export interface ReplaceDefaultsInput {
  tenantId: string;
  taskKey: string;
  tier: DefaultsTier;
  /** The tier version the editor read. */
  version: number;
  desired: readonly OrderedCandidate[];
}

/** Save an edited order: ONE atomic replace on the gateway, so nothing is ever half-saved. */
export function useReplaceTaskDefaults() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tenantId, taskKey, tier, version, desired }: ReplaceDefaultsInput) =>
      replaceTaskDefaults(
        taskKey,
        {
          tier,
          candidates: desired.map((candidate) => ({
            modelId: candidate.modelId,
            ...(candidate.providerConnectionId ? { providerConnectionId: candidate.providerConnectionId } : {}),
            displayName: candidate.label,
          })),
        },
        version,
        tenantId,
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: taskDefaultKeys.root }),
  });
}

/** The platform defaults by name, for step 4 of a tenant's order. */
export function usePlatformDefaults(enabled: boolean) {
  return useQuery({ queryKey: taskDefaultKeys.platformDefaults(), queryFn: getPlatformDefaults, enabled, retry: false });
}

export interface RetryBudgetView {
  isPending: boolean;
  error: Error | null;
  budget: RetryBudget;
  /** The cascade tier that supplied each value, for the "inherited" wording. */
  sources: Record<RetryField, string | null>;
  etags: Record<RetryField, string | null>;
  refetch: () => void;
}

const FIELDS = Object.keys(RETRY_KEYS) as RetryField[];

/** The four `inference.retry.*` values as the given scope resolves them. */
export function useRetryBudget(scope: RetryScope, enabled = true): RetryBudgetView {
  const queries = useQueries({
    queries: FIELDS.map((field) => ({
      queryKey: [...taskDefaultKeys.retry(scope), field],
      queryFn: () => getRetrySetting(RETRY_KEYS[field], scope),
      enabled,
      retry: false,
    })),
  });
  const budget = { ...RETRY_FALLBACK };
  const sources = {} as Record<RetryField, string | null>;
  const etags = {} as Record<RetryField, string | null>;
  FIELDS.forEach((field, index) => {
    const data = queries[index]?.data;
    const value = data?.data.value;
    if (typeof value === 'number') budget[field] = value;
    sources[field] = data?.data.sourceScope ?? null;
    etags[field] = data?.etag ?? null;
  });
  return {
    isPending: queries.some((query) => query.isPending),
    error: (queries.find((query) => query.error)?.error as Error | undefined) ?? null,
    budget,
    sources,
    etags,
    refetch: () => queries.forEach((query) => void query.refetch()),
  };
}

export function useSaveRetryBudget(scope: RetryScope) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ values, etags }: { values: Partial<RetryBudget>; etags: Record<RetryField, string | null> }) => {
      for (const field of FIELDS) {
        const value = values[field];
        if (value !== undefined) await putRetrySetting(RETRY_KEYS[field], value, scope, etags[field]);
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: taskDefaultKeys.retry(scope) }),
  });
}

export interface PlatformDefaultsSwitchView {
  isPending: boolean;
  error: Error | null;
  /** The tenant-wide switch, as the scope resolves it (`true` when nothing is stored). */
  follow: boolean;
  overrides: Record<TaskKey, FollowOverride>;
  /** Per task: may the platform default serve this tenant. */
  effective: Record<TaskKey, boolean>;
  /** ETag of each key's row at the scope, by registry key. */
  etags: Record<string, string | null>;
}

const SWITCH_KEYS = [FOLLOW_PLATFORM_DEFAULTS_KEY, ...TASK_KEYS.map((task) => FOLLOW_OVERRIDE_KEYS[task])];

/**
 * TASK-1168 OD-2 — the "Follow platform defaults" switch and its three per-task overrides, read
 * like the retry budget: one registry read per key at the given scope, the ETag kept for the write.
 */
export function usePlatformDefaultsSwitch(scope: RetryScope, enabled = true): PlatformDefaultsSwitchView {
  const queries = useQueries({
    queries: SWITCH_KEYS.map((key) => ({
      queryKey: [...taskDefaultKeys.platformDefaultsSwitch(scope), key],
      queryFn: () => getRetrySetting(key, scope),
      enabled,
      retry: false,
    })),
  });
  const etags: Record<string, string | null> = {};
  SWITCH_KEYS.forEach((key, index) => {
    etags[key] = queries[index]?.data?.etag ?? null;
  });
  const followValue = queries[0]?.data?.data.value;
  const follow = typeof followValue === 'boolean' ? followValue : true;
  const overrides = {} as Record<TaskKey, FollowOverride>;
  const effective = {} as Record<TaskKey, boolean>;
  TASK_KEYS.forEach((task, index) => {
    const value = queries[index + 1]?.data?.data.value;
    overrides[task] = isFollowOverride(value) ? value : 'inherit';
    effective[task] = followsPlatformDefaults(follow, overrides[task]);
  });
  return {
    isPending: queries.some((query) => query.isPending),
    error: (queries.find((query) => query.error)?.error as Error | undefined) ?? null,
    follow,
    overrides,
    effective,
    etags,
  };
}

/** Write one `inference.platformDefaults.*` key at the scope, preconditioned on the read's ETag. */
export function useSavePlatformDefaultsSetting(scope: RetryScope) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ key, value, etag }: { key: string; value: boolean | FollowOverride; etag: string | null }) => putRegistrySetting(key, value, scope, etag),
    onSettled: () => queryClient.invalidateQueries({ queryKey: taskDefaultKeys.platformDefaultsSwitch(scope) }),
  });
}

/** Agents of every task, so the tenant view can count those whose fallback switch is off. */
export function useFallbackOffAgents(enabled: boolean): { isPending: boolean; byTask: Record<string, AgentLite[]> } {
  const queries = useQueries({
    queries: TASKS.map((task) => ({
      queryKey: taskDefaultKeys.agents(task.agentTask),
      queryFn: () => listAgentsOfTask(task.agentTask),
      enabled,
      retry: false,
    })),
  });
  const byTask: Record<string, AgentLite[]> = {};
  TASKS.forEach((task, index) => {
    const agents = queries[index]?.data ?? [];
    byTask[task.key] = agents.filter((agent) => agent.status === 'PUBLISHED' && fallbackIsOff(agent));
  });
  return { isPending: queries.some((query) => query.isPending), byTask };
}

/** `parameters.fallback.autoSwitch === false` — the agent opted out of switching to a fallback model. */
export function fallbackIsOff(agent: Pick<AgentLite, 'parameters'>): boolean {
  const fallback = agent.parameters?.fallback;
  return typeof fallback === 'object' && fallback !== null && (fallback as { autoSwitch?: unknown }).autoSwitch === false;
}

/**
 * How many customer tenants hold a task default of their own, per task: one grouped count on the
 * gateway (`GET admin/routing-policies/tenant-overrides`). Names come from the tenant catalogue.
 */
export function useOverridingTenants(enabled: boolean) {
  const catalog = useTenantCatalog();
  const overrides = useQuery({ queryKey: taskDefaultKeys.overrides(), queryFn: getTenantOverrides, enabled, retry: false });
  return useMemo(() => {
    const tenants = (catalog.data ?? []).filter((tenant) => tenant.id !== SYSTEM_TENANT_ID);
    const nameOf = new Map(tenants.map((tenant) => [tenant.id, tenant.name]));
    const byTask: Record<string, string[]> = {};
    const counts: Record<string, number> = {};
    TASKS.forEach((task) => {
      const entry = overrides.data?.find((row) => row.taskKey === task.key);
      counts[task.key] = entry?.tenantCount ?? 0;
      byTask[task.key] = (entry?.tenantIds ?? []).map((id) => nameOf.get(id) ?? id);
    });
    return {
      isPending: catalog.isPending || overrides.isPending,
      error: (overrides.error as Error | null) ?? null,
      tenantCount: tenants.length,
      tenantNames: tenants.map((tenant) => tenant.name),
      counts,
      byTask,
    };
  }, [catalog.data, catalog.isPending, overrides.data, overrides.isPending, overrides.error]);
}

/**
 * TASK-1168 AC-10: the customer tenants that turned platform defaults off, per task
 * (`GET admin/routing-policies/platform-defaults-off`). `error` set means "unknown", never zero.
 */
export function usePlatformDefaultsOff(enabled: boolean) {
  const query = useQuery({ queryKey: taskDefaultKeys.platformDefaultsOff(), queryFn: getPlatformDefaultsOff, enabled, retry: false });
  return {
    isPending: query.isPending,
    error: (query.error as Error | null) ?? null,
    byTask: (taskKey: string) => query.data?.find((row) => row.taskKey === taskKey) ?? { taskKey, count: 0, tenants: [] },
  };
}
