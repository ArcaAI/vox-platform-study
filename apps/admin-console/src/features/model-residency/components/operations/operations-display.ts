/**
 * TASK-1178 — words for one residency history entry, shared by the Operations feed and a service sheet's Activity tab.
 */
import type { ResidencyHistoryEntry } from '../../api/types';
import { historyActionLabel } from '../residency-history-display';

/** Actions beyond the per-model audit set (the gateway's history mapping, TASK-1178): placement — which carries new
 *  instances, removals and replica changes — pools and autoscale. */
const FEED_ACTION_LABEL: Record<string, string> = {
  'model-residency.autoscale.update': 'Autoscale policy',
  'model-residency.vllm.placement.apply': 'Placement change',
  'model-residency.vllm.pool.upsert': 'Pool changed',
  'model-residency.vllm.pool.delete': 'Pool removed',
};

export function actionLabel(action: string): string {
  return FEED_ACTION_LABEL[action] ?? historyActionLabel(action);
}

/** Pool-level operations name the pool in `device` (gateway history mapping). */
const POOL_ACTION = /^model-residency\.(vllm|autoscale)\./;

export function targetLabel(entry: ResidencyHistoryEntry): string {
  if (POOL_ACTION.test(entry.action) && entry.device) return `vLLM · ${entry.device}`;
  const parts = [entry.modelKey, entry.service].filter(Boolean);
  const text = parts.join(' · ');
  return entry.device ? `${text || '—'} on ${entry.device}` : text || '—';
}
