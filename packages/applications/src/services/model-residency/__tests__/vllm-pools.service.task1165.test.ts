import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { VLLM_CAPACITY_HEADROOM_KEY, VLLM_PLACEMENT_KEY } from '../../settings-registry/descriptors/vllm-placement.descriptors';
import { VLLM_POOLS_KEY } from '../../settings-registry/descriptors/vllm.descriptors';
import { VllmFleetReader } from '../vllm-fleet.reader';
import { VllmPoolsService } from '../vllm-pools.service';
import type { VllmPoolsConfig } from '../vllm-residency';

/**
 * TASK-1165 — the structured pool routes (work item 4) with the AC-2 capacity check
 * (`GPU_CAPACITY_EXCEEDED` / `GPU_INVENTORY_UNAVAILABLE`, OD-4), and the AC-4 reservation save
 * checks a model's `serving` edit runs (`VRAM_BUDGET_EXCEEDED` / `GPU_CAPACITY_EXCEEDED`).
 *
 * The card: 16 GiB, 8000 MiB used now, 9000 MiB at the 24 h peak; the asr replica on it claims
 * 5 GiB, so other workloads peaked at 3880 MiB (3.79 GiB). Headroom 1 GiB.
 */

const V2 = (
  JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-residency-heartbeat.v2.fixture.json'), 'utf8')) as {
    value: Record<string, unknown>;
  }
).value;
const SLUG = 'arcaai-whisper-large-ml-en-vllm';
const UUID0 = 'GPU-be50f6fc-0000-0000-0000-000000000000';

const BASE: VllmPoolsConfig = {
  asr: { acceptedKinds: ['asr'], pins: [SLUG], evict: ['old'], vramBudgetGiB: 6, maxResidentEngines: 1, inflightFactor: 3 },
  default: { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 6, maxResidentEngines: 1 },
};

const row = (vramGiB: number) => ({
  id: '80000000-0000-0000-0001-000000000026',
  slug: SLUG,
  tenantId: SYSTEM_TENANT_ID,
  resourceStatus: 'ENABLED',
  taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
  format: 'SAFETENSOR',
  sourceUri: 'openai/whisper-large-v3',
  version: 1,
  checksum: null,
  metaData: { serving: { vramGiB } },
});

interface Opts {
  roles?: string[];
  tenantId?: string;
  pools?: VllmPoolsConfig;
  placement?: Record<string, unknown>;
  dcgm?: boolean;
  rowVramGiB?: number;
  version?: number;
  autoscale?: { prune: ReturnType<typeof vi.fn> };
}

function build(opts: Opts = {}) {
  const settings: Record<string, unknown> = {
    [VLLM_POOLS_KEY]: structuredClone(opts.pools ?? BASE),
    [VLLM_PLACEMENT_KEY]: opts.placement ?? { asr: { instances: [{ gpu: 0, replicas: 1 }] }, default: { instances: [] } },
    [VLLM_CAPACITY_HEADROOM_KEY]: 1,
  };
  const effective = { resolveEffective: vi.fn(async (key: string) => ({ key, value: settings[key], sourceScope: 'system' })) };
  const heartbeats: Record<string, unknown> = { 'vllm:residency:asr:hope-vllm-asr-gpu0-a': { ...V2, reloading: [] } };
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
  const aiModels = { findBySlugs: vi.fn(async (_t: string, slugs: string[]) => (slugs.includes(SLUG) ? [row(opts.rowVramGiB ?? 5)] : [])) };
  const write = {
    write: vi.fn(async (key: string, value: unknown) => ({ key, value, version: (opts.version ?? 3) + 1 })),
    getBackingRowVersion: vi.fn(async () => opts.version ?? 3),
  };
  const emit = vi.fn();
  const cls = {
    get: vi.fn((key: string) =>
      key === 'user' ? { id: 'admin-1', roles: opts.roles ?? ['SUPER_ADMIN'] } : key === 'tenantId' ? opts.tenantId : undefined,
    ),
  };
  const fleet = new VllmFleetReader(effective as never, redis as never, prometheus as never);
  const service = new VllmPoolsService(aiModels as never, fleet, write as never, { emit } as never, cls as never, opts.autoscale as never);
  return { service, write, emit, prometheus, redis, effective };
}

const audit = (emit: ReturnType<typeof vi.fn>) => emit.mock.calls.map((c) => (c[1] as { data: Record<string, unknown> }).data);
const errorBody = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return { type: e, body: (e as ConflictException).getResponse() as Record<string, unknown> };
  }
  throw new Error('expected a refusal');
};

describe('platform-admin gate (row-independent, runs first)', () => {
  it('403 for a tenant admin and for a super admin with a working tenant, before anything is read', async () => {
    for (const opts of [{ roles: ['TENANT_ADMIN'] }, { tenantId: '50000000-0000-0000-0000-000000000000' }]) {
      const { service, write, redis } = build(opts);
      await expect(service.putPool('asr', { acceptedKinds: ['asr'], vramBudgetGiB: 6, maxResidentEngines: 1 })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.deletePool('default')).rejects.toBeInstanceOf(ForbiddenException);
      expect(write.write).not.toHaveBeenCalled();
      expect(redis.scan).not.toHaveBeenCalled();
    }
  });
});

describe('PUT pools/:pool', () => {
  it('a new, unplaced pool is created with no pins, without needing the inventory, through the settings lane (CAS) and audited', async () => {
    const { service, write, emit, prometheus } = build({ dcgm: false });
    const res = await service.putPool('llm', { acceptedKinds: ['llm'], vramBudgetGiB: 8, maxResidentEngines: 2, reason: 'trial' });
    expect(write.write).toHaveBeenCalledWith(
      VLLM_POOLS_KEY,
      { ...BASE, llm: { acceptedKinds: ['llm'], pins: [], vramBudgetGiB: 8, maxResidentEngines: 2 } },
      { scope: 'system', expectedVersion: 3, managedBy: 'vllm-pools' },
    );
    expect(res).toMatchObject({ outcome: 'created', pool: 'llm', capacity: 'not_required', checkedGpus: [], unavailableGpus: [] });
    expect(prometheus.instantVector).not.toHaveBeenCalled();
    expect(audit(emit)).toEqual([
      expect.objectContaining({ action: 'vllm.pool.upsert', service: 'vllm', pool: 'llm', reason: 'trial', force: false }),
    ]);
  });

  it('raising a placed pool`s budget within the card is written, keeping its pins, evict list and inflight factor', async () => {
    const { service, write } = build();
    const res = await service.putPool('asr', { acceptedKinds: ['asr'], vramBudgetGiB: 8, maxResidentEngines: 1 });
    expect(write.write.mock.calls[0][1]).toMatchObject({
      asr: { acceptedKinds: ['asr'], pins: [SLUG], evict: ['old'], vramBudgetGiB: 8, maxResidentEngines: 1, inflightFactor: 3 },
    });
    expect(res).toMatchObject({ outcome: 'updated', capacity: 'checked', checkedGpus: [0] });
  });

  it('409 GPU_CAPACITY_EXCEEDED naming the card and the numbers; nothing written', async () => {
    const { service, write } = build();
    const { type, body } = await errorBody(service.putPool('asr', { acceptedKinds: ['asr'], vramBudgetGiB: 12, maxResidentEngines: 1 }));
    expect(type).toBeInstanceOf(ConflictException);
    expect(body).toMatchObject({
      code: 'GPU_CAPACITY_EXCEEDED',
      cards: [{ gpu: 0, uuid: UUID0, totalGiB: 16, poolsGiB: 12, otherWorkloadsPeakGiB: 3.79, headroomGiB: 1, requiredGiB: 16.79, overByGiB: 0.79 }],
    });
    expect(body.message).toMatch(/GPU 0/);
    expect(write.write).not.toHaveBeenCalled();
  });

  it('no DCGM: 409 GPU_INVENTORY_UNAVAILABLE unless force, and a forced write is audited with the cards it could not measure', async () => {
    const refused = build({ dcgm: false });
    const { body } = await errorBody(refused.service.putPool('asr', { acceptedKinds: ['asr'], vramBudgetGiB: 8, maxResidentEngines: 1 }));
    expect(body).toMatchObject({ code: 'GPU_INVENTORY_UNAVAILABLE', gpus: [{ gpu: 0, reason: 'dcgm' }] });
    expect(refused.write.write).not.toHaveBeenCalled();

    const forced = build({ dcgm: false });
    const res = await forced.service.putPool('asr', { acceptedKinds: ['asr'], vramBudgetGiB: 8, maxResidentEngines: 1, force: true });
    expect(res).toMatchObject({ capacity: 'forced', unavailableGpus: [0] });
    expect(audit(forced.emit)[0]).toMatchObject({ action: 'vllm.pool.upsert', force: true, unavailableGpus: [0] });
  });

  it('lowering a budget frees GiB, so it needs no inventory; below a pinned model`s size it is 409 VRAM_BUDGET_EXCEEDED', async () => {
    const lower = build({ dcgm: false });
    await expect(lower.service.putPool('asr', { acceptedKinds: ['asr'], vramBudgetGiB: 5, maxResidentEngines: 1 })).resolves.toMatchObject({
      capacity: 'not_required',
    });
    const tooLow = build();
    const { body } = await errorBody(tooLow.service.putPool('asr', { acceptedKinds: ['asr'], vramBudgetGiB: 4, maxResidentEngines: 1 }));
    expect(body).toMatchObject({ code: 'VRAM_BUDGET_EXCEEDED', pool: 'asr', modelRef: SLUG, vramGiB: 5, vramBudgetGiB: 4 });
    expect(tooLow.write.write).not.toHaveBeenCalled();
  });

  it('400 for a pool name that is not lowercase letters, digits and hyphens', async () => {
    await expect(build().service.putPool('Bad Name', { acceptedKinds: ['asr'], vramBudgetGiB: 1, maxResidentEngines: 1 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('DELETE pools/:pool', () => {
  it('404 POOL_UNKNOWN for a pool vllm.pools does not declare', async () => {
    await expect(build().service.deletePool('nope')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('409 POOL_IN_USE while the pool is placed or pins a model', async () => {
    expect((await errorBody(build().service.deletePool('asr'))).body).toMatchObject({ code: 'POOL_IN_USE', pool: 'asr', placed: true, pins: [SLUG] });
    const placedOnly = build({ placement: { default: { instances: [{ gpu: 1, replicas: 0 }] } } });
    expect((await errorBody(placedOnly.service.deletePool('default'))).body).toMatchObject({ code: 'POOL_IN_USE', placed: true, pins: [] });
  });

  it('removes an unplaced, unpinned pool through the settings lane and audits it', async () => {
    const { service, write, emit } = build();
    const res = await service.deletePool('default');
    expect(write.write).toHaveBeenCalledWith(VLLM_POOLS_KEY, { asr: BASE.asr }, { scope: 'system', expectedVersion: 3, managedBy: 'vllm-pools' });
    expect(res).toMatchObject({ outcome: 'deleted', pool: 'default', config: null });
    expect(audit(emit)).toEqual([expect.objectContaining({ action: 'vllm.pool.delete', pool: 'default' })]);
  });
});

describe('TASK-1178 w3 — a deleted pool takes its autoscale policy with it', () => {
  it('prunes the autoscale setting against the pools left', async () => {
    const autoscale = { prune: vi.fn(async () => ['default']) };
    await build({ autoscale }).service.deletePool('default');
    expect(autoscale.prune).toHaveBeenCalledWith({ asr: BASE.asr });
  });

  it('a failed prune does not fail the delete (the pool is already gone)', async () => {
    const autoscale = { prune: vi.fn(async () => Promise.reject(new Error('412'))) };
    await expect(build({ autoscale }).service.deletePool('default')).resolves.toMatchObject({ outcome: 'deleted' });
  });
});

/** TASK-1178 F-1 — the CAS version is read BEFORE the `vllm.pools` value the write edits. */
const poolsReadsAfterVersion = (
  write: { getBackingRowVersion: ReturnType<typeof vi.fn> },
  effective: { resolveEffective: ReturnType<typeof vi.fn> },
) => {
  const versionAt = write.getBackingRowVersion.mock.invocationCallOrder[0]!;
  const reads = effective.resolveEffective.mock.calls
    .map((call, i) => ({ key: call[0], at: effective.resolveEffective.mock.invocationCallOrder[i]! }))
    .filter((read) => read.key === VLLM_POOLS_KEY);
  expect(versionAt).toBeDefined();
  expect(reads.length).toBeGreaterThan(0);
  return reads.every((read) => read.at > versionAt);
};

describe('TASK-1178 F-1 — concurrent pool saves fail the CAS instead of being lost', () => {
  it('PUT reads the version BEFORE the pools it edits, so a concurrent save is refused (412) rather than lost', async () => {
    const { service, write, effective } = build();
    await service.putPool('chat', { acceptedKinds: ['llm'], vramBudgetGiB: 4, maxResidentEngines: 1 });
    expect(poolsReadsAfterVersion(write, effective)).toBe(true);
    expect(write.write.mock.calls[0][2]).toMatchObject({ expectedVersion: 3 });
  });

  it('DELETE reads the version BEFORE the pools it edits, so a concurrent save is refused (412) rather than lost', async () => {
    const { service, write, effective } = build({ placement: { asr: { instances: [{ gpu: 0, replicas: 1 }] } } });
    await service.deletePool('default');
    expect(poolsReadsAfterVersion(write, effective)).toBe(true);
    expect(write.write.mock.calls[0][2]).toMatchObject({ expectedVersion: 3 });
  });
});

describe('reservation save checks (AC-4)', () => {
  it('a slug no pool pins is not checked', async () => {
    const { service, prometheus } = build();
    await expect(service.assertServingFits('other-model', { vramGiB: 70 })).resolves.toBeUndefined();
    expect(prometheus.instantVector).not.toHaveBeenCalled();
  });

  it('409 VRAM_BUDGET_EXCEEDED when the new size exceeds the budget of a pool that pins the slug', async () => {
    const { body } = await errorBody(build().service.assertServingFits(SLUG, { vramGiB: 7 }));
    expect(body).toMatchObject({ code: 'VRAM_BUDGET_EXCEEDED', pool: 'asr', modelRef: SLUG, vramGiB: 7, vramBudgetGiB: 6 });
  });

  it('fits: within the pool budget and the card', async () => {
    await expect(build().service.assertServingFits(SLUG, { vramGiB: 6 })).resolves.toBeUndefined();
  });

  it('409 GPU_CAPACITY_EXCEEDED when the engine alone cannot fit the card the pool is placed on', async () => {
    const pools = { ...BASE, asr: { ...BASE.asr, vramBudgetGiB: 14 } };
    const { body } = await errorBody(build({ pools }).service.assertServingFits(SLUG, { vramGiB: 12 }));
    expect(body).toMatchObject({ code: 'GPU_CAPACITY_EXCEEDED', cards: [{ gpu: 0, requiredGiB: 16.79, totalGiB: 16 }] });
  });

  it('no inventory: the card check is skipped (the budget check still runs)', async () => {
    const pools = { ...BASE, asr: { ...BASE.asr, vramBudgetGiB: 14 } };
    await expect(build({ pools, dcgm: false }).service.assertServingFits(SLUG, { vramGiB: 12 })).resolves.toBeUndefined();
  });
});
