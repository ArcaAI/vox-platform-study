'use client';

/**
 * TASK-1114 AC-3 (review U-2) — `{ connectionId: name }` for the debug dock's Run Inspector, so a
 * model call names the account it ran on instead of a raw connection id. Both tiers of the
 * cascade: the working tenant's own rows (`GET admin/providers/:service`, its name else the slug)
 * and the platform rows it inherits (`…/platform-defaults`, `Platform · <provider>`) — the labels
 * the consumption screen uses. A local read, not `features/ai-providers`' client: features never
 * import one another. Tenancy is the proxy's `X-Tenant-Id`. A failed or forbidden read degrades to
 * no names; the inspector then shows the id.
 */
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { getJson } from '@/shared/api';

interface ConnectionRow {
  /** Absent on a `version: 0` placeholder: it names nothing. */
  id?: string;
  provider: string;
  slug?: string;
  name?: string | null;
}

const SERVICES = ['llm', 'stt', 'tts'] as const;

export const runConnectionNamesKey = ['workflow-studio', 'run-connection-names'] as const;

/** `enabled: false` (the dock collapsed) reads nothing. */
export function useRunConnectionNames(enabled = true): Readonly<Record<string, string>> {
  const query = useQuery({
    queryKey: runConnectionNamesKey,
    queryFn: async () => {
      const [tenant, platform] = await Promise.all([
        Promise.all(SERVICES.map((service) => getJson<ConnectionRow[]>(`admin/providers/${service}`).catch(() => [] as ConnectionRow[]))),
        Promise.all(SERVICES.map((service) => getJson<{ connections?: ConnectionRow[] }>(`admin/providers/${service}/platform-defaults`).catch(() => ({}) as { connections?: ConnectionRow[] }))),
      ]);
      return { tenant: tenant.flat(), platform: platform.flatMap((defaults) => defaults.connections ?? []) };
    },
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
  });
  return useMemo(() => {
    const names: Record<string, string> = {};
    for (const row of query.data?.platform ?? []) if (row.id) names[row.id] = `Platform · ${row.provider}`;
    for (const row of query.data?.tenant ?? []) if (row.id) names[row.id] = row.name?.trim() || row.slug || row.provider;
    return names;
  }, [query.data]);
}
