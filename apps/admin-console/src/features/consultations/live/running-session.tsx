'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { IconRefresh } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { StatusDot } from '@arcaai/ui/components/metrics/status-dot';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card } from '@arcaai/ui/components/shadcn/card';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { cn } from '@arcaai/ui';
import { CONSULTATION_LIVE_STATUSES, type ConsultationLiveTranscriptCloseReason, type ConsultationStatus, type EncounterBlock } from '@arcaai/types';
import { isElevated, isTenantAdmin, useSession } from '@/shared/auth';
import { consultationKeys, useConsultationAttachments } from '../api';
import { guardrailKeys } from '../api/guardrail';
import { formatRecordingOffset } from '../components/activity/activity-format';
import { ATTACHMENT_STATUS, attachmentName } from '../components/activity/context/attachments-section';
import { useConsultationPlayer } from '../components/activity/player/player-context';
import { formatAge, formatClock, formatStateDuration } from './live-format';
import { attentionOf, type LiveRow } from './live-model';
import { useLiveAnnouncements } from './use-live-announcements';
import { useLiveMonitor, type UseLiveMonitorResult } from './use-live-monitor';
import { useLiveTranscript, type UseLiveTranscriptResult } from './use-live-transcript';
import { useNow } from './use-now';

export const RUNNING_FOOTER = 'Read-only. You cannot change this session from here. Items are decrypted for this view and the read is audited.';

/** How close to the end a reader counts as following the transcript. */
const FOLLOW_SLACK_PX = 32;

const STAGES = ['Opened', 'Recording', 'Stopped', 'Finalizing transcript', 'Summarizing', 'Awaiting review', 'Approved'] as const;
const RECORDING_STAGE = 1;

const CLOSED_TEXT: Record<ConsultationLiveTranscriptCloseReason, string> = {
  stopped: 'Recording stopped.',
  terminal: 'This session has ended.',
  not_recording: 'Recording has not started yet.',
};

export interface RunningSession {
  live: UseLiveMonitorResult;
  /** The live state of this consultation, newer than the feed's. Null until read, or once it has left the active set. */
  row: LiveRow | null;
  running: boolean;
  /** Whether the caller's roles are known, and so whether `running` can be relied on. */
  resolved: boolean;
  /** Lifecycle and processing moves heard since the feed was last read. Nothing else reaches the stream. */
  stateChanges: number;
  refresh: () => void;
  transcript: UseLiveTranscriptResult;
}

const isRunning = (status: string | undefined) => status === 'RECORDING' || status === 'PAUSED';

/**
 * The state of one consultation for an admin who has it open. It comes from the TENANT stream, filtered
 * to this consultation: the per-consultation lifecycle stream needs `consultation:session:write`, which
 * reading a session must not require. Only a super admin or tenant admin follows; others keep the plain screen.
 */
export function useRunningSession(consultationId: string, feedStatus: ConsultationStatus | undefined): RunningSession {
  const queryClient = useQueryClient();
  const session = useSession();
  const roles = session.data?.effectiveUser?.roles ?? session.data?.user?.roles;
  const canMonitor = isElevated(roles) || isTenantAdmin(roles);
  const tenantId = session.data?.effectiveTenantId ?? session.data?.workingTenantId ?? null;
  const active = (CONSULTATION_LIVE_STATUSES as readonly string[]).includes(feedStatus ?? '');

  const live = useLiveMonitor({ tenantId, enabled: canMonitor && active, focusId: consultationId });
  const row = live.rows.find((candidate) => candidate.id === consultationId) ?? null;

  // A list that does not name the session means it ended after the feed was read, unless the list was capped.
  const gone = live.joined && !row && !live.truncated;
  const running = canMonitor && active && !live.refusal && !gone && isRunning(row?.status ?? feedStatus);
  const transcript = useLiveTranscript({ consultationId, active: running });

  // A part becomes playable once it stops and its final transcript lands.
  const processing = row?.processing;
  const wasRunning = useRef(running);
  const wasProcessing = useRef(processing);
  useEffect(() => {
    const stopped = wasRunning.current && !running;
    const finalized = wasProcessing.current === 'FINALIZING_TRANSCRIPT' && processing !== 'FINALIZING_TRANSCRIPT';
    wasRunning.current = running;
    wasProcessing.current = processing;
    if (!stopped && !finalized) return;
    void queryClient.invalidateQueries({ queryKey: consultationKeys.recording(consultationId) });
    void queryClient.invalidateQueries({ queryKey: consultationKeys.transcript(consultationId) });
  }, [running, processing, queryClient, consultationId]);

  const refreshFeed = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: [...consultationKeys.root, 'activity', consultationId] });
    void queryClient.invalidateQueries({ queryKey: consultationKeys.attachments(consultationId) });
    void queryClient.invalidateQueries({ queryKey: guardrailKeys.notices(consultationId) });
  }, [queryClient, consultationId]);

  const [seenChanges, setSeenChanges] = useState(0);
  const { changes } = live;
  const refresh = useCallback(() => {
    setSeenChanges(changes);
    refreshFeed();
  }, [changes, refreshFeed]);

  // Ended while open: the feed read the status from before that, and the stream has nothing more to say.
  const hadRow = useRef(false);
  const hasRow = row !== null;
  useEffect(() => {
    if (hadRow.current && !hasRow) refresh();
    hadRow.current = hasRow;
  }, [hasRow, refresh]);

  return { live, row, running, resolved: !session.isPending, stateChanges: changes - seenChanges, refresh, transcript };
}

/**
 * Reading the feed again is audited and appends rows, so it waits for the person. Nothing moves until
 * then. Always offered: the stream carries state changes only, so notes and segments stored since the
 * last read reach no count, and no count does not mean nothing new. New rows land at the bottom of an
 * oldest-first list, hence the way there.
 */
export function FeedRefresh({ session, refreshing, onGoToLatest }: { session: RunningSession; refreshing: boolean; onGoToLatest: () => void }) {
  const { stateChanges } = session;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" aria-busy={refreshing || undefined} onClick={session.refresh}>
        {refreshing ? <Spinner /> : <IconRefresh aria-hidden />}
        Refresh
      </Button>
      <Button type="button" variant="ghost" size="sm" onClick={onGoToLatest}>
        Go to latest
      </Button>
      {stateChanges > 0 ? <span className="text-muted-foreground text-xs tabular-nums">{`${stateChanges} state ${stateChanges === 1 ? 'change' : 'changes'} since the last refresh`}</span> : null}
    </span>
  );
}

function StageTracker({ paused }: { paused: boolean }) {
  return (
    <ol aria-label="Session stages" className="flex flex-wrap gap-x-4 gap-y-1">
      {STAGES.map((stage, index) => {
        const current = index === RECORDING_STAGE;
        const done = index < RECORDING_STAGE;
        return (
          <li key={stage} aria-current={current ? 'step' : undefined} className={cn('flex items-center gap-1.5 text-xs', current ? 'font-medium' : 'text-muted-foreground')}>
            <span aria-hidden className={cn('size-2 rounded-full border', current || done ? 'border-foreground bg-foreground' : 'border-muted-foreground')} />
            {current && paused ? 'Paused' : stage}
          </li>
        );
      })}
    </ol>
  );
}

function RunningStrip({ session }: { session: RunningSession }) {
  const { live, row } = session;
  const now = useNow();
  const { connection } = live;
  const current = connection.status === 'open';
  const paused = row?.status === 'PAUSED';
  const attention = row ? attentionOf(row, now, live.silentAfterMs) : null;
  const silent = attention?.kind === 'silent' ? attention : null;
  const label = current ? 'Live' : connection.status === 'lost' ? 'Disconnected' : connection.status === 'reconnecting' ? 'Reconnecting' : 'Connecting';
  return (
    <Card role="region" aria-label="Live session" className="flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <StatusDot size="sm" colorRole={current ? 'success' : 'neutral'} pulse={current && !paused} label={label} />
        {row ? (
          <span className="tabular-nums">{`Encounter ${row.currentEncounterSeq} ${paused ? 'paused' : 'recording'} for ${formatStateDuration(now - Date.parse(row.stateSince))}`}</span>
        ) : null}
        {silent ? (
          <span className="text-warning-strong text-xs">No transcript for {formatAge(silent.silentForMs)}</span>
        ) : row?.lastSegmentAt && !paused ? (
          <span className="text-muted-foreground text-xs tabular-nums">Last transcript {formatAge(now - Date.parse(row.lastSegmentAt))} ago</span>
        ) : null}
        {current ? <span className="text-muted-foreground ml-auto text-xs tabular-nums">Updated {formatClock(now)}</span> : null}
      </div>
      {connection.status === 'lost' ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <p>Live updates stopped at {formatClock(connection.staleSince ?? now)}. This state may be out of date.</p>
          <Button type="button" variant="outline" size="sm" onClick={live.tryAgain}>
            Try again
          </Button>
        </div>
      ) : connection.status === 'reconnecting' ? (
        <p className="text-muted-foreground text-sm">
          State from {formatClock(connection.staleSince ?? now)} may be out of date. Attempt {connection.attempt}.
        </p>
      ) : null}
      <StageTracker paused={paused} />
    </Card>
  );
}

/** The polite region stays mounted after the strip goes, so "Recording stopped" is still said. */
export function RunningSessionStatus({ session }: { session: RunningSession }) {
  const now = useNow();
  const { row, live } = session;
  const silent = row !== null && attentionOf(row, now, live.silentAfterMs)?.kind === 'silent';
  const message = useLiveAnnouncements(live, silent ? 1 : 0, () => 'No transcript is arriving from this session');
  return (
    <>
      <p data-testid="running-announcer" role="status" aria-live="polite" className="sr-only">
        {message}
      </p>
      {session.running ? <RunningStrip session={session} /> : null}
    </>
  );
}

function SideCard({ title, className, children }: { title: string; className?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section role="region" aria-labelledby={id} className={cn('flex min-w-0 flex-col gap-2 p-3', className)}>
      <h2 id={id} className="text-sm font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

function TranscriptNotice({ transcript }: { transcript: UseLiveTranscriptResult }) {
  if (transcript.closedReason) return <p className="text-muted-foreground text-xs">{CLOSED_TEXT[transcript.closedReason]}</p>;
  if (transcript.status === 'lost') {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <p>The live transcript stopped.</p>
        <Button type="button" variant="outline" size="xs" onClick={transcript.tryAgain}>
          Reconnect
        </Button>
      </div>
    );
  }
  if (transcript.status === 'reconnecting') return <p className="text-muted-foreground text-xs">Reconnecting to the transcript. Attempt {transcript.attempt}.</p>;
  return null;
}

/**
 * OD-1 — shown from the moment the session view opens, with no control to hide it. The lines are not
 * announced (`aria-live="off"`): a screen reader user reads them at their own pace, and nothing here
 * moves the page. Only this pane scrolls, and only while the reader is at its end.
 */
function LiveTranscriptCard({ transcript }: { transcript: UseLiveTranscriptResult }) {
  const paneRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const lines = transcript.segments.length;

  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (following && pane) pane.scrollTop = pane.scrollHeight;
  }, [following, lines]);

  let body: ReactNode;
  if (lines > 0) {
    body = transcript.segments.map((segment) => (
      <div key={segment.id} className="grid grid-cols-[4rem_minmax(0,1fr)] gap-2 py-1 text-sm">
        <span className="text-muted-foreground truncate font-medium">{segment.speaker ?? 'Speaker'}</span>
        <span className="wrap-anywhere">{segment.text ?? <span className="text-muted-foreground">This line could not be read.</span>}</span>
      </div>
    ));
  } else if (transcript.status === 'connecting') {
    body = (
      <div role="status" aria-label="Loading the live transcript" className="flex flex-col gap-2 py-1">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-3/4" />
      </div>
    );
  } else {
    body = transcript.status === 'open' ? <p className="text-muted-foreground py-1 text-sm">Lines appear here once they are finalized.</p> : null;
  }

  return (
    <SideCard title="Live transcript" className="min-h-0 flex-1">
      <div
        ref={paneRef}
        data-testid="live-transcript-lines"
        role="group"
        aria-live="off"
        aria-label="Live transcript lines"
        tabIndex={0}
        onScroll={(event) => {
          const pane = event.currentTarget;
          setFollowing(pane.scrollHeight - pane.scrollTop - pane.clientHeight <= FOLLOW_SLACK_PX);
        }}
        className="focus-visible:ring-ring min-h-16 flex-1 overflow-y-auto rounded-sm focus-visible:ring-2 focus-visible:outline-none"
      >
        {body}
      </div>
      {following ? null : (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="self-start"
          onClick={() => {
            setFollowing(true);
            // This control goes away now, so focus moves to what it brought into view.
            paneRef.current?.focus();
          }}
        >
          Go to the latest line
        </Button>
      )}
      <TranscriptNotice transcript={transcript} />
    </SideCard>
  );
}

function RecordingPartsCard({ inProgressSeq }: { inProgressSeq: number | null }) {
  const player = useConsultationPlayer();
  const loading = player?.readStatus === 'loading' || player?.readStatus === 'idle';
  return (
    <SideCard title="Recording">
      {loading ? <Skeleton className="h-8 w-full" /> : null}
      <ul className="flex flex-col">
        {(player?.parts ?? []).map((part) => {
          const available = player?.canPlayAt(part.startMs) ?? false;
          return (
            <li key={part.audioRecordingId} className="flex items-center justify-between gap-2 border-b py-1 text-sm last:border-b-0">
              <span className="min-w-0 truncate tabular-nums">{`Encounter ${part.encounterSeq} · ${formatRecordingOffset(part.durationMs)}`}</span>
              {available ? (
                <Button type="button" variant="outline" size="xs" aria-label={`Play encounter ${part.encounterSeq}`} onClick={() => player?.seek(part.startMs, { play: true })}>
                  Play
                </Button>
              ) : (
                <span className="text-muted-foreground text-xs">Could not be loaded</span>
              )}
            </li>
          );
        })}
        {inProgressSeq !== null ? (
          <li className="flex items-center justify-between gap-2 py-1 text-sm">
            <span className="min-w-0 truncate">{`Encounter ${inProgressSeq} · in progress`}</span>
            <span className="text-muted-foreground text-xs">Playable after it stops</span>
          </li>
        ) : null}
      </ul>
    </SideCard>
  );
}

function AttachmentsCard({ consultationId }: { consultationId: string }) {
  const attachments = useConsultationAttachments(consultationId);
  const files = (attachments.data ?? []).filter((file) => file.purpose === 'attachment');
  return (
    <SideCard title="Attachments">
      {attachments.isPending ? <Skeleton className="h-8 w-full" /> : null}
      {attachments.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p className="text-muted-foreground">{'Couldn’t load the attachments.'}</p>
          <Button type="button" variant="outline" size="xs" onClick={() => void attachments.refetch()}>
            Try again
          </Button>
        </div>
      ) : null}
      {attachments.isSuccess && files.length === 0 ? <p className="text-muted-foreground text-sm">None when last checked</p> : null}
      {files.length > 0 ? (
        <ul className="flex flex-col">
          {files.map((file) => (
            <li key={file.attachmentId} className="flex items-center justify-between gap-2 border-b py-1 text-sm last:border-b-0">
              <span className="min-w-0 truncate">{attachmentName(file)}</span>
              <StatusBadge label={ATTACHMENT_STATUS[file.status].label} colorRole={ATTACHMENT_STATUS[file.status].role} />
            </li>
          ))}
        </ul>
      ) : null}
    </SideCard>
  );
}

/** The inspector's Transcript tab while a session runs: the transcript takes the room, the parts and files sit under it. */
export function RunningSessionSide({ consultationId, session, encounters }: { consultationId: string; session: RunningSession; encounters: readonly EncounterBlock[] }) {
  return (
    <div data-slot="running-session-side" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <LiveTranscriptCard transcript={session.transcript} />
      <div className="flex max-h-[40%] shrink-0 flex-col divide-y overflow-y-auto border-t">
        <RecordingPartsCard inProgressSeq={session.row?.currentEncounterSeq ?? encounters.at(-1)?.seq ?? null} />
        <AttachmentsCard consultationId={consultationId} />
      </div>
    </div>
  );
}
