/**
 * TASK-1178 lane C1 — pure derivations for the Overview tab (C-1 capacity + C-2 services).
 * Kept free of React so the figures the tiles, cards and attention list show are one rule each.
 */
import type { CapacityCard, CapacityResponse, Series, ServiceRow } from '../../api/workspace-types';

const MIB_PER_GIB = 1024;

/** MiB as GiB with one decimal, trailing `.0` dropped (`36864` → `36`, `37786` → `36.9`). */
export function gib(mib: number): string {
  const value = Math.round((mib / MIB_PER_GIB) * 10) / 10;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function percent(used: number | null, total: number | null): number | null {
  if (used === null || total === null || total <= 0) return null;
  return Math.round((used / total) * 100);
}

export const integerFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export const clockFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
export const shortClockFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

/** A service's load as requests per minute; `null` for loads that are not a request rate (sessions, jobs) or unknown. */
export function requestsPerMinute(row: ServiceRow): number | null {
  if (!row.load) return null;
  if (row.load.unit === 'req/s') return row.load.value * 60;
  if (row.load.unit === 'req/min') return row.load.value;
  return null;
}

/** Share of the engines' admission limit in use (vLLM rows, C-2 amendment); `null` without a concurrency series. */
export function concurrencyShare(row: ServiceRow): number | null {
  if (!row.concurrency || row.concurrency.limit <= 0) return null;
  return row.concurrency.inflight / row.concurrency.limit;
}

/** "7 of 8 in flight"; "No engine loaded" for a running pool with nothing admitted (limit 0); `null` without a concurrency series. */
export function inFlightText(row: ServiceRow): string | null {
  if (!row.concurrency) return null;
  if (row.concurrency.limit <= 0 && row.concurrency.inflight === 0) return 'No engine loaded';
  return `${row.concurrency.inflight} of ${row.concurrency.limit} in flight`;
}

/** A card with room under its headroom line can take a new instance. */
export function hasRoom(card: CapacityCard): boolean {
  return card.headroomMiB > 0;
}

/** The card with the most room under its headroom line, or `null` when every card is at or over it. */
export function roomiestCard(capacity: CapacityResponse): CapacityCard | null {
  return [...allCards(capacity)].filter(hasRoom).sort((a, b) => b.headroomMiB - a.headroomMiB)[0] ?? null;
}

/** Point-wise aggregate of several series on the same step (sum or mean), oldest first. */
export function combineSeries(series: Series[], mode: 'sum' | 'mean' = 'sum'): number[] {
  const byTime = new Map<number, number[]>();
  for (const one of series) {
    for (const [at, value] of one) byTime.set(at, [...(byTime.get(at) ?? []), value]);
  }
  return [...byTime.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, values]) => {
      const sum = values.reduce((acc, value) => acc + value, 0);
      return mode === 'mean' ? sum / values.length : sum;
    });
}

export function allCards(capacity: CapacityResponse): CapacityCard[] {
  return capacity.nodes.flatMap((node) => node.cards);
}

/** GPU source answered but no node carries a card: a CPU-only cluster, not a failure. */
export function hasNoGpuNodes(capacity: CapacityResponse): boolean {
  return capacity.sources.gpu === 'available' && allCards(capacity).length === 0;
}

export interface CardSegment {
  key: string;
  label: string;
  mib: number;
  /** The figure is the engine's reported footprint, not a reservation on this card. */
  reported: boolean;
}

/**
 * What occupies a card: each service's reservation on it (vLLM), or the reported footprint of an engine
 * pinned to exactly that one card; the rest of the measured use is "Other workloads".
 */
export function cardSegments(card: CapacityCard, services: ServiceRow[]): { segments: CardSegment[]; otherMiB: number } {
  const segments: CardSegment[] = [];
  for (const row of services) {
    const onCard = row.resources.cards.find((entry) => entry.index === card.index);
    if (!onCard) continue;
    const singleCardFootprint = row.resources.cards.length === 1 ? row.resources.vramReservedMiB : null;
    const mib = onCard.reservedMiB ?? singleCardFootprint;
    if (mib === null || mib <= 0) continue;
    segments.push({ key: row.key, label: row.name, mib, reported: onCard.reservedMiB === null });
  }
  const attributed = segments.reduce((acc, segment) => acc + segment.mib, 0);
  return { segments, otherMiB: Math.max(0, card.usedMiB - attributed) };
}

export type AttentionSeverity = 'critical' | 'warning';

export interface OverviewAttentionItem {
  key: string;
  severity: AttentionSeverity;
  title: string;
  detail: string;
  serviceKey: string | null;
  /** Over-headroom alerts: the card with room a new instance could go to instead. */
  placeCard: number | null;
}

/** A pool with at least this share of its admission limit in flight is near its limit (C-2 amendment: concurrency, not load.limit). */
const NEAR_LIMIT_SHARE = 0.85;

function reportTime(row: ServiceRow): string {
  return row.lastReportAt ? shortClockFormat.format(new Date(row.lastReportAt)) : 'an unknown time';
}

/** Cards over their headroom line first, then services in row order. The order is stable across polls. */
export function deriveOverviewAttention(capacity: CapacityResponse | undefined, services: ServiceRow[]): OverviewAttentionItem[] {
  const items: OverviewAttentionItem[] = [];
  const roomy = capacity ? roomiestCard(capacity) : null;
  for (const card of capacity ? allCards(capacity) : []) {
    if (card.headroomMiB >= 0) continue;
    items.push({
      key: `card:${card.uuid}`,
      severity: 'critical',
      title: `GPU ${card.index} is over its headroom line`,
      detail: `${gib(card.usedMiB)} of ${gib(card.totalMiB)} GiB used, line at ${gib(card.headroomLineMiB)} GiB${roomy ? ` · GPU ${roomy.index} has ${gib(roomy.headroomMiB)} GiB of room` : ''}`,
      serviceKey: null,
      placeCard: roomy?.index ?? null,
    });
  }
  for (const row of services) {
    const share = concurrencyShare(row);
    if (share !== null && share >= NEAR_LIMIT_SHARE && row.concurrency) {
      const scaleUp = row.scaling.recommendation?.action === 'scale_up' ? ' · scale up recommended' : '';
      items.push({
        key: `load:${row.key}`,
        severity: 'warning',
        title: `${row.name} is near its limit`,
        detail: `${row.concurrency.inflight} of ${row.concurrency.limit} requests in flight (${Math.round(share * 100)} %)${scaleUp}`,
        serviceKey: row.key,
        placeCard: null,
      });
    }
    if (row.health === 'unreachable') {
      items.push({ key: `health:${row.key}`, severity: 'critical', title: `${row.name} is unreachable`, detail: `Last report ${reportTime(row)}`, serviceKey: row.key, placeCard: null });
    } else if (row.health === 'degraded') {
      items.push({ key: `health:${row.key}`, severity: 'warning', title: `${row.name} is degraded`, detail: `Last report ${reportTime(row)}`, serviceKey: row.key, placeCard: null });
    } else if (row.health === 'stale') {
      items.push({
        key: `health:${row.key}`,
        severity: 'warning',
        title: `${row.name} stopped reporting`,
        detail: `Its figures are as of ${reportTime(row)}`,
        serviceKey: row.key,
        placeCard: null,
      });
    }
  }
  return items;
}

/** The five services with the highest request rate (sessions and job queues are not request rates). */
export function busiestServices(services: ServiceRow[], limit = 5): Array<{ row: ServiceRow; perMinute: number }> {
  return services
    .map((row) => ({ row, perMinute: requestsPerMinute(row) }))
    .filter((entry): entry is { row: ServiceRow; perMinute: number } => entry.perMinute !== null && entry.perMinute > 0)
    .sort((a, b) => b.perMinute - a.perMinute)
    .slice(0, limit);
}

export function instanceCounts(services: ServiceRow[]): { ready: number; starting: number } {
  return {
    ready: services.reduce((acc, row) => acc + (row.replicas?.ready ?? 0), 0),
    starting: services.filter((row) => row.health === 'starting').length,
  };
}

export function totalRequestsPerMinute(services: ServiceRow[]): number {
  return services.reduce((acc, row) => acc + (requestsPerMinute(row) ?? 0), 0);
}
