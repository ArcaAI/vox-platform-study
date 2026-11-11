/**
 * TASK-1178 lane C1 — words for the Services tab and the service sheet (C-2 rows).
 */
import type { AutoscaleRecommendation, ServiceHealth, ServiceModelState, ServiceRow } from '../../api/workspace-types';
import { gib, shortClockFormat } from '../overview/overview-display';

export const HEALTH_LABEL: Record<ServiceHealth, string> = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  unreachable: 'Unreachable',
  starting: 'Starting',
  stale: 'Stale',
  unknown: 'Unknown',
};

/** The order health states are counted in the summary line. */
export const HEALTH_ORDER: ServiceHealth[] = ['healthy', 'starting', 'degraded', 'unreachable', 'stale', 'unknown'];

/** Badge tone per health: colour only for state (ok / warn / bad). */
export const HEALTH_TONE: Record<ServiceHealth, string> = {
  healthy: 'border-success/50 text-success-strong',
  degraded: 'border-warning-strong/50 text-warning-strong',
  unreachable: 'border-destructive/60 text-destructive-strong',
  starting: 'text-muted-foreground',
  stale: 'border-warning-strong/50 text-warning-strong',
  unknown: 'text-muted-foreground',
};

export const MODEL_STATE_LABEL: Record<ServiceModelState, string> = {
  loaded: 'Loaded',
  loading: 'Loading',
  unloading: 'Unloading',
  not_loaded: 'Not loaded',
  failed: 'Failed',
  unknown: 'Unknown',
};

export const KIND_LABEL = { 'model-server': 'Model servers', service: 'Services' } as const;

/** "Last report 13:43" for a service that went quiet or unreachable; nothing for a healthy one. */
export function healthDetail(row: ServiceRow): string | null {
  if (row.health !== 'unreachable' && row.health !== 'stale' && row.health !== 'degraded') return null;
  return row.lastReportAt ? `last report ${shortClockFormat.format(new Date(row.lastReportAt))}` : 'never reported';
}

export function replicasText(row: ServiceRow): string {
  return row.replicas ? `${row.replicas.ready}/${row.replicas.desired}` : '—';
}

export function cardsText(row: ServiceRow): string | null {
  return row.resources.cards.length > 0 ? row.resources.cards.map((card) => `GPU ${card.index}`).join(' · ') : null;
}

export function reservedText(row: ServiceRow): string | null {
  return row.resources.vramReservedMiB === null ? null : `${gib(row.resources.vramReservedMiB)} GiB reserved`;
}

export function coresText(row: ServiceRow): string | null {
  return row.resources.cpuCores === null ? null : `${row.resources.cpuCores} ${row.resources.cpuCores === 1 ? 'core' : 'cores'}`;
}

/** "Uses vLLM · asr" — the names of the rows this service depends on. */
export function usesText(row: ServiceRow, all: ServiceRow[]): string | null {
  if (row.uses.length === 0) return null;
  return `Uses ${row.uses.map((key) => all.find((other) => other.key === key)?.name ?? key).join(', ')}`;
}

export function loadText(row: ServiceRow): string {
  return row.load ? `${row.load.value} ${row.load.unit}` : '—';
}

export function loadLimitText(row: ServiceRow): string | null {
  if (!row.load?.limit) return null;
  return `${Math.round((row.load.value / row.load.limit) * 100)} % of ${row.load.limit} ${row.load.unit} limit`;
}

export function scalingText(row: ServiceRow): string {
  return row.scaling.mode === 'autoscale' ? 'Autoscale policy · not enforced' : 'Manual';
}

export function recommendationChip(recommendation: AutoscaleRecommendation | null): string | null {
  if (recommendation?.action === 'scale_up') return 'Scale up recommended';
  if (recommendation?.action === 'scale_down') return 'Scale down recommended';
  return null;
}

/** "11 services · 8 healthy · 1 starting · 1 unreachable · 1 stale" (states with no rows are left out). */
export function healthSummary(rows: ServiceRow[]): string {
  const counts = HEALTH_ORDER.map((health) => ({ health, count: rows.filter((row) => row.health === health).length })).filter(
    (entry) => entry.count > 0,
  );
  return [`${rows.length} ${rows.length === 1 ? 'service' : 'services'}`, ...counts.map(({ health, count }) => `${count} ${HEALTH_LABEL[health].toLowerCase()}`)].join(
    ' · ',
  );
}
