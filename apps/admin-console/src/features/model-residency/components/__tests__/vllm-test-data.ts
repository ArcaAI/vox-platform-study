/** TASK-1164 lane C — `GET admin/model-residency/vllm` fixtures for the vLLM panel tests. */

import type {
  VllmGpuCard,
  VllmPlacementRequest,
  VllmPlacementView,
  VllmPoolModel,
  VllmPoolResidency,
  VllmReplica,
  VllmReplicaStatus,
  VllmResidencyView,
} from '../../api/types';

export const WHISPER = 'arcaai-whisper-large-ml-en-vllm';
export const TURBO = 'arcaai-whisper-turbo-vllm';
export const POD_A = 'hope-vllm-asr-7c9d8f6b5-aaaaa';
export const POD_B = 'hope-vllm-asr-7c9d8f6b5-bbbbb';

export function makeReplica(overrides: Partial<VllmReplica> = {}): VllmReplica {
  return {
    pod: POD_A,
    schemaVersion: 2,
    acceptedKinds: ['asr'],
    maxResident: 3,
    vramBudgetGiB: 40,
    residentGiB: 12.5,
    loaded: [{ runtimeKey: 'id-whisper:v1', slug: WHISPER, kind: 'asr', vramGiB: 12.5, pinned: true, inFlight: 0, loadSeconds: 31, shape: null }],
    loading: [],
    unloading: [],
    gpu: null,
    reloading: [],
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
    desiredShape: null,
    replicas: Object.entries(statuses).map(([pod, status]) => ({ pod, status, builtShape: null, shapeCurrent: null })),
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
  return { heartbeat: 'live', heartbeatTtlSeconds: 30, dcgm: 'live', headroomGiB: 1, cards: [], pools: [makePool()], ...overrides };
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

// ── TASK-1165 ────────────────────────────────────────────────────────────────

/** One GPU as `GET vllm` reports it (DCGM joined with the replicas on it). */
export function makeCard(overrides: Partial<VllmGpuCard> = {}): VllmGpuCard {
  return {
    index: 0,
    uuid: 'GPU-be50f6fc-0000',
    name: 'NVIDIA RTX 2000 Ada',
    source: 'dcgm',
    totalMiB: 16384,
    usedMiB: 8192,
    freeMiB: 8192,
    pools: [{ pool: 'asr', replicas: 1, vramBudgetGiB: 6 }],
    replicas: [{ pool: 'asr', pod: POD_A, residentGiB: 5 }],
    vllmResidentMiB: 5120,
    otherWorkloadsMiB: 2048,
    otherWorkloadsPeakMiB24h: 3072,
    ...overrides,
  };
}

export function makePlacementRequest(overrides: Partial<VllmPlacementRequest> = {}): VllmPlacementRequest {
  return {
    requestId: 'req-1',
    status: 'committed',
    requestedAt: '2026-11-08T10:00:00.000Z',
    requestedBy: 'admin@arca',
    updatedAt: '2026-11-08T10:00:05.000Z',
    reason: null,
    env: 'dev',
    branch: 'vllm-placement/req-1',
    commitSha: 'abc123',
    mergeRequestIid: 42,
    mergeRequestUrl: 'https://git.example/arca/hope-v2-deployment/-/merge_requests/42',
    autoMergeSet: true,
    mergeCommitSha: null,
    placement: { asr: { instances: [{ gpu: 0, replicas: 1 }] } },
    failureReason: null,
    ...overrides,
  };
}

export function makePlacementView(overrides: Partial<VllmPlacementView> = {}): VllmPlacementView {
  return {
    placement: { asr: { instances: [{ gpu: 0, replicas: 1 }] } },
    servicePools: ['asr', 'default'],
    credential: { configured: true, enabled: true, baseUrl: 'https://git.example', project: 'arca/hope-v2-deployment', env: 'dev' },
    request: null,
    statusSource: 'heartbeats',
    ...overrides,
  };
}
