import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { assessGpuCapacity, joinVllmCards, readDcgmCards, type DcgmCard, type VllmFleetReplica } from '../vllm-gpu-capacity';
import { parseVllmHeartbeat, type VllmPoolsConfig } from '../vllm-residency';

/**
 * TASK-1165 AC-1 (inventory join) and AC-2 (`GPU_CAPACITY_EXCEEDED`, OD-4): the vLLM cards are the
 * DCGM per-card readings joined with each replica's heartbeat `gpu.uuid`, and a card is over
 * capacity when the budgets of the pools placed on it + its observed 24 h peak of non-vLLM
 * workloads + the headroom exceed its total.
 */

const V2 = (
  JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-residency-heartbeat.v2.fixture.json'), 'utf8')) as {
    value: Record<string, unknown>;
  }
).value;
const V1 = (
  JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-residency-heartbeat.fixture.json'), 'utf8')) as {
    value: Record<string, unknown>;
  }
).value;
const UUID0 = 'GPU-be50f6fc-0000-0000-0000-000000000000';
const UUID1 = 'GPU-11111111-0000-0000-0000-000000000000';

const card = (over: Partial<DcgmCard> = {}): DcgmCard => ({
  index: 0,
  uuid: UUID0,
  name: 'NVIDIA RTX 2000 Ada Generation',
  totalMiB: 16384,
  usedMiB: 9000,
  freeMiB: 7384,
  peakUsedMiB24h: 12000,
  ...over,
});
const replica = (pool: string, pod: string, value: Record<string, unknown> = V2): VllmFleetReplica => ({
  pool,
  pod,
  heartbeat: parseVllmHeartbeat(JSON.stringify(value))!,
});

const POOLS: VllmPoolsConfig = {
  asr: { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 6, maxResidentEngines: 1 },
  llm: { acceptedKinds: ['llm'], pins: [], vramBudgetGiB: 4, maxResidentEngines: 1 },
};

describe('readDcgmCards (the residency service`s DCGM query path, plus a 24 h max)', () => {
  it('one card per DCGM gpu: total = used + free + reserved, UUID and name kept, 24 h peak attached', async () => {
    const prometheus = {
      instantVector: vi.fn(async (q: string) => {
        if (q.includes('max_over_time')) return [{ metric: { gpu: '0' }, value: 12000 }];
        if (q.includes('FB_USED')) return [{ metric: { gpu: '0', UUID: UUID0, modelName: 'NVIDIA RTX 2000 Ada Generation' }, value: 9000 }];
        if (q.includes('FB_FREE')) return [{ metric: { gpu: '0' }, value: 7000 }];
        if (q.includes('FB_RESERVED')) return [{ metric: { gpu: '0' }, value: 384 }];
        return [];
      }),
    };
    expect(await readDcgmCards(prometheus)).toEqual([card({ freeMiB: 7000 })]);
    expect(prometheus.instantVector).toHaveBeenCalledWith('max by (gpu) (max_over_time(DCGM_FI_DEV_FB_USED[24h]))');
  });

  it('no DCGM series (Prometheus down or no exporter) = no cards; a failing query never throws', async () => {
    expect(await readDcgmCards({ instantVector: vi.fn(async () => []) })).toEqual([]);
    expect(await readDcgmCards({ instantVector: vi.fn(async () => Promise.reject(new Error('down'))) })).toEqual([]);
  });

  it('a card without a 24 h series has no peak (null), never zero', async () => {
    const prometheus = {
      instantVector: vi.fn(async (q: string) =>
        q.includes('FB_USED') && !q.includes('max_over_time') ? [{ metric: { gpu: '1', UUID: UUID1, modelName: 'X' }, value: 10 }] : [],
      ),
    };
    expect((await readDcgmCards(prometheus))[0]).toMatchObject({ index: 1, peakUsedMiB24h: null });
  });
});

describe('joinVllmCards (AC-1)', () => {
  it('puts each replica on the card whose DCGM UUID is its heartbeat gpu.uuid, with the placed pools and the other workloads', () => {
    const [gpu0] = joinVllmCards({
      dcgm: [card()],
      replicas: [replica('asr', 'hope-vllm-asr-gpu0-a')],
      pools: POOLS,
      placement: { asr: { instances: [{ gpu: 0, replicas: 1 }] } },
    });
    expect(gpu0).toEqual({
      index: 0,
      uuid: UUID0,
      name: 'NVIDIA RTX 2000 Ada Generation',
      source: 'dcgm',
      totalMiB: 16384,
      usedMiB: 9000,
      freeMiB: 7384,
      pools: [{ pool: 'asr', replicas: 1, vramBudgetGiB: 6 }],
      replicas: [{ pool: 'asr', pod: 'hope-vllm-asr-gpu0-a', residentGiB: 5 }],
      vllmResidentMiB: 5120,
      otherWorkloadsMiB: 9000 - 5120,
      otherWorkloadsPeakMiB24h: 12000 - 5120,
    });
  });

  it('a v1 replica (no gpu) is on no card; a device only a heartbeat reports is listed from the heartbeat, with unknown other use', () => {
    const cards = joinVllmCards({
      dcgm: [],
      replicas: [replica('asr', 'old', V1), replica('asr', 'new')],
      pools: POOLS,
      placement: {},
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      index: 0,
      uuid: UUID0,
      source: 'heartbeat',
      totalMiB: 16380,
      freeMiB: 11374,
      replicas: [{ pod: 'new' }],
      otherWorkloadsMiB: null,
      otherWorkloadsPeakMiB24h: null,
    });
  });

  it('the peak of other workloads never drops below their current use and never below zero', () => {
    const [c] = joinVllmCards({
      dcgm: [card({ peakUsedMiB24h: null, usedMiB: 3000 })],
      replicas: [replica('asr', 'p')],
      pools: POOLS,
      placement: {},
    });
    expect(c.otherWorkloadsMiB).toBe(0);
    expect(c.otherWorkloadsPeakMiB24h).toBe(0);
  });
});

describe('assessGpuCapacity (AC-2, OD-4)', () => {
  const live = (placement: Record<string, { instances: Array<{ gpu: number; replicas: number }> }>, dcgm = [card()]) => {
    const replicas = [replica('asr', 'hope-vllm-asr-gpu0-a')];
    return { pools: POOLS, placement, cards: joinVllmCards({ dcgm, replicas, pools: POOLS, placement }), headroomGiB: 1, heartbeat: 'live' as const };
  };

  it('fits: 6 GiB of pools + 6.72 GiB other peak + 1 GiB headroom ≤ 16 GiB', () => {
    const result = assessGpuCapacity(live({ asr: { instances: [{ gpu: 0, replicas: 1 }] } }));
    expect(result).toEqual({ checkedGpus: [0], overruns: [], unavailable: [] });
  });

  it('two pools on one card add up, and the overrun names the card and every number', () => {
    const result = assessGpuCapacity(live({ asr: { instances: [{ gpu: 0, replicas: 1 }] }, llm: { instances: [{ gpu: 0, replicas: 1 }] } }));
    expect(result.overruns).toEqual([
      {
        gpu: 0,
        uuid: UUID0,
        name: 'NVIDIA RTX 2000 Ada Generation',
        totalGiB: 16,
        poolsGiB: 10,
        pools: [
          { pool: 'asr', replicas: 1, vramBudgetGiB: 6 },
          { pool: 'llm', replicas: 1, vramBudgetGiB: 4 },
        ],
        otherWorkloadsPeakGiB: 6.72,
        headroomGiB: 1,
        requiredGiB: 17.72,
        overByGiB: 1.72,
      },
    ]);
  });

  it('every replica of an instance holds its pool`s budget; an instance with 0 replicas holds nothing', () => {
    expect(assessGpuCapacity(live({ asr: { instances: [{ gpu: 0, replicas: 2 }] } })).overruns[0]).toMatchObject({ poolsGiB: 12 });
    expect(assessGpuCapacity(live({ asr: { instances: [{ gpu: 0, replicas: 0 }] } }))).toEqual({ checkedGpus: [], overruns: [], unavailable: [] });
  });

  it('a placed card DCGM does not report is unavailable, never assumed empty', () => {
    const result = assessGpuCapacity(
      live({
        asr: {
          instances: [
            { gpu: 0, replicas: 1 },
            { gpu: 1, replicas: 1 },
          ],
        },
      }),
    );
    expect(result.unavailable).toEqual([{ gpu: 1, reason: 'dcgm' }]);
    expect(result.checkedGpus).toEqual([0]);
  });

  it('with the heartbeats unreadable, the vLLM share of a card is unknown, so every placed card is unavailable', () => {
    const input = { ...live({ asr: { instances: [{ gpu: 0, replicas: 1 }] } }), heartbeat: 'unavailable' as const };
    expect(assessGpuCapacity(input)).toEqual({ checkedGpus: [], overruns: [], unavailable: [{ gpu: 0, reason: 'heartbeat' }] });
  });

  it('a placed pool that `vllm.pools` does not declare holds nothing (the placement service refuses it separately)', () => {
    expect(assessGpuCapacity(live({ ghost: { instances: [{ gpu: 0, replicas: 1 }] } })).checkedGpus).toEqual([]);
  });
});
