'use client';

/** TASK-1114 — status icon + text for spans and runs. Status is never shown by colour alone. */
import { IconAlertTriangle, IconCircleCheck, IconCircleDashed, IconCircleMinus, IconCircleX, IconPlayerPause, IconPlayerStop, IconProgress } from '@tabler/icons-react';
import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import type { RunTraceStatus, SpanStatus } from './lib/types';

export const SPAN_STATUS_LABEL: Record<SpanStatus, string> = {
  pending: 'Pending',
  running: 'Running',
  ok: 'OK',
  degraded: 'Degraded',
  error: 'Failed',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
};

export const RUN_STATUS_LABEL: Record<RunTraceStatus, string> = {
  idle: 'Not started',
  running: 'Running',
  paused: 'Paused',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  timed_out: 'Timed out',
};

const ICON = {
  pending: IconCircleDashed,
  running: IconProgress,
  ok: IconCircleCheck,
  degraded: IconAlertTriangle,
  error: IconCircleX,
  cancelled: IconPlayerStop,
  skipped: IconCircleMinus,
  paused: IconPlayerPause,
} as const;

const TONE = {
  pending: 'text-muted-foreground',
  running: 'text-ai',
  ok: 'text-success-strong',
  degraded: 'text-warning-strong',
  error: 'text-destructive-strong',
  cancelled: 'text-muted-foreground',
  skipped: 'text-muted-foreground',
  paused: 'text-warning-strong',
} as const;

type Tone = keyof typeof ICON;

function toneOfRun(status: RunTraceStatus): Tone {
  switch (status) {
    case 'idle':
      return 'pending';
    case 'completed':
      return 'ok';
    case 'failed':
    case 'timed_out':
      return 'error';
    case 'cancelled':
      return 'cancelled';
    case 'paused':
      return 'paused';
    default:
      return 'running';
  }
}

export function SpanStatusIcon({ status, className }: { status: SpanStatus; className?: string }) {
  const Icon = ICON[status];
  return <Icon aria-hidden className={cn('size-3.5 shrink-0', TONE[status], className)} />;
}

/** The run's status chip: icon + text. */
export function RunStatusChip({ status, className }: { status: RunTraceStatus; className?: string }) {
  const tone = toneOfRun(status);
  const Icon = ICON[tone];
  return (
    <Badge variant="outline" data-status={status} className={cn('gap-1', className)}>
      <Icon aria-hidden className={TONE[tone]} />
      {RUN_STATUS_LABEL[status]}
    </Badge>
  );
}
