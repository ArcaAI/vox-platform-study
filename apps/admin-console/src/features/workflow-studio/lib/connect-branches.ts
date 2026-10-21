/**
 * TASK-1080 F-03 — the branch handles a step fans out to, named for the keyboard "Connect to…"
 * menu (WCAG 2.5.7: every link a pointer can draw from a branch handle has a non-drag path).
 * The handle ids come from `branchHandlesOf` (the contract mirror) plus a loop's `each` / `done`,
 * the same set `planConnection` accepts as a branch `sourceHandle`.
 */
import { branchHandlesOf } from './core-ports';

const FIXED_LABELS: Readonly<Record<string, string>> = {
  else: 'Else',
  otherwise: 'Otherwise',
  approved: 'Approved',
  rejected: 'Rejected',
  timedOut: 'Timed out',
  each: 'Each item',
  done: 'When done',
};

export interface ConnectBranch {
  handle: string;
  label: string;
}

/** Authored labels of a router's declared branches / classes, by key. */
function authoredLabels(config: Readonly<Record<string, unknown>> | undefined): Map<string, string> {
  const labels = new Map<string, string>();
  for (const field of ['branches', 'classes']) {
    const items = config?.[field];
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (item === null || typeof item !== 'object') continue;
      const { key, label } = item as { key?: unknown; label?: unknown };
      if (typeof key === 'string' && typeof label === 'string' && label.trim()) labels.set(key, label.trim());
    }
  }
  return labels;
}

export function connectBranchesOf(nodeType: string, config: Readonly<Record<string, unknown>> | undefined): ConnectBranch[] {
  const handles = nodeType === 'core.loop' ? ['each', 'done'] : branchHandlesOf(nodeType, config);
  const labels = authoredLabels(config);
  return handles.map((handle) => ({ handle, label: labels.get(handle) ?? FIXED_LABELS[handle] ?? handle }));
}
