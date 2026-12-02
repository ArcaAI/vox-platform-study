'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { changeConnectionAvailability } from '@/shared/ai-platform/publish-scope';
import { MODEL_CATALOGUE_QUERY_KEY } from '@/shared/catalog/hooks';
import { providerConnectionKeys } from './keys';

/**
 * TASK-1188 C-3 — the dry run of a SYSTEM connection's publish list (empty = every tenant). The first one, with
 * `[]`, is the read of today's list and version (the connection list does not carry them). Writes nothing.
 */
export function useConnectionPublishImpact(connectionId: string | null, tenants: readonly string[], rowVersion: number, enabled = true) {
  return useQuery({
    queryKey: [...providerConnectionKeys.root, 'publish-impact', connectionId ?? '', [...tenants].sort().join(',')] as const,
    queryFn: () => changeConnectionAvailability(connectionId as string, tenants, true, rowVersion),
    enabled: !!connectionId && enabled,
    retry: false,
    staleTime: 0,
  });
}

/** The write, with If-Match = the version read when the dialog opened (412 when the row moved since). */
export function useApplyConnectionPublish() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ connectionId, tenants, version }: { connectionId: string; tenants: readonly string[]; version: number }) =>
      changeConnectionAvailability(connectionId, tenants, false, version),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: providerConnectionKeys.root }),
        queryClient.invalidateQueries({ queryKey: MODEL_CATALOGUE_QUERY_KEY }),
      ]),
  });
}
