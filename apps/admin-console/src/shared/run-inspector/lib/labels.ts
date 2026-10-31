/** TASK-1114 — display names of spans (placeholder-free, derived from the trace). */
import type { RunTrace, Span } from './types';

export function spanLabel(span: Span): string {
  if (span.kind === 'node' && span.name === 'agent') return 'Agent';
  if (span.kind === 'run') return span.name === 'Run' ? 'Run' : `Run · ${span.name}`;
  return span.name;
}

/** Depth-first visible order of the spans, skipping the children of collapsed spans. */
export function visibleSpans(trace: RunTrace, collapsed: ReadonlySet<string>): Array<{ span: Span; level: number; setSize: number; posInSet: number }> {
  const out: Array<{ span: Span; level: number; setSize: number; posInSet: number }> = [];
  const walk = (id: string, level: number, setSize: number, posInSet: number) => {
    const span = trace.spans[id];
    if (!span) return;
    out.push({ span, level, setSize, posInSet });
    if (collapsed.has(id)) return;
    span.children.forEach((child, index) => walk(child, level + 1, span.children.length, index + 1));
  };
  walk(trace.rootId, 1, 1, 1);
  return out;
}
