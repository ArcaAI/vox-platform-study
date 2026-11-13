'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { loadModelResidency, type LoadModelResidencyRequest } from '@/shared/residency';
import {
  createResidencyPolicy,
  deleteResidencyPolicy,
  dismissResidencySuggestion,
  getModelResidencyCatalogue,
  getModelResidencyReadiness,
  deleteVllmPool,
  getVllmPlacement,
  getVllmResidency,
  linkRuntimeKey,
  loadVllmModel,
  pinResidencyModel,
  pinVllmModel,
  previewModelLoad,
  putVllmPlacement,
  putVllmPool,
  unloadModel,
  unloadVllmModel,
  updateResidencyPolicy,
} from './client';
import { modelResidencyKeys } from './keys';
import { livePolling, useResidencyPollingPaused } from './polling';
import type {
  LinkRuntimeKeyRequest,
  ModelResidencyCatalogueResponse,
  ModelResidencyReadiness,
  PinModelRequest,
  ResidencyPolicyClass,
  UnloadModelRequest,
  VllmPlacementStatusValue,
  VllmPlacementUpdateRequest,
  VllmPlacementView,
  VllmPoolUpsertRequest,
  VllmResidencyLoadRequest,
  VllmResidencyPinRequest,
  VllmResidencyUnloadRequest,
  VllmResidencyView,
} from './types';

/** Freshness target is <= 15s (ticket §5.5); poll at 10s so the screen never lags the target. */
const REFRESH_MS = 10_000;

export function useModelResidencyCatalogue() {
  const paused = useResidencyPollingPaused();
  return useQuery<ModelResidencyCatalogueResponse>({
    queryKey: modelResidencyKeys.catalogue(),
    queryFn: getModelResidencyCatalogue,
    ...livePolling(paused, REFRESH_MS),
  });
}

function useInvalidateCatalogue() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: modelResidencyKeys.catalogue() });
}

/**
 * Async load (202 + `operationId`) or synchronous `already_loaded` (200) — the
 * SAME `admin/model-residency/load` route `features/inference-engines` uses
 * (`@/shared/residency`). The caller polls the returned `operationId` to a
 * terminal state and refetches the catalogue itself; nothing here merges a
 * row, since the target row lives nested under `services[].models[]`.
 */
export function useLoadResidencyModel() {
  const invalidate = useInvalidateCatalogue();
  return useMutation({
    mutationFn: (body: LoadModelResidencyRequest) => loadModelResidency(body),
    onSuccess: invalidate,
  });
}

export function useUnloadResidencyModel() {
  const invalidate = useInvalidateCatalogue();
  return useMutation({ mutationFn: (body: UnloadModelRequest) => unloadModel(body), onSuccess: invalidate });
}

export interface SaveResidencyPolicyInput {
  aiModelId: string;
  service: string;
  /** From the row's `keepPolicy` — present only once an explicit policy row exists. */
  policyId: string | null;
  policyVersion: number | null;
  class: ResidencyPolicyClass;
  idleTtlSeconds: number | null;
}

/**
 * The keep-policy editor's one save path (ticket §13.2 — "PATCH with If-Match
 * or POST when no policy exists"). A row that has never had an explicit
 * policy (`policyId: null`) is CREATED on first save; one that already has a
 * row is PATCHed with If-Match built from `policyVersion`, already carried on
 * the catalogue row — no extra GET needed.
 */
export function useSaveResidencyPolicy() {
  const invalidate = useInvalidateCatalogue();
  return useMutation({
    mutationFn: (input: SaveResidencyPolicyInput) =>
      input.policyId && input.policyVersion !== null
        ? updateResidencyPolicy(input.policyId, { class: input.class, idleTtlSeconds: input.idleTtlSeconds }, input.policyVersion)
        : createResidencyPolicy({
            aiModelId: input.aiModelId,
            service: input.service,
            class: input.class,
            idleTtlSeconds: input.idleTtlSeconds,
          }),
    onSuccess: invalidate,
  });
}

export interface ResetResidencyPolicyInput {
  policyId: string;
  policyVersion: number;
}

/** TASK-1055 (E9) — delete the explicit keep-policy row: the model is back on its implicit default. */
export function useResetResidencyPolicy() {
  const invalidate = useInvalidateCatalogue();
  return useMutation({
    mutationFn: (input: ResetResidencyPolicyInput) => deleteResidencyPolicy(input.policyId, input.policyVersion),
    onSuccess: invalidate,
  });
}

// ── TASK-1051 ──────────────────────────────────────────────────────────────

/** The Load dialog's dry run. A mutation (POST), never cached: every open asks again. */
export function useLoadPreview() {
  return useMutation({ mutationFn: (body: LoadModelResidencyRequest) => previewModelLoad(body) });
}

export function useLinkRuntimeKey() {
  const invalidate = useInvalidateCatalogue();
  return useMutation({ mutationFn: (body: LinkRuntimeKeyRequest) => linkRuntimeKey(body), onSuccess: invalidate });
}

export function useDismissSuggestion() {
  const invalidate = useInvalidateCatalogue();
  return useMutation({ mutationFn: (id: string) => dismissResidencySuggestion(id), onSuccess: invalidate });
}

export function usePinResidencyModel() {
  const invalidate = useInvalidateCatalogue();
  return useMutation({ mutationFn: (body: PinModelRequest) => pinResidencyModel(body), onSuccess: invalidate });
}

export function useModelResidencyReadiness() {
  const paused = useResidencyPollingPaused();
  return useQuery<ModelResidencyReadiness>({
    queryKey: modelResidencyKeys.readiness(),
    queryFn: getModelResidencyReadiness,
    ...livePolling(paused, 30_000),
  });
}

// ── TASK-1164 ──────────────────────────────────────────────────────────────

/** While a change is converging: replicas heartbeat at most every 10 s, so a 2 s poll sees each one promptly. */
export const VLLM_CONVERGENCE_POLL_MS = 2_000;

/**
 * The vLLM pools, polled every 10 s like the catalogue — or every 2 s while `converging` (a load /
 * pin / unload is waiting for its replicas). Readiness is eventually consistent, so nothing here
 * merges a write's response into the cache: the next read is the truth.
 */
export function useVllmResidency(converging = false, enabled = true) {
  const paused = useResidencyPollingPaused();
  return useQuery<VllmResidencyView>({
    queryKey: modelResidencyKeys.vllm(),
    queryFn: getVllmResidency,
    ...livePolling(paused, converging ? VLLM_CONVERGENCE_POLL_MS : REFRESH_MS),
    enabled,
  });
}

function useInvalidateVllm() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: modelResidencyKeys.vllm() });
}

/** Every vLLM write re-reads the view whatever the answer: a 412 means someone else changed the pools. */
export function useLoadVllmModel() {
  const invalidate = useInvalidateVllm();
  return useMutation({ mutationFn: (body: VllmResidencyLoadRequest) => loadVllmModel(body), onSettled: invalidate });
}

export function useUnloadVllmModel() {
  const invalidate = useInvalidateVllm();
  return useMutation({ mutationFn: (body: VllmResidencyUnloadRequest) => unloadVllmModel(body), onSettled: invalidate });
}

export function usePinVllmModel() {
  const invalidate = useInvalidateVllm();
  return useMutation({ mutationFn: (body: VllmResidencyPinRequest) => pinVllmModel(body), onSettled: invalidate });
}

// ── TASK-1165 ──────────────────────────────────────────────────────────────

/** A placement request still moving through the MR / Argo lifecycle. */
export const VLLM_PLACEMENT_IN_FLIGHT: ReadonlySet<VllmPlacementStatusValue> = new Set(['requested', 'committed', 'merged', 'synced']);

/** The MR, its CI and Argo take minutes: poll every 5 s while a request is in flight, not at all otherwise. */
export const VLLM_PLACEMENT_POLL_MS = 5_000;

export function useVllmPlacement(enabled = true) {
  const paused = useResidencyPollingPaused();
  return useQuery<VllmPlacementView>({
    queryKey: modelResidencyKeys.vllmPlacement(),
    queryFn: getVllmPlacement,
    enabled,
    refetchInterval: (query) => {
      if (paused) return false;
      const status = query.state.data?.request?.status;
      return status && VLLM_PLACEMENT_IN_FLIGHT.has(status) ? VLLM_PLACEMENT_POLL_MS : false;
    },
    refetchOnWindowFocus: !paused,
    refetchOnReconnect: !paused,
  });
}

/** A pool write changes the cards' budgets and the pools list: re-read the vLLM view whatever the answer. */
export function usePutVllmPool() {
  const invalidate = useInvalidateVllm();
  return useMutation({ mutationFn: ({ pool, body }: { pool: string; body: VllmPoolUpsertRequest }) => putVllmPool(pool, body), onSettled: invalidate });
}

export function useDeleteVllmPool() {
  const invalidate = useInvalidateVllm();
  return useMutation({ mutationFn: (pool: string) => deleteVllmPool(pool), onSettled: invalidate });
}

/** Re-reads the placement (the new request) and the vLLM view (the cards' placed pools) whatever the answer. */
export function useApplyVllmPlacement() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: VllmPlacementUpdateRequest) => putVllmPlacement(body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: modelResidencyKeys.vllm() }),
  });
}
