'use client';

/**
 * TASK-1114 AC-12 — a polite live region for the run's STATE only (started, paused, completed,
 * failed, cancelled, reconnecting). Tokens and log rows are never announced. While paused the
 * region holds its last message; resuming announces the latest state once.
 */
import { IconVolume, IconVolumeOff } from '@tabler/icons-react';
import { useState } from 'react';
import { cn } from '@arcaai/ui';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { formatMs } from './lib/format';
import type { RunTrace } from './lib/types';

export type RunConnectionState = 'live' | 'reconnecting' | 'closed';

export interface RunStateAnnouncerProps {
  trace: RunTrace | null;
  connection?: RunConnectionState;
  /** Render the Pause control (default true). Off while there is no run, so nothing invisible takes focus. */
  showPause?: boolean;
  className?: string;
}

export function runStateMessage(trace: RunTrace | null, connection?: RunConnectionState): string {
  if (!trace) return '';
  if (connection === 'reconnecting' && (trace.status === 'running' || trace.status === 'paused')) return 'Live stream interrupted. Reconnecting.';
  switch (trace.status) {
    case 'idle':
      return '';
    case 'running':
      return 'Run started';
    case 'paused':
      return 'Run paused for review';
    case 'completed':
      return trace.durationMs !== undefined ? `Run completed in ${formatMs(trace.durationMs)}` : 'Run completed';
    case 'failed':
      return trace.error?.code ? `Run failed: ${trace.error.code}` : 'Run failed';
    case 'timed_out':
      return 'Run timed out';
    case 'cancelled':
      return 'Run cancelled';
  }
}

export function RunStateAnnouncer({ trace, connection, showPause = true, className }: RunStateAnnouncerProps) {
  const message = runStateMessage(trace, connection);
  const [paused, setPaused] = useState(false);
  const [spoken, setSpoken] = useState<string | null>(null);
  // Derived during render (not in an effect): a change of state is announced once, unless paused.
  if (!paused && message !== spoken) setSpoken(message);

  return (
    <div data-slot="run-state-announcer" className={cn('flex items-center', className)}>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {spoken ?? ''}
      </div>
      {showPause ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-pressed={paused}
          aria-label="Pause announcements"
          title={paused ? 'Announcements paused' : 'Pause announcements'}
          onClick={() => setPaused((value) => !value)}
        >
          {paused ? <IconVolumeOff aria-hidden /> : <IconVolume aria-hidden />}
        </Button>
      ) : null}
    </div>
  );
}
