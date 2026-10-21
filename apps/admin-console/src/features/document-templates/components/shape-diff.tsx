'use client';

/**
 * Client-side diff of two document SHAPES (TASK-1080 F10 F32). There is no backend diff route for
 * document templates and none is needed: both bodies are already in hand, so the comparison is a line
 * diff over the canonical (key-sorted) JSON of each shape — key order alone is never reported as a change.
 *
 * Every changed line carries a +/− gutter plus a screen-reader word, not only a background tint
 * (WCAG 1.4.1).
 */

import { useMemo } from 'react';
import { diffLines, toComparableJson } from '@/shared/versioning';

export function ShapeDiff({ from, to, fromLabel, toLabel }: { from: unknown; to: unknown; fromLabel: string; toLabel: string }) {
  const diff = useMemo(() => diffLines(toComparableJson(from), toComparableJson(to)), [from, to]);

  if (diff.identical) {
    return (
      <p className="text-muted-foreground text-sm">
        {toLabel} is identical to {fromLabel}.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      {diff.truncated ? (
        <p className="text-muted-foreground text-xs">These shapes are very large, so the comparison is shown as a whole-document replacement.</p>
      ) : null}
      <div
        role="group"
        aria-label={`Changes from ${fromLabel} to ${toLabel}`}
        className="bg-muted/40 max-h-64 overflow-y-auto rounded-md border py-1 font-mono text-xs"
        tabIndex={0}
      >
        {diff.lines.map((line, index) => (
          <div
            key={index}
            className={`flex gap-2 px-2 ${line.kind === 'added' ? 'bg-success/15' : line.kind === 'removed' ? 'bg-destructive/15' : ''}`}
          >
            <span aria-hidden className="text-muted-foreground w-3 shrink-0 select-none">
              {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
            </span>
            <span className="min-w-0 break-words whitespace-pre-wrap">
              {line.kind !== 'context' ? <span className="sr-only">{line.kind === 'added' ? 'Added: ' : 'Removed: '}</span> : null}
              {line.text || ' '}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
