'use client';

import { useMemo } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTenantCatalog, SYSTEM_TENANT_ID } from '@/shared/catalog';
import { applyOrderChange, getRetrySetting, listAgentsOfTask, listRoutingRows, putRetrySetting, type RetryScope } from './client';
import { taskDefaultKeys } from './keys';
import { chainOf, planOrderChange } from './order';
import { RETRY_FALLBACK, RETRY_KEYS, TASKS, type AgentLite, type OrderedCandidate, type RetryBudget, type RetryField, type RoutingRow } from './types';

/** Every routing revision of one tenant (the SYSTEM id reads the platform defaults). */
export function useRoutingRows(tenantId: string, enabled = true) {
  return useQuery({ queryKey: taskDefaultKeys.rows(tenantId), queryFn: () => listRoutingRows(tenantId), enabled, retry: false });
}

export interface ApplyOrderInput {
  tenantId: string;
  taskKey: string;
  rows: readonly RoutingRow[];
  desired: readonly OrderedCandidate[];
}

/** Save an edited order: author, activate, elect, then remove, in that order. */
export function useApplyOrder() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ tenantId, taskKey, rows, desired }: ApplyOrderInput) => {
      const chain = chainOf(rows, taskKey);
      await applyOrderChange({ tenantId, taskKey, chain, plan: planOrderChange(chain, desired) });
    },
    onSettled: (_data, _error, variables) => queryClient.invalidateQueries({ queryKey: taskDefaultKeys.rows(variables.tenantId) }),
  });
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

const OVERRIDE_TENANT_CAP = 50;

/**
 * How many customer tenants hold a task default of their own, per task.
 *
 * There is no cross-tenant read of routing rows, so this asks once per tenant (capped); the
 * result says when it stopped counting. A tenant the caller cannot read counts as no opinion.
 */
export function useOverridingTenants(enabled: boolean) {
  const catalog = useTenantCatalog();
  const tenants = useMemo(
    () => (catalog.data ?? []).filter((tenant) => tenant.id !== SYSTEM_TENANT_ID).slice(0, OVERRIDE_TENANT_CAP),
    [catalog.data],
  );
  const queries = useQueries({
    queries: tenants.map((tenant) => ({
      queryKey: taskDefaultKeys.rows(tenant.id),
      queryFn: () => listRoutingRows(tenant.id),
      enabled: enabled && catalog.isSuccess,
      retry: false,
    })),
  });
  const counts: Record<string, string[]> = {};
  const tenantNames = tenants.map((tenant) => tenant.name);
  TASKS.forEach((task) => {
    counts[task.key] = [];
  });
  tenants.forEach((tenant, index) => {
    const rows = queries[index]?.data ?? [];
    TASKS.forEach((task) => {
      if (chainOf(rows, task.key).length > 0) counts[task.key]?.push(tenant.name);
    });
  });
  return {
    isPending: catalog.isPending || queries.some((query) => query.isPending),
    tenantCount: tenants.length,
    tenantNames,
    capped: (catalog.data ?? []).filter((tenant) => tenant.id !== SYSTEM_TENANT_ID).length > OVERRIDE_TENANT_CAP,
    byTask: counts,
  };
}
