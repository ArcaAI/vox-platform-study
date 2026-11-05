'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { IconPlayerPause, IconPlayerPlay } from '@tabler/icons-react';
import { useTheme } from 'next-themes';
import { Waveform } from '@arcaai/ui/components/elevenlabs/waveform';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { ButtonGroup } from '@arcaai/ui/components/shadcn/button-group';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Slider } from '@arcaai/ui/components/shadcn/slider';
import { cn } from '@arcaai/ui';
import { ErrorBanner } from '@/shared/state/error-state';
import { formatClockTime, formatRecordingOffset } from '../activity-format';
import { encounterStarts, partIndexAt, spokenAt, trackMarkers } from './recording-timeline';
import type { PlayerNotice } from './recording-playback';
import { useConsultationPlayer, usePlayerPosition, type ConsultationPlayerValue } from './player-context';

const SKIP_MS = 10_000;

/** While playing, a focused slider says its value this often: every second would talk over the recording. */
const SPOKEN_STEP_MS = 15_000;

function noticeText(notice: PlayerNotice | null): string {
  switch (notice?.kind) {
    case 'resigning':
      return `Getting a new link. Playback continues from ${formatRecordingOffset(notice.atMs)}.`;
    case 'resign_failed':
      return 'Couldn’t get a new link for this recording.';
    case 'skipped':
      return 'Playback skipped a part that could not be loaded.';
    default:
      return '';
  }
}

function listOfEncounters(seqs: readonly number[]): string {
  if (seqs.length === 1) return `encounter ${seqs[0]}`;
  return `encounters ${seqs.slice(0, -1).join(', ')} and ${seqs.at(-1)}`;
}

function encounterWindow(player: ConsultationPlayerValue, seq: number): string {
  const block = player.encounters.find((candidate) => candidate.seq === seq);
  if (!block) return `Encounter ${seq}`;
  const end = block.endedAt ? `–${formatClockTime(block.endedAt)}` : '';
  return `Encounter ${seq} · ${formatClockTime(block.startedAt)}${end}`;
}

/**
 * Radix names the thumb, the element with `role="slider"`, from the thumb's own props, and `Slider`
 * from `@arcaai/ui` does not pass any to it. So the name and the spoken value are set on the element.
 * While `moving` on its own, the spoken value holds until it has moved a step; the thumb still moves.
 */
function useSliderThumbName(rootRef: React.RefObject<HTMLDivElement | null>, name: string, shownMs: number, moving: boolean, textAt: (ms: number) => string) {
  const spokenMs = useRef(shownMs);
  useLayoutEffect(() => {
    if (!moving || Math.abs(shownMs - spokenMs.current) >= SPOKEN_STEP_MS) spokenMs.current = shownMs;
    const thumb = rootRef.current?.querySelector('[role="slider"]');
    thumb?.setAttribute('aria-label', name);
    thumb?.setAttribute('aria-valuenow', String(Math.floor(spokenMs.current / 1000)));
    thumb?.setAttribute('aria-valuetext', textAt(spokenMs.current));
  });
}

/** The element's width, once it has been measured. */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const observer = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** OD-5 — the Radix slider is the seek control. Behind it, bars computed from segment timing: never decoded audio. */
function SeekTrack({ player, positionMs }: { player: ConsultationPlayerValue; positionMs: number }) {
  const { resolvedTheme } = useTheme();
  const [scrubSeconds, setScrubSeconds] = useState<number | null>(null);
  const shownMs = scrubSeconds !== null ? scrubSeconds * 1000 : positionMs;
  const valueTextAt = (ms: number) => {
    const part = player.parts[partIndexAt(player.parts, Math.min(ms, player.totalMs - 1))];
    return `${formatRecordingOffset(ms)} of ${formatRecordingOffset(player.totalMs)}${part ? `, encounter ${part.encounterSeq}` : ''}`;
  };
  const rootRef = useRef<HTMLDivElement>(null);
  useSliderThumbName(rootRef, 'Seek in recording', shownMs, player.playing && scrubSeconds === null, valueTextAt);
  const markersRef = useRef<HTMLDivElement>(null);
  const markersWidth = useWidth(markersRef);
  const markers = trackMarkers(
    player.moments.filter((moment) => moment.marker && player.canPlayAt(moment.offsetMs)),
    player.totalMs,
    markersWidth,
  );
  const percent = (ms: number) => (player.totalMs > 0 ? (ms / player.totalMs) * 100 : 0);
  // A canvas keeps the colours it was drawn with, so a theme change has to redraw it.
  const barProps = { data: player.bars, barWidth: 2, barGap: 1, barHeight: 2, barRadius: 1, fadeEdges: false, height: '100%' };

  return (
    <div className="flex flex-col gap-1">
      <div ref={markersRef} data-slot="player-markers" className="pointer-coarse:h-8 relative h-6 [--marker-half:0.75rem] pointer-coarse:[--marker-half:1rem]">
        {markers.map((marker) => (
          <button
            key={marker.id}
            type="button"
            data-tone={marker.warn ? 'warn' : undefined}
            aria-label={`${marker.label}, ${formatRecordingOffset(marker.offsetMs)}`}
            title={`${marker.label}, ${formatRecordingOffset(marker.offsetMs)}`}
            // Centred on its moment, but held inside the track at either end.
            style={{ left: `clamp(var(--marker-half), ${percent(marker.offsetMs)}%, calc(100% - var(--marker-half)))` }}
            className="pointer-coarse:size-8 focus-visible:ring-ring absolute top-0 flex size-6 -translate-x-1/2 items-center justify-center rounded-sm focus-visible:ring-2 focus-visible:outline-none"
            onClick={() => player.seek(marker.offsetMs)}
          >
            <span aria-hidden className={cn('size-2 rotate-45', marker.warn ? 'bg-warning' : 'bg-foreground')} />
          </button>
        ))}
      </div>
      <div className="relative h-10">
        <div data-slot="speech-track" aria-hidden="true" className="absolute inset-0 overflow-hidden rounded-sm">
          <Waveform key={`base-${resolvedTheme}`} {...barProps} className="absolute inset-0 [--foreground:var(--muted-foreground)]" />
          <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - percent(shownMs)}% 0 0)` }}>
            <Waveform key={`played-${resolvedTheme}`} {...barProps} className="absolute inset-0" />
          </div>
          {player.parts.map((candidate, index) => {
            const missing = player.unavailable.has(candidate.audioRecordingId);
            if (!missing && index === 0) return null;
            return (
              <span
                key={candidate.audioRecordingId}
                data-missing={missing || undefined}
                style={{ left: `${percent(candidate.startMs)}%`, width: missing ? `${percent(candidate.durationMs)}%` : undefined }}
                className={cn('absolute inset-y-0', missing ? 'bg-warning/20 border-warning border-x border-dashed' : 'border-border border-l border-dashed')}
              />
            );
          })}
        </div>
        <Slider
          ref={rootRef}
          value={[Math.floor(shownMs / 1000)]}
          min={0}
          max={Math.ceil(player.totalMs / 1000)}
          step={1}
          className="absolute inset-0 h-full [&_[data-slot=slider-range]]:bg-transparent [&_[data-slot=slider-thumb]]:bg-foreground [&_[data-slot=slider-thumb]]:border-foreground [&_[data-slot=slider-thumb]]:h-10 [&_[data-slot=slider-thumb]]:w-1.5 [&_[data-slot=slider-thumb]]:rounded-sm [&_[data-slot=slider-track]]:bg-transparent"
          onValueChange={([seconds]) => setScrubSeconds(seconds ?? 0)}
          onValueCommit={([seconds]) => {
            setScrubSeconds(null);
            player.seek((seconds ?? 0) * 1000);
          }}
          onKeyDown={(event) => {
            if (event.key === ' ') {
              event.preventDefault();
              player.toggle();
            }
          }}
        />
      </div>
      <div className="text-muted-foreground flex text-xs">
        {player.parts.map((candidate) => {
          const missing = player.unavailable.has(candidate.audioRecordingId);
          return (
            <span key={candidate.audioRecordingId} className={cn('min-w-0 truncate pr-2', missing && 'text-warning-strong')} style={{ flex: `${candidate.durationMs} 1 0` }}>
              {missing ? `Encounter ${candidate.encounterSeq} audio could not be loaded` : encounterWindow(player, candidate.encounterSeq)}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function PlayerControls({ player, positionMs }: { player: ConsultationPlayerValue; positionMs: number }) {
  const encounters = encounterStarts(player.parts);
  const part = player.parts[partIndexAt(player.parts, positionMs)];
  const spoken = spokenAt(player.parts, player.encounters, positionMs);
  const canPlay = player.parts.some((candidate) => !player.unavailable.has(candidate.audioRecordingId));
  const resigning = player.notice?.kind === 'resigning';
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" disabled={!canPlay || resigning} aria-busy={player.buffering || undefined} onClick={player.toggle}>
        {player.playing ? <IconPlayerPause aria-hidden /> : <IconPlayerPlay aria-hidden />}
        {player.playing ? 'Pause' : 'Play'}
      </Button>
      <Button type="button" variant="outline" size="sm" aria-label="−10 s, back 10 seconds" onClick={() => player.skip(-SKIP_MS)}>
        {'−10 s'}
      </Button>
      <Button type="button" variant="outline" size="sm" aria-label="+10 s, forward 10 seconds" onClick={() => player.skip(SKIP_MS)}>
        +10 s
      </Button>
      <Button type="button" variant="outline" size="sm" aria-label={`Playback speed ${player.rate}×`} onClick={player.cycleRate}>
        {player.rate}×
      </Button>
      <span className="font-mono text-sm tabular-nums">
        <span>{formatRecordingOffset(positionMs)}</span>{' '}
        <span className="text-muted-foreground">
          <span aria-hidden>/ </span>
          <span className="sr-only">of </span>
          <span>{formatRecordingOffset(player.totalMs)}</span>
        </span>
      </span>
      {part ? (
        <span className="text-muted-foreground text-xs">
          Encounter {part.encounterSeq}
          {spoken ? ` · spoken at ${formatClockTime(spoken)}` : ''}
        </span>
      ) : null}
      {encounters.length > 1 ? (
        <ButtonGroup aria-label="Jump to encounter" className="ml-auto max-w-full overflow-x-auto">
          {encounters.map((encounter) => {
            const current = part?.encounterSeq === encounter.seq;
            return (
              <Button
                key={encounter.seq}
                type="button"
                size="sm"
                variant={current ? 'secondary' : 'outline'}
                aria-pressed={current}
                onClick={() => player.seek(encounter.startMs)}
              >
                Encounter {encounter.seq}
              </Button>
            );
          })}
        </ButtonGroup>
      ) : null}
    </div>
  );
}

function PlayerMessage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label="Consultation recording" data-slot="consultation-player" className="bg-card flex flex-col gap-0.5 rounded-md border px-4 py-3">
      <h2 className="text-sm font-medium">{title}</h2>
      <p className="text-muted-foreground text-sm">{children}</p>
    </section>
  );
}

function PlayerSkeleton() {
  return (
    <div role="status" aria-label="Loading the recording" data-slot="consultation-player" className="bg-card flex flex-col gap-2 rounded-md border p-3">
      <div className="flex items-center gap-2">
        <Skeleton className="h-7 w-20" />
        <Skeleton className="h-7 w-14" />
        <Skeleton className="h-7 w-14" />
        <Skeleton className="h-4 w-24" />
      </div>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-3 w-48" />
    </div>
  );
}

/**
 * AC-10, AC-13 — the recording of one consultation. The audio itself lives in
 * `ConsultationPlayerProvider`, so hiding this does not stop playback.
 */
export function ConsultationPlayer() {
  const player = useConsultationPlayer();
  const positionMs = usePlayerPosition();
  if (!player) return null;

  switch (player.readStatus) {
    case 'idle':
    case 'loading':
      return <PlayerSkeleton />;
    case 'none':
      return player.consultationStatus === 'RECORDING' || player.consultationStatus === 'PAUSED' || player.consultationStatus === 'OPEN' ? (
        <PlayerMessage title="The recording isn’t available yet">A part can be played after the doctor stops recording it.</PlayerMessage>
      ) : (
        <PlayerMessage title="No recording for this consultation">Nothing was recorded. The transcript and notes may still have been added by hand.</PlayerMessage>
      );
    case 'expired':
      return <PlayerMessage title="The recording has expired">This audio passed your organisation’s retention period and was deleted. The transcript and notes are still here.</PlayerMessage>;
    case 'forbidden':
      return (
        <PlayerMessage title="You don’t have access to recordings">Your role can read this consultation’s record but not play its audio. Ask a tenant admin for access.</PlayerMessage>
      );
    case 'error':
      return <ErrorBanner error={player.readError} onRetry={player.retryRead} />;
    default:
  }

  const missingSeqs = [...new Set(player.parts.filter((part) => player.unavailable.has(part.audioRecordingId)).map((part) => part.encounterSeq))];
  const canRetry = missingSeqs.length > 0 || player.notice?.kind === 'resign_failed';
  return (
    <section aria-label="Consultation recording" data-slot="consultation-player" className="bg-card flex flex-col gap-2 rounded-md border p-3">
      <PlayerControls player={player} positionMs={positionMs} />
      <SeekTrack player={player} positionMs={positionMs} />
      {missingSeqs.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          {`The transcript of ${listOfEncounters(missingSeqs)} can still be read. Playback skips ${missingSeqs.length === 1 ? 'this part' : 'these parts'}.`}
        </p>
      ) : null}
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <p>Playback is logged against your account.</p>
        <p role="status" data-testid="player-status">
          {noticeText(player.notice)}
        </p>
        {canRetry ? (
          <Button type="button" variant="outline" size="xs" onClick={player.retry}>
            Try again
          </Button>
        ) : null}
      </div>
    </section>
  );
}
