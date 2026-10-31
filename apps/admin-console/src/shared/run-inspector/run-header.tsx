'use client';

/**
 * TASK-1114 — the run's summary line: status chip (icon + text), copyable run / request ids,
 * duration, first token, tokens, cost (always "est."), attempts, and the Stop / Re-run controls.
 */
import { IconPlayerStop, IconRefresh } from '@tabler/icons-react';
import { cn } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Kbd } from '@arcaai/ui/components/shadcn/kbd';
import { CopyButton } from '@/shared/copy-button';
import { formatCost, formatMs, formatTokens } from './lib/format';
import { isTerminalTrace } from './lib/run-trace';
import type { RunTrace } from './lib/types';
import { RunStatusChip } from './span-status';

export interface RunHeaderProps extends Omit<React.ComponentProps<'section'>, 'children'> {
  trace: RunTrace;
  onStop?: () => void;
  onRerun?: () => void;
  /** Disables Stop while a cancel is in flight. */
  stopping?: boolean;
}

function IdChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="bg-muted/60 flex items-center gap-1 rounded-md ps-2 font-mono text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className="max-w-40 truncate">{value}</span>
      <CopyButton value={value} label={`Copy ${label === 'run' ? 'run id' : 'request id'}`} />
    </span>
  );
}

export function RunHeader({ trace, onStop, onRerun, stopping, className, ...props }: RunHeaderProps) {
  const live = trace.status === 'running' || trace.status === 'paused';
  const terminal = isTerminalTrace(trace);
  const run = trace.spans.run;
  const duration = trace.durationMs ?? run?.durationMs;
  const metrics: Array<[string, string]> = [
    [live ? 'Elapsed' : 'Duration', duration !== undefined ? `${formatMs(duration)}${live ? ' so far' : ''}` : '—'],
    ['First token', formatMs(trace.ttftMs)],
    ['Tokens', formatTokens(trace.tokens)],
    ['Cost', trace.cost ? `${formatCost(trace.cost)} est.` : '—'],
    ['Attempts', String(trace.attempts)],
  ];
  if (trace.queueWaitMs !== undefined) metrics.push(['Queue wait', formatMs(trace.queueWaitMs)]);

  return (
    <section aria-label="Run summary" data-slot="run-header" className={cn('flex flex-col gap-2 border-b px-3 py-2', className)} {...props}>
      <div className="flex flex-wrap items-center gap-2">
        <RunStatusChip status={trace.status} />
        {trace.runId ? <IdChip label="run" value={trace.runId} /> : null}
        {trace.requestId ? <IdChip label="req" value={trace.requestId} /> : null}
        <div className="ms-auto flex items-center gap-2">
          {live && onStop ? (
            <Button type="button" variant="outline" size="sm" onClick={onStop} disabled={stopping}>
              <IconPlayerStop aria-hidden />
              Stop
              <Kbd aria-hidden>Esc</Kbd>
            </Button>
          ) : null}
          {terminal && onRerun ? (
            <Button type="button" variant="outline" size="sm" onClick={onRerun}>
              <IconRefresh aria-hidden />
              Re-run same inputs
            </Button>
          ) : null}
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
        {metrics.map(([label, value]) => (
          <div key={label} className="flex items-baseline gap-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
