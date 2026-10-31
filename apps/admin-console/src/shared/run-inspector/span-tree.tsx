'use client';

/**
 * TASK-1114 AC-12 — the span tree as a WAI-ARIA treeview (APG "Tree View", flat-items variant:
 * every treeitem carries `aria-level` / `aria-setsize` / `aria-posinset`).
 *
 * One tab stop (roving tabindex). ↑/↓ move, → expands or enters the first child, ← collapses or
 * returns to the parent, Home/End jump, Enter/Space select. Status is an icon AND text.
 */
import { IconChevronRight } from '@tabler/icons-react';
import { useMemo, useRef, useState } from 'react';
import { cn } from '@arcaai/ui';
import { formatMs } from './lib/format';
import { spanLabel, visibleSpans } from './lib/labels';
import type { RunTrace, Span } from './lib/types';
import { SPAN_STATUS_LABEL, SpanStatusIcon } from './span-status';

export interface SpanTreeProps extends Omit<React.ComponentProps<'div'>, 'onSelect'> {
  trace: RunTrace;
  selectedId: string | null;
  onSelect: (spanId: string) => void;
}

function detailOf(span: Span): string | undefined {
  if (span.status === 'error' && span.error?.code) return span.error.code;
  if (span.willRetry) return 'will retry';
  if (span.kind === 'prompt' && span.prompt?.tokensTotal !== undefined) return `${span.prompt.tokensTotal.toLocaleString('en-US')} tok`;
  return undefined;
}

export function SpanTree({ trace, selectedId, onSelect, className, ...props }: SpanTreeProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const refs = useRef(new Map<string, HTMLDivElement>());
  const rows = useMemo(() => visibleSpans(trace, collapsed), [trace, collapsed]);

  const activeId = rows.some((row) => row.span.id === focusedId) ? focusedId : rows.some((row) => row.span.id === selectedId) ? selectedId : (rows[0]?.span.id ?? null);

  function focus(id: string | undefined) {
    if (!id) return;
    setFocusedId(id);
    refs.current.get(id)?.focus();
  }

  function setOpen(id: string, open: boolean) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function onKeyDown(event: React.KeyboardEvent, span: Span, index: number) {
    const hasChildren = span.children.length > 0;
    const open = hasChildren && !collapsed.has(span.id);
    switch (event.key) {
      case 'ArrowDown':
        focus(rows[index + 1]?.span.id);
        break;
      case 'ArrowUp':
        focus(rows[index - 1]?.span.id);
        break;
      case 'Home':
        focus(rows[0]?.span.id);
        break;
      case 'End':
        focus(rows[rows.length - 1]?.span.id);
        break;
      case 'ArrowRight':
        if (hasChildren && !open) setOpen(span.id, true);
        else if (open) focus(span.children[0]);
        break;
      case 'ArrowLeft':
        if (open) setOpen(span.id, false);
        else if (span.parentId) focus(span.parentId);
        break;
      case 'Enter':
      case ' ':
        onSelect(span.id);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return (
    <div role="tree" aria-label="Run spans" data-slot="span-tree" className={cn('flex flex-col py-1 text-sm', className)} {...props}>
      {rows.map(({ span, level, setSize, posInSet }, index) => {
        const hasChildren = span.children.length > 0;
        const open = hasChildren && !collapsed.has(span.id);
        const selected = span.id === selectedId;
        const detail = detailOf(span);
        return (
          <div
            key={span.id}
            ref={(node) => {
              if (node) refs.current.set(span.id, node);
              else refs.current.delete(span.id);
            }}
            role="treeitem"
            aria-level={level}
            aria-setsize={setSize}
            aria-posinset={posInSet}
            aria-selected={selected}
            {...(hasChildren ? { 'aria-expanded': open } : {})}
            tabIndex={span.id === activeId ? 0 : -1}
            onKeyDown={(event) => onKeyDown(event, span, index)}
            onFocus={() => setFocusedId(span.id)}
            onClick={() => {
              setFocusedId(span.id);
              onSelect(span.id);
            }}
            data-level={level}
            className={cn(
              'hover:bg-muted/60 focus-visible:ring-ring flex min-h-8 cursor-pointer items-center gap-1.5 pe-2 outline-none focus-visible:ring-2 focus-visible:ring-inset',
              'data-[level=1]:ps-1 data-[level=2]:ps-5 data-[level=3]:ps-9 data-[level=4]:ps-13 data-[level=5]:ps-17',
              selected && 'bg-accent text-accent-foreground',
            )}
          >
            <span
              aria-hidden
              onClick={(event) => {
                if (!hasChildren) return;
                event.stopPropagation();
                setOpen(span.id, !open);
              }}
              className="flex size-4 shrink-0 items-center justify-center"
            >
              {hasChildren ? <IconChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} /> : null}
            </span>
            <SpanStatusIcon status={span.status} />
            <span className="min-w-0 flex-1 truncate">{spanLabel(span)}</span>
            {span.status === 'ok' ? <span className="sr-only">{SPAN_STATUS_LABEL.ok}</span> : <span className="text-muted-foreground text-xs">{SPAN_STATUS_LABEL[span.status]}</span>}
            {detail ? <span className="text-muted-foreground truncate font-mono text-xs">{detail}</span> : null}
            <span className="text-muted-foreground w-14 shrink-0 text-end text-xs tabular-nums">{span.durationMs !== undefined ? formatMs(span.durationMs) : ''}</span>
          </div>
        );
      })}
    </div>
  );
}
