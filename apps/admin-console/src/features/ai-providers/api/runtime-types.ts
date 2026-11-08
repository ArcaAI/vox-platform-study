/**
 * TASK-996 Phase 5 — wire types for the LM Studio serving-control plane, moved here from
 * `features/inference-engines` by TASK-1166 (the per-engine screens became the Runtime tab of the
 * provider detail page).
 *
 * Hand-declared mirrors of the gateway DTOs under
 * `admin/inference-engines/lm-studio` (Phase 3), reached through the BFF proxy
 * like every other read on this screen. The BFF boundary means no server
 * import, so these shapes must track the controller's own DTOs.
 *
 * `AiModelServingProfile` and its option tables are the ONE exception: they come
 * straight from `@arcaai/types`, which is already a dependency of this app and
 * is the single declaration the gateway validator, the Phase 1 loader, the seed
 * and this console all read. Copying the strategy list or the `[min, max]`
 * bounds into the console would put a second, silently-drifting copy of a
 * validation table in front of an admin whose edit the gateway then rejects.
 *
 * TASK-1005 §5.1 moved LOADING off this plane entirely — `POST .../load` no
 * longer accepts a profile — onto `admin/model-residency/load`
 * (`@/shared/residency`); the request/response/conflict shapes for that route
 * live there, not here. This file keeps only what `/runtime` (the read) and
 * `/unload` (unchanged) still own.
 */

import type { AiModelServingProfile } from '@arcaai/types';

/** One visible CUDA device, as `nvidia-smi` reports it. Memory in MiB, not bytes. */
export interface LmStudioDevice {
  index: number;
  name: string;
  totalMib: number;
  usedMib: number;
  freeMib: number;
}

/**
 * One loaded instance.
 *
 * `kvCacheEstimateBytes` is DERIVED by the gateway from `contextLength ×
 * parallel`; nothing measures it. Every surface that renders it must say so —
 * LM Studio gives every parallel slot the full context, so the number is a
 * model of residency rather than an observation of it.
 */
export interface LmStudioLoadedModel {
  identifier: string;
  modelKey: string;
  weightsBytes: number;
  status: 'IDLE' | 'ACTIVE';
  effective: AiModelServingProfile;
  kvCacheEstimateBytes: number;
}

/** GET admin/inference-engines/lm-studio/runtime */
export interface LmStudioRuntimeResponse {
  engine: { reachable: boolean; version?: string };
  devices: LmStudioDevice[];
  loaded: LmStudioLoadedModel[];
  /** The platform fallback for a model whose row declares nothing (rule 09 §Tenant-first resolution). */
  platformDefault: AiModelServingProfile;
}

/**
 * One model the provider lists, from `GET admin/ai-models/discovery?provider=<engine>` — the ONE
 * probe path (the gateway resolves the endpoint, `apps/text` opens the socket). Kept to the fields
 * the Runtime tab reads; `features/ai-models` owns the full shape (features never import each other).
 */
export interface RuntimeDiscoveryEntry {
  provider: string;
  modelName: string;
  status: 'registered' | 'discovered' | 'registered-missing-on-server';
  loadState: 'loaded' | 'not-loaded' | 'unknown';
}

export interface RuntimeDiscoveryResponse {
  entries: RuntimeDiscoveryEntry[];
  probedAt: string;
}

/** GET storage/buckets/:name/files — plain array, `prefix` is the only server-side filter. */
export interface RuntimeArtifact {
  key: string;
  size: number;
  lastModified?: string;
}
