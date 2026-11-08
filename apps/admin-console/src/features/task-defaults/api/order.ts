/**
 * TASK-1166 OD-5 — ordering rules for a tier's task defaults.
 *
 * The runtime reads every ENABLED, ACTIVE routing row of a (tenant, task) by `priority` ascending,
 * the elected default first on a tie, capped at three. An edited order is saved in one atomic
 * replace (`replaceTaskDefaults`), never row by row.
 */
import { MAX_TIER_CANDIDATES, type RoutingRow } from './types';

/** The rows a tier's chain is made of for one task, in serving order. */
export function chainOf(rows: readonly RoutingRow[], taskKey: string): RoutingRow[] {
  return rows
    .filter((row) => row.taskKey === taskKey && row.status === 'ACTIVE' && row.enabled && row.resourceStatus !== 'DELETED')
    .sort((a, b) => a.priority - b.priority || Number(b.isDefault) - Number(a.isDefault) || b.policyVersion - a.policyVersion)
    .slice(0, MAX_TIER_CANDIDATES);
}
