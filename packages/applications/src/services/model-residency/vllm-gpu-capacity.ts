/**
 * TASK-1165 AC-1 / AC-2 (OD-4) — the PURE half of vLLM GPU inventory and capacity.
 *
 * INVENTORY (AC-1). A card is DCGM's per-device reading (the same `DCGM_FI_DEV_FB_*` series the
 * residency service reads for LM Studio), joined with every vllm replica whose heartbeat v2 `gpu.uuid`
 * is that card's DCGM `UUID` (C-3: the uuid is the join key; the index is a fallback only when DCGM
 * carries no UUID). A device only a heartbeat reports is still listed, from the heartbeat, with its
 * other use unknown. A v1 replica (no `gpu`) sits on no card.
 *
 * NON-vLLM USE. DCGM reports a card's TOTAL use. The vLLM share is what the replicas on the card
 * claim (`resident_gib`); the rest is "other workloads" (LM Studio, STT, NLP, ...). The 24 h PEAK of
 * other workloads is `max_over_time(FB_USED[24h])` minus the vLLM share NOW — DCGM cannot say what
 * vLLM held at the moment of that peak, so this over-counts other use when vLLM held more earlier
 * (safe: it refuses more) and under-counts it when vLLM held LESS at the time other workloads
 * peaked. It is floored at the current other use. A replica's CUDA context, outside `resident_gib`,
 * counts as other use (safe).
 *
 * CAPACITY (AC-2). For every card a placed instance (`vllm.placement`, replicas > 0) runs on:
 * Σ(pool budget × replicas) + other-workloads 24 h peak + headroom > card total → an overrun. A
 * placed card DCGM does not report, or any card while the heartbeats are unreadable (the vLLM share
 * is then unknown), is UNAVAILABLE — never assumed empty. The caller refuses on either.
 */
import type { IPrometheusQueryService, PrometheusSample } from '../platform-metrics/prometheus-query.service';
import type { VllmPlacementConfig } from '../settings-registry/descriptors/vllm-placement.descriptors';
import type { VllmHeartbeat, VllmPoolsConfig } from './vllm-residency';

const MIB_PER_GIB = 1024;

/** DCGM's per-device memory, as `readDcgmCards` reads it. */
export interface DcgmCard {
  /** DCGM's `gpu` label: the physical index (PCI-bus order), which `vllm.placement` pins by. */
  index: number;
  uuid: string | null;
  name: string;
  totalMiB: number;
  usedMiB: number;
  freeMiB: number;
  /** `max_over_time(FB_USED[24h])`; `null` when Prometheus has no such window for the card. */
  peakUsedMiB24h: number | null;
}

export interface VllmFleetReplica {
  pool: string;
  pod: string;
  heartbeat: VllmHeartbeat;
}

export interface VllmCardPool {
  pool: string;
  replicas: number;
  vramBudgetGiB: number;
}

export interface VllmGpuCard {
  index: number;
  uuid: string | null;
  name: string;
  /** `dcgm` = DCGM reports the card; `heartbeat` = only a replica's NVML reading does (other use unknown). */
  source: 'dcgm' | 'heartbeat';
  totalMiB: number;
  usedMiB: number;
  freeMiB: number;
  /** The pools `vllm.placement` puts on this card (by index), with their replicas and budget. */
  pools: VllmCardPool[];
  /** The live replicas whose heartbeat names this card. */
  replicas: Array<{ pool: string; pod: string; residentGiB: number }>;
  vllmResidentMiB: number;
  /** Current use by non-vLLM workloads; `null` without DCGM. */
  otherWorkloadsMiB: number | null;
  /** Observed 24 h peak of non-vLLM workloads (see the module doc for the approximation); `null` without DCGM. */
  otherWorkloadsPeakMiB24h: number | null;
}

export interface GpuCapacityOverrun {
  gpu: number;
  uuid: string | null;
  name: string;
  totalGiB: number;
  poolsGiB: number;
  pools: VllmCardPool[];
  otherWorkloadsPeakGiB: number;
  headroomGiB: number;
  requiredGiB: number;
  overByGiB: number;
}

export type GpuInventoryGap = { gpu: number; reason: 'dcgm' | 'heartbeat' };

export interface GpuCapacityAssessment {
  /** Placed cards that were measured. */
  checkedGpus: number[];
  overruns: GpuCapacityOverrun[];
  /** Placed cards that could not be measured. */
  unavailable: GpuInventoryGap[];
}

export const DCGM_CARD_PROMQL = {
  used: 'max by (gpu, modelName, UUID) (DCGM_FI_DEV_FB_USED)',
  free: 'max by (gpu) (DCGM_FI_DEV_FB_FREE)',
  reserved: 'max by (gpu) (DCGM_FI_DEV_FB_RESERVED)',
  peak24h: 'max by (gpu) (max_over_time(DCGM_FI_DEV_FB_USED[24h]))',
} as const;

/** Every DCGM card, or `[]` when DCGM does not answer (a failing query never throws). */
export async function readDcgmCards(prometheus: Pick<IPrometheusQueryService, 'instantVector'>): Promise<DcgmCard[]> {
  // swallow-ok: no DCGM answer = no cards; the view reports `dcgm: unavailable` and a capacity check refuses GPU_INVENTORY_UNAVAILABLE.
  const query = (q: string) => prometheus.instantVector(q).catch((): PrometheusSample[] => []);
  const [used, free, reserved, peak] = await Promise.all([
    query(DCGM_CARD_PROMQL.used),
    query(DCGM_CARD_PROMQL.free),
    query(DCGM_CARD_PROMQL.reserved),
    query(DCGM_CARD_PROMQL.peak24h),
  ]);
  const byGpu = (samples: PrometheusSample[]) => new Map(samples.map((s) => [s.metric.gpu, s.value]));
  const freeBy = byGpu(free);
  const reservedBy = byGpu(reserved);
  const peakBy = byGpu(peak);
  return used
    .filter((s) => Number.isInteger(Number(s.metric.gpu)) && s.metric.gpu !== '')
    .map((s): DcgmCard => {
      const freeMiB = freeBy.get(s.metric.gpu) ?? 0;
      return {
        index: Number(s.metric.gpu),
        uuid: s.metric.UUID || null,
        name: s.metric.modelName ?? 'unknown',
        // No FB_TOTAL on this exporter: used + free + reserved reproduces the card's capacity.
        totalMiB: s.value + freeMiB + (reservedBy.get(s.metric.gpu) ?? 0),
        usedMiB: s.value,
        freeMiB,
        peakUsedMiB24h: peakBy.get(s.metric.gpu) ?? null,
      };
    })
    .sort((a, b) => a.index - b.index);
}

/** The pools `placement` puts on card `index` (replicas > 0 or not), in pool-name order. */
function placedOn(index: number, pools: VllmPoolsConfig, placement: VllmPlacementConfig): VllmCardPool[] {
  return Object.keys(placement)
    .sort()
    .flatMap((pool) => {
      const instance = placement[pool].instances.find((i) => i.gpu === index);
      const config = pools[pool];
      return instance && config ? [{ pool, replicas: instance.replicas, vramBudgetGiB: config.vramBudgetGiB }] : [];
    });
}

/** AC-1 — the DCGM cards (plus devices only a heartbeat reports), each with its vLLM pools, replicas and other use. */
export function joinVllmCards(input: {
  dcgm: DcgmCard[];
  replicas: VllmFleetReplica[];
  pools: VllmPoolsConfig;
  placement: VllmPlacementConfig;
}): VllmGpuCard[] {
  const { dcgm, replicas, pools, placement } = input;
  const anyUuid = dcgm.some((c) => c.uuid);
  const onCard = new Map<string, VllmFleetReplica[]>();
  const heartbeatOnly = new Map<string, VllmFleetReplica[]>();
  for (const r of replicas) {
    const gpu = r.heartbeat.gpu;
    if (!gpu) continue;
    const match = dcgm.find((c) => (c.uuid ? c.uuid === gpu.uuid : !anyUuid && c.index === gpu.index));
    const bucket = match ? onCard : heartbeatOnly;
    const key = match ? String(match.index) : gpu.uuid;
    bucket.set(key, [...(bucket.get(key) ?? []), r]);
  }
  const replicaRows = (rs: VllmFleetReplica[]) =>
    rs.map((r) => ({ pool: r.pool, pod: r.pod, residentGiB: r.heartbeat.residentGiB })).sort((a, b) => a.pod.localeCompare(b.pod));
  const residentMiB = (rs: VllmFleetReplica[]) => rs.reduce((sum, r) => sum + r.heartbeat.residentGiB * MIB_PER_GIB, 0);

  const measured = dcgm.map((c): VllmGpuCard => {
    const rs = onCard.get(String(c.index)) ?? [];
    const vllm = residentMiB(rs);
    const otherNow = Math.max(0, c.usedMiB - vllm);
    return {
      index: c.index,
      uuid: c.uuid,
      name: c.name,
      source: 'dcgm',
      totalMiB: c.totalMiB,
      usedMiB: c.usedMiB,
      freeMiB: c.freeMiB,
      pools: placedOn(c.index, pools, placement),
      replicas: replicaRows(rs),
      vllmResidentMiB: vllm,
      otherWorkloadsMiB: otherNow,
      otherWorkloadsPeakMiB24h: Math.max(otherNow, (c.peakUsedMiB24h ?? c.usedMiB) - vllm),
    };
  });
  const reportedOnly = [...heartbeatOnly.values()].map((rs): VllmGpuCard => {
    const gpu = rs[0].heartbeat.gpu!;
    return {
      index: gpu.index,
      uuid: gpu.uuid,
      name: gpu.name,
      source: 'heartbeat',
      totalMiB: gpu.totalMiB,
      usedMiB: gpu.usedMiB,
      freeMiB: gpu.freeMiB,
      pools: placedOn(gpu.index, pools, placement),
      replicas: replicaRows(rs),
      vllmResidentMiB: residentMiB(rs),
      otherWorkloadsMiB: null,
      otherWorkloadsPeakMiB24h: null,
    };
  });
  return [...measured, ...reportedOnly].sort((a, b) => a.index - b.index || a.source.localeCompare(b.source));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** AC-2 — every placed card's demand against its total; overruns and unmeasurable cards are both reported. */
export function assessGpuCapacity(input: {
  pools: VllmPoolsConfig;
  placement: VllmPlacementConfig;
  cards: VllmGpuCard[];
  headroomGiB: number;
  heartbeat: 'live' | 'unavailable';
}): GpuCapacityAssessment {
  const { pools, placement, cards, headroomGiB, heartbeat } = input;
  const gpus = [
    ...new Set(Object.entries(placement).flatMap(([pool, p]) => (pools[pool] ? p.instances.filter((i) => i.replicas > 0).map((i) => i.gpu) : []))),
  ].sort((a, b) => a - b);
  const result: GpuCapacityAssessment = { checkedGpus: [], overruns: [], unavailable: [] };
  for (const gpu of gpus) {
    const card = cards.find((c) => c.index === gpu && c.source === 'dcgm');
    if (heartbeat !== 'live') {
      result.unavailable.push({ gpu, reason: 'heartbeat' });
      continue;
    }
    if (!card || card.otherWorkloadsPeakMiB24h === null) {
      result.unavailable.push({ gpu, reason: 'dcgm' });
      continue;
    }
    result.checkedGpus.push(gpu);
    const placed = placedOn(gpu, pools, placement).filter((p) => p.replicas > 0);
    const poolsGiB = placed.reduce((sum, p) => sum + p.vramBudgetGiB * p.replicas, 0);
    const totalGiB = card.totalMiB / MIB_PER_GIB;
    const otherGiB = card.otherWorkloadsPeakMiB24h / MIB_PER_GIB;
    const required = poolsGiB + otherGiB + headroomGiB;
    if (required > totalGiB) {
      result.overruns.push({
        gpu,
        uuid: card.uuid,
        name: card.name,
        totalGiB: round2(totalGiB),
        poolsGiB: round2(poolsGiB),
        pools: placed,
        otherWorkloadsPeakGiB: round2(otherGiB),
        headroomGiB,
        requiredGiB: round2(required),
        overByGiB: round2(required - totalGiB),
      });
    }
  }
  return result;
}
