import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ResourceType } from '@arcaai/domains';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../../common/base.service';
import { warnAndFallback } from '../../../common/swallow-policy';
import { isSuperAdmin } from '../../../common/tenant-guards';
import type { IActiveUserContext } from '../../../interfaces';
import { IPrometheusQueryService, type PrometheusRangeSeries, type PrometheusSample } from '../../platform-metrics/prometheus-query.service';
import { VllmFleetReader } from '../vllm-fleet.reader';
import type { VllmGpuCard } from '../vllm-gpu-capacity';
import type {
  CapacityPoint,
  CapacityWindow,
  ModelResidencyCapacityCard,
  ModelResidencyCapacityNode,
  ModelResidencyCapacityResponse,
} from './dto/capacity.dto';
import type { IModelResidencyCapacityService } from './IModelResidencyCapacityService';

const MiB = 1024 * 1024;
const MIB_PER_GIB = 1024;

/** C-1 window → span and step (fixture `$comment`). */
const WINDOWS: Record<CapacityWindow, { seconds: number; step: number }> = {
  '1h': { seconds: 3600, step: 60 },
  '6h': { seconds: 21600, step: 300 },
  '24h': { seconds: 86400, step: 900 },
};

/**
 * The capacity PromQL beyond the fleet's own DCGM set (`DCGM_CARD_PROMQL`, read through
 * `VllmFleetReader.snapshot`). GPU series are `max by (gpu)` like every residency read — never by
 * pod — and `Hostname` is DCGM's node. Host figures are node-exporter's, grouped by `instance` and
 * named through `node_uname_info`.
 */
export const CAPACITY_PROMQL = {
  gpuUtil: 'max by (gpu) (DCGM_FI_DEV_GPU_UTIL)',
  gpuTemp: 'max by (gpu) (DCGM_FI_DEV_GPU_TEMP)',
  gpuUsedSeries: 'max by (gpu) (DCGM_FI_DEV_FB_USED)',
  gpuHost: 'max by (gpu, Hostname) (DCGM_FI_DEV_FB_USED)',
  nodeUname: 'max by (instance, nodename) (node_uname_info)',
  nodeCpuTotal: 'count by (instance) (count by (instance, cpu) (node_cpu_seconds_total))',
  nodeCpuUsed: 'sum by (instance) (1 - rate(node_cpu_seconds_total{mode="idle"}[5m]))',
  nodeMemTotal: 'max by (instance) (node_memory_MemTotal_bytes)',
  nodeMemUsed: 'max by (instance) (node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes)',
} as const;

const NO_DCGM = 'No DCGM series in Prometheus for the last 5 minutes';
const NO_NODE_EXPORTER = 'No node-exporter series in Prometheus for the last 5 minutes';

/**
 * TASK-1178 OD-9 — the used level above which a card is over headroom, from the SAME rule the vLLM
 * fleet applies (`assessGpuCapacity`, TASK-1165 OD-4): `vLLM + other workloads' 24 h peak + headroom
 * ≤ total`. With `used = vLLM + other now`, that is `used ≤ total − headroom − (other peak − other now)`.
 * Without a peak (no DCGM history) the growth term is 0.
 */
export function headroomLineMiB(card: Pick<VllmGpuCard, 'totalMiB' | 'otherWorkloadsMiB' | 'otherWorkloadsPeakMiB24h'>, headroomGiB: number): number {
  const growth =
    card.otherWorkloadsPeakMiB24h !== null && card.otherWorkloadsMiB !== null
      ? Math.max(0, card.otherWorkloadsPeakMiB24h - card.otherWorkloadsMiB)
      : 0;
  return Math.round(card.totalMiB - headroomGiB * MIB_PER_GIB - growth);
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const toMiB = (bytes: number) => Math.round(bytes / MiB);
const by = (samples: PrometheusSample[], label: string) => new Map(samples.map((s) => [s.metric[label], s.value]));
const seriesBy = (series: PrometheusRangeSeries[], label: string, map: (v: number) => number) =>
  new Map(series.map((s) => [s.metric[label], s.values.map((p): CapacityPoint => [p.t, map(p.value)])]));
const sum = (values: Array<number | null>): number | null => {
  const known = values.filter((v): v is number => v !== null);
  return known.length > 0 ? known.reduce((a, b) => a + b, 0) : null;
};

/**
 * TASK-1178 C-1 — GPU cards and host CPU / memory per node, with a series over the window. Read-only;
 * a source Prometheus does not answer for is `unavailable` with a reason, never an error (AC-2).
 * PLATFORM ADMIN ONLY (SUPER_ADMIN, tenant-less), checked first — the residency gate.
 */
@Injectable()
export class ModelResidencyCapacityService extends BaseService implements IModelResidencyCapacityService {
  private readonly logger = new Logger(ModelResidencyCapacityService.name);

  constructor(
    private readonly fleet: VllmFleetReader,
    @Inject(IPrometheusQueryService) private readonly prometheus: IPrometheusQueryService,
    eventEmitter: EventEmitter2,
    clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.ModelResidencyPolicy);
  }

  async getCapacity(window: CapacityWindow = '1h'): Promise<ModelResidencyCapacityResponse> {
    this.assertPlatformAdmin();
    const { seconds, step } = WINDOWS[window] ?? WINDOWS['1h'];
    const nowMs = Date.now();
    const end = Math.floor(nowMs / 1000);
    const start = end - seconds;
    const vector = (q: string) =>
      this.prometheus
        .instantVector(q)
        .catch(warnAndFallback<PrometheusSample[]>([], { logger: this.logger, message: 'capacity query failed', meta: { q } }));
    const range = (q: string) =>
      this.prometheus
        .range(q, start, end, step)
        .catch(warnAndFallback<PrometheusRangeSeries[]>([], { logger: this.logger, message: 'capacity range failed', meta: { q } }));

    const [cards, headroomGiB, util, temp, host, utilSeries, usedSeries, uname, cpuTotal, cpuUsed, memTotal, memUsed, cpuSeries, memSeries] =
      await Promise.all([
        this.readCards(),
        this.fleet.readHeadroomGiB(),
        vector(CAPACITY_PROMQL.gpuUtil),
        vector(CAPACITY_PROMQL.gpuTemp),
        vector(CAPACITY_PROMQL.gpuHost),
        range(CAPACITY_PROMQL.gpuUtil),
        range(CAPACITY_PROMQL.gpuUsedSeries),
        vector(CAPACITY_PROMQL.nodeUname),
        vector(CAPACITY_PROMQL.nodeCpuTotal),
        vector(CAPACITY_PROMQL.nodeCpuUsed),
        vector(CAPACITY_PROMQL.nodeMemTotal),
        vector(CAPACITY_PROMQL.nodeMemUsed),
        range(CAPACITY_PROMQL.nodeCpuUsed),
        range(CAPACITY_PROMQL.nodeMemUsed),
      ]);

    // ── host, per node-exporter instance ──
    const nodeOf = new Map(uname.map((s) => [s.metric.instance, s.metric.nodename || s.metric.instance]));
    const instances = [...new Set([...cpuTotal, ...cpuUsed, ...memTotal, ...memUsed].map((s) => s.metric.instance))].filter(Boolean);
    const hostAvailable = instances.length > 0;
    const [cpuTotalBy, cpuUsedBy, memTotalBy, memUsedBy] = [
      by(cpuTotal, 'instance'),
      by(cpuUsed, 'instance'),
      by(memTotal, 'instance'),
      by(memUsed, 'instance'),
    ];
    const cpuSeriesBy = seriesBy(cpuSeries, 'instance', round1);
    const memSeriesBy = seriesBy(memSeries, 'instance', toMiB);
    const nodes = new Map<string, ModelResidencyCapacityNode>();
    for (const instance of instances) {
      const usedBytes = memUsedBy.get(instance);
      const totalBytes = memTotalBy.get(instance);
      const used = cpuUsedBy.get(instance);
      nodes.set(nodeOf.get(instance) ?? instance, {
        node: nodeOf.get(instance) ?? instance,
        cpu: {
          usedCores: used === undefined ? null : round1(used),
          totalCores: cpuTotalBy.get(instance) ?? null,
          series: cpuSeriesBy.get(instance) ?? [],
        },
        memory: {
          usedMiB: usedBytes === undefined ? null : toMiB(usedBytes),
          totalMiB: totalBytes === undefined ? null : toMiB(totalBytes),
          series: memSeriesBy.get(instance) ?? [],
        },
        cards: [],
      });
    }

    // ── GPU cards, joined to their node by DCGM `Hostname` ──
    const gpuAvailable = cards.length > 0;
    const hostOf = new Map(host.map((s) => [s.metric.gpu, s.metric.Hostname]));
    const [utilBy, tempBy] = [by(util, 'gpu'), by(temp, 'gpu')];
    const utilSeriesBy = seriesBy(utilSeries, 'gpu', round1);
    const usedSeriesBy = seriesBy(usedSeries, 'gpu', Math.round);
    const soleNode = nodes.size === 1 ? [...nodes.keys()][0] : null;
    for (const card of cards) {
      const gpu = String(card.index);
      const name = hostOf.get(gpu) || soleNode || 'unknown';
      const node =
        nodes.get(name) ??
        nodes
          .set(name, {
            node: name,
            cpu: { usedCores: null, totalCores: null, series: [] },
            memory: { usedMiB: null, totalMiB: null, series: [] },
            cards: [],
          })
          .get(name)!;
      const line = headroomLineMiB(card, headroomGiB);
      const utilPct = utilBy.get(gpu);
      const row: ModelResidencyCapacityCard = {
        index: card.index,
        uuid: card.uuid,
        name: card.name,
        totalMiB: card.totalMiB,
        usedMiB: card.usedMiB,
        headroomLineMiB: line,
        headroomMiB: line - card.usedMiB,
        utilPct: utilPct === undefined ? null : round1(utilPct),
        temperatureC: tempBy.get(gpu) ?? null,
        series: { utilPct: utilSeriesBy.get(gpu) ?? [], usedMiB: usedSeriesBy.get(gpu) ?? [] },
      };
      node.cards.push(row);
    }

    // GPU nodes first, by their lowest card; then the rest by name.
    const ordered = [...nodes.values()].sort((a, b) => {
      const ai = a.cards[0]?.index ?? Number.POSITIVE_INFINITY;
      const bi = b.cards[0]?.index ?? Number.POSITIVE_INFINITY;
      return ai !== bi ? ai - bi : a.node.localeCompare(b.node);
    });
    const allCards = ordered.flatMap((n) => n.cards);
    const utils = allCards.map((c) => c.utilPct).filter((u): u is number => u !== null);
    const cpuUsedTotal = sum(ordered.map((n) => n.cpu.usedCores));
    const reasons = [gpuAvailable ? null : NO_DCGM, hostAvailable ? null : NO_NODE_EXPORTER].filter((r): r is string => r !== null);

    return {
      observedAt: new Date(end * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      window,
      stepSeconds: step,
      sources: {
        gpu: gpuAvailable ? 'available' : 'unavailable',
        host: hostAvailable ? 'available' : 'unavailable',
        reason: reasons.length > 0 ? reasons.join('; ') : null,
      },
      totals: {
        gpuMemUsedMiB: gpuAvailable ? allCards.reduce((a, c) => a + c.usedMiB, 0) : null,
        gpuMemTotalMiB: gpuAvailable ? allCards.reduce((a, c) => a + c.totalMiB, 0) : null,
        gpuUtilPct: gpuAvailable && utils.length > 0 ? round1(utils.reduce((a, b) => a + b, 0) / utils.length) : null,
        cpuUsedCores: hostAvailable && cpuUsedTotal !== null ? round1(cpuUsedTotal) : null,
        cpuTotalCores: hostAvailable ? sum(ordered.map((n) => n.cpu.totalCores)) : null,
        hostMemUsedMiB: hostAvailable ? sum(ordered.map((n) => n.memory.usedMiB)) : null,
        hostMemTotalMiB: hostAvailable ? sum(ordered.map((n) => n.memory.totalMiB)) : null,
      },
      nodes: ordered,
    };
  }

  /** The DCGM cards, measured exactly as the vLLM fleet measures them (vLLM share, other workloads, 24 h peak). */
  private async readCards(): Promise<VllmGpuCard[]> {
    const fallback = <T>(value: T, message: string) => warnAndFallback(value, { logger: this.logger, message });
    const [pools, placement] = await Promise.all([
      this.fleet.readPools().catch(fallback({}, 'vLLM pools read failed')),
      this.fleet.readPlacement().catch(fallback({}, 'vLLM placement read failed')),
    ]);
    const snapshot = await this.fleet.snapshot(pools, placement).catch(fallback(null, 'vLLM fleet snapshot failed'));
    return (snapshot?.cards ?? []).filter((c) => c.source === 'dcgm');
  }

  /** Row-independent, so it runs first: residency is platform administration (SUPER_ADMIN, tenant-less). */
  private assertPlatformAdmin(): void {
    if (!isSuperAdmin(this.requestUser)) throw new ForbiddenException('Only platform administrators may read GPU and host capacity.');
    if (this.tenantId) throw new ForbiddenException('Capacity is platform-wide; clear the working tenant to read it.');
  }
}
