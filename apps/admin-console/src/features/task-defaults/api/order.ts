/**
 * TASK-1166 OD-5 — ordering rules for a tier's task defaults.
 *
 * The runtime reads every ENABLED, ACTIVE routing row of a (tenant, task) by `priority` ascending,
 * the elected default first on a tie, capped at three. `priority` is writable only on a DRAFT row,
 * so changing the order means authoring replacement rows rather than patching.
 */
import { MAX_TIER_CANDIDATES, type OrderedCandidate, type RoutingRow } from './types';

/** The rows a tier's chain is made of for one task, in serving order. */
export function chainOf(rows: readonly RoutingRow[], taskKey: string): RoutingRow[] {
  return rows
    .filter((row) => row.taskKey === taskKey && row.status === 'ACTIVE' && row.enabled && row.resourceStatus !== 'DELETED')
    .sort((a, b) => a.priority - b.priority || Number(b.isDefault) - Number(a.isDefault) || b.policyVersion - a.policyVersion)
    .slice(0, MAX_TIER_CANDIDATES);
}

export interface OrderPlan {
  /** Rows to author, activate and (when first) elect. `priority` is the zero-based position. */
  creates: { candidate: OrderedCandidate; priority: number }[];
  /** Existing row ids to soft-delete once the new rows are live. */
  deletes: string[];
  /** Who becomes the elected default: a row that already exists, a row this plan creates, or no change. */
  elect: { rowId: string } | { createdIndex: number } | null;
}

const sameTarget = (row: RoutingRow, candidate: OrderedCandidate) =>
  row.modelId === candidate.modelId && (row.providerConnectionId ?? null) === (candidate.providerConnectionId ?? null);

/**
 * The smallest set of writes that turns `chain` into `desired`.
 *
 * A row survives only if it names the same model and provider AND already sits at the desired
 * position; anything else is replaced, since a live row's priority cannot be edited.
 */
export function planOrderChange(chain: readonly RoutingRow[], desired: readonly OrderedCandidate[]): OrderPlan {
  if (desired.length > MAX_TIER_CANDIDATES) {
    throw new Error(`A task default holds at most three models (primary and two fallbacks); got ${desired.length}.`);
  }
  const keep = new Set<string>();
  const creates: OrderPlan['creates'] = [];
  const keptAt = new Map<number, RoutingRow>();

  desired.forEach((candidate, index) => {
    const survivor = chain.find((row) => !keep.has(row.id) && sameTarget(row, candidate) && chain.indexOf(row) === index);
    if (survivor) {
      keep.add(survivor.id);
      keptAt.set(index, survivor);
    } else {
      creates.push({ candidate, priority: index });
    }
  });

  const deletes = chain.filter((row) => !keep.has(row.id)).map((row) => row.id);

  let elect: OrderPlan['elect'] = null;
  if (desired.length > 0) {
    const first = keptAt.get(0);
    if (first) {
      if (!first.isDefault) elect = { rowId: first.id };
    } else {
      elect = { createdIndex: creates.findIndex((create) => create.priority === 0) };
    }
  }
  return { creates, deletes, elect };
}
