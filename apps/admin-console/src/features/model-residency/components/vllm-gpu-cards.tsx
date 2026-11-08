import { IconAlertTriangle, IconCpu } from '@tabler/icons-react';
import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { EmptyState } from '@/shared/state/empty-state';
import type { VllmGpuCard, VllmHeartbeat, VllmResidencyView } from '../api/types';
import { Swatch } from './gpu-summary-panel';
import { HATCH_CLASS } from './gpu-memory-bar';
import { mibToGiB } from './vllm-control-display';
import { formatGiB } from './vllm-residency-display';

const POOL_SWATCH = 'bg-chart-1';
const OTHER_SWATCH = 'bg-chart-5';
const HEADROOM_SWATCH = cn('bg-muted-foreground/40', HATCH_CLASS);

interface CardBudget {
  totalGiB: number;
  poolsGiB: number;
  /** The 24 h peak when DCGM has one, else the current reading; null without DCGM. */
  otherGiB: number | null;
  otherIsPeak: boolean;
  headroomGiB: number;
  /** Negative = over capacity. */
  unreservedGiB: number;
}

/** The sum the gateway's capacity check makes (OD-4): pools + other workloads' 24 h peak + headroom, against the total. */
function budgetOf(card: VllmGpuCard, headroomGiB: number): CardBudget {
  const totalGiB = card.totalMiB / 1024;
  const poolsGiB = card.pools.reduce((sum, pool) => sum + pool.vramBudgetGiB * pool.replicas, 0);
  const otherMiB = card.otherWorkloadsPeakMiB24h ?? card.otherWorkloadsMiB;
  const otherGiB = otherMiB === null ? null : otherMiB / 1024;
  return {
    totalGiB,
    poolsGiB,
    otherGiB,
    otherIsPeak: card.otherWorkloadsPeakMiB24h !== null,
    headroomGiB,
    unreservedGiB: totalGiB - poolsGiB - (otherGiB ?? 0) - headroomGiB,
  };
}

function barSummary(card: VllmGpuCard, budget: CardBudget): string {
  const other = budget.otherGiB === null ? 'other workloads unknown' : `other workloads ${formatGiB(budget.otherGiB)} GiB${budget.otherIsPeak ? ' (24 h peak)' : ''}`;
  const rest = budget.unreservedGiB >= 0 ? `${formatGiB(budget.unreservedGiB)} GiB unreserved` : `over by ${formatGiB(-budget.unreservedGiB)} GiB`;
  return `GPU ${card.index}: pools ${formatGiB(budget.poolsGiB)} GiB, ${other}, headroom ${formatGiB(budget.headroomGiB)} GiB, ${rest} of ${formatGiB(budget.totalGiB)} GiB`;
}

/** Pools, then other workloads, then headroom — clamped so the stack never exceeds 100%. */
function CardBar({ card, budget }: { card: VllmGpuCard; budget: CardBudget }) {
  const percent = (gib: number) => (budget.totalGiB > 0 ? (gib / budget.totalGiB) * 100 : 0);
  let left = 100;
  const segments = [
    { key: 'pools', className: POOL_SWATCH, width: percent(budget.poolsGiB) },
    { key: 'other', className: OTHER_SWATCH, width: percent(budget.otherGiB ?? 0) },
    { key: 'headroom', className: HEADROOM_SWATCH, width: percent(budget.headroomGiB) },
  ].map((segment) => {
    const width = Math.max(0, Math.min(segment.width, left));
    left -= width;
    return { ...segment, width };
  });
  return (
    <div role="img" aria-label={barSummary(card, budget)} className="bg-muted flex h-4 w-full overflow-hidden rounded-sm">
      {segments
        .filter((segment) => segment.width > 0)
        .map((segment) => (
          <span key={segment.key} data-slot="vllm-card-segment" data-segment={segment.key} className={cn('h-full', segment.className)} style={{ width: `${segment.width}%` }} />
        ))}
    </div>
  );
}

function ReplicasOnCard({ card, heartbeat }: { card: VllmGpuCard; heartbeat: VllmHeartbeat }) {
  if (heartbeat === 'unavailable') return <p className="text-muted-foreground text-sm">Replica state unknown: heartbeats could not be read.</p>;
  if (card.replicas.length === 0) {
    return <p className="text-muted-foreground text-sm">{card.pools.length > 0 ? 'No replica heartbeat from this card.' : 'No vLLM replica on this card.'}</p>;
  }
  return (
    <ul aria-label={`Replicas on GPU ${card.index}`} className="flex flex-col gap-1 text-sm">
      {card.replicas.map((replica) => (
        <li key={replica.pod} className="flex flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 font-mono text-xs break-all">{replica.pod}</span>
          <span className="text-muted-foreground text-xs tabular-nums">{`pool ${replica.pool} · ${formatGiB(replica.residentGiB)} GiB resident`}</span>
        </li>
      ))}
    </ul>
  );
}

function GpuCard({ card, headroomGiB, heartbeat }: { card: VllmGpuCard; headroomGiB: number; heartbeat: VllmHeartbeat }) {
  const headingId = `vllm-gpu-${card.index}`;
  const budget = budgetOf(card, headroomGiB);
  const over = budget.unreservedGiB < 0;
  return (
    <Card role="article" aria-labelledby={headingId} className={cn('gap-3 p-4', over && 'border-destructive/60')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 id={headingId} className="text-sm font-medium break-words">
            {`GPU ${card.index} · ${card.name}`}
          </h4>
          <p className="text-muted-foreground text-sm tabular-nums">{`${mibToGiB(card.totalMiB)} GiB total · ${mibToGiB(card.freeMiB)} GiB free`}</p>
        </div>
        {over ? <Badge variant="destructive">Over capacity</Badge> : null}
      </div>
      {card.source === 'heartbeat' ? (
        <p className="text-muted-foreground text-xs">Only a replica heartbeat reports this card; other workloads on it are unknown.</p>
      ) : null}
      <CardBar card={card} budget={budget} />
      <ul aria-label={`Reserved on GPU ${card.index}`} className="flex flex-col gap-1 text-sm">
        {card.pools.map((pool) => (
          <li key={pool.pool} className="flex items-start gap-2">
            <Swatch className={cn('mt-1.5', POOL_SWATCH)} />
            <span className="min-w-0 break-words tabular-nums">
              {`Pool ${pool.pool}: ${pool.replicas} ${pool.replicas === 1 ? 'replica' : 'replicas'} × ${formatGiB(pool.vramBudgetGiB)} GiB = ${formatGiB(pool.replicas * pool.vramBudgetGiB)} GiB`}
            </span>
          </li>
        ))}
        <li className="flex items-start gap-2">
          <Swatch className={cn('mt-1.5', OTHER_SWATCH)} />
          <span className="min-w-0 break-words tabular-nums">
            {card.otherWorkloadsMiB === null && card.otherWorkloadsPeakMiB24h === null
              ? 'Other workloads: unknown (no DCGM reading)'
              : `Other workloads: ${card.otherWorkloadsMiB === null ? 'unknown' : mibToGiB(card.otherWorkloadsMiB)} GiB now${
                  card.otherWorkloadsPeakMiB24h === null ? '' : `, ${mibToGiB(card.otherWorkloadsPeakMiB24h)} GiB 24 h peak`
                }`}
          </span>
        </li>
        <li className="flex items-start gap-2">
          <Swatch className={cn('mt-1.5', HEADROOM_SWATCH)} />
          <span className="tabular-nums">{`Headroom: ${formatGiB(headroomGiB)} GiB`}</span>
        </li>
        <li className={cn('flex items-start gap-2 font-medium', over && 'text-destructive')}>
          <span aria-hidden className="size-2.5 shrink-0" />
          <span className="tabular-nums">{over ? `Over by ${formatGiB(-budget.unreservedGiB)} GiB` : `Unreserved: ${formatGiB(budget.unreservedGiB)} GiB`}</span>
        </li>
      </ul>
      <ReplicasOnCard card={card} heartbeat={heartbeat} />
    </Card>
  );
}

/**
 * TASK-1165 AC-1 — every GPU the vLLM pools can be placed on: its total and free memory, the pool
 * budgets placed there, other workloads (DCGM 24 h peak) and the headroom the capacity check keeps,
 * and the replicas on it. A card without DCGM or without a heartbeat says what is unknown.
 */
export function VllmGpuCards({ view }: { view: VllmResidencyView }) {
  return (
    <section aria-labelledby="vllm-gpu-cards-heading" className="flex flex-col gap-3">
      <h3 id="vllm-gpu-cards-heading" className="text-sm font-medium">
        GPU cards
      </h3>
      {view.dcgm === 'unavailable' ? (
        <div data-testid="vllm-dcgm-unavailable" className="border-warning-strong/50 bg-warning/10 flex items-start gap-2 rounded-md border px-3 py-2 text-sm">
          <IconAlertTriangle aria-hidden className="text-warning-strong mt-0.5 size-4 shrink-0" />
          <span>
            <span className="font-medium">DCGM readings are unavailable.</span> Other workloads on each card are unknown, so a pool or placement change
            that adds memory is refused with <span className="font-mono text-xs">GPU_INVENTORY_UNAVAILABLE</span> unless you apply it without a capacity
            check (audited).
          </span>
        </div>
      ) : null}
      {view.cards.length === 0 ? (
        <Card className="p-4">
          <EmptyState icon={IconCpu} title="No GPU reported" description="Neither DCGM nor a vLLM replica heartbeat reports a GPU." />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {view.cards.map((card) => (
            <GpuCard key={card.index} card={card} headroomGiB={view.headroomGiB} heartbeat={view.heartbeat} />
          ))}
        </div>
      )}
    </section>
  );
}
