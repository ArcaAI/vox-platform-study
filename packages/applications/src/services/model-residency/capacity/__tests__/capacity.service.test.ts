import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ForbiddenException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrometheusRangeSeries, PrometheusSample } from '../../../platform-metrics/prometheus-query.service';
import { VLLM_CAPACITY_HEADROOM_KEY, VLLM_PLACEMENT_KEY } from '../../../settings-registry/descriptors/vllm-placement.descriptors';
import { VLLM_POOLS_KEY } from '../../../settings-registry/descriptors/vllm.descriptors';
import { VllmFleetReader } from '../../vllm-fleet.reader';
import { DCGM_CARD_PROMQL } from '../../vllm-gpu-capacity';
import { CAPACITY_PROMQL, ModelResidencyCapacityService } from '../capacity.service';

/**
 * TASK-1178 C-1 (AC-1, AC-2) — the capacity read model. Prometheus is stubbed query by query so the
 * response reproduces `tests/contracts/model-residency-capacity.fixture.json` exactly; the headroom
 * line comes from the vLLM fleet rule (1 GiB + 24 h growth of other workloads), not a percentage.
 */

const FIXTURE = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../tests/contracts/model-residency-capacity.fixture.json'), 'utf8'));
const NOW = '2026-11-03T09:00:00.000Z';
const END = Date.parse(NOW) / 1000;
const MiB = 1024 * 1024;

type Card = { gpu: string; uuid: string; name: string; host: string; used: number; total: number; peak: number; util: number; temp: number };
const CARDS: Card[] = [
  // peak − used = 3072 → line = 40960 − 1024 − 3072 = 36864
  { gpu: '0', uuid: 'GPU-0a1b2c3d', name: 'NVIDIA A100-SXM4-40GB', host: 'node-gpu-01', used: 27136, total: 40960, peak: 30208, util: 71, temp: 68 },
  { gpu: '1', uuid: 'GPU-1e2f3a4b', name: 'NVIDIA A100-SXM4-40GB', host: 'node-gpu-01', used: 37786, total: 40960, peak: 40858, util: 58, temp: 64 },
  // peak − used = 3892 → line = 49152 − 1024 − 3892 = 44236
  { gpu: '2', uuid: 'GPU-5c6d7e8f', name: 'NVIDIA L40S', host: 'node-gpu-02', used: 9318, total: 49152, peak: 13210, util: 0, temp: 41 },
];
type Node = { instance: string; node: string; cpuUsed: number; cpuTotal: number; memUsedMiB: number; memTotalMiB: number };
const NODES: Node[] = [
  { instance: '10.0.0.1:9100', node: 'node-gpu-01', cpuUsed: 24.1, cpuTotal: 64, memUsedMiB: 110592, memTotalMiB: 262144 },
  { instance: '10.0.0.2:9100', node: 'node-gpu-02', cpuUsed: 6.4, cpuTotal: 32, memUsedMiB: 40960, memTotalMiB: 131072 },
  { instance: '10.0.0.3:9100', node: 'node-cpu-01', cpuUsed: 13.0, cpuTotal: 32, memUsedMiB: 40960, memTotalMiB: 131072 },
];

const fixtureNode = (name: string) => FIXTURE.response.nodes.find((n: { node: string }) => n.node === name);
const toValues = (points: Array<[number, number]>) => points.map(([t, value]) => ({ t, value }));

function instantFor(cards: Card[], nodes: Node[]): Record<string, PrometheusSample[]> {
  return {
    [DCGM_CARD_PROMQL.used]: cards.map((c) => ({ metric: { gpu: c.gpu, UUID: c.uuid, modelName: c.name }, value: c.used })),
    [DCGM_CARD_PROMQL.free]: cards.map((c) => ({ metric: { gpu: c.gpu }, value: c.total - c.used })),
    [DCGM_CARD_PROMQL.reserved]: [],
    [DCGM_CARD_PROMQL.peak24h]: cards.map((c) => ({ metric: { gpu: c.gpu }, value: c.peak })),
    [CAPACITY_PROMQL.gpuUtil]: cards.map((c) => ({ metric: { gpu: c.gpu }, value: c.util })),
    [CAPACITY_PROMQL.gpuTemp]: cards.map((c) => ({ metric: { gpu: c.gpu }, value: c.temp })),
    [CAPACITY_PROMQL.gpuHost]: cards.map((c) => ({ metric: { gpu: c.gpu, Hostname: c.host }, value: c.used })),
    [CAPACITY_PROMQL.nodeUname]: nodes.map((n) => ({ metric: { instance: n.instance, nodename: n.node }, value: 1 })),
    [CAPACITY_PROMQL.nodeCpuTotal]: nodes.map((n) => ({ metric: { instance: n.instance }, value: n.cpuTotal })),
    [CAPACITY_PROMQL.nodeCpuUsed]: nodes.map((n) => ({ metric: { instance: n.instance }, value: n.cpuUsed })),
    [CAPACITY_PROMQL.nodeMemTotal]: nodes.map((n) => ({ metric: { instance: n.instance }, value: n.memTotalMiB * MiB })),
    [CAPACITY_PROMQL.nodeMemUsed]: nodes.map((n) => ({ metric: { instance: n.instance }, value: n.memUsedMiB * MiB })),
  };
}

function rangeFor(cards: Card[], nodes: Node[]): Record<string, PrometheusRangeSeries[]> {
  const card = (c: Card) => FIXTURE.response.nodes.flatMap((n: { cards: unknown[] }) => n.cards).find((x: { index: number }) => x.index === Number(c.gpu));
  return {
    [CAPACITY_PROMQL.gpuUtil]: cards.map((c) => ({ metric: { gpu: c.gpu }, values: toValues(card(c).series.utilPct) })),
    [CAPACITY_PROMQL.gpuUsedSeries]: cards.map((c) => ({ metric: { gpu: c.gpu }, values: toValues(card(c).series.usedMiB) })),
    [CAPACITY_PROMQL.nodeCpuUsed]: nodes.map((n) => ({ metric: { instance: n.instance }, values: toValues(fixtureNode(n.node).cpu.series) })),
    [CAPACITY_PROMQL.nodeMemUsed]: nodes.map((n) => ({
      metric: { instance: n.instance },
      values: toValues(fixtureNode(n.node).memory.series.map(([t, v]: [number, number]) => [t, v * MiB])),
    })),
  };
}

function build(opts: { cards?: Card[]; nodes?: Node[]; withRange?: boolean; user?: { roles: string[] }; tenantId?: string } = {}) {
  const cards = opts.cards ?? CARDS;
  const nodes = opts.nodes ?? NODES;
  const instants = instantFor(cards, nodes);
  const ranges = opts.withRange === false ? {} : rangeFor(cards, nodes);
  const prometheus = {
    isConfigured: () => true,
    instant: vi.fn(),
    instantVector: vi.fn(async (q: string) => instants[q] ?? []),
    range: vi.fn(async (q: string) => ranges[q] ?? []),
  };
  const settings: Record<string, unknown> = { [VLLM_POOLS_KEY]: {}, [VLLM_PLACEMENT_KEY]: {}, [VLLM_CAPACITY_HEADROOM_KEY]: 1 };
  const effective = { resolveEffective: vi.fn(async (key: string) => ({ key, value: settings[key], sourceScope: 'system' })) };
  const redis = { isConnected: () => true, scan: vi.fn(async () => []), get: vi.fn() };
  const fleet = new VllmFleetReader(effective as never, redis as never, prometheus as never);
  const user = opts.user ?? { roles: ['SUPER_ADMIN'] };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'admin', ...user } : key === 'tenantId' ? opts.tenantId : undefined)) };
  const service = new ModelResidencyCapacityService(fleet, prometheus as never, { emit: vi.fn() } as never, cls as never);
  return { service, prometheus };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
});
afterEach(() => vi.useRealTimers());

describe('ModelResidencyCapacityService — C-1 (AC-1)', () => {
  it('reproduces the frozen fixture from DCGM + node-exporter, the headroom line from the fleet rule', async () => {
    const { service } = build();
    await expect(service.getCapacity('1h')).resolves.toEqual(FIXTURE.response);
  });

  it('defaults to the 1h window', async () => {
    const { service } = build();
    const out = await service.getCapacity();
    expect(out.window).toBe('1h');
    expect(out.stepSeconds).toBe(60);
  });

  it.each([
    ['1h', 3600, 60],
    ['6h', 21600, 300],
    ['24h', 86400, 900],
  ] as const)('window %s → range over %i s at a %i s step', async (window, seconds, step) => {
    const { service, prometheus } = build();
    const out = await service.getCapacity(window);
    expect(out.stepSeconds).toBe(step);
    expect(prometheus.range).toHaveBeenCalledWith(CAPACITY_PROMQL.gpuUtil, END - seconds, END, step);
    expect(prometheus.range).toHaveBeenCalledWith(CAPACITY_PROMQL.nodeCpuUsed, END - seconds, END, step);
  });

  it('aggregates GPU queries by gpu, never by pod', () => {
    for (const q of [CAPACITY_PROMQL.gpuUtil, CAPACITY_PROMQL.gpuTemp, CAPACITY_PROMQL.gpuUsedSeries, CAPACITY_PROMQL.gpuHost]) {
      expect(q).toMatch(/^max by \(gpu/);
      expect(q).not.toMatch(/pod/);
    }
  });
});

describe('ModelResidencyCapacityService — sources unavailable (AC-2)', () => {
  it('no DCGM series → gpu unavailable with the reason, GPU totals null, cards [], host still rendered', async () => {
    const { service } = build({ cards: [], nodes: [NODES[2]], withRange: false });
    await expect(service.getCapacity('1h')).resolves.toEqual(FIXTURE.$unavailableExample);
  });

  it('no node-exporter series → host unavailable, CPU / memory totals null, GPU cards still grouped by Hostname', async () => {
    const { service } = build({ nodes: [], withRange: false });
    const out = await service.getCapacity('1h');
    expect(out.sources).toEqual({ gpu: 'available', host: 'unavailable', reason: 'No node-exporter series in Prometheus for the last 5 minutes' });
    expect(out.totals).toMatchObject({ cpuUsedCores: null, cpuTotalCores: null, hostMemUsedMiB: null, hostMemTotalMiB: null, gpuMemUsedMiB: 74240 });
    expect(out.nodes.map((n) => [n.node, n.cards.map((c) => c.index)])).toEqual([
      ['node-gpu-01', [0, 1]],
      ['node-gpu-02', [2]],
    ]);
    expect(out.nodes[0].cpu).toEqual({ usedCores: null, totalCores: null, series: [] });
  });

  it('Prometheus failing outright still answers (both unavailable), never throws', async () => {
    const { service, prometheus } = build();
    prometheus.instantVector.mockRejectedValue(new Error('down'));
    prometheus.range.mockRejectedValue(new Error('down'));
    const out = await service.getCapacity('1h');
    expect(out.sources.gpu).toBe('unavailable');
    expect(out.sources.host).toBe('unavailable');
    expect(out.nodes).toEqual([]);
  });
});

describe('ModelResidencyCapacityService — platform admin only (AC-12)', () => {
  it('refuses a tenant admin', async () => {
    const { service } = build({ user: { roles: ['TENANT_ADMIN'] } });
    await expect(service.getCapacity('1h')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('refuses a super admin with a working tenant selected', async () => {
    const { service } = build({ tenantId: '50000000-0000-0000-0000-000000000000' });
    await expect(service.getCapacity('1h')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
