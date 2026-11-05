'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ConsultationStatus, EncounterBlock } from '@arcaai/types';
import { GatewayError } from '@/shared/api';
import { consultationKeys, getConsultationRecording, isRecordingExpired, isRecordingNotReady, useConsultationActivity, useConsultationRecording, useConsultationTranscript } from '../../../api';
import { offsetHasAudio, playerMoments, speechBars, speechSpans, speechSpansFromFeed, type PlayerMoment } from './recording-timeline';
import { createRecordingPlayback, type PlaybackState, type RecordingPlayback } from './recording-playback';

export type RecordingReadStatus = 'idle' | 'loading' | 'expired' | 'ready' | 'none' | 'forbidden' | 'error';

export interface ConsultationPlayerValue extends PlaybackState, Omit<RecordingPlayback, 'subscribe' | 'getState' | 'getPosition' | 'attach' | 'setRecording' | 'media'> {
  readStatus: RecordingReadStatus;
  readError: unknown;
  retryRead: () => void;
  encounters: readonly EncounterBlock[];
  consultationStatus: ConsultationStatus | undefined;
  codec: string | null;
  /** Memoised: `Waveform` redraws when this array changes, so it must not be rebuilt per render. */
  bars: number[];
  moments: readonly PlayerMoment[];
  canPlayAt: (offsetMs: number) => boolean;
}

const PlayerContext = createContext<ConsultationPlayerValue | null>(null);
const PositionContext = createContext<number>(0);

/** The player, or null outside one: a "Play from" outside a consultation screen stays plain text. */
export function useConsultationPlayer(): ConsultationPlayerValue | null {
  return useContext(PlayerContext);
}

/** Changes about four times a second while playing; kept apart so a timeline row does not re-render with it. */
export function usePlayerPosition(): number {
  return useContext(PositionContext);
}

function readStatusOf(query: { isSuccess: boolean; isError: boolean; error: unknown; fetchStatus: string }, playbackHasIt: boolean): RecordingReadStatus {
  if (query.isSuccess) return playbackHasIt ? 'ready' : 'loading';
  if (query.isError) {
    if (isRecordingNotReady(query.error)) return 'none';
    if (isRecordingExpired(query.error)) return 'expired';
    return query.error instanceof GatewayError && query.error.status === 403 ? 'forbidden' : 'error';
  }
  return query.fetchStatus === 'idle' ? 'idle' : 'loading';
}

/**
 * Owns the one `<audio>` of a consultation screen. It sits above the inspector, so playback carries on
 * whatever the inspector shows. The recording is read once, the first time the player shows (`active`):
 * the read hands out signed links and writes an audit row.
 */
export function ConsultationPlayerProvider({ consultationId, active, children }: { consultationId: string; active: boolean; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);

  const feed = useConsultationActivity(consultationId);
  const recording = useConsultationRecording(consultationId, { enabled: opened && feed.isSuccess });
  // Never fetches from here: this reads whatever pages the Transcript tab has loaded.
  const transcript = useConsultationTranscript(consultationId, { enabled: false });

  const [playback] = useState(() =>
    createRecordingPlayback(async () => {
      const fresh = await getConsultationRecording(consultationId, { resign: true });
      queryClient.setQueryData(consultationKeys.recording(consultationId), fresh);
      return fresh;
    }),
  );
  const state = useSyncExternalStore(playback.subscribe, playback.getState, playback.getState);
  const position = useSyncExternalStore(playback.subscribe, playback.getPosition, playback.getPosition);

  const audioRef = useRef<HTMLAudioElement>(null);
  useEffect(() => (audioRef.current ? playback.attach(audioRef.current) : undefined), [playback]);
  // Before paint, so the skeleton goes straight to the player. Until then the status stays "loading"
  // (`readStatusOf`), or Play would mount disabled and fade in.
  useLayoutEffect(() => {
    if (recording.data) playback.setRecording(recording.data);
  }, [playback, recording.data]);

  const entries = useMemo(() => (feed.data?.pages ?? []).flatMap((page) => page.items), [feed.data]);
  const feedSpans = useMemo(() => speechSpansFromFeed(entries), [entries]);
  const segments = useMemo(() => (transcript.data?.pages ?? []).flatMap((page) => page.items), [transcript.data]);
  const bars = useMemo(() => speechBars(speechSpans(segments, feedSpans), state.totalMs), [segments, feedSpans, state.totalMs]);
  const moments = useMemo(() => playerMoments(entries), [entries]);

  const refetchRecording = recording.refetch;
  const firstPage = feed.data?.pages[0];
  const value = useMemo<ConsultationPlayerValue>(
    () => ({
      ...state,
      play: playback.play,
      pause: playback.pause,
      toggle: playback.toggle,
      seek: playback.seek,
      skip: playback.skip,
      cycleRate: playback.cycleRate,
      retry: playback.retry,
      readStatus: readStatusOf(recording, state.parts.length === (recording.data?.parts.length ?? -1)),
      readError: recording.error,
      retryRead: () => void refetchRecording(),
      encounters: firstPage?.encounters ?? [],
      consultationStatus: firstPage?.status,
      codec: recording.data?.codec ?? null,
      bars,
      moments,
      canPlayAt: (offsetMs) => offsetHasAudio(state.parts, offsetMs, state.unavailable),
    }),
    [state, playback, recording, refetchRecording, firstPage, bars, moments],
  );

  return (
    <PlayerContext.Provider value={value}>
      <PositionContext.Provider value={position}>
        <audio
          ref={audioRef}
          preload="none"
          data-slot="consultation-audio"
          className="hidden"
          onLoadedMetadata={playback.media.onLoadedMetadata}
          onTimeUpdate={playback.media.onTimeUpdate}
          onEnded={playback.media.onEnded}
          onError={playback.media.onError}
          onPlay={playback.media.onPlay}
          onPause={playback.media.onPause}
          onPlaying={playback.media.onPlaying}
          onWaiting={playback.media.onWaiting}
          onCanPlay={playback.media.onCanPlay}
        />
        {children}
      </PositionContext.Provider>
    </PlayerContext.Provider>
  );
}
