/** TASK-1164 lane C — `GET admin/model-residency/vllm` fixtures for the vLLM panel tests. */

import type { VllmPoolModel, VllmPoolResidency, VllmReplica, VllmReplicaStatus, VllmResidencyView } from '../../api/types';

export const WHISPER = 'arcaai-whisper-large-ml-en-vllm';
export const TURBO = 'arcaai-whisper-turbo-vllm';
export const POD_A = 'hope-vllm-asr-7c9d8f6b5-aaaaa';
export const POD_B = 'hope-vllm-asr-7c9d8f6b5-bbbbb';

export function makeReplica(overrides: Partial<VllmReplica> = {}): VllmReplica {
  return {
    pod: POD_A,
    acceptedKinds: ['asr'],
    maxResident: 3,
    vramBudgetGiB: 40,
    residentGiB: 12.5,
    loaded: [{ runtimeKey: 'id-whisper:v1', slug: WHISPER, kind: 'asr', vramGiB: 12.5, pinned: true, inFlight: 0, loadSeconds: 31 }],
    loading: [],
    unloading: [],
    ...overrides,
  };
}

/** One model row with a status per pod. */
export function makeModel(modelRef: string, statuses: Record<string, VllmReplicaStatus>, overrides: Partial<VllmPoolModel> = {}): VllmPoolModel {
  return {
    modelRef,
    aiModelId: `id-${modelRef}`,
    pinned: false,
    evicted: false,
    replicas: Object.entries(statuses).map(([pod, status]) => ({ pod, status })),
    ...overrides,
  };
}

export function makePool(overrides: Partial<VllmPoolResidency> = {}): VllmPoolResidency {
  return {
    pool: 'asr',
    acceptedKinds: ['asr'],
    vramBudgetGiB: 40,
    maxResidentEngines: 3,
    pins: [WHISPER],
    evict: [TURBO],
    replicas: [makeReplica(), makeReplica({ pod: POD_B, residentGiB: 20 })],
    models: [
      makeModel(WHISPER, { [POD_A]: 'loaded', [POD_B]: 'loading' }, { pinned: true }),
      makeModel(TURBO, { [POD_A]: 'absent', [POD_B]: 'unloading' }, { evicted: true }),
    ],
    ...overrides,
  };
}

export function makeView(overrides: Partial<VllmResidencyView> = {}): VllmResidencyView {
  return { heartbeat: 'live', heartbeatTtlSeconds: 30, pools: [makePool()], ...overrides };
}

/** A view where `modelRef` has reached `status` on both pods of the default pool. */
export function viewWith(modelRef: string, statuses: Record<string, VllmReplicaStatus>, model: Partial<VllmPoolModel> = {}): VllmResidencyView {
  const pool = makePool();
  return makeView({
    pools: [{ ...pool, models: pool.models.map((m) => (m.modelRef === modelRef ? makeModel(modelRef, statuses, { pinned: m.pinned, evicted: m.evicted, ...model }) : m)) }],
  });
}

/** The gateway's house refusal body. */
export function refusal(status: number, body: Record<string, unknown>): Response {
  return Response.json({ statusCode: status, ...body }, { status });
}
