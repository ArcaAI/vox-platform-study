import { cn } from '@arcaai/ui';

/**
 * A tiny trend line for a KPI tile or a card (TASK-1178 Overview). Decorative: the tile states the
 * current figure in words, so the line is `aria-hidden`. Draws nothing for fewer than two points.
 */
export function Sparkline({ values, className, max }: { values: number[]; className?: string; max?: number }) {
  if (values.length < 2) return null;
  const top = max ?? Math.max(...values);
  const bottom = max === undefined ? Math.min(...values) : 0;
  const span = top - bottom || 1;
  const points = values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * 100;
      const y = 28 - ((value - bottom) / span) * 26;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');
  return (
    <svg
      data-slot="sparkline"
      aria-hidden
      viewBox="0 0 100 30"
      preserveAspectRatio="none"
      className={cn('text-chart-1 h-6 w-full overflow-visible', className)}
    >
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
