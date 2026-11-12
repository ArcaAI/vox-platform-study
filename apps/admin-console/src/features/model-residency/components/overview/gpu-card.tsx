import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import type { CapacityCard, ServiceRow } from '../../api/workspace-types';
import { UNATTRIBUTED_SWATCH } from '../gpu-memory-bar';
import { cardSegments, gib, hasRoom } from './overview-display';
import { Sparkline } from './sparkline';

/** Chart tokens for the per-service segments (both themes contrast-checked in `@arcaai/ui`). */
const SEGMENT_SWATCHES = ['bg-chart-1', 'bg-chart-2', 'bg-chart-3', 'bg-chart-4'] as const;

function share(mib: number, total: number): number {
  return total > 0 ? Number(((mib / total) * 100).toFixed(2)) : 0;
}

/**
 * One GPU card (AC-1): used / total with a stacked bar per service reservation plus other workloads, a
 * dashed headroom line at `headroomLineMiB` (the fleet's real rule, OD-9 — never a fixed percentage),
 * the over-line state, utilisation with its series, temperature and free memory.
 */
export function GpuCapacityCard({
  card,
  services,
  onPlaceInstance,
}: {
  card: CapacityCard;
  services: ServiceRow[];
  /** Offered only on a card with room under its headroom line. */
  onPlaceInstance?: (cardIndex: number) => void;
}) {
  const over = card.headroomMiB < 0;
  const { segments, otherMiB } = cardSegments(card, services);
  const freeMiB = Math.max(0, card.totalMiB - card.usedMiB);
  const parts = [
    ...segments.map((segment, index) => ({ ...segment, swatch: SEGMENT_SWATCHES[index % SEGMENT_SWATCHES.length]! })),
    ...(otherMiB > 0 ? [{ key: 'other', label: 'Other workloads', mib: otherMiB, reported: false, swatch: UNATTRIBUTED_SWATCH }] : []),
  ];
  let left = 100;
  const widths = parts.map((part) => {
    const width = Math.min(share(part.mib, card.totalMiB), left);
    left -= width;
    return width;
  });
  const title = `GPU ${card.index}`;
  const summary = `${title}: ${gib(card.usedMiB)} of ${gib(card.totalMiB)} GiB used, headroom line at ${gib(card.headroomLineMiB)} GiB, ${gib(freeMiB)} GiB free`;

  return (
    <section
      aria-label={title}
      data-over-headroom={over ? 'true' : 'false'}
      className={cn('bg-card flex min-w-0 flex-col gap-3 rounded-xl border p-4', over && 'border-destructive/60')}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col">
          <h4 className="font-medium">{title}</h4>
          <span className="text-muted-foreground truncate text-xs">{card.name}</span>
        </div>
        {over ? (
          <Badge variant="destructive">Over headroom by {gib(-card.headroomMiB)} GiB</Badge>
        ) : (
          <Badge variant="secondary">Room for {gib(card.headroomMiB)} GiB</Badge>
        )}
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-mono text-xl tabular-nums">
          {gib(card.usedMiB)} <span className="text-muted-foreground text-sm">/ {gib(card.totalMiB)} GiB</span>
        </p>
        <span className="text-muted-foreground text-xs">
          Headroom line {gib(card.headroomLineMiB)} GiB · <span className="font-mono tabular-nums">{gib(freeMiB)} GiB free</span>
        </span>
      </div>

      <div role="img" aria-label={summary} className="bg-muted relative h-4 w-full rounded-sm">
        <div className="flex h-full w-full overflow-hidden rounded-sm">
          {parts.map((part, index) => (
            <span key={part.key} className={cn('border-background h-full border-r', part.swatch)} style={{ width: `${widths[index]}%` }} />
          ))}
        </div>
        <span
          aria-hidden
          data-slot="headroom-line"
          className="border-destructive absolute -top-1 -bottom-1 border-l-2 border-dashed"
          style={{ left: `${share(card.headroomLineMiB, card.totalMiB)}%` }}
        />
      </div>

      <ul aria-label={`Memory on ${title}`} className="flex flex-col gap-1 text-sm">
        {parts.map((part) => (
          <li key={part.key} className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <span aria-hidden className={cn('size-2.5 shrink-0 rounded-sm', part.swatch)} />
              <span className="truncate">{part.label}</span>
              {part.reported ? <span className="text-muted-foreground text-xs">reported</span> : null}
            </span>
            <span className="font-mono tabular-nums">{gib(part.mib)} GiB</span>
          </li>
        ))}
      </ul>

      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div className="flex flex-col">
          <dt className="text-muted-foreground text-xs">Util</dt>
          <dd className="font-mono tabular-nums">{card.utilPct === null ? '—' : `${card.utilPct} %`}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-muted-foreground text-xs">Temp</dt>
          <dd className="font-mono tabular-nums">{card.temperatureC === null ? '—' : `${card.temperatureC} °C`}</dd>
        </div>
      </dl>
      <Sparkline values={card.series.utilPct.map(([, value]) => value)} max={100} />
      {onPlaceInstance && hasRoom(card) ? (
        <Button variant="outline" size="sm" className="self-start" onClick={() => onPlaceInstance(card.index)}>
          Place instance here<span className="sr-only"> on {title}</span>
        </Button>
      ) : null}
    </section>
  );
}
