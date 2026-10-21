import type { RunNodeRollup, WorkflowGraphNode } from '../api/types';

/**
 * LEGACY fallback (rollups without a `nodeId`): best-effort correlation of a run's per-node rollups onto the AUTHORED graph
 * nodes that (most likely) produced them.
 *
 * The trajectory row carries no per-node id (Task 1 contract — the
 * interpreter stamps only the node TYPE onto the persisted step, never the
 * authored node's id) — this is a real, disclosed gap, not something this
 * function can paper over. The correlation below is the closest honest
 * approximation available: for each node `type`, zip the graph's authored
 * nodes of that type (in the order they appear in `graph.nodes`) against the
 * run's rollup groups of that type (already ordered by `order`, i.e. by
 * position in the run's step sequence). When a graph has more than one node
 * of the same type this is NOT guaranteed to be the exact node that ran —
 * callers must treat it as approximate, never as ground truth identity.
 */
export function correlateRollupsToGraphNodes(
  graphNodes: readonly WorkflowGraphNode[],
  rollups: readonly RunNodeRollup[],
): Map<string, RunNodeRollup> {
  const nodeIdsByType = new Map<string, string[]>();
  for (const node of graphNodes) {
    const list = nodeIdsByType.get(node.type) ?? [];
    list.push(node.id);
    nodeIdsByType.set(node.type, list);
  }

  const cursorByType = new Map<string, number>();
  const result = new Map<string, RunNodeRollup>();

  for (const rollup of [...rollups].sort((a, b) => a.order - b.order)) {
    const ids = nodeIdsByType.get(rollup.nodeType);
    if (!ids || ids.length === 0) continue; // a run node type absent from THIS version's graph — no node to attach to
    const cursor = cursorByType.get(rollup.nodeType) ?? 0;
    if (cursor >= ids.length) continue; // more rollup occurrences than authored nodes of this type — leave unmatched rather than guess
    result.set(ids[cursor], rollup);
    cursorByType.set(rollup.nodeType, cursor + 1);
  }

  return result;
}

/**
 * Exact-order correlation (F-04). The REST rollup still carries no node id, but the protocol-v2
 * admin trace does: `executedNodeIds` is the node ids in the order the run first touched them
 * (`RunView.nodeOrder`). Each rollup (by run order) claims the first not-yet-claimed executed node
 * whose authored type equals its `nodeType` — so two nodes of one type are attributed by what the
 * run actually did, never by where the author happened to place them on the canvas.
 *
 * Needs the stream; callers fall back to `correlateRollupsToGraphNodes` when it delivered nothing.
 */
export function correlateRollupsByExecution(
  graphNodes: readonly WorkflowGraphNode[],
  rollups: readonly RunNodeRollup[],
  executedNodeIds: readonly string[],
): Map<string, RunNodeRollup> {
  const typeById = new Map(graphNodes.map((node) => [node.id, node.type]));
  const claimed = new Set<string>();
  const result = new Map<string, RunNodeRollup>();
  for (const rollup of [...rollups].sort((a, b) => a.order - b.order)) {
    const nodeId = executedNodeIds.find((id) => !claimed.has(id) && typeById.get(id) === rollup.nodeType);
    if (!nodeId) continue;
    claimed.add(nodeId);
    result.set(nodeId, rollup);
  }
  return result;
}

/**
 * TASK-1088 — the single entry point. Rollups that carry the authored `nodeId` are attributed
 * EXACTLY (the id must exist in the graph; a later group of the same node, e.g. a loop re-entry,
 * supersedes an earlier one). Only rollups WITHOUT a nodeId (runs recorded before the id was
 * persisted) go through the heuristics — execution order when the protocol-v2 trace delivered it,
 * the authored-order zip otherwise — and only onto graph nodes the exact pass did not claim.
 */
export function correlateRollups(
  graphNodes: readonly WorkflowGraphNode[],
  rollups: readonly RunNodeRollup[],
  executedNodeIds: readonly string[],
): Map<string, RunNodeRollup> {
  const graphIds = new Set(graphNodes.map((node) => node.id));
  const result = new Map<string, RunNodeRollup>();
  const legacy: RunNodeRollup[] = [];
  for (const rollup of [...rollups].sort((a, b) => a.order - b.order)) {
    if (rollup.nodeId) {
      if (graphIds.has(rollup.nodeId)) result.set(rollup.nodeId, rollup);
    } else {
      legacy.push(rollup);
    }
  }
  if (legacy.length === 0) return result;
  const unclaimed = graphNodes.filter((node) => !result.has(node.id));
  const fallback =
    executedNodeIds.length > 0
      ? correlateRollupsByExecution(
          unclaimed,
          legacy,
          executedNodeIds.filter((id) => !result.has(id)),
        )
      : correlateRollupsToGraphNodes(unclaimed, legacy);
  for (const [id, rollup] of fallback) result.set(id, rollup);
  return result;
}

/**
 * F-22 — the loop stepper's data, read from the live `workflow.loop.iteration` frames of THIS node.
 * `null` when none arrived (never invented); otherwise "N iterations seen", which is the highest
 * iteration number reported so far.
 */
export function loopIterationsFromEvents(
  events: ReadonlyArray<{ type: string; payload: { nodeId?: string; iteration?: number } }>,
  nodeId: string | null,
): { current: number; total: number } | null {
  if (!nodeId) return null;
  let seen = 0;
  for (const event of events) {
    if (event.type === 'workflow.loop.iteration' && event.payload.nodeId === nodeId && typeof event.payload.iteration === 'number') {
      seen = Math.max(seen, event.payload.iteration);
    }
  }
  return seen > 0 ? { current: seen, total: seen } : null;
}
