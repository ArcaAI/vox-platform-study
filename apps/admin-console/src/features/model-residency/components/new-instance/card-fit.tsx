/**
 * TASK-1178 lane C2 — the per-card fit check every flow shows before a change: used memory
 * before → after against the card's total and its headroom line (total − the fleet's
 * `headroomGiB`, TASK-1165 OD-4). The gateway re-checks on write (GPU_CAPACITY_EXCEEDED);
 * this is the preview, so a card the change cannot fit on is blocked here first.
 */

import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { cn } from '@arcaai/ui';
import type { VllmGpuCard } from '../../api/types';
import { formatGiB } from '../vllm-residency-display';

export type FitVerdict = 'fits' | 'over-headroom' | 'does-not-fit';

export interface CardFit {
  index: number;
  name: string;
  totalMiB: number;
  beforeMiB: number;
  afterMiB: number;
  headroomLineMiB: number;
  verdict: FitVerdict;
}

/** The card after adding `deltaMiB` (negative releases memory). */
export function cardFit(card: VllmGpuCard, headroomGiB: number, deltaMiB: number): CardFit {
  const headroomLineMiB = card.totalMiB - headroomGiB * 1024;
  const afterMiB = Math.max(0, card.usedMiB + deltaMiB);
  const verdict: FitVerdict = afterMiB > card.totalMiB ? 'does-not-fit' : afterMiB > headroomLineMiB && deltaMiB > 0 ? 'over-headroom' : 'fits';
  return { index: card.index, name: card.name, totalMiB: card.totalMiB, beforeMiB: card.usedMiB, afterMiB, headroomLineMiB, verdict };
}

export const FIT_LABEL: Record<FitVerdict, string> = { fits: 'Fits', 'over-headroom': 'Over headroom', 'does-not-fit': 'Does not fit' };

const gib = (mib: number) => formatGiB(mib / 1024);

/** "26.5 → 48.5 / 40 GiB" */
export function beforeAfter(fit: CardFit): string {
  return `${gib(fit.beforeMiB)} → ${gib(fit.afterMiB)} / ${gib(fit.totalMiB)} GiB`;
}

/** One sentence that says why the verdict is what it is. */
export function fitSentence(fit: CardFit): string {
  const free = fit.totalMiB - fit.afterMiB;
  if (fit.verdict === 'does-not-fit') return `Short by ${gib(fit.afterMiB - fit.totalMiB)} GiB.`;
  if (fit.verdict === 'over-headroom') return `Leaves ${gib(free)} GiB free — ${gib(fit.afterMiB - fit.headroomLineMiB)} GiB past the ${gib(fit.headroomLineMiB)} GiB headroom line.`;
  return `Leaves ${gib(free)} GiB free.`;
}

export function FitBadge({ verdict }: { verdict: FitVerdict }) {
  return (
    <Badge
      variant="outline"
      className={cn(verdict === 'does-not-fit' && 'border-destructive/50 text-destructive', verdict === 'over-headroom' && 'border-warning-strong/50 text-warning-strong')}
    >
      {FIT_LABEL[verdict]}
    </Badge>
  );
}

/** A thin used-memory meter: before (solid), the change (lighter), the headroom line. */
export function FitMeter({ fit }: { fit: CardFit }) {
  const pct = (mib: number) => `${Math.min(100, Math.max(0, (mib / fit.totalMiB) * 100))}%`;
  const low = Math.min(fit.beforeMiB, fit.afterMiB);
  const high = Math.max(fit.beforeMiB, fit.afterMiB);
  return (
    <div aria-hidden className="bg-muted relative h-2 w-full overflow-hidden rounded-full">
      <div className="bg-foreground/60 absolute inset-y-0 left-0" style={{ width: pct(low) }} />
      <div
        className={cn('absolute inset-y-0', fit.verdict === 'does-not-fit' ? 'bg-destructive' : fit.afterMiB < fit.beforeMiB ? 'bg-success-strong/50' : 'bg-chart-1')}
        style={{ left: pct(low), width: `calc(${pct(high)} - ${pct(low)})` }}
      />
      <div className="bg-foreground absolute inset-y-0 w-px" style={{ left: pct(fit.headroomLineMiB) }} />
    </div>
  );
}
