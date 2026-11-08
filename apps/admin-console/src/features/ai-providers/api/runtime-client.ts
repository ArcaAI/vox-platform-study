/**
 * TASK-996 Phase 5 / TASK-1166 — the reads behind a provider's Runtime tab.
 *
 * These are gateway routes, not engine routes. The console never opens a socket to LM Studio —
 * the gateway owns the loader, the super-admin gate and the VRAM precheck. The ONE mutation the tab
 * makes (load / reload) goes through `admin/model-residency/load` (`@/shared/residency`); unload
 * lives on the Model residency screen.
 */

import { PROVIDER_TYPES, type ProviderTypeId } from '@arcaai/types';
import { getJson } from '@/shared/api';
import type { LmStudioRuntimeResponse, RuntimeArtifact, RuntimeDiscoveryResponse } from './runtime-types';

/** Base path of the LM Studio serving-control plane, relative to `/api/v1`. */
export const LM_STUDIO_SERVING_BASE = 'admin/inference-engines/lm-studio';

/** Weights bucket (versioned, object-locked, distinct from the `mlflow` bucket). */
export const MODEL_ARTIFACT_BUCKET = 'hope-models';

/**
 * The engine id the gateway's discovery and the weight store are keyed on: the canonical legacy
 * provider id of the type (`lm-studio`), from `@arcaai/types` — never a literal here.
 */
export function engineIdOf(type: ProviderTypeId): string | null {
  return PROVIDER_TYPES[type].legacyProviderIds[0] ?? null;
}

/** Loaded instances, live per-device VRAM and the platform default profile. */
export function getLmStudioRuntime(): Promise<LmStudioRuntimeResponse> {
  return getJson(`${LM_STUDIO_SERVING_BASE}/runtime`);
}

/** The models the provider lists, scoped to one engine so another engine being down never colours it. */
export function getRuntimeDiscovery(engineId: string): Promise<RuntimeDiscoveryResponse> {
  return getJson('admin/ai-models/discovery', { provider: engineId });
}

/** Weight files under the engine's prefix in the models bucket. Read-only: uploads belong to the storage browser. */
export function listRuntimeArtifacts(engineId: string): Promise<RuntimeArtifact[]> {
  return getJson(`storage/buckets/${encodeURIComponent(MODEL_ARTIFACT_BUCKET)}/files`, { prefix: `${engineId}/` });
}

// Loading a model is NOT `POST .../models/:key/load` any more (TASK-1005 §5.1): the gateway
// removed `{profile}` support from that route (400) and it stayed synchronous past Cloudflare's
// 100s edge timeout for a real LLM load. "Apply & reload" posts to `admin/model-residency/load`
// (`useLoadLmStudioModelViaResidency`, `runtime-hooks.ts`).
