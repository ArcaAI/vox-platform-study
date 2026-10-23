import { IconAlertOctagon, IconAlertTriangle } from '@tabler/icons-react';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { useState } from 'react';
import type { ResidencyCatalogueModel, ResidencyServiceGroup } from '../api/types';
import { splitDeviceLabel, stableAttentionOrder, type AttentionItem } from './residency-display';

export interface AttentionStripProps {
  items: AttentionItem[];
  onLink: (service: ResidencyServiceGroup, model: ResidencyCatalogueModel) => void;
  onLoad: (service: ResidencyServiceGroup, model: ResidencyCatalogueModel) => void;
}

function AttentionTag({ item }: { item: AttentionItem }) {
  // The tag is text + icon: severity is never carried by colour alone (WCAG 1.4.1).
  if (item.severity === 'critical') {
    return (
      <Badge variant="destructive" data-testid="attention-tag" className="min-w-20 uppercase">
        <IconAlertOctagon aria-hidden />
        {item.tag}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" data-testid="attention-tag" className="border-warning-strong/50 text-warning-strong min-w-20 uppercase">
      <IconAlertTriangle aria-hidden />
      {item.tag}
    </Badge>
  );
}

function AttentionAction({ item, onLink, onLoad }: { item: AttentionItem } & Omit<AttentionStripProps, 'items'>) {
  if (item.kind === 'over_headroom' && item.device?.kind === 'cpu') {
    return (
      <Button asChild variant="outline" size="sm">
        <a href="#residency-cpu-node" onClick={() => document.getElementById('residency-cpu-node')?.focus()}>
          See host memory
        </a>
      </Button>
    );
  }
  if (item.kind === 'over_headroom' && item.device) {
    return (
      <Button asChild variant="outline" size="sm">
        <a href={`#residency-gpu-${item.device.id}`} onClick={() => document.getElementById(`residency-gpu-${item.device!.id}`)?.focus()}>
          See what is on {splitDeviceLabel(item.device.label).title}
        </a>
      </Button>
    );
  }
  const { service, model } = item;
  if (!service || !model || !service.controllable) return null;
  if (item.kind === 'mismatch') {
    return (
      <Button variant="outline" size="sm" onClick={() => onLink(service, model)}>
        Link to catalogue…
      </Button>
    );
  }
  if (item.kind === 'live_path_not_loaded' && model.actions.includes('load')) {
    return (
      <Button variant="outline" size="sm" onClick={() => onLoad(service, model)}>
        Load…
      </Button>
    );
  }
  return null;
}

/**
 * "Needs attention" (artboard 01): derived client-side from the catalogue
 * (`deriveAttentionItems`) and already risk-ordered. Hidden when empty — a
 * calm screen does not carry an empty alarm panel.
 */
export function AttentionStrip({ items: derived, onLink, onLoad }: AttentionStripProps) {
  // Rows already on screen keep their place; a late arrival is appended (TASK-1094 R2-D).
  // Derived state from the previous render (React's documented pattern): setState during render, no ref writes.
  const [shown, setShown] = useState<string[]>([]);
  const items = stableAttentionOrder(derived, shown);
  const keys = items.map((item) => item.key);
  if (keys.length !== shown.length || keys.some((key, i) => key !== shown[i])) setShown(keys);
  if (items.length === 0) return null;
  return (
    <Card role="region" aria-labelledby="residency-attention-heading" className="gap-0 overflow-hidden p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h2 id="residency-attention-heading" className="text-base font-medium">
          Needs attention ({items.length})
        </h2>
        <span className="text-muted-foreground text-xs">Ordered by risk when it first appears · new alerts are added at the bottom · refreshes every 10 s</span>
      </div>
      <ul className="divide-y">
        {items.map((item) => (
          <li key={item.key} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <AttentionTag item={item} />
            <div className="min-w-0 flex-[1_1_24rem]">
              <p className="font-medium break-words">{item.title}</p>
              <p className="text-muted-foreground text-sm">{item.body}</p>
            </div>
            <AttentionAction item={item} onLink={onLink} onLoad={onLoad} />
          </li>
        ))}
      </ul>
    </Card>
  );
}
