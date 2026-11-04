'use client';

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { IconChevronRight, IconMicrophoneOff, IconSearchOff } from '@tabler/icons-react';
import type { ConsultationTranscriptSegment, EncounterBlock } from '@arcaai/types';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@arcaai/ui/components/shadcn/collapsible';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { cn } from '@arcaai/ui';
import { EmptyState } from '@/shared/state/empty-state';
import { ErrorState } from '@/shared/state/error-state';
import { useConsultationTranscript } from '../../api';
import { DetailList } from './activity-detail';
import { formatClockTime, formatGap, formatRecordingOffset, recordingFormatLabel } from './activity-format';
import { PlayFromButton } from './player/play-from-button';
import { useConsultationPlayer, usePlayerPosition, type ConsultationPlayerValue } from './player/player-context';
import { encounterStarts } from './player/recording-timeline';

/** Room left above the current line when the pane follows playback, so the line before it stays readable. */
const FOLLOW_MARGIN_PX = 80;

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * The line that started latest by this position; none before the first one. Not the last such line in
 * the list: segments come in capture groups, one microphone's after another's, so offsets interleave.
 */
function currentSegmentAt(segments: readonly ConsultationTranscriptSegment[], positionMs: number): ConsultationTranscriptSegment | null {
  let current: ConsultationTranscriptSegment | null = null;
  for (const segment of segments) {
    if (segment.offsetMs <= positionMs && (!current || segment.offsetMs >= current.offsetMs)) current = segment;
  }
  return current;
}

function encounterHeading(seq: number | null, encounters: readonly EncounterBlock[]): string {
  if (seq === null) return 'No encounter';
  const block = encounters.find((candidate) => candidate.seq === seq);
  if (!block) return `Encounter ${seq}`;
  const previous = encounters.find((candidate) => candidate.seq === seq - 1);
  const end = block.endedAt ? `–${formatClockTime(block.endedAt)}` : '';
  const away = previous?.gapAfter ? ` · away ${formatGap(previous.gapAfter.durationMs)} before` : '';
  return `Encounter ${seq} · ${formatClockTime(block.startedAt)}${end}${away}`;
}

const LINE_CLASS =
  'grid w-full grid-cols-[3rem_4.5rem_minmax(0,1fr)] items-baseline gap-2 border-l-2 border-l-transparent px-3 py-2 text-left text-sm aria-[current=true]:border-l-primary aria-[current=true]:bg-accent/50';

const TranscriptLine = memo(function TranscriptLine({
  segment,
  isCurrent,
  canPlay,
  noAudio,
  onPlay,
}: {
  segment: ConsultationTranscriptSegment;
  isCurrent: boolean;
  canPlay: boolean;
  /** A recording exists, but not for this moment. */
  noAudio: boolean;
  onPlay: (offsetMs: number) => void;
}) {
  const body = (
    <>
      <span className="text-muted-foreground font-mono text-xs tabular-nums">{formatRecordingOffset(segment.offsetMs)}</span>
      <span className="truncate font-medium">{segment.speaker}</span>
      <span className="min-w-0 wrap-anywhere">
        {segment.text ?? <span className="text-muted-foreground">This line could not be read.</span>}
        {noAudio ? (
          <Badge variant="outline" className="ml-2 align-baseline">
            No audio
          </Badge>
        ) : null}
      </span>
    </>
  );
  const shared = { 'data-slot': 'transcript-line', 'data-segment-id': segment.id, 'aria-current': isCurrent ? ('true' as const) : undefined };
  return canPlay ? (
    <button
      type="button"
      {...shared}
      className={cn(LINE_CLASS, 'hover:bg-accent focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset')}
      onClick={() => onPlay(segment.offsetMs)}
    >
      {body}
    </button>
  ) : (
    <div {...shared} className={LINE_CLASS}>
      {body}
    </div>
  );
});

function TranscriptSkeleton() {
  return (
    <div role="status" aria-label="Loading the transcript" className="flex flex-col gap-3 p-3">
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="grid grid-cols-[3rem_4.5rem_minmax(0,1fr)] gap-2">
          <Skeleton className="h-4 w-10" />
          <Skeleton className="h-4 w-14" />
          <Skeleton className="h-4 w-full" />
        </div>
      ))}
    </div>
  );
}

function SideCard({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section role="region" aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="text-sm font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

function RecordingMoments({ player }: { player: ConsultationPlayerValue }) {
  const starts = encounterStarts(player.parts).filter((_, index) => index > 0);
  const startOffsets = new Set(starts.map((start) => start.startMs));
  const moments = [
    // A recording start where an encounter starts says the same thing as the encounter's own row.
    ...player.moments.filter((moment) => moment.marker || !startOffsets.has(moment.offsetMs)),
    ...starts.map((start) => ({ id: `encounter:${start.seq}`, offsetMs: start.startMs, label: `Encounter ${start.seq} starts` })),
  ]
    .filter((moment) => player.canPlayAt(moment.offsetMs))
    .sort((a, b) => a.offsetMs - b.offsetMs);
  if (moments.length === 0) return null;
  return (
    <SideCard title="In this recording">
      <ul className="flex flex-col gap-1">
        {moments.map((moment) => (
          <li key={moment.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0 truncate">{moment.label}</span>
            <PlayFromButton offsetMs={moment.offsetMs} />
          </li>
        ))}
      </ul>
    </SideCard>
  );
}

function RecordingFacts({ player }: { player: ConsultationPlayerValue }) {
  const oneEach = encounterStarts(player.parts).length === player.parts.length;
  return (
    <SideCard title="Recording">
      <DetailList
        rows={[
          ['Length', formatRecordingOffset(player.totalMs)],
          ['Parts', `${player.parts.length}${oneEach && player.parts.length > 1 ? ', one per encounter' : ''}`],
          ['Format', recordingFormatLabel(player.codec)],
        ]}
      />
    </SideCard>
  );
}

/** The moments and the facts of the recording, folded under the transcript so the lines keep the room. */
function RecordingDetails({ player }: { player: ConsultationPlayerValue }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="shrink-0 border-t">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="m-1">
          <IconChevronRight aria-hidden className={open ? 'rotate-90 transition-transform motion-reduce:transition-none' : 'transition-transform motion-reduce:transition-none'} />
          About this recording
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex max-h-48 flex-col gap-3 overflow-y-auto px-3 pb-3">
        <RecordingMoments player={player} />
        <RecordingFacts player={player} />
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * AC-14 — the transcript on the recording's clock. The text is encrypted at rest, so search runs in
 * the browser over the pages read so far. Pages load on demand, or when playback moves past them, and
 * "Follow playback" moves this pane only: it sets the pane's own scroll position, never the page's.
 */
export function RecordingTab({
  consultationId,
  encounters,
  active = true,
}: {
  consultationId: string;
  encounters: readonly EncounterBlock[];
  /** False while a row's detail covers this tab: playback moving on must not read pages nobody can see. */
  active?: boolean;
}) {
  const player = useConsultationPlayer();
  const positionMs = usePlayerPosition();
  const transcript = useConsultationTranscript(consultationId);
  const [query, setQuery] = useState('');
  const [follow, setFollow] = useState(true);
  const searchId = useId();
  const paneRef = useRef<HTMLDivElement>(null);

  const segments = useMemo(
    () => (transcript.data?.pages ?? []).flatMap((page) => page.items).filter((segment) => !segment.crossMicDuplicate),
    [transcript.data],
  );
  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => (needle ? segments.filter((segment) => segment.text?.toLowerCase().includes(needle)) : segments), [segments, needle]);
  const loadedUntil = segments.reduce((end, segment) => Math.max(end, segment.offsetMs + segment.durationMs), 0);
  const currentId = currentSegmentAt(segments, positionMs)?.id ?? null;

  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = transcript;
  const hasRead = segments.length > 0;
  useEffect(() => {
    if (active && hasRead && hasNextPage && !isFetchingNextPage && !isFetchNextPageError && positionMs >= loadedUntil) void fetchNextPage();
  }, [active, hasRead, hasNextPage, isFetchingNextPage, isFetchNextPageError, positionMs, loadedUntil, fetchNextPage]);

  useEffect(() => {
    const pane = paneRef.current;
    if (!follow || !pane || !currentId) return;
    const line = pane.querySelector<HTMLElement>(`[data-segment-id="${CSS.escape(currentId)}"]`);
    if (line) pane.scrollTop = Math.max(0, line.offsetTop - FOLLOW_MARGIN_PX);
  }, [follow, currentId]);

  const ready = player?.readStatus === 'ready';
  const seek = player?.seek;
  const onPlay = useCallback((offsetMs: number) => seek?.(offsetMs, { play: true }), [seek]);

  let lines: React.ReactNode;
  if (transcript.isPending) {
    lines = <TranscriptSkeleton />;
  } else if (transcript.isError) {
    lines = <ErrorState title={'Couldn’t load the transcript'} error={transcript.error} onRetry={() => void transcript.refetch()} />;
  } else if (segments.length === 0) {
    lines = <EmptyState icon={IconMicrophoneOff} title="No transcript yet" description="Lines appear here once they are finalized." />;
  } else if (shown.length === 0) {
    lines = (
      <EmptyState
        icon={IconSearchOff}
        title="No line matches this search"
        description={hasNextPage ? 'More of the transcript has not been read yet. Load more segments to search further.' : 'Try other words.'}
      />
    );
  } else {
    let lastSeq: number | null | undefined;
    lines = shown.map((segment) => {
      const heading = segment.encounterSeq !== lastSeq;
      lastSeq = segment.encounterSeq;
      const canPlay = ready && (player?.canPlayAt(segment.offsetMs) ?? false);
      return (
        <div key={segment.id}>
          {heading ? <h3 className="text-muted-foreground px-3 pt-3 pb-1 text-xs font-medium">{encounterHeading(segment.encounterSeq, encounters)}</h3> : null}
          <TranscriptLine segment={segment} isCurrent={segment.id === currentId} canPlay={canPlay} noAudio={ready && !canPlay} onPlay={onPlay} />
        </div>
      );
    });
  }

  const count = needle
    ? plural(shown.length, 'matching segment')
    : hasNextPage
      ? `${segments.length}+ segments`
      : plural(segments.length, 'segment');

  return (
    <section aria-label="Transcript" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b p-2">
        <label htmlFor={searchId} className="text-muted-foreground text-xs">
          Search
        </label>
        <Input
          id={searchId}
          type="search"
          aria-label="Search transcript"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-8 min-w-40 flex-1"
        />
        <Button type="button" size="sm" variant={follow ? 'secondary' : 'outline'} aria-pressed={follow} onClick={() => setFollow(!follow)}>
          Follow playback
        </Button>
        <span role="status" className="text-muted-foreground text-xs tabular-nums">
          {count}
        </span>
      </div>
      <div
        ref={paneRef}
        data-testid="transcript-pane"
        role="group"
        tabIndex={0}
        aria-label="Transcript lines"
        className="focus-visible:ring-ring relative min-h-0 flex-1 overflow-y-auto focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
      >
        {lines}
        {hasNextPage && !transcript.isError ? (
          <div className="flex flex-col items-center gap-1 p-3">
            {needle ? <p className="text-muted-foreground text-xs">{`Searching the ${plural(segments.length, 'segment')} read so far.`}</p> : null}
            <Button type="button" variant="outline" size="sm" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
              {isFetchingNextPage ? <Spinner /> : null}
              Load more segments
            </Button>
          </div>
        ) : null}
      </div>
      {player && ready ? <RecordingDetails player={player} /> : null}
    </section>
  );
}
