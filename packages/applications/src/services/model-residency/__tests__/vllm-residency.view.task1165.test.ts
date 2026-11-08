import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { VLLM_CAPACITY_HEADROOM_KEY, VLLM_PLACEMENT_KEY } from '../../settings-registry/descriptors/vllm-placement.descriptors';
import { VLLM_POOLS_KEY } from '../../settings-registry/descriptors/vllm.descriptors';
import { VllmFleetReader } from '../vllm-fleet.reader';
import { VllmResidencyService } from '../vllm-residency.service';
import type { VllmPoolsConfig } from '../vllm-residency';

/**
 * TASK-1165 AC-1 / AC-4 — the vLLM view gains the per-card inventory (DCGM joined with each
 * replica's heartbeat v2 `gpu.uuid`), each replica's device and reloading engines, and per model
 * its DESIRED shape (the row) against each replica's BUILT shape.
 */

const V2 = (
  JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-residency-heartbeat.v2.fixture.json'), 'utf8')) as {
    value: Record<string, unknown>;
  }
).value;
const ROW_ID = '80000000-0000-0000-0001-000000000026';
const SLUG = 'arcaai-whisper-large-ml-en-vllm';
const UUID0 = 'GPU-be50f6fc-0000-0000-0000-000000000000';

const row = (serving: Record<string, unknown>) => ({
  id: ROW_ID,
  slug: SLUG,
  tenantId: SYSTEM_TENANT_ID,
  resourceStatus: 'ENABLED',
  taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
  format: 'SAFETENSOR',
  sourceUri: 'openai/whisper-large-v3',
  version: 3,
  checksum: null,
  metaData: { serving },
});

const POOLS: VllmPoolsConfig = { asr: { acceptedKinds: ['asr'], pins: [SLUG], vramBudgetGiB: 6, maxResidentEngines: 1 } };

function build(opts: { serving?: Record<string, unknown>; heartbeats?: Record<string, unknown>; dcgm?: boolean } = {}) {
  const r = row(opts.serving ?? { vramGiB: 6, maxNumSeqs: 64 });
  const settings: Record<string, unknown> = {
    [VLLM_POOLS_KEY]: POOLS,
    [VLLM_PLACEMENT_KEY]: { asr: { instances: [{ gpu: 0, replicas: 1 }] } },
    [VLLM_CAPACITY_HEADROOM_KEY]: 1,
  };
  const effective = { resolveEffective: vi.fn(async (key: string) => ({ key, value: settings[key], sourceScope: 'system' })) };
  const heartbeats = opts.heartbeats ?? { 'vllm:residency:asr:hope-vllm-asr-gpu0-a': V2 };
  const redis = {
    isConnected: () => true,
    scan: vi.fn(async (pattern: string) => Object.keys(heartbeats).filter((k) => k.startsWith(pattern.replace(/\*$/, '')))),
    get: vi.fn(async (key: string) => JSON.stringify(heartbeats[key])),
  };
  const prometheus = {
    instantVector: vi.fn(async (q: string) => {
      if (opts.dcgm === false) return [];
      if (q.includes('max_over_time')) return [{ metric: { gpu: '0' }, value: 9000 }];
      if (q.includes('FB_USED')) return [{ metric: { gpu: '0', UUID: UUID0, modelName: 'NVIDIA RTX 2000 Ada Generation' }, value: 8000 }];
      if (q.includes('FB_FREE')) return [{ metric: { gpu: '0' }, value: 8384 }];
      return [];
    }),
  };
  const aiModels = { findBySlugs: vi.fn(async () => [r]), findBySlug: vi.fn(async () => r) };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'admin', roles: ['SUPER_ADMIN'] } : undefined)) };
  const fleet = new VllmFleetReader(effective as never, redis as never, prometheus as never);
  const service = new VllmResidencyService(aiModels as never, fleet, { write: vi.fn() } as never, { emit: vi.fn() } as never, cls as never);
  return { service };
}

describe('per-card inventory (AC-1)', () => {
  it('lists each DCGM card with its total, free, the placed pools, the replicas on it and the other workloads', async () => {
    const view = await build().service.getView();
    expect(view.dcgm).toBe('live');
    expect(view.headroomGiB).toBe(1);
    expect(view.cards).toEqual([
      {
        index: 0,
        uuid: UUID0,
        name: 'NVIDIA RTX 2000 Ada Generation',
        source: 'dcgm',
        totalMiB: 16384,
        usedMiB: 8000,
        freeMiB: 8384,
        pools: [{ pool: 'asr', replicas: 1, vramBudgetGiB: 6 }],
        replicas: [{ pool: 'asr', pod: 'hope-vllm-asr-gpu0-a', residentGiB: 5 }],
        vllmResidentMiB: 5120,
        otherWorkloadsMiB: 2880,
        otherWorkloadsPeakMiB24h: 3880,
      },
    ]);
  });

  it('each replica carries its device, schema version and reloading engines', async () => {
    const [replica] = (await build().service.getView()).pools[0].replicas;
    expect(replica).toMatchObject({
      schemaVersion: 2,
      gpu: { index: 0, uuid: UUID0, totalMiB: 16380, freeMiB: 11374 },
      reloading: [{ slug: SLUG, toShape: { vramGiB: 6, maxNumSeqs: 64, enforceEager: false } }],
    });
    expect(replica.loaded[0].shape).toEqual({ vramGiB: 5, maxNumSeqs: 64, enforceEager: false });
  });

  it('DCGM down: dcgm unavailable, cards come from the heartbeats only', async () => {
    const view = await build({ dcgm: false }).service.getView();
    expect(view.dcgm).toBe('unavailable');
    expect(view.cards).toMatchObject([{ source: 'heartbeat', uuid: UUID0, otherWorkloadsMiB: null }]);
  });
});

describe('desired vs built shape (AC-4)', () => {
  it('reports the row`s desired shape, each replica`s built shape, and `reloading` while it re-warms', async () => {
    const [model] = (await build().service.getView()).pools[0].models;
    expect(model.desiredShape).toEqual({ vramGiB: 6, maxNumSeqs: 64, enforceEager: null });
    expect(model.replicas).toEqual([
      { pod: 'hope-vllm-asr-gpu0-a', status: 'reloading', builtShape: { vramGiB: 5, maxNumSeqs: 64, enforceEager: false }, shapeCurrent: false },
    ]);
  });

  it('a replica whose built shape is the desired one is current', async () => {
    const hb = { ...V2, reloading: [] };
    const [model] = (await build({ serving: { vramGiB: 5 }, heartbeats: { 'vllm:residency:asr:p': hb } }).service.getView()).pools[0].models;
    expect(model.replicas[0]).toMatchObject({ status: 'loaded', shapeCurrent: true });
  });
});
