'use client';

import { IconArrowDown, IconArrowUp, IconTrash } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import type { OrderedCandidate } from '../api/types';

/**
 * The fallbacks of one tier, in order. Move up and Move down are the single-pointer alternative to
 * dragging (WCAG 2.5.7); the first fallback cannot move above the primary, which is its own field.
 */
export function OrderList({
  items,
  onMove,
  onRemove,
}: {
  items: readonly OrderedCandidate[];
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
}) {
  if (items.length === 0) return <p className="text-muted-foreground text-sm">No fallbacks. If the primary fails, the next step of the inference order runs.</p>;
  return (
    <ol aria-label="Fallbacks, in order" className="flex flex-col gap-2">
      {items.map((item, index) => (
        <li key={`${item.modelId}|${item.providerConnectionId ?? ''}`} className="bg-card flex flex-wrap items-center gap-3 rounded-md border p-3">
          <span aria-hidden className="text-muted-foreground w-4 text-sm tabular-nums">
            {index + 1}
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-mono text-sm">{item.modelName ?? item.label}</span>
            {item.providerName ? <span className="text-muted-foreground truncate text-xs">{item.providerName}</span> : null}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" size="sm" variant="outline" disabled={index === 0} onClick={() => onMove(index, index - 1)} aria-label={`Move up ${item.modelName ?? item.label}`}>
              <IconArrowUp aria-hidden />
              Move up
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={index === items.length - 1}
              onClick={() => onMove(index, index + 1)}
              aria-label={`Move down ${item.modelName ?? item.label}`}
            >
              <IconArrowDown aria-hidden />
              Move down
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => onRemove(index)} aria-label={`Remove ${item.modelName ?? item.label}`}>
              <IconTrash aria-hidden />
              Remove
            </Button>
          </div>
        </li>
      ))}
    </ol>
  );
}
