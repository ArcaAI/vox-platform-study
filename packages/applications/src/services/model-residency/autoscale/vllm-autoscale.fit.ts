/**
 * TASK-1178 C-4 — how many MORE copies of a pool fit on the fleet now, by the SAME rule a placement
 * edit is checked with (TASK-1165 OD-4, `assessGpuCapacity`): on a card, Σ(pool budget × replicas)
 * + other workloads' 24 h peak + headroom must stay within the card total. A card that cannot be
 * measured (no DCGM reading, heartbeats unreadable) fits nothing. A pool instance never exceeds
 * `VLLM_PLACEMENT_MAX_REPLICAS` on one card. Pure.
 */
import { VLLM_PLACEMENT_MAX_REPLICAS, type VllmPlacementConfig } from '../../settings-registry/descriptors/vllm-placement.descriptors';
import { assessGpuCapacity, type VllmGpuCard } from '../vllm-gpu-capacity';
import type { VllmPoolsConfig } from '../vllm-residency';

export interface AutoscaleFit {
  /** Extra copies per measured card that fits at least one. */
  cards: Array<{ index: number; copies: number; freeMiB: number }>;
  extraCopies: number;
  /** The card with the most free memory (`totalMiB − usedMiB`) that fits one more copy. */
  cardHint: { index: number; freeMiB: number; copies: number } | null;
}

/** `placement` with `pool` running `replicas` on card `gpu`, restricted to that card. */
function onCardWith(placement: VllmPlacementConfig, pool: string, gpu: number, replicas: number): VllmPlacementConfig {
  const scoped: VllmPlacementConfig = Object.fromEntries(
    Object.entries(placement).map(([name, p]) => [name, { instances: p.instances.filter((i) => i.gpu === gpu) }]),
  );
  scoped[pool] = { instances: [{ gpu, replicas }] };
  return scoped;
}

export function autoscaleFit(input: {
  pool: string;
  pools: VllmPoolsConfig;
  placement: VllmPlacementConfig;
  cards: VllmGpuCard[];
  headroomGiB: number;
  heartbeat: 'live' | 'unavailable';
}): AutoscaleFit {
  const { pool, pools, placement, cards, headroomGiB, heartbeat } = input;
  const fits: AutoscaleFit['cards'] = [];
  if (pools[pool] && heartbeat === 'live') {
    for (const card of cards.filter((c) => c.source === 'dcgm' && c.otherWorkloadsPeakMiB24h !== null)) {
      const placed = placement[pool]?.instances.find((i) => i.gpu === card.index)?.replicas ?? 0;
      let copies = 0;
      for (let next = placed + 1; next <= VLLM_PLACEMENT_MAX_REPLICAS; next++) {
        const { overruns, unavailable } = assessGpuCapacity({
          pools,
          placement: onCardWith(placement, pool, card.index, next),
          cards,
          headroomGiB,
          heartbeat,
        });
        if (overruns.length > 0 || unavailable.length > 0) break;
        copies = next - placed;
      }
      if (copies > 0) fits.push({ index: card.index, copies, freeMiB: card.totalMiB - card.usedMiB });
    }
  }
  const best = [...fits].sort((a, b) => b.freeMiB - a.freeMiB || a.index - b.index)[0];
  return {
    cards: fits,
    extraCopies: fits.reduce((sum, c) => sum + c.copies, 0),
    cardHint: best ? { index: best.index, freeMiB: best.freeMiB, copies: best.copies } : null,
  };
}
