/** TASK-1114 — a label/value grid for span details (a real `<dl>`, so labels stay programmatic). */
import { cn } from '@arcaai/ui';

export interface DetailItem {
  label: string;
  value: React.ReactNode;
}

export function DetailList({ items, className }: { items: readonly DetailItem[]; className?: string }) {
  return (
    <dl data-slot="detail-list" className={cn('grid grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm', className)}>
      {items.map((item) => (
        <div key={item.label} className="contents">
          <dt className="text-muted-foreground">{item.label}</dt>
          <dd className="min-w-0 break-words">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
