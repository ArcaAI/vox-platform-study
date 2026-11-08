/**
 * TASK-1005 §13 L-RUI — the catalogue-first model-residency plane.
 * Platform-admin only (D-11); every call is a gateway route behind the BFF proxy.
 */

import { deleteJson, getJson, patchWithEtag, postJson, putJson, request } from '@/shared/api';
import type { LoadModelResidencyRequest } from '@/shared/residency';
import type {
  CreatePolicyRequest,
  DismissSuggestionResponse,
  LinkRuntimeKeyRequest,
  LinkRuntimeKeyResponse,
  ModelResidencyLoadPreview,
  ModelResidencyReadiness,
  PinModelRequest,
  ModelResidencyCatalogueResponse,
  ResidencyHistoryPage,
  ResidencyHistoryQuery,
  ResidencyPolicy,
  UnloadModelRequest,
  UnloadModelResponse,
  UpdatePolicyRequest,
  VllmPlacementApplyResponse,
  VllmPlacementUpdateRequest,
  VllmPlacementView,
  VllmPoolChangeResponse,
  VllmPoolUpsertRequest,
  VllmResidencyChangeResponse,
  VllmResidencyLoadRequest,
  VllmResidencyPinRequest,
  VllmResidencyUnloadRequest,
  VllmResidencyView,
} from './types';

const BASE = 'admin/model-residency';

export function getModelResidencyCatalogue(): Promise<ModelResidencyCatalogueResponse> {
  return getJson(`${BASE}/catalogue`);
}

/** Fast, synchronous (200) — refused 409 `IN_FLIGHT` unless `force: true`. */
export function unloadModel(body: UnloadModelRequest): Promise<UnloadModelResponse> {
  return postJson(`${BASE}/unload`, body);
}

export function createResidencyPolicy(body: CreatePolicyRequest): Promise<ResidencyPolicy> {
  return postJson(`${BASE}/policies`, body);
}

/**
 * `expectedVersion` is already known from the catalogue row being edited
 * (`keepPolicy.policyVersion`), so the If-Match value is built from it
 * directly rather than round-tripping through a separate by-id GET (the
 * gateway only ever mints the strong `"<n>"` form — `packages/applications`
 * `ETagInterceptor`).
 */
export function updateResidencyPolicy(id: string, patch: UpdatePolicyRequest, expectedVersion: number): Promise<ResidencyPolicy> {
  return patchWithEtag<ResidencyPolicy>(`${BASE}/policies/${encodeURIComponent(id)}`, { ...patch, expectedVersion }, `"${expectedVersion}"`).then(
    (result) => result.data,
  );
}

/**
 * TASK-1055 (E9) — "Reset to default": soft-deletes the explicit policy row, so
 * the model falls back to its implicit class (PINNED when it backs the live
 * path, ON_DEMAND otherwise). If-Match comes from the row's `policyVersion`.
 */
export function deleteResidencyPolicy(id: string, expectedVersion: number): Promise<ResidencyPolicy> {
  return request<ResidencyPolicy>(`${BASE}/policies/${encodeURIComponent(id)}`, { method: 'DELETE', etag: `"${expectedVersion}"` }).then(
    (result) => result.data,
  );
}

// ── TASK-1051 ──────────────────────────────────────────────────────────────

/** Dry-run admission for the Load dialog — same body as a load; changes nothing. */
export function previewModelLoad(body: LoadModelResidencyRequest): Promise<ModelResidencyLoadPreview> {
  return postJson(`${BASE}/load/preview`, body);
}

/** Record that a reported engine key IS a catalogue row (audited). */
export function linkRuntimeKey(body: LinkRuntimeKeyRequest): Promise<LinkRuntimeKeyResponse> {
  return postJson(`${BASE}/links`, body);
}

export function dismissResidencySuggestion(id: string): Promise<DismissSuggestionResponse> {
  return postJson(`${BASE}/suggestions/${encodeURIComponent(id)}/dismiss`, {});
}

/** Pin / unpin on the running service (the operator pin, not a policy row). */
export function pinResidencyModel(body: PinModelRequest): Promise<unknown> {
  return putJson(`${BASE}/pins`, body);
}

export function getModelResidencyReadiness(): Promise<ModelResidencyReadiness> {
  return getJson(`${BASE}/readiness`);
}

// ── TASK-1084 ──────────────────────────────────────────────────────────────

/** Read-only, newest first, keyset-paginated (`cursor` = the previous page's `nextCursor`). */
export function getResidencyHistory(query: ResidencyHistoryQuery): Promise<ResidencyHistoryPage> {
  return getJson(`${BASE}/history`, { service: query.service, modelKey: query.modelKey, limit: query.limit, cursor: query.cursor });
}

// ── TASK-1164 ──────────────────────────────────────────────────────────────

/** Every `vllm.pools` pool with its replicas (live heartbeats) and each model's status per replica. */
export function getVllmResidency(): Promise<VllmResidencyView> {
  return getJson(`${BASE}/vllm`);
}

/** Declarative: pins the model on the pool; replicas converge on their next heartbeat. */
export function loadVllmModel(body: VllmResidencyLoadRequest): Promise<VllmResidencyChangeResponse> {
  return postJson(`${BASE}/vllm/load`, body);
}

/** Declarative: evicts the model from the pool (`force` also removes its pin). */
export function unloadVllmModel(body: VllmResidencyUnloadRequest): Promise<VllmResidencyChangeResponse> {
  return postJson(`${BASE}/vllm/unload`, body);
}

export function pinVllmModel(body: VllmResidencyPinRequest): Promise<VllmResidencyChangeResponse> {
  return putJson(`${BASE}/vllm/pins`, body);
}

// ── TASK-1165 ──────────────────────────────────────────────────────────────

/** Create or edit one pool per field (`pins` / `evict` stay with the residency routes). */
export function putVllmPool(pool: string, body: VllmPoolUpsertRequest): Promise<VllmPoolChangeResponse> {
  return putJson(`${BASE}/vllm/pools/${encodeURIComponent(pool)}`, body);
}

/** Refused 409 `POOL_IN_USE` while the pool is placed or pins a model. */
export function deleteVllmPool(pool: string): Promise<VllmPoolChangeResponse> {
  return deleteJson(`${BASE}/vllm/pools/${encodeURIComponent(pool)}`);
}

/** The desired placement, the repo, the credential's presence and the last request (status refreshed on read). */
export function getVllmPlacement(): Promise<VllmPlacementView> {
  return getJson(`${BASE}/vllm/placement`);
}

/** Commits the placement to the deployment repo and opens an auto-merged MR; nothing edits the cluster. */
export function putVllmPlacement(body: VllmPlacementUpdateRequest): Promise<VllmPlacementApplyResponse> {
  return putJson(`${BASE}/vllm/placement`, body);
}
