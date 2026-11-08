import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { VLLM_POOLS_KEY } from '../../settings-registry/descriptors/vllm.descriptors';
import { VllmFleetReader } from '../vllm-fleet.reader';
import { VllmResidencyService } from '../vllm-residency.service';
import type { VllmPoolsConfig } from '../vllm-residency';

/**
 * TASK-1164 lane A — AC-3 (Load) / AC-4 (Unload), gateway side, under OD-2 (declarative):
 * the service writes `vllm.pools` through the settings write lane (which publishes
 * `arca:config:invalidate`) and reads residency back from every replica's Redis heartbeat.
 */

const HEARTBEAT = (
  JSON.parse(readFileSync(resolve(__dirname, '../../../../../../tests/contracts/vllm-residency-heartbeat.fixture.json'), 'utf8')) as {
    value: Record<string, unknown>;
  }
).value;

const ROW_ID = '0198a1b2-0000-7000-8000-000000000001';
const SLUG = 'arcaai-whisper-large-ml-en-vllm';

function model(over: Record<string, unknown> = {}) {
  return {
    id: ROW_ID,
    slug: SLUG,
    tenantId: SYSTEM_TENANT_ID,
    resourceStatus: 'ENABLED',
    taskType: 'AUTOMATIC_SPEECH_RECOGNITION',
    format: 'SAFETENSOR',
    sourceUri: 'openai/whisper-large-v3',
    version: 3,
    checksum: null,
    metaData: { serving: { vramGiB: 3 } },
    ...over,
  };
}

const BASE_POOLS: VllmPoolsConfig = {
  asr: { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 6, maxResidentEngines: 1, inflightFactor: 2 },
  llm: { acceptedKinds: ['llm'], pins: [], vramBudgetGiB: 12, maxResidentEngines: 1 },
};

interface BuildOpts {
  roles?: string[];
  tenantId?: string;
  pools?: VllmPoolsConfig;
  row?: Record<string, unknown> | null;
  version?: number;
  heartbeats?: Record<string, unknown>;
  redisConnected?: boolean;
}

function build(opts: BuildOpts = {}) {
  const pools = structuredClone(opts.pools ?? BASE_POOLS);
  const row = opts.row === undefined ? model() : opts.row;
  const aiModels = {
    findBySlug: vi.fn(async (tenantId: string, slug: string) => (tenantId === SYSTEM_TENANT_ID && row && row.slug === slug ? row : null)),
    findBySlugs: vi.fn(async (tenantId: string, slugs: string[]) =>
      tenantId === SYSTEM_TENANT_ID && row && slugs.includes(row.slug as string) ? [row] : [],
    ),
  };
  // TASK-1165: the view also reads `vllm.placement` and the headroom; nothing is placed in these fixtures.
  const effective = {
    resolveEffective: vi.fn(async (key: string) => ({
      key,
      value: key === VLLM_POOLS_KEY ? pools : key === 'vllm.placement' ? {} : 1,
      sourceScope: 'system',
    })),
  };
  const write = {
    write: vi.fn(async (key: string, value: unknown) => ({ key, value, tier: 'global-kv', scope: 'system', version: (opts.version ?? 0) + 1 })),
    getBackingRowVersion: vi.fn(async () => opts.version ?? 0),
  };
  const heartbeats = opts.heartbeats ?? {};
  const redis = {
    isConnected: vi.fn(() => opts.redisConnected ?? true),
    scan: vi.fn(async (pattern: string) => Object.keys(heartbeats).filter((k) => k.startsWith(pattern.replace(/\*$/, '')))),
    get: vi.fn(async (key: string) => (key in heartbeats ? (heartbeats[key] === null ? null : JSON.stringify(heartbeats[key])) : null)),
    keys: vi.fn(async () => {
      throw new Error('KEYS must never be used');
    }),
  };
  const emit = vi.fn();
  const cls = {
    get: vi.fn((key: string) =>
      key === 'user' ? { id: 'admin-1', roles: opts.roles ?? ['SUPER_ADMIN'] } : key === 'tenantId' ? opts.tenantId : undefined,
    ),
  };
  // TASK-1165: settings, heartbeats and DCGM are read through the shared VllmFleetReader (no Prometheus here).
  const fleet = new VllmFleetReader(effective as never, redis as never);
  const service = new VllmResidencyService(aiModels as never, fleet, write as never, { emit } as never, cls as never);
  return { service, aiModels, effective, write, redis, emit };
}

const auditActions = (emit: ReturnType<typeof vi.fn>) => emit.mock.calls.map((call) => (call[1] as { data: { action: string } }).data.action);

describe('platform-admin gate (row-independent, runs first)', () => {
  it('403 for a tenant admin and for a super admin with a working tenant, before anything is read', async () => {
    for (const opts of [{ roles: ['TENANT_ADMIN'] }, { tenantId: '50000000-0000-0000-0000-000000000000' }]) {
      const { service, aiModels, write, redis } = build(opts);
      await expect(service.load({ modelRef: SLUG })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.unload({ modelRef: SLUG })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.pin({ modelRef: SLUG, pinned: false })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.getView()).rejects.toBeInstanceOf(ForbiddenException);
      expect(aiModels.findBySlug).not.toHaveBeenCalled();
      expect(write.write).not.toHaveBeenCalled();
      expect(redis.scan).not.toHaveBeenCalled();
    }
  });
});

describe('load = pin (AC-3)', () => {
  it('writes the pool`s pins through the settings lane at system scope, with the row version as If-Match', async () => {
    const { service, write, emit } = build({ version: 7, pools: { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, evict: [SLUG] } } });
    const res = await service.load({ modelRef: SLUG, reason: 'warm before clinic' });
    expect(write.write).toHaveBeenCalledWith(
      VLLM_POOLS_KEY,
      { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, pins: [SLUG], evict: [] } },
      { scope: 'system', expectedVersion: 7, managedBy: 'vllm-pools' },
    );
    expect(res).toMatchObject({ outcome: 'pinned', pool: 'asr', modelRef: SLUG, pins: [SLUG], evict: [] });
    expect(auditActions(emit)).toEqual(['model-residency.load']);
    expect(emit.mock.calls[0][1].data).toMatchObject({ service: 'vllm', pool: 'asr', modelRef: SLUG, reason: 'warm before clinic' });
  });

  it('a first write (no row yet) carries no expected version', async () => {
    const { service, write } = build({ version: 0 });
    await service.load({ modelRef: SLUG });
    expect(write.write.mock.calls[0][2]).toEqual({ scope: 'system', expectedVersion: undefined, managedBy: 'vllm-pools' });
  });

  it('reads the SYSTEM row only (no tenant context → SYSTEM); an unknown slug is 404 MODEL_UNKNOWN', async () => {
    const { service, aiModels, write } = build({ row: null });
    await expect(service.load({ modelRef: 'nope' })).rejects.toMatchObject({ response: { code: 'MODEL_UNKNOWN' } });
    await expect(service.load({ modelRef: 'nope' })).rejects.toBeInstanceOf(NotFoundException);
    expect(aiModels.findBySlug).toHaveBeenCalledWith(SYSTEM_TENANT_ID, 'nope');
    expect(write.write).not.toHaveBeenCalled();
  });

  it('refuses a model larger than the pool`s budget with VRAM_BUDGET_EXCEEDED before anything is written', async () => {
    const { service, write, emit } = build({ row: model({ metaData: { serving: { vramGiB: 7 } } }) });
    const err = await service.load({ modelRef: SLUG }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({ code: 'VRAM_BUDGET_EXCEEDED', pool: 'asr', vramGiB: 7, vramBudgetGiB: 6 });
    expect(write.write).not.toHaveBeenCalled();
    expect(write.getBackingRowVersion).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('a row vllm cannot serve is 409 MODEL_NOT_SERVABLE with the reason', async () => {
    const { service, write } = build({ row: model({ metaData: {} }) });
    await expect(service.load({ modelRef: SLUG })).rejects.toMatchObject({
      response: { code: 'MODEL_NOT_SERVABLE', reason: 'SERVING_FACTS_MISSING' },
    });
    expect(write.write).not.toHaveBeenCalled();
  });

  it('already pinned (and not evicted) writes nothing', async () => {
    const { service, write, emit } = build({ pools: { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, pins: [SLUG] } } });
    await expect(service.load({ modelRef: SLUG })).resolves.toMatchObject({ outcome: 'already_pinned' });
    expect(write.write).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('target pool', () => {
  it('absent: the one pool accepting the model`s kind; several → 400 POOL_REQUIRED', async () => {
    const two = build({ pools: { ...BASE_POOLS, asr2: { ...BASE_POOLS.asr } } });
    await expect(two.service.load({ modelRef: SLUG })).rejects.toBeInstanceOf(BadRequestException);
    await expect(two.service.load({ modelRef: SLUG })).rejects.toMatchObject({ response: { code: 'POOL_REQUIRED', pools: ['asr', 'asr2'] } });
    const named = build({ pools: { ...BASE_POOLS, asr2: { ...BASE_POOLS.asr } } });
    await expect(named.service.load({ modelRef: SLUG, pool: 'asr2' })).resolves.toMatchObject({ pool: 'asr2' });
  });

  it('no pool accepts the kind → 409 POOL_UNAVAILABLE; a named pool that does not → 409 KIND_NOT_ACCEPTED; unknown → 404 POOL_UNKNOWN', async () => {
    const none = build({ pools: { llm: BASE_POOLS.llm } });
    await expect(none.service.load({ modelRef: SLUG })).rejects.toMatchObject({ response: { code: 'POOL_UNAVAILABLE' } });
    const { service } = build();
    await expect(service.load({ modelRef: SLUG, pool: 'llm' })).rejects.toMatchObject({ response: { code: 'KIND_NOT_ACCEPTED' } });
    await expect(service.load({ modelRef: SLUG, pool: 'ghost' })).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('unload = evict (AC-4)', () => {
  it('refuses a pinned model without force (409 ENGINE_PINNED), writing nothing', async () => {
    const { service, write } = build({ pools: { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, pins: [SLUG] } } });
    await expect(service.unload({ modelRef: SLUG })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.unload({ modelRef: SLUG })).rejects.toMatchObject({ response: { code: 'ENGINE_PINNED' } });
    expect(write.write).not.toHaveBeenCalled();
  });

  it('with force: removes the pin and evicts in ONE write (never both)', async () => {
    const { service, write, emit } = build({ version: 2, pools: { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, pins: [SLUG, 'other'] } } });
    const res = await service.unload({ modelRef: SLUG, force: true, reason: 'free the card' });
    expect(write.write).toHaveBeenCalledWith(
      VLLM_POOLS_KEY,
      { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, pins: ['other'], evict: [SLUG] } },
      { scope: 'system', expectedVersion: 2, managedBy: 'vllm-pools' },
    );
    expect(res).toMatchObject({ outcome: 'evicted', pins: ['other'], evict: [SLUG] });
    expect(emit.mock.calls[0][1].data).toMatchObject({ action: 'model-residency.unload', service: 'vllm', force: true, reason: 'free the card' });
  });

  it('an unpinned model is evicted without force; already evicted writes nothing', async () => {
    const a = build();
    await expect(a.service.unload({ modelRef: SLUG })).resolves.toMatchObject({ outcome: 'evicted', evict: [SLUG] });
    const b = build({ pools: { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, evict: [SLUG] } } });
    await expect(b.service.unload({ modelRef: SLUG })).resolves.toMatchObject({ outcome: 'already_evicted' });
    expect(b.write.write).not.toHaveBeenCalled();
  });

  it('unload is never budget-checked (an oversized row can always be evicted)', async () => {
    const { service } = build({ row: model({ metaData: { serving: { vramGiB: 99 } } }) });
    await expect(service.unload({ modelRef: SLUG })).resolves.toMatchObject({ outcome: 'evicted' });
  });
});

describe('pin toggle', () => {
  it('pinned:true is a load; pinned:false removes the pin only (stays resident until LRU)', async () => {
    const on = build();
    await expect(on.service.pin({ modelRef: SLUG, pinned: true })).resolves.toMatchObject({ outcome: 'pinned' });
    expect(auditActions(on.emit)).toEqual(['model-residency.pin']);
    const off = build({ pools: { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, pins: [SLUG] } } });
    await expect(off.service.pin({ modelRef: SLUG, pinned: false })).resolves.toMatchObject({ outcome: 'unpinned', pins: [], evict: [] });
    expect(auditActions(off.emit)).toEqual(['model-residency.unpin']);
    const noop = build();
    await expect(noop.service.pin({ modelRef: SLUG, pinned: false })).resolves.toMatchObject({ outcome: 'not_pinned' });
    expect(noop.write.write).not.toHaveBeenCalled();
  });
});

describe('readiness from heartbeats (SCAN, never KEYS)', () => {
  const heartbeats = {
    'vllm:residency:asr:pod-a': HEARTBEAT,
    'vllm:residency:asr:pod-b': { ...HEARTBEAT, loaded: [], loading: [`${ROW_ID}:v3`], resident_gib: 0 },
    'vllm:residency:asr:pod-c': { ...HEARTBEAT, loaded: [], resident_gib: 0 },
    // expired between SCAN and GET: the replica is gone, not "absent"
    'vllm:residency:asr:pod-gone': null,
    'vllm:residency:llm:pod-x': { ...HEARTBEAT, accepted_kinds: ['llm'], loaded: [] },
  };

  it('the change response reports every live replica of the pool', async () => {
    const { service, redis } = build({ heartbeats });
    const res = await service.load({ modelRef: SLUG });
    expect(redis.scan).toHaveBeenCalledWith('vllm:residency:asr:*', expect.anything());
    expect(redis.keys).not.toHaveBeenCalled();
    expect(res.heartbeat).toBe('live');
    expect(res.replicas).toEqual([
      { pod: 'pod-a', status: 'loaded' },
      { pod: 'pod-b', status: 'loading' },
      { pod: 'pod-c', status: 'absent' },
    ]);
  });

  it('getView: per pool, its config, each replica`s report, and each known model`s per-replica status', async () => {
    const { service, redis } = build({ heartbeats, pools: { ...BASE_POOLS, asr: { ...BASE_POOLS.asr, pins: [SLUG] } } });
    const view = await service.getView();
    expect(redis.keys).not.toHaveBeenCalled();
    expect(view.heartbeat).toBe('live');
    expect(view.heartbeatTtlSeconds).toBe(30);
    const asr = view.pools.find((p) => p.pool === 'asr')!;
    expect(asr).toMatchObject({ acceptedKinds: ['asr'], pins: [SLUG], evict: [], vramBudgetGiB: 6, maxResidentEngines: 1 });
    expect(asr.replicas.map((r) => r.pod)).toEqual(['pod-a', 'pod-b', 'pod-c']);
    expect(asr.replicas[0]).toMatchObject({ residentGiB: 3, loaded: [{ slug: SLUG, pinned: true, inFlight: 2 }] });
    expect(asr.models).toEqual([
      {
        modelRef: SLUG,
        aiModelId: ROW_ID,
        pinned: true,
        evicted: false,
        // TASK-1165 AC-4: desired vs built shape; the v1 fixture reports no shape, so it is unknown.
        desiredShape: { vramGiB: 3, maxNumSeqs: null, enforceEager: null },
        replicas: [
          { pod: 'pod-a', status: 'loaded', builtShape: null, shapeCurrent: null },
          { pod: 'pod-b', status: 'loading', builtShape: null, shapeCurrent: null },
          { pod: 'pod-c', status: 'absent', builtShape: null, shapeCurrent: null },
        ],
      },
    ]);
    expect(view.pools.find((p) => p.pool === 'llm')!.replicas.map((r) => r.pod)).toEqual(['pod-x']);
  });

  it('Redis unreachable: heartbeat "unavailable" and NO replicas — never reported as absent', async () => {
    const { service, redis } = build({ heartbeats, redisConnected: false });
    const res = await service.load({ modelRef: SLUG });
    expect(res.heartbeat).toBe('unavailable');
    expect(res.replicas).toEqual([]);
    expect(redis.scan).not.toHaveBeenCalled();
  });
});
