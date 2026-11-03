'use client';

import { IconPlayerPlay } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { formatRecordingOffset } from '../activity-format';
import { useConsultationPlayer } from './player-context';

/**
 * AC-10 — seeks to a moment and starts playing. A moment with no audio (no recording, a missing part)
 * still shows its time, as text. `label` overrides the accessible name; `withWords` spells "Play from".
 */
export function PlayFromButton({ offsetMs, label, withWords = false }: { offsetMs: number; label?: string; withWords?: boolean }) {
  const player = useConsultationPlayer();
  const time = formatRecordingOffset(offsetMs);
  if (!player?.canPlayAt(offsetMs)) {
    return <span className="text-muted-foreground font-mono text-xs tabular-nums">{time}</span>;
  }
  return (
    <Button
      type="button"
      variant={withWords ? 'outline' : 'ghost'}
      size={withWords ? 'sm' : 'xs'}
      aria-label={label ?? `Play from ${time}`}
      className="font-mono tabular-nums"
      onClick={() => player.seek(offsetMs, { play: true })}
    >
      <IconPlayerPlay aria-hidden />
      {withWords ? `Play from ${time}` : time}
    </Button>
  );
}
