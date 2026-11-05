/**
 * TASK-1143 AC-10, AC-13, AC-21, OD-5 — one audio element playing the parts in sequence on the
 * consultation-wide timeline, a Radix slider as the seek control, and every playback failure state.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import type { ReactNode } from 'react';
import { createTestQueryClient } from '@/test/render';
import { ConsultationPlayer } from '../consultation-player';
import { PlayFromButton } from '../play-from-button';
import { ConsultationPlayerProvider } from '../player-context';

const BASE = '/api/hope/admin/consultations/c-1';
const FUTURE = '2099-01-01T00:00:00.000Z';

const part = (id: string, encounterSeq: number, startMs: number, durationMs: number, url: string | null = `https://blob.test/${id}`) => ({
  audioRecordingId: id,
  encounterSeq,
  startMs,
  durationMs,
  url,
  expiresAt: url ? FUTURE : null,
});

const RECORDING = {
  contextItemId: 'rec-1',
  versionNumber: 1,
  codec: 'opus',
  totalMs: 120_000,
  parts: [part('a', 1, 0, 60_000), part('b', 2, 60_000, 60_000)],
};

const ACTIVITY = {
  consultationId: 'c-1',
  status: 'STOPPED',
  processing: 'IDLE',
  encounters: [
    { seq: 1, visitType: 'new', externalRef: null, startedAt: '2026-11-03T09:42:00.000Z', endedAt: '2026-11-03T09:43:00.000Z', recordingStartMs: 0, recordingEndMs: 60_000 },
    { seq: 2, visitType: 'revisit', externalRef: null, startedAt: '2026-11-03T14:05:00.000Z', endedAt: '2026-11-03T14:06:00.000Z', recordingStartMs: 60_000, recordingEndMs: 120_000 },
  ],
  items: [
    {
      entryType: 'item',
      id: 'att-1',
      kind: 'ATTACHMENT',
      encounterSeq: 1,
      occurredAt: '2026-11-03T09:42:30.000Z',
      source: 'user',
      latestVersion: { number: 1, content: 'readings', changeSource: 'initial', changedBy: 'u-1', createdAt: '2026-11-03T09:42:30.000Z' },
      versionCount: 1,
      edited: false,
      recordingOffsetMs: 30_000,
    },
    {
      entryType: 'segment_run',
      runId: 'r-1',
      encounterSeq: 1,
      firstSeq: 1,
      lastSeq: 4,
      count: 4,
      t0Ms: 0,
      t1Ms: 10_000,
      speakers: ['Doctor'],
      occurredAt: '2026-11-03T09:42:10.000Z',
      preview: 'Good morning',
      edited: false,
      recordingOffsetMs: 0,
    },
  ],
  nextCursor: null,
  hasMore: false,
};

type RecordingAnswer = () => Response;
const answerRecording = (body: unknown = RECORDING): RecordingAnswer => () => Response.json(body);

function stub(recording: RecordingAnswer = answerRecording(), resign: RecordingAnswer = answerRecording()) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      urls.push(url);
      if (url.pathname === `${BASE}/activity`) return Response.json(ACTIVITY);
      if (url.pathname === `${BASE}/recording`) return url.searchParams.get('resign') === 'true' ? resign() : recording();
      return Response.json({ message: 'not stubbed' }, { status: 404 });
    }),
  );
  return urls;
}

const recordingReads = (urls: URL[]) => urls.filter((url) => url.pathname === `${BASE}/recording`);

function renderPlayer(extra: ReactNode = null) {
  const queryClient = createTestQueryClient();
  return render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={queryClient}>
        <ConsultationPlayerProvider consultationId="c-1" active>
          <ConsultationPlayer />
          {extra}
        </ConsultationPlayerProvider>
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

const audio = () => document.querySelector('audio') as HTMLAudioElement;
const playButton = () => screen.findByRole('button', { name: 'Play' });

let play: ReturnType<typeof vi.fn>;

beforeEach(() => {
  play = vi.fn(async () => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play as unknown as () => Promise<void>);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function startPlaying() {
  fireEvent.click(await playButton());
  await waitFor(() => expect(play).toHaveBeenCalled());
  fireEvent.loadedMetadata(audio());
  fireEvent.playing(audio());
}

function failAudio(code: number) {
  Object.defineProperty(audio(), 'error', { configurable: true, value: { code } });
  fireEvent.error(audio());
}

describe('ConsultationPlayer: playing the parts', () => {
  it('never starts on its own, and says playback is logged', async () => {
    stub();
    renderPlayer();
    await playButton();
    expect(play).not.toHaveBeenCalled();
    expect(audio().getAttribute('src')).toBeNull();
    expect(screen.getByText('Playback is logged against your account.')).toBeTruthy();
    expect(screen.getByText('2:00')).toBeTruthy();
  });

  it('reads the recording once however the player re-renders', async () => {
    const urls = stub();
    renderPlayer();
    await startPlaying();
    fireEvent.timeUpdate(audio());
    expect(recordingReads(urls)).toHaveLength(1);
  });

  it('plays the first part, then moves to the next when it ends, on one audio element', async () => {
    stub();
    renderPlayer();
    await startPlaying();
    const element = audio();
    expect(element.getAttribute('src')).toBe('https://blob.test/a');
    fireEvent.ended(element);
    expect(audio()).toBe(element);
    expect(element.getAttribute('src')).toBe('https://blob.test/b');
    expect(play).toHaveBeenCalledTimes(2);
  });

  it('shows the position on the consultation-wide timeline, not within the part', async () => {
    stub();
    renderPlayer();
    await startPlaying();
    fireEvent.ended(audio());
    fireEvent.loadedMetadata(audio());
    audio().currentTime = 5;
    fireEvent.timeUpdate(audio());
    expect(await screen.findByText('1:05')).toBeTruthy();
    // The visible clock is exact while playing; the slider's spoken value catches up once playback stops.
    fireEvent.pause(audio());
    expect(screen.getByRole('slider', { name: 'Seek in recording' }).getAttribute('aria-valuetext')).toBe('1:05 of 2:00, encounter 2');
  });

  it('stops at the end instead of looping', async () => {
    stub();
    renderPlayer();
    await startPlaying();
    fireEvent.ended(audio());
    fireEvent.loadedMetadata(audio());
    fireEvent.playing(audio());
    fireEvent.ended(audio());
    expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
    expect(play).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText('2:00').length).toBeGreaterThanOrEqual(2);
  });

  it('jumps 10 seconds either way and to an encounter, and cycles the speed', async () => {
    stub();
    renderPlayer();
    await playButton();
    fireEvent.click(screen.getByRole('button', { name: '+10 s, forward 10 seconds' }));
    expect(await screen.findByText('0:10')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '−10 s, back 10 seconds' }));
    expect(await screen.findByText('0:00')).toBeTruthy();

    const jump = screen.getByRole('group', { name: 'Jump to encounter' });
    fireEvent.click(within(jump).getByRole('button', { name: 'Encounter 2' }));
    expect(await screen.findByText('1:00')).toBeTruthy();
    expect(within(jump).getByRole('button', { name: 'Encounter 2' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: /^Playback speed/ }));
    expect(screen.getByRole('button', { name: 'Playback speed 1.25×' })).toBeTruthy();
  });

  it('keeps the chosen speed when the next part loads', async () => {
    stub();
    renderPlayer();
    await startPlaying();
    fireEvent.click(screen.getByRole('button', { name: /^Playback speed/ }));
    fireEvent.ended(audio());
    expect(audio().playbackRate).toBe(1.25);
  });

  it('shows when each moment was spoken', async () => {
    stub();
    renderPlayer();
    await playButton();
    expect(screen.getByText(/Encounter 1 · spoken at/)).toBeTruthy();
  });
});

describe('ConsultationPlayer: seek control (OD-5)', () => {
  it('is a named slider with a spoken value, not a canvas', async () => {
    stub();
    renderPlayer();
    const slider = await screen.findByRole('slider', { name: 'Seek in recording' });
    expect(slider.getAttribute('aria-valuemax')).toBe('120');
    expect(slider.getAttribute('aria-valuetext')).toBe('0:00 of 2:00, encounter 1');
    expect(slider.tabIndex).toBe(0);
  });

  it('seeks from the keyboard', async () => {
    stub();
    renderPlayer();
    const slider = await screen.findByRole('slider', { name: 'Seek in recording' });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(await screen.findByText('0:01')).toBeTruthy();
    fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(await screen.findByText('0:11')).toBeTruthy();
    fireEvent.keyDown(slider, { key: 'End' });
    await waitFor(() => expect(screen.getByRole('slider', { name: 'Seek in recording' }).getAttribute('aria-valuenow')).toBe('120'));
  });

  it('names each control with the words it shows (WCAG 2.5.3)', async () => {
    stub();
    renderPlayer();
    await playButton();
    for (const name of ['−10 s, back 10 seconds', '+10 s, forward 10 seconds', 'Playback speed 1×']) {
      const button = screen.getByRole('button', { name });
      expect(name).toContain(button.textContent as string);
    }
  });

  it('does not chatter while playing: the spoken value moves in steps, and exactly when asked', async () => {
    stub();
    renderPlayer();
    await startPlaying();
    const slider = () => screen.getByRole('slider', { name: 'Seek in recording' });
    audio().currentTime = 1;
    fireEvent.timeUpdate(audio());
    expect(await screen.findByText('0:01')).toBeTruthy();
    expect(slider().getAttribute('aria-valuetext')).toBe('0:00 of 2:00, encounter 1');
    expect(slider().getAttribute('aria-valuenow')).toBe('0');

    audio().currentTime = 16;
    fireEvent.timeUpdate(audio());
    expect(await screen.findByText('0:16')).toBeTruthy();
    expect(slider().getAttribute('aria-valuetext')).toBe('0:16 of 2:00, encounter 1');

    audio().currentTime = 17;
    fireEvent.timeUpdate(audio());
    fireEvent.keyDown(slider(), { key: 'ArrowRight' });
    await waitFor(() => expect(slider().getAttribute('aria-valuetext')).toBe('0:18 of 2:00, encounter 1'));
  });

  it('merges markers too close to tell apart on this width', async () => {
    class Measured {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback([{ target, contentRect: { width: 320 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', Measured);
    const close = { ...ACTIVITY.items[0], id: 'att-2', recordingOffsetMs: 31_000 };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input), 'http://test.local');
        if (url.pathname === `${BASE}/activity`) return Response.json({ ...ACTIVITY, items: [...ACTIVITY.items, close] });
        return Response.json(RECORDING);
      }),
    );
    renderPlayer();
    expect(await screen.findByRole('button', { name: '2 moments: Attachment, 0:30' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Attachment, 0:31' })).toBeNull();
  });

  it('hides the speech-activity bars from assistive technology', async () => {
    stub();
    renderPlayer();
    await playButton();
    const track = document.querySelector('[data-slot="speech-track"]') as HTMLElement;
    expect(track.getAttribute('aria-hidden')).toBe('true');
    expect(track.querySelector('canvas')).toBeTruthy();
  });

  it('marks a moment on the track, and selecting the marker seeks there', async () => {
    stub();
    renderPlayer();
    const marker = await screen.findByRole('button', { name: 'Attachment, 0:30' });
    fireEvent.click(marker);
    expect(await screen.findByText('0:30')).toBeTruthy();
  });
});

describe('ConsultationPlayer: a part with no link (AC-13)', () => {
  const MISSING = { ...RECORDING, parts: [part('a', 1, 0, 60_000), part('b', 2, 60_000, 30_000, null), part('c', 3, 90_000, 30_000)] };

  it('marks the part, says the transcript can still be read, and skips it', async () => {
    stub(answerRecording(MISSING));
    renderPlayer();
    await startPlaying();
    expect(screen.getByText('Encounter 2 audio could not be loaded')).toBeTruthy();
    expect(screen.getByText(/The transcript of encounter 2 can still be read\. Playback skips this part\./)).toBeTruthy();
    fireEvent.ended(audio());
    expect(audio().getAttribute('src')).toBe('https://blob.test/c');
  });

  it('a seek into it lands on the next part and says so politely', async () => {
    stub(answerRecording(MISSING));
    renderPlayer();
    await playButton();
    fireEvent.click(within(screen.getByRole('group', { name: 'Jump to encounter' })).getByRole('button', { name: 'Encounter 2' }));
    expect(await screen.findByText('1:30')).toBeTruthy();
    await waitFor(() => expect(within(screen.getByTestId('player-status')).getByText(/skipped a part/i)).toBeTruthy());
    expect(screen.getByTestId('player-status').getAttribute('role')).toBe('status');
  });

  it('−10 s into it lands at the end of the part before, not forward past it', async () => {
    stub(answerRecording(MISSING));
    renderPlayer();
    await playButton();
    fireEvent.click(within(screen.getByRole('group', { name: 'Jump to encounter' })).getByRole('button', { name: 'Encounter 3' }));
    expect(await screen.findByText('1:30')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '−10 s, back 10 seconds' }));
    expect(await screen.findByText('0:59')).toBeTruthy();
    expect(within(screen.getByTestId('player-status')).getByText(/skipped a part/i)).toBeTruthy();
  });

  it('the Left key into it does the same', async () => {
    stub(answerRecording(MISSING));
    renderPlayer();
    await playButton();
    fireEvent.click(within(screen.getByRole('group', { name: 'Jump to encounter' })).getByRole('button', { name: 'Encounter 3' }));
    const slider = await screen.findByRole('slider', { name: 'Seek in recording' });
    await waitFor(() => expect(slider.getAttribute('aria-valuenow')).toBe('90'));
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(await screen.findByText('0:59')).toBeTruthy();
  });

  it('asks again for a link on Try again', async () => {
    const urls = stub(answerRecording(MISSING), answerRecording(RECORDING));
    renderPlayer();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Encounter 2 audio could not be loaded')).toBeNull());
    expect(recordingReads(urls).at(-1)?.searchParams.get('resign')).toBe('true');
  });

  it('cannot play when no part has a link', async () => {
    stub(answerRecording({ ...RECORDING, parts: [part('a', 1, 0, 60_000, null), part('b', 2, 60_000, 60_000, null)] }));
    renderPlayer();
    expect(((await playButton()) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('ConsultationPlayer: an expired link (AC-13)', () => {
  it('fetches a new link and continues from the same position, still playing', async () => {
    const FRESH = { ...RECORDING, parts: [part('a', 1, 0, 60_000, 'https://blob.test/a?fresh'), part('b', 2, 60_000, 60_000)] };
    const urls = stub(answerRecording(), answerRecording(FRESH));
    renderPlayer();
    await startPlaying();
    audio().currentTime = 12;
    fireEvent.timeUpdate(audio());
    play.mockClear();

    failAudio(4);

    expect(await screen.findByText('Getting a new link. Playback continues from 0:12.')).toBeTruthy();
    await waitFor(() => expect(audio().getAttribute('src')).toBe('https://blob.test/a?fresh'));
    expect(recordingReads(urls).at(-1)?.searchParams.get('resign')).toBe('true');
    fireEvent.loadedMetadata(audio());
    expect(audio().currentTime).toBe(12);
    expect(play).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Getting a new link/)).toBeNull();
  });

  describe('a seek while the new link is on its way', () => {
    const FRESH = { ...RECORDING, parts: [part('a', 1, 0, 60_000, 'https://blob.test/a?fresh'), part('b', 2, 60_000, 60_000, 'https://blob.test/b?fresh')] };

    async function waitingForLink() {
      let release: (value: Response) => void = () => undefined;
      const pending = new Promise<Response>((resolve) => (release = resolve));
      stub(answerRecording(), (() => pending) as unknown as RecordingAnswer);
      renderPlayer();
      await startPlaying();
      audio().currentTime = 12;
      fireEvent.timeUpdate(audio());
      play.mockClear();
      failAudio(4);
      await screen.findByText('Getting a new link. Playback continues from 0:12.');
      return () => release(Response.json(FRESH));
    }

    it('continues from where the seek went, not from where the link failed', async () => {
      const release = await waitingForLink();
      fireEvent.click(screen.getByRole('button', { name: '+10 s, forward 10 seconds' }));
      expect(await screen.findByText('Getting a new link. Playback continues from 0:22.')).toBeTruthy();
      release();
      await waitFor(() => expect(audio().getAttribute('src')).toBe('https://blob.test/a?fresh'));
      fireEvent.loadedMetadata(audio());
      expect(audio().currentTime).toBe(22);
      expect(play).toHaveBeenCalledTimes(1);
    });

    it('a seek into another part plays that part, with its new link', async () => {
      const release = await waitingForLink();
      fireEvent.click(within(screen.getByRole('group', { name: 'Jump to encounter' })).getByRole('button', { name: 'Encounter 2' }));
      expect(audio().getAttribute('src')).toBe('https://blob.test/a');
      release();
      await waitFor(() => expect(audio().getAttribute('src')).toBe('https://blob.test/b?fresh'));
      fireEvent.loadedMetadata(audio());
      expect(audio().currentTime).toBe(0);
    });
  });

  it('asks for a new link before playing one that has already expired', async () => {
    const STALE = { ...RECORDING, parts: [{ ...part('a', 1, 0, 60_000), expiresAt: '2020-01-01T00:00:00.000Z' }, part('b', 2, 60_000, 60_000)] };
    const FRESH = { ...RECORDING, parts: [part('a', 1, 0, 60_000, 'https://blob.test/a?fresh'), part('b', 2, 60_000, 60_000)] };
    const urls = stub(answerRecording(STALE), answerRecording(FRESH));
    renderPlayer();
    fireEvent.click(await playButton());
    await waitFor(() => expect(audio().getAttribute('src')).toBe('https://blob.test/a?fresh'));
    expect(recordingReads(urls).at(-1)?.searchParams.get('resign')).toBe('true');
    expect(play).toHaveBeenCalled();
  });

  it('marks and skips a part that fails again with its new link', async () => {
    stub(answerRecording(), answerRecording());
    renderPlayer();
    await startPlaying();
    failAudio(4);
    await waitFor(() => expect(screen.queryByText(/Getting a new link/)).toBeNull());
    failAudio(4);
    expect(await screen.findByText('Encounter 1 audio could not be loaded')).toBeTruthy();
    expect(audio().getAttribute('src')).toBe('https://blob.test/b');
  });

  it('ignores an aborted load', async () => {
    const urls = stub();
    renderPlayer();
    await startPlaying();
    failAudio(1);
    await act(async () => undefined);
    expect(recordingReads(urls)).toHaveLength(1);
  });

  it('stops and offers another try when no new link can be had', async () => {
    stub(answerRecording(), () => Response.json({ message: 'boom' }, { status: 500 }));
    renderPlayer();
    await startPlaying();
    failAudio(2);
    expect(await screen.findByText('Couldn’t get a new link for this recording.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('ConsultationPlayer: states with nothing to play (AC-13)', () => {
  it('shows a skeleton while loading', async () => {
    let release: (value: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => (release = resolve));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input), 'http://test.local');
        if (url.pathname === `${BASE}/activity`) return Response.json(ACTIVITY);
        return pending;
      }),
    );
    renderPlayer();
    expect(await screen.findByRole('status', { name: 'Loading the recording' })).toBeTruthy();
    release(Response.json(RECORDING));
    await playButton();
  });

  it('says the recording expired on RECORDING_EXPIRED (TASK-1153)', async () => {
    stub(() => Response.json({ code: 'RECORDING_EXPIRED', message: 'gone' }, { status: 410 }));
    renderPlayer();
    expect(await screen.findByText('The recording has expired')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
  });

  it('says there is no recording on RECORDING_NOT_READY', async () => {
    stub(() => Response.json({ code: 'RECORDING_NOT_READY', message: 'none' }, { status: 404 }));
    renderPlayer();
    expect(await screen.findByText('No recording for this consultation')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
  });

  it('says a running session has no recording yet', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input), 'http://test.local');
        if (url.pathname === `${BASE}/activity`) return Response.json({ ...ACTIVITY, status: 'RECORDING' });
        return Response.json({ code: 'RECORDING_NOT_READY', message: 'none' }, { status: 404 });
      }),
    );
    renderPlayer();
    expect(await screen.findByText('The recording isn’t available yet')).toBeTruthy();
  });

  it('says so when this role cannot listen', async () => {
    stub(() => Response.json({ message: 'Forbidden' }, { status: 403 }));
    renderPlayer();
    expect(await screen.findByText('You don’t have access to recordings')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
  });

  it('offers a retry on a server error', async () => {
    let answer = () => Response.json({ message: 'boom' }, { status: 503 });
    const urls = stub(() => answer());
    renderPlayer();
    const retry = await screen.findByRole('button', { name: 'Retry' }, { timeout: 4000 });
    answer = answerRecording();
    fireEvent.click(retry);
    await playButton();
    expect(recordingReads(urls).at(-1)?.searchParams.has('resign')).toBe(false);
  });

  it('reads nothing until the player has been shown', async () => {
    const urls = stub();
    const queryClient = createTestQueryClient();
    const view = (active: boolean) => (
      <NuqsTestingAdapter>
        <QueryClientProvider client={queryClient}>
          <ConsultationPlayerProvider consultationId="c-1" active={active}>
            <span>body</span>
          </ConsultationPlayerProvider>
        </QueryClientProvider>
      </NuqsTestingAdapter>
    );
    const { rerender } = render(view(false));
    await waitFor(() => expect(urls.some((url) => url.pathname === `${BASE}/activity`)).toBe(true));
    await act(async () => undefined);
    expect(recordingReads(urls)).toHaveLength(0);
    rerender(view(true));
    await waitFor(() => expect(recordingReads(urls)).toHaveLength(1));
    rerender(view(false));
    expect(recordingReads(urls)).toHaveLength(1);
  });
});

describe('PlayFromButton (AC-10)', () => {
  it('seeks there and starts playing', async () => {
    stub();
    renderPlayer(<PlayFromButton offsetMs={75_000} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Play from 1:15' }));
    await waitFor(() => expect(audio().getAttribute('src')).toBe('https://blob.test/b'));
    fireEvent.loadedMetadata(audio());
    expect(audio().currentTime).toBe(15);
    expect(play).toHaveBeenCalled();
  });

  it('shows the time as text when that moment has no audio', async () => {
    stub(answerRecording({ ...RECORDING, parts: [part('a', 1, 0, 60_000), part('b', 2, 60_000, 60_000, null)] }));
    renderPlayer(<PlayFromButton offsetMs={75_000} />);
    await playButton();
    expect(screen.queryByRole('button', { name: 'Play from 1:15' })).toBeNull();
    expect(screen.getByText('1:15')).toBeTruthy();
  });

  it('stays a plain time outside a player', () => {
    render(<PlayFromButton offsetMs={5_000} />);
    expect(screen.getByText('0:05')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('ConsultationPlayer: accessibility (AC-21)', () => {
  it('has no axe violations while ready', async () => {
    stub();
    const { container } = renderPlayer();
    await playButton();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations with a missing part', async () => {
    stub(answerRecording({ ...RECORDING, parts: [part('a', 1, 0, 60_000), part('b', 2, 60_000, 60_000, null)] }));
    const { container } = renderPlayer();
    await screen.findByText('Encounter 2 audio could not be loaded');
    expect(await axe(container)).toHaveNoViolations();
  });
});
