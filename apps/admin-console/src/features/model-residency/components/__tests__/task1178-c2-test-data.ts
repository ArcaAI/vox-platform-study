/**
 * TASK-1178 lane C2 — shared test data for the console flows (new instance, scaling, release,
 * attach). The C-2 / C-4 wire bodies come from the frozen contract fixtures in `tests/contracts/`;
 * the registry rows and GPU cards follow the brief's mock data (3 cards, 128 GiB).
 */

import { vi } from 'vitest';
import autoscaleFixture from '../../../../../../../tests/contracts/vllm-autoscale.fixture.json';
import servicesFixture from '../../../../../../../tests/contracts/model-residency-services.fixture.json';
import type { VllmGpuCard, VllmPlacementView, VllmResidencyView } from '../../api/types';
import type { AutoscaleView, ServiceRow, ServicesResponse } from '../../api/workspace-types';
import type { RegistryModel } from '../../api/registry';
import { makeCard, makePlacementView, makePool, makeReplica, makeView } from './vllm-test-data';

export const SERVICES = servicesFixture.response as unknown as ServicesResponse;
export const AUTOSCALE = autoscaleFixture.response as unknown as AutoscaleView;
export const AUTOSCALE_NONE = autoscaleFixture.$noPolicyExample as unknown as AutoscaleView;
export const AUTOSCALE_PUT_BODY = autoscaleFixture.put.body;

export function serviceRow(key: string): ServiceRow {
  const row = SERVICES.data.find((r) => r.key === key);
  if (!row) throw new Error(`No fixture row ${key}`);
  return row;
}

const GiB = 1024;

export const CARDS: VllmGpuCard[] = [
  makeCard({ index: 0, uuid: 'GPU-0', name: 'NVIDIA A100 40GB', totalMiB: 40 * GiB, usedMiB: 26.5 * GiB, freeMiB: 13.5 * GiB, pools: [{ pool: 'asr', replicas: 1, vramBudgetGiB: 10 }] }),
  makeCard({ index: 1, uuid: 'GPU-1', name: 'NVIDIA A100 40GB', totalMiB: 40 * GiB, usedMiB: 14.9 * GiB, freeMiB: 25.1 * GiB, pools: [{ pool: 'asr', replicas: 1, vramBudgetGiB: 10 }] }),
  makeCard({ index: 2, uuid: 'GPU-2', name: 'NVIDIA L40S 48GB', totalMiB: 48 * GiB, usedMiB: 9.1 * GiB, freeMiB: 38.9 * GiB, pools: [], replicas: [] }),
];

export const ASR_POOL = makePool({
  pool: 'asr',
  acceptedKinds: ['asr'],
  vramBudgetGiB: 10,
  maxResidentEngines: 2,
  pins: ['whisper-large-v3'],
  evict: [],
  replicas: [makeReplica({ residentGiB: 3.1 }), makeReplica({ pod: 'hope-vllm-asr-b', residentGiB: 3.1 })],
  models: [],
});

export const VLLM_VIEW: VllmResidencyView = makeView({ headroomGiB: 4, cards: CARDS, pools: [ASR_POOL] });

export const PLACEMENT_VIEW: VllmPlacementView = makePlacementView({
  placement: { asr: { instances: [{ gpu: 0, replicas: 1 }, { gpu: 1, replicas: 1 }] } },
  servicePools: ['asr', 'chat'],
});

function model(overrides: Partial<RegistryModel> & Pick<RegistryModel, 'slug'>): RegistryModel {
  return {
    id: `id-${overrides.slug}`,
    name: overrides.slug,
    taskType: 'TEXT_GENERATION',
    format: 'SAFETENSOR',
    servedBy: 'vllm',
    availability: 'AVAILABLE',
    resourceStatus: 'ENABLED',
    memorySizeMb: null,
    servingFacts: null,
    ...overrides,
  };
}

/** The brief's registry list for New instance, plus the tts / asr rows the attach flow needs. */
export const REGISTRY: RegistryModel[] = [
  model({ slug: 'whisper-large-v3', taskType: 'AUTOMATIC_SPEECH_RECOGNITION', memorySizeMb: 3.1 * GiB, servingFacts: { vramGiB: 10 } }),
  model({ slug: 'qwen3-8b', memorySizeMb: 16.4 * GiB, servingFacts: { vramGiB: 22 } }),
  model({ slug: 'medgemma-7b-q4', format: 'GGUF', servedBy: 'lmstudio', memorySizeMb: 4.4 * GiB }),
  model({ slug: 'indic-parler-tts', taskType: 'TEXT_TO_SPEECH', servedBy: 'tts', memorySizeMb: 1.9 * GiB }),
  model({ slug: 'whisper-medium-ml', taskType: 'AUTOMATIC_SPEECH_RECOGNITION', availability: 'MISSING', memorySizeMb: 1.5 * GiB }),
  model({ slug: 'kokoro-82m', taskType: 'TEXT_TO_SPEECH', servedBy: 'tts', memorySizeMb: 1.2 * GiB }),
  model({ slug: 'whisper-turbo', taskType: 'AUTOMATIC_SPEECH_RECOGNITION', memorySizeMb: 1.6 * GiB, servingFacts: { vramGiB: 6 } }),
];

export interface Call {
  url: string;
  path: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

/** Stubs `fetch`; `handle` answers by method + path (BFF prefix and query stripped). */
export function stubFetch(handle: (call: Call) => Response | unknown): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const path = url.replace(/^.*\/api\/hope\//, '').replace(/\?.*$/, '');
      const call = { url, path, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(call);
      const result = handle(call);
      if (result === undefined) throw new Error(`Unhandled fetch: ${call.method} ${call.path}`);
      return result instanceof Response ? result : Response.json(result);
    }),
  );
  return calls;
}

/** The read routes every flow uses, answered from the data above. */
export function readRoutes(call: Call): unknown {
  if (call.method !== 'GET') return undefined;
  switch (call.path) {
    case 'admin/model-residency/services':
      return SERVICES;
    case 'admin/model-residency/vllm':
      return VLLM_VIEW;
    case 'admin/model-residency/vllm/placement':
      return PLACEMENT_VIEW;
    case 'admin/ai-models':
      return REGISTRY;
    default:
      return undefined;
  }
}

export const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
