import type { ReactNode } from 'react';
import { cn } from '@arcaai/ui';

/**
 * Two-pane canvas for realtime tools: input (config/capture) and
 * live-output side by side on lg+, stacking below. Wider cap than the single
 * column since two panes need the room; still centered.
 */
export function SplitCanvas({ input, output, className }: { input: ReactNode; output: ReactNode; className?: string }) {
  return (
    <div className={cn('mx-auto grid w-full max-w-[1100px] items-start gap-4 px-4 py-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]', className)}>
      <div className="flex min-w-0 flex-col gap-4">{input}</div>
      <div className="flex min-w-0 flex-col gap-4">{output}</div>
    </div>
  );
}
