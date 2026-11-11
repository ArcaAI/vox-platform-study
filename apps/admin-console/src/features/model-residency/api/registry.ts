'use client';

/**
 * TASK-1178 lane C2 — the reads the console flows need beyond `api/hooks.ts`:
 *  - the Model registry (`GET admin/ai-models`, the route `features/ai-models` lists with; features
 *    never import each other, so this is the feature's own minimal client and row type);
 *  - the C-2 services overview (`GET admin/model-residency/services`), for the release confirms'
 *    "who is affected" and the attach sheet's service. Lane C1 owns the Services tab's own hook; both
 *    share the query key, so one fetch serves both.
 */

import { useQuery } from '@tanstack/react-query';
import { getJson } from '@/shared/api';
import { modelResidencyKeys } from './keys';
import type { ServiceKey, ServicesResponse } from './workspace-types';

/** The `AiModel` fields the flows read (the gateway row carries more). */
export interface RegistryModel {
  id: string;
  slug: string;
  name: string;
  taskType: string;
  format: string;
  /** Workload that executes the model: `vllm`, `lmstudio`, `tts`, `nlp`, `stt`, … */
  servedBy: string;
  availability: string;
  resourceStatus: string;
  memorySizeMb: number | null;
  servingFacts?: { vramGiB?: number; maxNumSeqs?: number; enforceEager?: boolean; derived?: boolean } | null;
}

export function listRegistryModels(): Promise<RegistryModel[]> {
  return getJson('admin/ai-models');
}

export function useRegistryModels(enabled = true) {
  return useQuery<RegistryModel[]>({
    queryKey: [...modelResidencyKeys.root, 'registry-models'],
    queryFn: listRegistryModels,
    enabled,
    staleTime: 60_000,
  });
}

export function getServicesOverview(): Promise<ServicesResponse> {
  return getJson('admin/model-residency/services');
}

export function useServicesOverview(enabled = true) {
  return useQuery<ServicesResponse>({
    queryKey: [...modelResidencyKeys.root, 'services'],
    queryFn: getServicesOverview,
    enabled,
    refetchInterval: 10_000,
  });
}

// ── serving facts ───────────────────────────────────────────────────────────

/** The `vllm.pools` kind a model needs (`SERVING_KINDS`: asr · llm · tts). */
export type ServingKind = 'asr' | 'llm' | 'tts';

export function servingKindOf(model: Pick<RegistryModel, 'taskType'>): ServingKind {
  if (model.taskType === 'AUTOMATIC_SPEECH_RECOGNITION') return 'asr';
  if (model.taskType === 'TEXT_TO_SPEECH') return 'tts';
  return 'llm';
}

export const SERVING_KIND_LABEL: Record<string, string> = { asr: 'speech-to-text', llm: 'text generation', tts: 'text-to-speech' };

export const kindLabel = (kind: string) => SERVING_KIND_LABEL[kind] ?? kind;

/** Weights size in GiB, or null when the registry row has none. */
export function weightsGiB(model: RegistryModel): number | null {
  return model.memorySizeMb !== null && model.memorySizeMb > 0 ? model.memorySizeMb / 1024 : null;
}

/** The VRAM one engine of the model needs: the registry's serving facts, else its weights. */
export function engineGiB(model: RegistryModel): number | null {
  return model.servingFacts?.vramGiB ?? weightsGiB(model);
}

/**
 * The reservation to suggest per replica: the serving facts when the registry has them; else an
 * estimate (weights × 1.2 + 2 GiB for the KV cache), rounded up. Always shown as Estimated unless
 * it came from serving facts an admin entered.
 */
export function suggestedReservationGiB(model: RegistryModel): { gib: number; estimated: boolean } | null {
  const facts = model.servingFacts?.vramGiB;
  if (facts) return { gib: facts, estimated: model.servingFacts?.derived === true };
  const weights = weightsGiB(model);
  return weights === null ? null : { gib: Math.ceil(weights * 1.2 + 2), estimated: true };
}

const isPublished = (model: RegistryModel) => model.resourceStatus === 'ENABLED' && model.availability === 'AVAILABLE';

export interface Eligibility {
  ok: boolean;
  /** Why it cannot be picked (one short sentence). */
  reason: string | null;
  /** What to do instead. */
  hint: string | null;
  /** Short badge: Published · Unpublished · GGUF · Not vLLM. */
  badge: string;
}

/** Whether vLLM can serve the model now; a model it cannot is shown disabled with the reason. */
export function vllmEligibility(model: RegistryModel): Eligibility {
  if (model.format === 'GGUF') return { ok: false, reason: 'GGUF weights.', hint: 'Use LM Studio or llama.cpp', badge: 'GGUF' };
  if (model.servedBy !== 'vllm') {
    return { ok: false, reason: `Not served by vLLM; it runs on ${model.servedBy}.`, hint: 'Attach it there', badge: 'Not vLLM' };
  }
  if (!isPublished(model)) return { ok: false, reason: 'Runs on vLLM, not yet published.', hint: 'Publish in Model registry first', badge: 'Unpublished' };
  return { ok: true, reason: null, hint: null, badge: 'Published' };
}

/** The registry `servedBy` a service key runs, or null for a service that loads no models. */
export function servedByFor(key: ServiceKey): string | null {
  if (key.startsWith('vllm:')) return 'vllm';
  if (key.startsWith('lmstudio:')) return 'lmstudio';
  if (key.startsWith('ollama:')) return 'ollama';
  if (key === 'tts' || key === 'nlp') return key;
  return null;
}

/** The residency service name `POST load` / `unload` take for a non-vLLM key. */
export function residencyServiceFor(key: ServiceKey): string {
  if (key.startsWith('lmstudio:')) return 'lm-studio';
  if (key.startsWith('ollama:')) return 'ollama';
  return key;
}

/** Whether `model` can be attached to the service `key` (vLLM pools also check the pool's kinds). */
export function attachEligibility(model: RegistryModel, key: ServiceKey, acceptedKinds: string[] | null): Eligibility {
  if (key.startsWith('vllm:')) {
    const vllm = vllmEligibility(model);
    if (!vllm.ok) return vllm;
    const kind = servingKindOf(model);
    if (acceptedKinds && !acceptedKinds.includes(kind)) {
      return { ok: false, reason: `The pool does not serve ${kindLabel(kind)}.`, hint: null, badge: 'Other task' };
    }
    return vllm;
  }
  if (!isPublished(model)) return { ok: false, reason: 'Not yet published.', hint: 'Publish in Model registry first', badge: 'Unpublished' };
  return { ok: true, reason: null, hint: null, badge: 'Published' };
}
