'use client';

/**
 * TASK-1168 (OD-4, OD-7) — HOPE's own services (STT and its worker, NLP, guardrail, TTS) as
 * platform admins see them on Providers › Built-in. `GET admin/ai-services/hope-services` is
 * super-admin only (frozen lane-B contract); health is the stored readiness snapshot, refreshed
 * with `POST admin/ai-services/readiness/refresh`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getJson, postJson } from '@/shared/api';
import type { ProviderStatusKey } from '../model/provider-catalogue';
import { providerConnectionKeys } from './keys';

import { HOPE_SERVICE_IDS, HOPE_SERVICE_LABEL, hopeServiceHref, isHopeServiceId, type HopeServiceId } from '../model/hope-service-ids';

export { HOPE_SERVICE_IDS, HOPE_SERVICE_LABEL, hopeServiceHref, isHopeServiceId, type HopeServiceId };

export type HopeServiceStatus = 'HEALTHY' | 'DEGRADED' | 'UNREACHABLE' | 'NOT_CHECKED';

export interface HopeService {
  id: HopeServiceId;
  status: HopeServiceStatus;
  detail: string | null;
  /** `null` = the service does not report one. */
  version: string | null;
  checkedAt: string | null;
  models: { id: string; slug: string; name: string | null }[];
  reachedThrough: { connectionId: string; slug: string; name: string } | null;
  queue: { name: string; depth: number | null; oldestAgeMs: number | null } | null;
}

export interface HopeServicesResponse {
  services: HopeService[];
  checkedAt: string | null;
}

const STATUS_KEY: Readonly<Record<HopeServiceStatus, ProviderStatusKey>> = {
  HEALTHY: 'healthy',
  DEGRADED: 'degraded',
  UNREACHABLE: 'unreachable',
  NOT_CHECKED: 'not-tested',
};

export function hopeStatusKey(status: HopeServiceStatus): ProviderStatusKey {
  return STATUS_KEY[status] ?? 'not-tested';
}

export const HOPE_SERVICES_PATH = 'admin/ai-services/hope-services';

export function getHopeServices(): Promise<HopeServicesResponse> {
  return getJson(HOPE_SERVICES_PATH);
}

/** Runs a real probe; rate-limited on the gateway, so only ever a deliberate action. */
export function refreshReadiness(): Promise<unknown> {
  return postJson('admin/ai-services/readiness/refresh');
}

export const hopeServiceKeys = {
  all: () => [...providerConnectionKeys.root, 'hope-services'] as const,
};

export function useHopeServices(enabled = true) {
  return useQuery({ queryKey: hopeServiceKeys.all(), queryFn: getHopeServices, enabled, retry: false, staleTime: 15_000, refetchInterval: 60_000 });
}

/** Refresh, then re-read the HOPE services (the refresh answers with the readiness document, not this shape). */
export function useRefreshHopeServices() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: refreshReadiness,
    onSettled: () => Promise.all([queryClient.invalidateQueries({ queryKey: hopeServiceKeys.all() }), queryClient.invalidateQueries({ queryKey: [...providerConnectionKeys.root, 'hope-service'] })]),
  });
}
