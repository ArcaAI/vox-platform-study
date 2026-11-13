/**
 * TASK-1178 C-4 (AC-7, AC-8, AC-12) — `VllmAutoscaleService`: the `vllm.autoscale` policy per pool,
 * written through the settings lane (CAS, managedBy `vllm-autoscale`) and audited `autoscale.update`;
 * the view joins the policy, the Prometheus signal of the pool's per-card instances, and the fleet's
 * GPU capacity (the TASK-1165 headroom rule) into a recommendation. Nothing scales (OD-3).
 *
 * The fleet: three 48 GB cards (49140 MiB). `asr` (24 GiB per copy) runs one replica on GPU 0 and one
 * on GPU 1, each card 40000 MiB used (20 GiB of it the replica) — no room for another copy there.
 * GPU 2 has 9306 MiB of other use: one more copy fits (24 + 9.09 + 1 headroom <= 47.99), two do not.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ResourceType, SysEventType } from '@arcaai/domains';
import { describe, expect, it, vi } from 'vitest';
import { VLLM_CAPACITY_HEADROOM_KEY, VLLM_PLACEMENT_KEY } from '../../../settings-registry/descriptors/vllm-placement.descriptors';
import { VLLM_AUTOSCALE_KEY, VLLM_POOLS_KEY } from '../../../settings-registry/descriptors/vllm.descriptors';
import { VllmFleetReader } from '../../vllm-fleet.reader';
import type { VllmAutoscalePolicy, VllmAutoscaleView } from '../IVllmAutoscaleService';
import { VllmAutoscaleService } from '../vllm-autoscale.service';

const contracts = resolve(__dirname, '../../../../../../../tests/contracts');
const FIXTURE = JSON.parse(readFileSync(resolve(contracts, 'vllm-autoscale.fixture.json'), 'utf8')) as {
  setting: { value: Record<string, VllmAutoscalePolicy> };
  put: { body: VllmAutoscalePolicy & { reason: string } };
  response: VllmAutoscaleView;
  $noPolicyExample: VllmAutoscaleView;
};
const HEARTBEAT = (
  JSON.parse(readFileSync(resolve(contracts, 'vllm-residency-heartbeat.v2.fixture.json'), 'utf8')) as { value: Record<string, unknown> }
).value;
const POLICY = FIXTURE.setting.value.asr;
const TOTAL = 49140;
const uuid = (i: number) => `GPU-0000000${i}-0000-0000-0000-000000000000`;
const gpu = (i: number, used: number) => ({ index: i, uuid: uuid(i), name: 'NVIDIA RTX A6000', total_mib: TOTAL, used_mib: used, free_mib: TOTAL - used });

interface Opts {
  roles?: string[];
  tenantId?: string;
  autoscale?: Record<string, unknown>;
  range?: Array<{ metric: Record<string, string>; values: Array<{ t: number; value: number }> }>;
  placement?: Record<string, unknown>;
}

/** 3 samples below target, then 25 above ending on 1.44: above for 24 × 30 s = 720 s. */
const ABOVE_FOR_12_MIN = [0.5, 0.6, 0.7, ...Array(24).fill(1.3), 1.44].map((value, i) => ({ t: 1_700_000_000 + i * 30, value }));

function build(opts: Opts = {}) {
  const settings: Record<string, unknown> = {
    [VLLM_POOLS_KEY]: {
      asr: { acceptedKinds: ['asr'], pins: [], vramBudgetGiB: 24, maxResidentEngines: 1 },
      chat: { acceptedKinds: ['llm'], pins: [], vramBudgetGiB: 6, maxResidentEngines: 1 },
    },
    [VLLM_PLACEMENT_KEY]: opts.placement ?? { asr: { instances: [{ gpu: 0, replicas: 1 }, { gpu: 1, replicas: 1 }] } },
    [VLLM_CAPACITY_HEADROOM_KEY]: 1,
    [VLLM_AUTOSCALE_KEY]: opts.autoscale ?? { asr: POLICY },
  };
  const effective = { resolveEffective: vi.fn(async (key: string) => ({ key, value: structuredClone(settings[key]), sourceScope: 'system' })) };
  const heartbeats: Record<string, unknown> = {
    'vllm:residency:asr:hope-vllm-asr-gpu0-a': { ...HEARTBEAT, vram_budget_gib: 24, resident_gib: 20, gpu: gpu(0, 40000) },
    'vllm:residency:asr:hope-vllm-asr-gpu1-b': { ...HEARTBEAT, vram_budget_gib: 24, resident_gib: 20, gpu: gpu(1, 40000) },
    'vllm:residency:chat:hope-vllm-chat-c': { ...HEARTBEAT, loaded: [], reloading: [], resident_gib: 0, gpu: null },
  };
  const redis = {
    isConnected: () => true,
    scan: vi.fn(async (pattern: string) => Object.keys(heartbeats).filter((k) => k.startsWith(pattern.replace(/\*$/, '')))),
    get: vi.fn(async (key: string) => JSON.stringify(heartbeats[key])),
  };
  const used: Record<string, number> = { '0': 40000, '1': 40000, '2': 9306 };
  const prometheus = {
    instantVector: vi.fn(async (q: string) => {
      const each = (value: (g: string) => number, extra = false) =>
        Object.keys(used).map((g) => ({ metric: { gpu: g, ...(extra ? { UUID: uuid(Number(g)), modelName: 'NVIDIA RTX A6000' } : {}) }, value: value(g) }));
      if (q.includes('max_over_time')) return each((g) => used[g]);
      if (q.includes('FB_USED')) return each((g) => used[g], true);
      if (q.includes('FB_FREE')) return each((g) => TOTAL - used[g]);
      if (q.includes('FB_RESERVED')) return each(() => 0);
      return [];
    }),
    range: vi.fn(async () => opts.range ?? [{ metric: {}, values: ABOVE_FOR_12_MIN }]),
  };
  const write = {
    write: vi.fn(async (key: string, value: unknown) => ({ key, value, version: 4 })),
    getBackingRowVersion: vi.fn(async () => 3),
  };
  const emit = vi.fn();
  const cls = {
    get: vi.fn((key: string) =>
      key === 'user' ? { id: 'admin-1', roles: opts.roles ?? ['SUPER_ADMIN'] } : key === 'tenantId' ? opts.tenantId : undefined,
    ),
  };
  const fleet = new VllmFleetReader(effective as never, redis as never, prometheus as never);
  const service = new VllmAutoscaleService(fleet, effective as never, write as never, prometheus as never, { emit } as never, cls as never);
  return { service, write, emit, prometheus, effective };
}

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return { error: e, body: (e as BadRequestException).getResponse() as Record<string, unknown> };
  }
  throw new Error('expected a refusal');
};

describe('VllmAutoscaleService — GET', () => {
  it('answers the fixture response for the fixture policy and fleet', async () => {
    const { service, prometheus } = build();
    await expect(service.get('asr')).resolves.toEqual(FIXTURE.response);
    const [query, start, end, step] = prometheus.range.mock.calls[0] as unknown as [string, number, number, number];
    expect(query).toContain('hope_vllm_decode_request_seconds_bucket');
    expect(query).toContain('decode="final"');
    expect(query).toContain('service=~"hope-vllm-asr-gpu0|hope-vllm-asr-gpu1"');
    expect(step).toBe(30);
    // The window covers the longer of the two policy windows.
    expect(end - start).toBeGreaterThanOrEqual(POLICY.scaleDownAfterSeconds);
  });

  it('a pool with no policy answers the no-policy example without reading Prometheus', async () => {
    const { service, prometheus } = build();
    await expect(service.get('chat')).resolves.toEqual({ ...FIXTURE.$noPolicyExample, pool: 'chat' });
    expect(prometheus.range).not.toHaveBeenCalled();
  });

  it('no series in Prometheus → signal null, action none', async () => {
    const { service } = build({ range: [] });
    const view = await service.get('asr');
    expect(view.signal).toEqual({ name: 'final_text_p95', value: null, unit: 's', aboveTargetSeconds: null });
    expect(view.recommendation).toMatchObject({ action: 'none', replicas: 2, cardHint: null });
    expect(view.recommendation.reason).toMatch(/No final-text p95 series/);
  });

  it('TASK-1178 F-4 — the p95 query keeps an idle pool apart from an absent one: NaN dropped, 0 when no final request in the window', async () => {
    const { service, prometheus } = build();
    await service.get('asr');
    const query = prometheus.range.mock.calls[0][0] as unknown as string;
    // The quantile of zero requests is NaN; it is filtered (`>= 0`) so it is never read as a value...
    expect(query).toContain('histogram_quantile(0.95, sum by (le) (rate(hope_vllm_decode_request_seconds_bucket{decode="final",service=~"hope-vllm-asr-gpu0|hope-vllm-asr-gpu1"}[2m])))) >= 0');
    // ...and replaced by 0 only where the pool's series exist with a zero final-request rate (no series → still no sample).
    expect(query).toContain(' or (sum(rate(hope_vllm_decode_request_seconds_count{decode="final",service=~"hope-vllm-asr-gpu0|hope-vllm-asr-gpu1"}[2m])) == 0)');
  });

  it('TASK-1178 F-4 — an idle pool (series present, zero requests) reads 0 and is scaled down once below target for the window', async () => {
    const idle = Array.from({ length: 32 }, (_, i) => ({ t: 1_700_000_000 + i * 30, value: 0 }));
    const { service } = build({ range: [{ metric: {}, values: idle }] });
    const view = await service.get('asr');
    expect(view.signal).toEqual({ name: 'final_text_p95', value: 0, unit: 's', aboveTargetSeconds: 0 });
    expect(view.recommendation).toMatchObject({ action: 'scale_down', replicas: 1, cardHint: null });
    expect(view.recommendation.reason).toMatch(/no requests in the window/);
    expect(view.recommendation.reason).not.toMatch(/series/);
  });

  it('a pool with no placed instance has no series to read', async () => {
    const { service, prometheus } = build({ placement: {} });
    const view = await service.get('asr');
    expect(view.signal.value).toBeNull();
    expect(prometheus.range).not.toHaveBeenCalled();
  });

  it('reads other signals with their own query and unit', async () => {
    const { service, prometheus } = build({ autoscale: { asr: { ...POLICY, signal: 'queue_depth', target: 2 } }, range: [] });
    const view = await service.get('asr');
    expect(view.signal).toMatchObject({ name: 'queue_depth', unit: 'requests' });
    expect(prometheus.range.mock.calls[0][0]).toContain('vllm:num_requests_waiting{service=~"hope-vllm-asr-gpu0|hope-vllm-asr-gpu1"}');
  });

  it('404 VLLM_POOL_NOT_FOUND for a pool vllm.pools does not declare', async () => {
    const { service } = build();
    const { error, body } = await refusal(service.get('nope'));
    expect(error).toBeInstanceOf(NotFoundException);
    expect(body).toMatchObject({ code: 'VLLM_POOL_NOT_FOUND' });
  });
});

describe('VllmAutoscaleService — PUT', () => {
  const { reason: REASON, ...BODY_POLICY } = FIXTURE.put.body;

  it('stores the policy through the settings lane (CAS), audits autoscale.update and returns the fresh view', async () => {
    const { service, write, emit } = build({ autoscale: {} });
    const view = await service.put('asr', BODY_POLICY, REASON);
    expect(write.write).toHaveBeenCalledWith(
      VLLM_AUTOSCALE_KEY,
      { asr: POLICY },
      { scope: 'system', expectedVersion: 3, managedBy: 'vllm-autoscale' },
    );
    expect(emit).toHaveBeenCalledTimes(1);
    const [type, event] = emit.mock.calls[0] as [string, { resourceType: string; data: Record<string, unknown> }];
    expect(type).toBe(SysEventType.ResourceUpdated);
    expect(event.resourceType).toBe(ResourceType.ModelResidencyPolicy);
    expect(event.data).toEqual({ action: 'autoscale.update', service: 'vllm', pool: 'asr', before: null, after: POLICY, reason: REASON });
    expect(view).toEqual(FIXTURE.response);
  });

  it('reads the version BEFORE the policies it edits, so a concurrent save is refused (412) rather than lost', async () => {
    const { service, write, effective } = build({ autoscale: {} });
    await service.put('asr', BODY_POLICY, REASON);
    const versionAt = write.getBackingRowVersion.mock.invocationCallOrder[0]!;
    const settingReads = effective.resolveEffective.mock.calls
      .map((call, i) => ({ key: call[0], at: effective.resolveEffective.mock.invocationCallOrder[i]! }))
      .filter((read) => read.key === VLLM_AUTOSCALE_KEY);
    expect(settingReads.length).toBeGreaterThan(0);
    expect(settingReads.every((read) => read.at > versionAt)).toBe(true);
  });

  it('keeps the other pools` policies and records the previous one as `before`', async () => {
    const chat: VllmAutoscalePolicy = { ...POLICY, mode: 'manual', minReplicas: 0, maxReplicas: 1 };
    const { service, write, emit } = build({ autoscale: { asr: POLICY, chat } });
    const next = { ...chat, maxReplicas: 2 };
    await service.put('chat', next, ' widen ');
    expect(write.write.mock.calls[0][1]).toEqual({ asr: POLICY, chat: next });
    expect((emit.mock.calls[0][1] as { data: Record<string, unknown> }).data).toMatchObject({ before: chat, after: next, reason: 'widen' });
  });

  it('stores only the policy fields', async () => {
    const { service, write } = build({ autoscale: {} });
    await service.put('asr', { ...BODY_POLICY, reason: 'leak' } as never, REASON);
    expect(write.write.mock.calls[0][1]).toEqual({ asr: POLICY });
  });

  const invalid: Array<[string, Partial<VllmAutoscalePolicy> | Record<string, unknown>, string]> = [
    ['min above max', { minReplicas: 3, maxReplicas: 2 }, 'maxReplicas'],
    ['max above 16', { maxReplicas: 17 }, 'maxReplicas'],
    ['zero target', { target: 0 }, 'target'],
    ['a 10 s window', { scaleUpAfterSeconds: 10 }, 'scaleUpAfterSeconds'],
    ['an unknown signal', { signal: 'gpu_util' }, 'signal'],
  ];
  for (const [what, patch, field] of invalid) {
    it(`400 AUTOSCALE_POLICY_INVALID for ${what}, naming ${field}, writing nothing`, async () => {
      const { service, write, emit } = build();
      const { error, body } = await refusal(service.put('asr', { ...BODY_POLICY, ...patch } as VllmAutoscalePolicy, REASON));
      expect(error).toBeInstanceOf(BadRequestException);
      expect(body).toMatchObject({ code: 'AUTOSCALE_POLICY_INVALID', field, message: expect.any(String) });
      expect(write.write).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });
  }

  it('400 AUTOSCALE_POLICY_INVALID for a blank reason', async () => {
    const { service, write } = build();
    const { body } = await refusal(service.put('asr', BODY_POLICY, '   '));
    expect(body).toMatchObject({ code: 'AUTOSCALE_POLICY_INVALID', field: 'reason' });
    expect(write.write).not.toHaveBeenCalled();
  });

  it('404 VLLM_POOL_NOT_FOUND for an unknown pool, writing nothing', async () => {
    const { service, write } = build();
    const { error, body } = await refusal(service.put('nope', BODY_POLICY, REASON));
    expect(error).toBeInstanceOf(NotFoundException);
    expect(body).toMatchObject({ code: 'VLLM_POOL_NOT_FOUND' });
    expect(write.write).not.toHaveBeenCalled();
  });
});

describe('VllmAutoscaleService — platform-admin gate (AC-12)', () => {
  it('403 for a tenant admin and for a super admin with a working tenant, before anything is read or written', async () => {
    for (const opts of [{ roles: ['TENANT_ADMIN'] }, { tenantId: '50000000-0000-0000-0000-000000000000' }]) {
      const { service, write, prometheus } = build(opts);
      await expect(service.get('asr')).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.put('asr', POLICY, 'x')).rejects.toBeInstanceOf(ForbiddenException);
      expect(write.write).not.toHaveBeenCalled();
      expect(prometheus.instantVector).not.toHaveBeenCalled();
    }
  });
});

describe('VllmAutoscaleService — listViews', () => {
  it('one view per pool with a saved policy; a policy left for a pool no longer declared is skipped', async () => {
    const { service } = build({ autoscale: { asr: POLICY, gone: POLICY } });
    await expect(service.listViews()).resolves.toEqual([FIXTURE.response]);
  });

  it('no saved policy → no views, and no Prometheus read', async () => {
    const { service, prometheus } = build({ autoscale: {} });
    await expect(service.listViews()).resolves.toEqual([]);
    expect(prometheus.range).not.toHaveBeenCalled();
  });
});

describe('VllmAutoscaleService — prune (TASK-1178 w3)', () => {
  it('drops the policies of pools no longer declared, under the CAS version read first, and audits each', async () => {
    const { service, write, emit, effective } = build({ autoscale: { asr: POLICY, gone: POLICY, old: POLICY } });
    await expect(service.prune({ asr: {}, chat: {} })).resolves.toEqual(['gone', 'old']);
    expect(write.write).toHaveBeenCalledWith(VLLM_AUTOSCALE_KEY, { asr: POLICY }, { scope: 'system', expectedVersion: 3, managedBy: 'vllm-autoscale' });
    const versionAt = write.getBackingRowVersion.mock.invocationCallOrder[0]!;
    const readAt = effective.resolveEffective.mock.invocationCallOrder[0]!;
    expect(readAt).toBeGreaterThan(versionAt);
    expect(emit.mock.calls.map((c) => (c[1] as { data: Record<string, unknown> }).data)).toEqual([
      expect.objectContaining({ action: 'autoscale.update', pool: 'gone', after: null, reason: 'Pool deleted' }),
      expect.objectContaining({ action: 'autoscale.update', pool: 'old', after: null }),
    ]);
  });

  it('writes nothing when every policy names a declared pool', async () => {
    const { service, write } = build();
    await expect(service.prune({ asr: {}, chat: {} })).resolves.toEqual([]);
    expect(write.write).not.toHaveBeenCalled();
  });
});
