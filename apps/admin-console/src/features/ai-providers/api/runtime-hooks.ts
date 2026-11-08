'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { loadModelResidency, type LoadModelResidencyRequest } from '@/shared/residency';
import { getLmStudioRuntime, getRuntimeDiscovery, listRuntimeArtifacts } from './runtime-client';

/**
 * Query keys of the Runtime tab, namespaced per engine so one provider's reload never invalidates
 * another's reads. A load invalidates the whole engine, because it has just changed what the
 * runtime, the discovery listing and the load states would report.
 */
export const runtimeKeys = {
  root: ['provider-runtime'] as const,
  engine: (engineId: string) => [...runtimeKeys.root, engineId] as const,
  runtime: (engineId: string) => [...runtimeKeys.engine(engineId), 'runtime'] as const,
  discovery: (engineId: string) => [...runtimeKeys.engine(engineId), 'discovery'] as const,
  artifacts: (engineId: string) => [...runtimeKeys.engine(engineId), 'artifacts'] as const,
};

const LM_STUDIO = 'lm-studio';

/**
 * The LM Studio runtime read.
 *
 * `retry: false`: a provider that is not up is an ANSWER, and retrying three times only delays
 * telling the operator so. `staleTime: 0`: this read backs load decisions against live VRAM, and a
 * cached free-space figure is how an admin arms a load the card can no longer take.
 */
export function useLmStudioRuntime() {
  return useQuery({
    queryKey: runtimeKeys.runtime(LM_STUDIO),
    queryFn: getLmStudioRuntime,
    staleTime: 0,
    retry: false,
  });
}

/** The models the provider lists, so a model that is not loaded can still be loaded. */
export function useRuntimeDiscovery(engineId: string) {
  return useQuery({
    queryKey: runtimeKeys.discovery(engineId),
    queryFn: () => getRuntimeDiscovery(engineId),
    staleTime: 30_000,
    retry: false,
  });
}

/** Weight files in the weight store for this engine. */
export function useRuntimeArtifacts(engineId: string) {
  return useQuery({
    queryKey: runtimeKeys.artifacts(engineId),
    queryFn: () => listRuntimeArtifacts(engineId),
    staleTime: 30_000,
    retry: false,
  });
}

/**
 * "Apply & reload" via the model-residency plane (TASK-1005 §5.1) — `POST admin/model-residency/load`
 * with `service: 'lm-studio'`, `replace: true` and `options` built by `toResidencyLoadOptions`.
 *
 * ASYNCHRONOUS: a real LLM load takes ~100s, so this only ADMITS the reload (202 + `operationId`,
 * or 200 `already_loaded`) — the caller polls `useModelResidencyOperation` for the outcome and owns
 * the toast and the confirmation (D-2: in-flight generations are dropped).
 */
export function useLoadLmStudioModelViaResidency() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: LoadModelResidencyRequest) => loadModelResidency(body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: runtimeKeys.engine(LM_STUDIO) }),
  });
}
