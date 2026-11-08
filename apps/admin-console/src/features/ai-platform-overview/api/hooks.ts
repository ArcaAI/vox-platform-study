'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { SYSTEM_TENANT_ID, useModelCatalogue } from '@/shared/catalog';

export interface OverviewSummary {
  requests: number;
  attempts: number;
  failedRequests: number;
  failurePct: number | null;
  fallbackServedPct: number | null;
  p95LatencyMs: number | null;
}

export interface OverviewProviderRow {
  connectionId: string | null;
  provider: string;
  slug: string | null;
  name: string | null;
  kind: 'built-in' | 'tenant';
  tenantId: string | null;
  tenantName: string | null;
  attempts: number;
  errors: number;
  errorRatePct: number;
  p95LatencyMs: number | null;
  /** TASK-1166 L4 — the connection's last scheduled probe, tenant endpoints included. */
  healthStatus: string | null;
  healthCheckedAt: string | null;
  enabled: boolean | null;
  suspended: boolean;
}

const DAY_MS = 86_400_000;

/** The last 24 hours, anchored on the minute so query keys stay stable. */
export function useOverviewWindow(): { from: string; to: string; anchor: number } {
  const [anchor] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  return { from: new Date(anchor - DAY_MS).toISOString(), to: new Date(anchor).toISOString(), anchor };
}

export function useOverviewSummary(enabled: boolean) {
  const { from, to } = useOverviewWindow();
  return useQuery({
    queryKey: ['ai-platform-overview', 'summary', from, to],
    queryFn: () => getJson<OverviewSummary>('admin/inference-activity/summary', { from, to }),
    enabled,
    retry: false,
  });
}

export function useOverviewProviders(enabled: boolean) {
  const { from, to } = useOverviewWindow();
  return useQuery({
    queryKey: ['ai-platform-overview', 'providers', from, to],
    queryFn: () => getJson<{ data: OverviewProviderRow[] }>('admin/inference-activity/providers', { from, to }),
    enabled,
    retry: false,
  });
}

export const TASKS = [
  { key: 'text.generation', label: 'Text generation', hint: 'LLM' },
  { key: 'stt.transcribe', label: 'Speech-to-text', hint: 'Speech-to-text' },
  { key: 'tts.synthesize', label: 'Text-to-speech', hint: 'Text-to-speech' },
] as const;

interface RoutingRowLite {
  taskKey: string;
  modelId: string | null;
  displayName: string | null;
  status: string;
  enabled: boolean;
  priority: number;
  resourceStatus?: string;
}

export interface PlatformTaskDefault {
  key: string;
  label: string;
  /** `null` when the task has no platform default. */
  model: string | null;
  provider: string | null;
}

/** The first platform default of each task (the SYSTEM routing rows) with the model named from the catalogue. */
export function usePlatformTaskDefaults(enabled: boolean) {
  const rows = useQuery({
    queryKey: ['ai-platform-overview', 'routing', SYSTEM_TENANT_ID],
    queryFn: () => getJson<RoutingRowLite[]>('admin/routing-policies', { tenantId: SYSTEM_TENANT_ID }),
    enabled,
    retry: false,
  });
  const catalogue = useModelCatalogue();
  const byId = new Map((catalogue.data?.models ?? []).map((model) => [model.id, model]));
  const defaults: PlatformTaskDefault[] = TASKS.map((task) => {
    const first = (rows.data ?? [])
      .filter((row) => row.taskKey === task.key && row.status === 'ACTIVE' && row.enabled && row.resourceStatus !== 'DELETED')
      .sort((a, b) => a.priority - b.priority)[0];
    const model = first?.modelId ? byId.get(first.modelId) : undefined;
    return {
      key: task.key,
      label: task.label,
      model: first ? (model?.slug ?? first.displayName?.split(' · ')[0] ?? 'Unnamed model') : null,
      provider: first ? (model?.provider ?? first.displayName?.split(' · ')[1] ?? null) : null,
    };
  });
  return {
    isPending: rows.isPending && enabled,
    error: (rows.error as Error | null) ?? null,
    defaults,
    allSet: defaults.every((entry) => entry.model !== null),
    anyModelRegistered: (catalogue.data?.models.length ?? 0) > 0,
    catalogueReady: !catalogue.isPending,
  };
}
