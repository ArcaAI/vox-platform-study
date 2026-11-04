import type { ConsultationRecording, ConsultationRecordingPart } from '@arcaai/types';
import { isLinkExpired, nextPlayableIndex, partIndexAt, resolveSeek, sortParts, unavailableParts } from './recording-timeline';

/**
 * TASK-1143 AC-13 — one `<audio>` element playing a consultation's parts in sequence, on one clock.
 *
 * Not `AudioPlayerProvider` from `@arcaai/ui`: it models one `src` per item with `currentTime` as the
 * position, re-renders every animation frame, and sets `crossOrigin="anonymous"`, which a presigned
 * object-store link does not need and may refuse. Here the position is `part.startMs + currentTime`,
 * a new link is swapped in under a running position, and a part that cannot play is skipped.
 *
 * Nothing starts on its own: `audio.play()` runs only after a person pressed something, or to carry
 * on playback they started (the next part, or the same part with a new link).
 */

export const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;

export type PlayerNotice = { kind: 'resigning'; atMs: number } | { kind: 'resign_failed' } | { kind: 'skipped' };

export interface PlaybackState {
  parts: readonly ConsultationRecordingPart[];
  totalMs: number;
  unavailable: ReadonlySet<string>;
  playing: boolean;
  buffering: boolean;
  rate: number;
  notice: PlayerNotice | null;
}

const MEDIA_ERR_ABORTED = 1;
const NO_PARTS: ReadonlySet<string> = new Set();

export interface RecordingPlayback {
  subscribe: (listener: () => void) => () => void;
  getState: () => PlaybackState;
  getPosition: () => number;
  attach: (element: HTMLAudioElement) => () => void;
  setRecording: (recording: ConsultationRecording) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (offsetMs: number, options?: { play?: boolean }) => void;
  skip: (deltaMs: number) => void;
  cycleRate: () => void;
  /** Ask for new links, clearing what failed in this browser. Keeps the position. */
  retry: () => void;
  media: {
    onLoadedMetadata: () => void;
    onTimeUpdate: () => void;
    onEnded: () => void;
    onError: () => void;
    onPlay: () => void;
    onPause: () => void;
    onPlaying: () => void;
    onWaiting: () => void;
    onCanPlay: () => void;
  };
}

export function createRecordingPlayback(readFreshLinks: () => Promise<ConsultationRecording>): RecordingPlayback {
  const listeners = new Set<() => void>();
  let audio: HTMLAudioElement | null = null;
  let position = 0;
  let failed: ReadonlySet<string> = NO_PARTS;
  let state: PlaybackState = { parts: [], totalMs: 0, unavailable: NO_PARTS, playing: false, buffering: false, rate: 1, notice: null };
  /** The part whose link is in `audio.src`; -1 before anything was loaded. */
  let loadedIndex = -1;
  /** Where to land once the loaded part has metadata; while set, `timeupdate` says nothing true. */
  let pendingSeekSeconds: number | null = null;
  /** The part already given a new link since it last played, so a dead part cannot re-sign forever. */
  let resignedPartId: string | null = null;
  let resigning = false;
  let attached = false;

  const emit = () => listeners.forEach((listener) => listener());
  const update = (next: Partial<PlaybackState>) => {
    state = { ...state, ...next };
    emit();
  };
  const setPosition = (ms: number) => {
    position = ms;
    emit();
  };

  function applyRecording(recording: ConsultationRecording) {
    const parts = sortParts(recording.parts);
    const last = parts.at(-1);
    state = {
      ...state,
      parts,
      totalMs: Math.max(recording.totalMs, last ? last.startMs + last.durationMs : 0),
      unavailable: unavailableParts(parts, failed),
    };
  }

  function startAudio() {
    if (!audio) return;
    update({ playing: true });
    void Promise.resolve(audio.play()).catch((error: unknown) => {
      // A new load interrupting play() is normal, and a dead link also fires `error`, which handles it.
      if (error instanceof DOMException && error.name === 'NotAllowedError') update({ playing: false });
    });
  }

  function loadPart(index: number, localMs: number, autoplay: boolean, freshLink = false) {
    const part = state.parts[index];
    if (!audio || !part?.url) return;
    if (!freshLink && isLinkExpired(part, Date.now())) {
      if (autoplay) update({ playing: true });
      resign(part.audioRecordingId);
      return;
    }
    loadedIndex = index;
    pendingSeekSeconds = localMs / 1000;
    audio.src = part.url;
    audio.load();
    // Loading a new source resets the rate to the default one.
    audio.defaultPlaybackRate = state.rate;
    audio.playbackRate = state.rate;
    if (autoplay) startAudio();
  }

  function stopAt(ms: number, notice: PlayerNotice | null = state.notice) {
    audio?.pause();
    position = ms;
    update({ playing: false, buffering: false, notice });
  }

  /** Carry on after a part that cannot play, or has finished. */
  function moveOnFrom(index: number, skippedMissing: boolean) {
    const next = nextPlayableIndex(state.parts, index, state.unavailable);
    const skipped = skippedMissing || next > index + 1;
    const notice: PlayerNotice | null = skipped ? { kind: 'skipped' } : null;
    const part = state.parts[next];
    if (!part) {
      stopAt(state.totalMs, notice);
      return;
    }
    position = part.startMs;
    update({ notice });
    loadPart(next, 0, state.playing);
  }

  /** With new links in hand: from wherever the position is by now, which a seek may have moved. */
  function continueFromPosition() {
    const target = resolveSeek(state.parts, position, state.unavailable);
    const part = target ? state.parts[target.index] : undefined;
    if (!target || !part) {
      const inMissingPart = partIndexAt(state.parts, position) !== -1;
      stopAt(inMissingPart ? state.totalMs : position, inMissingPart ? { kind: 'skipped' } : null);
      return;
    }
    position = part.startMs + target.localMs;
    if (target.skippedMissing) update({ notice: { kind: 'skipped' } });
    loadPart(target.index, target.localMs, state.playing, true);
  }

  function resign(partId: string | null) {
    if (resigning) return;
    resigning = true;
    update({ notice: { kind: 'resigning', atMs: position } });
    readFreshLinks()
      .then((fresh) => {
        resigning = false;
        if (!attached) return;
        applyRecording(fresh);
        update({ notice: null });
        if (partId !== null) continueFromPosition();
      })
      .catch(() => {
        resigning = false;
        if (attached) update({ playing: false, buffering: false, notice: { kind: 'resign_failed' } });
      });
  }

  function seek(offsetMs: number, options: { play?: boolean } = {}) {
    const clamped = Math.min(Math.max(0, offsetMs), state.totalMs);
    const target = resolveSeek(state.parts, clamped, state.unavailable, clamped < position ? 'back' : 'forward');
    const part = target ? state.parts[target.index] : undefined;
    if (!target || !part) {
      stopAt(clamped);
      return;
    }
    position = part.startMs + target.localMs;
    if (resigning) {
      // The audio has no usable link yet. The position is what counts: playback continues from it.
      update({ playing: options.play ?? state.playing, notice: { kind: 'resigning', atMs: position } });
      return;
    }
    update({ notice: target.skippedMissing ? { kind: 'skipped' } : null });
    const isLoaded = target.index === loadedIndex;
    if (!(options.play ?? state.playing)) {
      // Paused: a seek loads nothing, so scrubbing never downloads audio.
      if (isLoaded) applyLocal(target.localMs);
      return;
    }
    if (isLoaded && !isLinkExpired(part, Date.now())) {
      applyLocal(target.localMs);
      startAudio();
    } else {
      loadPart(target.index, target.localMs, true);
    }
  }

  function applyLocal(localMs: number) {
    if (pendingSeekSeconds !== null) pendingSeekSeconds = localMs / 1000;
    else if (audio) audio.currentTime = localMs / 1000;
  }

  function play() {
    seek(position >= state.totalMs ? 0 : position, { play: true });
  }

  function pause() {
    audio?.pause();
    update({ playing: false, buffering: false });
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getState: () => state,
    getPosition: () => position,
    attach(element) {
      audio = element;
      attached = true;
      return () => {
        attached = false;
        element.pause();
        element.removeAttribute('src');
        audio = null;
        loadedIndex = -1;
        pendingSeekSeconds = null;
      };
    },
    setRecording(recording) {
      applyRecording(recording);
      emit();
    },
    play,
    pause,
    toggle: () => (state.playing ? pause() : play()),
    seek,
    skip: (deltaMs) => seek(position + deltaMs),
    cycleRate() {
      const rate = PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(state.rate as (typeof PLAYBACK_RATES)[number]) + 1) % PLAYBACK_RATES.length] ?? 1;
      if (audio) {
        audio.defaultPlaybackRate = rate;
        audio.playbackRate = rate;
      }
      update({ rate });
    },
    retry() {
      failed = NO_PARTS;
      resignedPartId = null;
      resign(state.parts[loadedIndex]?.audioRecordingId ?? null);
    },
    media: {
      onLoadedMetadata() {
        if (audio && pendingSeekSeconds !== null) audio.currentTime = pendingSeekSeconds;
        pendingSeekSeconds = null;
      },
      onTimeUpdate() {
        const part = state.parts[loadedIndex];
        if (!audio || !part || pendingSeekSeconds !== null) return;
        setPosition(part.startMs + Math.min(audio.currentTime * 1000, part.durationMs));
      },
      onEnded() {
        moveOnFrom(loadedIndex, false);
      },
      onError() {
        const code = audio?.error?.code;
        const part = state.parts[loadedIndex];
        if (!code || code === MEDIA_ERR_ABORTED || !part) return;
        if (resignedPartId !== part.audioRecordingId) {
          // An expired link and a dead one look the same from here: give it one new link.
          resignedPartId = part.audioRecordingId;
          resign(part.audioRecordingId);
          return;
        }
        failed = new Set([...failed, part.audioRecordingId]);
        state = { ...state, unavailable: unavailableParts(state.parts, failed) };
        moveOnFrom(loadedIndex, true);
      },
      onPlay() {
        if (!state.playing) update({ playing: true });
      },
      onPause() {
        // The element also pauses itself: before `ended`, and after `error` (measured in Chromium). Neither is
        // someone pausing, and `play()` below is what carries on. A pause from outside the page still counts.
        if (audio?.ended || audio?.error) return;
        if (state.playing) update({ playing: false, buffering: false });
      },
      onPlaying() {
        resignedPartId = null;
        if (state.buffering) update({ buffering: false });
      },
      onWaiting() {
        if (!state.buffering) update({ buffering: true });
      },
      onCanPlay() {
        if (state.buffering) update({ buffering: false });
      },
    },
  };
}
