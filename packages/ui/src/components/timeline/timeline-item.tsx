'use client';

import * as React from 'react';
import { format } from 'date-fns';
import { Check, ChevronDown } from 'lucide-react';

import { Badge } from '@/components/shadcn/badge';
import type { Density } from '@/lib/shared';
import { cn } from '@/lib/utils';

import type { TimelineContentVariant, TimelineItemModel, TimelineRenderer } from './types';

export interface TimelineItemProps {
  item: TimelineItemModel;
  expanded: boolean;
  density: Density;
  lazyMedia: boolean;
  posInSet: number;
  setSize: number;
  resolveRenderer: (variant: TimelineContentVariant) => TimelineRenderer;
  onToggle: (id: string) => void;
  selected?: boolean;
  onSelect?: (id: string) => void;
  actions?: (item: TimelineItemModel) => React.ReactNode;
  onMediaOpen?: (itemId: string, index: number) => void;
  /**
   * `'toggle'` (default): the header expands/collapses the row and selection is a separate button.
   * `'row'`: the whole row selects (one header button with `aria-pressed`, clicks anywhere in the row
   * that are not on another control, Enter / Space on the focused row); no expand toggle — the
   * content is always shown.
   */
  selectMode?: 'toggle' | 'row';
}

/** A click that landed on a control of its own (a link, a button, a field) inside the row. */
const INTERACTIVE = 'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [contenteditable="true"]';

function toDate(value: string | Date): Date | null {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function TimelineItem({
  item,
  expanded,
  density,
  lazyMedia,
  posInSet,
  setSize,
  resolveRenderer,
  onToggle,
  selected = false,
  onSelect,
  actions,
  onMediaOpen,
  selectMode = 'toggle',
}: TimelineItemProps) {
  const Renderer = resolveRenderer(item.variant);
  const headingId = `timeline-item-${item.id}-title`;
  const contentId = `timeline-item-${item.id}-content`;
  const date = toDate(item.timestamp);
  const title = typeof item.title === 'string' ? item.title : undefined;
  const rowSelect = selectMode === 'row' && !!onSelect;
  const showContent = rowSelect || expanded;
  const headerButtonRef = React.useRef<HTMLButtonElement>(null);

  const header = (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <span id={headingId} className="truncate text-sm font-medium text-foreground">
          {item.title ?? 'Untitled'}
        </span>
        {item.badges?.map((badge, i) => (
          <Badge key={i} variant={badge.variant ?? 'secondary'} className="gap-1">
            {badge.icon}
            {badge.label}
          </Badge>
        ))}
      </div>
      {date ? (
        <time className="text-xs text-muted-foreground" dateTime={date.toISOString()}>
          {format(date, 'PP p')}
        </time>
      ) : null}
    </div>
  );

  // Row mode: a pointer click anywhere in the row selects, unless it landed on another control.
  const onRowClick = rowSelect
    ? (event: React.MouseEvent<HTMLElement>) => {
        const target = event.target as Element | null;
        const control = target?.closest(INTERACTIVE);
        if (control && control !== headerButtonRef.current && event.currentTarget.contains(control)) return;
        onSelect?.(item.id);
      }
    : undefined;
  // Row mode: Enter / Space on the focused row itself (the feed's roving focus lands on the article).
  const onRowKeyDown = rowSelect
    ? (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect?.(item.id);
        }
      }
    : undefined;

  return (
    <article
      tabIndex={0}
      aria-labelledby={headingId}
      aria-posinset={posInSet}
      aria-setsize={setSize}
      data-slot="timeline-item"
      data-density={density}
      data-selected={onSelect ? selected : undefined}
      data-select-mode={rowSelect ? 'row' : undefined}
      onClick={onRowClick}
      onKeyDown={onRowKeyDown}
      className={cn(
        'border-b last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        density === 'compact' ? 'px-3 py-2' : 'px-4 py-3',
        rowSelect && 'cursor-pointer border-l-2 border-l-transparent transition-colors hover:bg-accent motion-reduce:transition-none',
        selected && 'bg-accent/50',
        rowSelect && selected && 'border-l-primary',
      )}
    >
      <div className="flex items-start gap-2">
        {rowSelect ? (
          <button
            ref={headerButtonRef}
            type="button"
            aria-pressed={selected}
            data-slot="timeline-item-row-select"
            className="flex min-h-8 min-w-0 flex-1 items-start gap-3 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {header}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onToggle(item.id)}
            aria-expanded={expanded}
            aria-controls={expanded ? contentId : undefined}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${title ?? 'item'}`}
            className="flex min-w-0 flex-1 items-start gap-3 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDown
              aria-hidden="true"
              className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-180')}
            />
            {header}
          </button>
        )}
        {onSelect && !rowSelect ? (
          <button
            type="button"
            onClick={() => onSelect(item.id)}
            aria-pressed={selected}
            aria-label={`Select ${title ?? 'item'}`}
            data-slot="timeline-item-select"
            className={cn(
              'inline-flex size-8 shrink-0 items-center justify-center rounded-md border text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
              selected && 'border-primary bg-primary text-primary-foreground hover:bg-primary/90',
            )}
          >
            <Check aria-hidden="true" className="size-4" />
          </button>
        ) : null}
        {actions ? (
          <div data-slot="timeline-item-actions" className="flex shrink-0 items-center gap-1">
            {actions(item)}
          </div>
        ) : null}
      </div>

      {showContent ? (
        <div id={contentId} data-slot="timeline-item-content" className={cn('mt-3', rowSelect ? 'pl-0' : 'pl-7')}>
          {Renderer({
            item,
            content: item.content,
            expanded: showContent,
            density,
            lazyMedia,
            onMediaOpen: onMediaOpen ? (index) => onMediaOpen(item.id, index) : undefined,
          })}
        </div>
      ) : null}
    </article>
  );
}
