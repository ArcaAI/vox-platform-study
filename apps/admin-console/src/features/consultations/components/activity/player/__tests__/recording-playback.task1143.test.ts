/**
 * TASK-1143 AC-13 — playing intent belongs to the person, not to the audio element. The fake fires
 * events in the order Chromium was measured to use (2026-11-04):
 *
 *   a part ends:     `pause` (ended = true), then `ended`
 *   a link is dead:  `error`, then `pause` (error set), unless the error handler already loaded a new source
 */
import { describe, expect, it } from 'vitest';
import type { ConsultationRecording, ConsultationRecordingPart } from '@arcaai/types';
import { createRecordingPlayback, type RecordingPlayback } from '../recording-playback';

const FUTURE = '2099-01-01T00:00:00.000Z';

const part = (id: string, startMs: number, durationMs = 10_000): ConsultationRecordingPart => ({
  audioRecordingId: id,
  encounterSeq: 1,
  startMs,
  durationMs,
  url: `https://blob.test/${id}`,
  expiresAt: FUTURE,
});

const RECORDING: ConsultationRecording = {
  contextItemId: 'rec-1',
  versionNumber: 1,
  codec: 'opus',
  totalMs: 30_000,
  parts: [part('a', 0), part('b', 10_000), part('c', 20_000)],
};

class FakeAudio {
  src = '';
  paused = true;
  ended = false;
  error: { code: number } | null = null;
  currentTime = 0;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  plays: string[] = [];
  media: RecordingPlayback['media'] | null = null;

  load() {
    this.paused = true;
    this.ended = false;
    this.error = null;
  }

  play() {
    this.paused = false;
    this.plays.push(this.src);
    return Promise.resolve();
  }

  pause() {
    if (this.paused) return;
    this.paused = true;
    this.media?.onPause();
  }

  removeAttribute() {
    this.src = '';
  }

  reachEnd() {
    this.paused = true;
    this.ended = true;
    this.media?.onPause();
    this.media?.onEnded();
  }

  failLink() {
    const failedSrc = this.src;
    this.paused = true;
    this.error = { code: 4 };
    this.media?.onError();
    // A source loaded inside the handler drops the queued `pause`.
    if (this.src === failedSrc) this.media?.onPause();
  }

  /** Media keys, a headset unplugged, the browser's own controls. */
  pausedFromOutside() {
    this.paused = true;
    this.media?.onPause();
  }
}

function setup(readFresh: () => Promise<ConsultationRecording> = async () => RECORDING) {
  const playback = createRecordingPlayback(readFresh);
  const audio = new FakeAudio();
  audio.media = playback.media;
  playback.setRecording(RECORDING);
  playback.attach(audio as unknown as HTMLAudioElement);
  return { playback, audio };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createRecordingPlayback: playing intent', () => {
  it('survives a part that ends, a dead link and its second failure, and plays the part after it', async () => {
    const { playback, audio } = setup();
    playback.play();
    playback.media.onLoadedMetadata();
    playback.media.onPlaying();

    audio.reachEnd();
    expect(audio.src).toBe('https://blob.test/b');

    audio.failLink();
    expect(playback.getState().playing).toBe(true);
    await settle();
    expect(audio.src).toBe('https://blob.test/b');
    expect(audio.plays.at(-1)).toBe('https://blob.test/b');
    expect(playback.getState().playing).toBe(true);

    audio.failLink();
    expect(audio.src).toBe('https://blob.test/c');
    expect(audio.plays.at(-1)).toBe('https://blob.test/c');
    expect(audio.paused).toBe(false);
    expect(playback.getState()).toMatchObject({ playing: true, notice: { kind: 'skipped' } });
  });

  it('a person who pauses while the new link is on its way stays paused', async () => {
    const { playback, audio } = setup();
    playback.play();
    playback.media.onLoadedMetadata();

    audio.failLink();
    playback.pause();
    await settle();

    expect(playback.getState().playing).toBe(false);
    expect(audio.plays).toEqual(['https://blob.test/a']);
  });

  it('a pause from outside the page still stops: the button must not claim it is playing', () => {
    const { playback, audio } = setup();
    playback.play();
    playback.media.onLoadedMetadata();
    playback.media.onPlaying();

    audio.pausedFromOutside();

    expect(playback.getState().playing).toBe(false);
  });

  it('a part that ends without anyone having pressed play starts nothing', () => {
    const { playback, audio } = setup();
    playback.play();
    playback.media.onLoadedMetadata();
    playback.pause();

    // A seek to the very end of a paused part: the element reports `ended` with no `pause` before it.
    audio.ended = true;
    playback.media.onEnded();

    expect(playback.getState().playing).toBe(false);
    expect(audio.plays).toEqual(['https://blob.test/a']);
  });
});
