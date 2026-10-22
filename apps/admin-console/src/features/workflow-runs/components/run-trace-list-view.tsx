'use client';

import { humanizeNodeType } from '../lib/graph-layout';
import { NodeRunBadge } from './node-run-badge';
import type { NodeView } from '@/shared/sandbox/api/run-fold';
import type { RunNodeRollup } from '../api/types';

/** A value shown in the list is a preview; the node drawer carries the longer one. */
const PREVIEW_CHARS = 400;

function preview(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? String(value));
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS)}… (shortened)` : text;
}

function StepDetail({ view }: { view: NodeView }) {
  const inputs = view.inputs.filter((bound) => !bound.empty);
  const outputs = Object.entries(view.outputs);
  return (
    <>
      {view.error ? (
        // TASK-1094 M8 — why the step failed, in the list, not only behind a click.
        <div role="group" aria-label="Step error" className="text-destructive flex flex-col gap-0.5 text-sm">
          <p>
            <span className="font-mono">{view.error.code}</span> &mdash; {view.error.message}
          </p>
          {view.error.detail ? <p className="text-muted-foreground font-mono text-xs break-words">{view.error.detail}</p> : null}
        </div>
      ) : null}
      {inputs.length > 0 || outputs.length > 0 ? (
        <details className="text-sm">
          <summary className="text-muted-foreground cursor-pointer">Input and output</summary>
          <div className="mt-2 flex flex-col gap-2">
            {inputs.map((bound) => (
              <div key={`in-${bound.input}`} className="flex flex-col gap-1 rounded-md border p-2">
                <span className="text-muted-foreground text-xs">Input</span>
                <span className="font-mono text-xs font-medium">{bound.input}</span>
                <pre className="max-h-40 overflow-auto font-mono text-xs text-wrap whitespace-pre-wrap">{preview(bound.value)}</pre>
              </div>
            ))}
            {outputs.map(([field, value]) => (
              <div key={`out-${field}`} className="flex flex-col gap-1 rounded-md border p-2">
                <span className="text-muted-foreground text-xs">Output</span>
                <span className="font-mono text-xs font-medium">{field}</span>
                <pre className="max-h-40 overflow-auto font-mono text-xs text-wrap whitespace-pre-wrap">{preview(value)}</pre>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </>
  );
}

/**
 * The structured list/tree peer of the canvas overlay (Task 8) — a
 * first-class, single-pointer, keyboard-only path over the SAME rollup
 * data, per design.md's Studio precedent (WCAG 2.5.7 / keyboard-only
 * authoring). Ordered by `order` — the run's own step sequence, the closest
 * thing to execution order this read model offers.
 *
 * `nodeViewFor` (TASK-1094) joins each step to its fold of the protocol-v2 admin trace, so a step
 * shows its real error and — on demand — the input and output that were recorded for it. A step
 * with no recorded detail (aged out, or no access) stays the plain row it always was.
 */
export function RunTraceListView({
  nodes,
  onSelect,
  nodeViewFor,
}: {
  nodes: RunNodeRollup[];
  onSelect: (rollup: RunNodeRollup) => void;
  nodeViewFor?: (rollup: RunNodeRollup) => NodeView | null | undefined;
}) {
  const ordered = [...nodes].sort((a, b) => a.order - b.order);
  return (
    <ol aria-label="Run trace, in step order" className="flex flex-col gap-2">
      {ordered.map((rollup) => {
        const view = nodeViewFor?.(rollup) ?? null;
        return (
          <li key={`${rollup.nodeType}-${rollup.order}`} className="flex flex-col gap-2 rounded-md border p-3">
            <button
              type="button"
              onClick={() => onSelect(rollup)}
              className="hover:bg-accent focus-visible:ring-ring flex w-full flex-col gap-1 rounded-md text-left focus-visible:ring-2 focus-visible:outline-none"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{humanizeNodeType(rollup.nodeType)}</span>
                <span className="text-muted-foreground font-mono text-xs">{rollup.nodeType}</span>
              </div>
              <NodeRunBadge rollup={rollup} />
            </button>
            {view ? <StepDetail view={view} /> : null}
          </li>
        );
      })}
    </ol>
  );
}
