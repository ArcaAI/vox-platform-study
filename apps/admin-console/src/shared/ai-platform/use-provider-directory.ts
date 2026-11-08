'use client';

import { LEGACY_ENGINE_PROVIDER_IDS, PROVIDER_TYPE_IDS } from '@arcaai/types';
import { useQueries } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import { CLOUD_VENDOR_COPY, CLOUD_VENDOR_IDS, PROVIDER_TYPE_COPY } from './provider-types';

/** The capabilities a provider can serve, as `admin/providers/:service` names them. */
export const DIRECTORY_SERVICES = ['llm', 'stt', 'tts', 'embeddings'] as const;
export type DirectoryService = (typeof DIRECTORY_SERVICES)[number];

export const CAPABILITY_LABEL: Record<DirectoryService, string> = {
  llm: 'LLM',
  stt: 'Speech-to-text',
  tts: 'Text-to-speech',
  embeddings: 'Embeddings',
};

/** `GET admin/providers/:service` row — the fields the AI Platform screens read. */
interface ConnectionRow {
  id?: string;
  tenantId: string;
  service?: string;
  slug?: string;
  provider: string;
  name: string | null;
  providerType?: string | null;
  healthStatus?: string;
  healthCheckedAt?: string | null;
  enabled: boolean;
  managedBy?: 'platform';
  modelCount?: number;
  governance?: { state?: string } | null;
  resourceStatus?: string;
}

export interface ProviderEntry {
  id: string;
  service: DirectoryService;
  slug: string;
  provider: string;
  providerType: string | null;
  name: string;
  healthStatus: string;
  healthCheckedAt: string | null;
  enabled: boolean;
  suspended: boolean;
  /** `built-in` = registered by the platform for every tenant; `tenant` = a tenant's own provider. */
  kind: 'built-in' | 'tenant';
  tenantId: string;
  modelCount: number | null;
}

/** Type and vendor labels, from the one table (`./provider-types`), keyed by provider type or vendor id. */
export const PROVIDER_TYPE_LABEL: Record<string, string> = {
  ...Object.fromEntries(PROVIDER_TYPE_IDS.map((id) => [id, PROVIDER_TYPE_COPY[id].label])),
  ...Object.fromEntries(CLOUD_VENDOR_IDS.map((id) => [id, CLOUD_VENDOR_COPY[id].label])),
};

export function providerTypeLabel(entry: Pick<ProviderEntry, 'providerType' | 'provider'>): string {
  return PROVIDER_TYPE_LABEL[entry.providerType ?? entry.provider] ?? entry.providerType ?? entry.provider;
}

const SELF_HOSTED_TYPES: ReadonlySet<string> = new Set(PROVIDER_TYPE_IDS);
const SELF_HOSTED_PROVIDERS: ReadonlySet<string> = new Set(['openai-compatible', ...LEGACY_ENGINE_PROVIDER_IDS]);

/** Self-hosted (a server somebody runs) or Cloud (a vendor account). */
export function providerKindLabel(entry: Pick<ProviderEntry, 'providerType' | 'provider'>): 'Self-hosted' | 'Cloud' {
  return (entry.providerType && SELF_HOSTED_TYPES.has(entry.providerType)) || SELF_HOSTED_PROVIDERS.has(entry.provider) ? 'Self-hosted' : 'Cloud';
}

function toEntry(row: ConnectionRow, service: DirectoryService): ProviderEntry | null {
  if (!row.id) return null;
  const builtIn = row.managedBy === 'platform' || row.tenantId === SYSTEM_TENANT_ID;
  return {
    id: row.id,
    service,
    slug: row.slug ?? row.provider,
    provider: row.provider,
    providerType: row.providerType ?? null,
    name: row.name?.trim() || row.slug || row.provider,
    healthStatus: row.healthStatus ?? 'NOT_TESTED',
    healthCheckedAt: row.healthCheckedAt ?? null,
    enabled: row.enabled,
    suspended: row.governance?.state === 'SUSPENDED' || row.resourceStatus === 'SUSPENDED',
    kind: builtIn ? 'built-in' : 'tenant',
    tenantId: row.tenantId,
    modelCount: row.modelCount ?? null,
  };
}

/**
 * Every provider a scope can see, across capabilities. Platform view (`tenantId` = SYSTEM) reads the
 * built-ins; a tenant view reads the built-ins plus that tenant's own endpoints. A capability the
 * caller cannot read is left out rather than failing the screen.
 */
function combineDirectory(results: { data?: ConnectionRow[]; isPending: boolean; refetch: () => unknown }[]) {
  const entries: ProviderEntry[] = [];
  DIRECTORY_SERVICES.forEach((service, index) => {
    for (const row of results[index]?.data ?? []) {
      const entry = toEntry(row, service);
      if (entry) entries.push(entry);
    }
  });
  return {
    entries,
    byId: new Map(entries.map((entry) => [entry.id, entry])),
    anyPending: results.some((result) => result.isPending),
    refetch: () => results.forEach((result) => void result.refetch()),
  };
}

export function useProviderDirectory(tenantId: string, enabled = true) {
  const { entries, byId, anyPending, refetch } = useQueries({
    queries: DIRECTORY_SERVICES.map((service) => ({
      queryKey: ['ai-platform', 'provider-directory', service, tenantId] as const,
      queryFn: () => getJson<ConnectionRow[]>(`admin/providers/${service}`, { tenantId }),
      enabled,
      retry: false,
      staleTime: 30_000,
    })),
    combine: combineDirectory,
  });
  return { isPending: anyPending && enabled, entries, byId, refetch };
}
