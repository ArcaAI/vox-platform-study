/**
 * TASK-1143 AC-13, AC-14 — the Recording tab: a transcript on the recording's clock. The current line
 * is marked, selecting a line plays it, search runs over the pages read, following playback scrolls
 * only its own pane, and pages load on demand.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import type { EncounterBlock } from '@arcaai/types';
import { createTestQueryClient } from '@/test/render';
import { ConsultationPlayerProvider } from '../player/player-context';
import { ConsultationPlayer } from '../player/consultation-player';
import { RecordingTab } from '../recording-tab';

const BASE = '/api/hope/admin/consultations/c-1';

const ENCOUNTERS: EncounterBlock[] = [
  { seq: 1, visitType: 'new', externalRef: null, startedAt: '2026-11-03T09:42:00.000Z', endedAt: '2026-11-03T09:43:00.000Z', recordingStartMs: 0, recordingEndMs: 60_000, gapAfter: { fromAt: '2026-11-03T09:43:00.000Z', toAt: '2026-11-03T14:05:00.000Z', durationMs: 15_720_000 } },
  { seq: 2, visitType: 'revisit', externalRef: null, startedAt: '2026-11-03T14:05:00.000Z', endedAt: '2026-11-03T14:06:00.000Z', recordingStartMs: 60_000, recordingEndMs: 120_000 },
];

const segment = (idx: number, encounterSeq: number, offsetMs: number, text: string | null, speaker: string | null = 'Doctor', extra: object = {}) => ({
  id: `s${idx}`,
  idx,
  encounterSeq,
  offsetMs,
  durationMs: 4_000,
  speaker,
  text,
  ...extra,
});

const PAGE_1 = {
  consultationId: 'c-1',
  items: [segment(1, 1, 0, 'Good morning, how are the readings?'), segment(2, 1, 5_000, 'Mostly around 145 over 90.', 'Patient'), segment(3, 1, 10_000, 'Any headaches?')],
  nextCursor: 'cursor-2',
  hasMore: true,
};
const PAGE_2 = {
  consultationId: 'c-1',
  items: [segment(4, 2, 60_000, 'Welcome back.'), segment(5, 2, 65_000, 'Penicillin gave me a rash.', 'Patient')],
  nextCursor: null,
  hasMore: false,
};

const part = (id: string, encounterSeq: number, startMs: number, url: string | null = `https://blob.test/${id}`) => ({
  audioRecordingId: id,
  encounterSeq,
  startMs,
  durationMs: 60_000,
  url,
  expiresAt: url ? '2099-01-01T00:00:00.000Z' : null,
});
const RECORDING = { contextItemId: 'rec-1', versionNumber: 1, codec: 'opus', totalMs: 120_000, parts: [part('a', 1, 0), part('b', 2, 60_000)] };

const ACTIVITY = {
  consultationId: 'c-1',
  status: 'STOPPED',
  processing: 'IDLE',
  encounters: ENCOUNTERS,
  items: [
    { entryType: 'lifecycle', at: '2026-11-03T09:42:00.000Z', type: 'started', recordingOffsetMs: 0 },
    {
      entryType: 'item',
      id: 'n-1',
      kind: 'NOTE',
      encounterSeq: 2,
      occurredAt: '2026-11-03T14:05:30.000Z',
      source: 'ai',
      latestVersion: { number: 1, content: 'x', changeSource: 'ai', changedBy: null, createdAt: '2026-11-03T14:05:30.000Z' },
      versionCount: 1,
      edited: false,
      guardrailStatus: 'WARNED',
      recordingOffsetMs: 90_000,
    },
  ],
  nextCursor: null,
  hasMore: false,
};

interface Options {
  recording?: () => Response;
  transcript?: (url: URL) => Response;
}

function stub({ recording = () => Response.json(RECORDING), transcript = (url) => Response.json(url.searchParams.get('cursor') === 'cursor-2' ? PAGE_2 : PAGE_1) }: Options = {}) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      urls.push(url);
      if (url.pathname === `${BASE}/activity`) return Response.json(ACTIVITY);
      if (url.pathname === `${BASE}/recording`) return recording();
      if (url.pathname === `${BASE}/transcript`) return transcript(url);
      return Response.json({ message: 'not stubbed' }, { status: 404 });
    }),
  );
  return urls;
}

const transcriptReads = (urls: URL[]) => urls.filter((url) => url.pathname === `${BASE}/transcript`);

function renderTab() {
  const queryClient = createTestQueryClient();
  return render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={queryClient}>
        <ConsultationPlayerProvider consultationId="c-1" active>
          <ConsultationPlayer />
          <RecordingTab consultationId="c-1" encounters={ENCOUNTERS} />
        </ConsultationPlayerProvider>
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

const audio = () => document.querySelector('audio') as HTMLAudioElement;
const lineFor = (text: string) => screen.getByText(text).closest('[data-slot="transcript-line"]') as HTMLElement;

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

async function ready() {
  await screen.findByRole('button', { name: 'Play' });
  await screen.findByText('Good morning, how are the readings?');
}

describe('Transcript lines', () => {
  it('shows each line with its time on the recording and its speaker', async () => {
    stub();
    renderTab();
    await ready();
    const line = lineFor('Mostly around 145 over 90.');
    expect(within(line).getByText('0:05')).toBeTruthy();
    expect(within(line).getByText('Patient')).toBeTruthy();
    expect(line.tagName).toBe('BUTTON');
  });

  it('selecting a line seeks to it and plays', async () => {
    stub();
    renderTab();
    await ready();
    fireEvent.click(lineFor('Mostly around 145 over 90.'));
    await waitFor(() => expect(audio().getAttribute('src')).toBe('https://blob.test/a'));
    fireEvent.loadedMetadata(audio());
    expect(audio().currentTime).toBe(5);
    expect(play).toHaveBeenCalled();
  });

  it('marks the line being played as playback moves', async () => {
    stub();
    renderTab();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    fireEvent.loadedMetadata(audio());
    audio().currentTime = 6;
    fireEvent.timeUpdate(audio());
    await waitFor(() => expect(lineFor('Mostly around 145 over 90.').getAttribute('aria-current')).toBe('true'));
    expect(lineFor('Good morning, how are the readings?').hasAttribute('aria-current')).toBe(false);
    audio().currentTime = 11;
    fireEvent.timeUpdate(audio());
    await waitFor(() => expect(lineFor('Any headaches?').getAttribute('aria-current')).toBe('true'));
  });

  it('says so when a line cannot be read', async () => {
    stub({ transcript: () => Response.json({ ...PAGE_1, items: [segment(1, 1, 0, null)], hasMore: false, nextCursor: null }) });
    renderTab();
    expect(await screen.findByText('This line could not be read.')).toBeTruthy();
  });

  it('leaves out the suppressed copy of a line another microphone also heard', async () => {
    stub({ transcript: () => Response.json({ ...PAGE_1, items: [segment(1, 1, 0, 'Kept'), segment(2, 1, 0, 'Copy', 'Doctor', { crossMicDuplicate: true })], hasMore: false, nextCursor: null }) });
    renderTab();
    await screen.findByText('Kept');
    expect(screen.queryByText('Copy')).toBeNull();
    expect(screen.getByText('1 segment')).toBeTruthy();
  });
});

describe('When there is no audio to play (AC-13)', () => {
  it('keeps the transcript of a missing part readable, and marks it instead of offering to play it', async () => {
    stub({ recording: () => Response.json({ ...RECORDING, parts: [part('a', 1, 0, null), part('b', 2, 60_000)] }) });
    renderTab();
    await ready();
    const line = lineFor('Good morning, how are the readings?');
    expect(line.tagName).not.toBe('BUTTON');
    expect(within(line).getByText('No audio')).toBeTruthy();
  });

  it('keeps the whole transcript readable with no recording at all', async () => {
    stub({ recording: () => Response.json({ code: 'RECORDING_NOT_READY' }, { status: 404 }) });
    renderTab();
    await screen.findByText('Good morning, how are the readings?');
    await screen.findByText('No recording for this consultation');
    const line = lineFor('Good morning, how are the readings?');
    expect(line.tagName).not.toBe('BUTTON');
    expect(within(line).queryByText('No audio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'About this recording' })).toBeNull();
  });
});

describe('Search', () => {
  it('filters the lines read so far, ignoring case, and says how many match', async () => {
    stub();
    renderTab();
    await ready();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transcript' }), { target: { value: 'HEADACHES' } });
    expect(screen.getByText('Any headaches?')).toBeTruthy();
    expect(screen.queryByText('Mostly around 145 over 90.')).toBeNull();
    expect(screen.getByText('1 matching segment')).toBeTruthy();
    expect(screen.getByText(/Searching the 3 segments read so far/)).toBeTruthy();
  });

  it('never asks the gateway to search', async () => {
    const urls = stub();
    renderTab();
    await ready();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transcript' }), { target: { value: 'headaches' } });
    expect(transcriptReads(urls).every((url) => !url.searchParams.has('q') && !url.searchParams.has('search'))).toBe(true);
    expect(transcriptReads(urls)).toHaveLength(1);
  });

  it('says when nothing matches', async () => {
    stub();
    renderTab();
    await ready();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search transcript' }), { target: { value: 'zebra' } });
    expect(screen.getByText('No line matches this search')).toBeTruthy();
  });
});

describe('Follow playback', () => {
  it('scrolls only its own pane to the current line, and never the page', async () => {
    stub();
    renderTab();
    await ready();
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const windowScroll = vi.fn();
    vi.stubGlobal('scrollTo', windowScroll);
    const pane = screen.getByTestId('transcript-pane');
    Object.defineProperty(lineFor('Any headaches?'), 'offsetTop', { configurable: true, value: 500 });

    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    fireEvent.loadedMetadata(audio());
    audio().currentTime = 11;
    fireEvent.timeUpdate(audio());

    await waitFor(() => expect(pane.scrollTop).toBeGreaterThan(0));
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(windowScroll).not.toHaveBeenCalled();
  });

  it('stops moving the pane when turned off', async () => {
    stub();
    renderTab();
    await ready();
    const follow = screen.getByRole('button', { name: 'Follow playback' });
    expect(follow.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(follow);
    expect(follow.getAttribute('aria-pressed')).toBe('false');
    const pane = screen.getByTestId('transcript-pane');
    Object.defineProperty(lineFor('Any headaches?'), 'offsetTop', { configurable: true, value: 500 });
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    fireEvent.loadedMetadata(audio());
    audio().currentTime = 11;
    fireEvent.timeUpdate(audio());
    await waitFor(() => expect(lineFor('Any headaches?').getAttribute('aria-current')).toBe('true'));
    expect(pane.scrollTop).toBe(0);
  });
});

describe('Pages', () => {
  it('reads on with playback only while the tab is showing', async () => {
    const urls = stub();
    const queryClient = createTestQueryClient();
    render(
      <NuqsTestingAdapter>
        <QueryClientProvider client={queryClient}>
          <ConsultationPlayerProvider consultationId="c-1" active>
            <ConsultationPlayer />
            <RecordingTab consultationId="c-1" encounters={ENCOUNTERS} active={false} />
          </ConsultationPlayerProvider>
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    );
    await ready();
    fireEvent.click(within(screen.getByRole('group', { name: 'Jump to encounter' })).getByRole('button', { name: 'Encounter 2' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Encounter 2' }).getAttribute('aria-pressed')).toBe('true'));
    expect(transcriptReads(urls)).toHaveLength(1);
  });

  it('reads one page, and the next only when asked', async () => {
    const urls = stub();
    renderTab();
    await ready();
    expect(transcriptReads(urls)).toHaveLength(1);
    expect(screen.getByText('3+ segments')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load more segments' }));
    expect(await screen.findByText('Welcome back.')).toBeTruthy();
    expect(transcriptReads(urls).at(-1)?.searchParams.get('cursor')).toBe('cursor-2');
    expect(screen.queryByRole('button', { name: 'Load more segments' })).toBeNull();
    expect(screen.getByText('5 segments')).toBeTruthy();
  });

  it('heads each encounter, with the time away before it', async () => {
    stub();
    renderTab();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Load more segments' }));
    expect(await screen.findByRole('heading', { name: /^Encounter 2 · .* · away 4h 22m before$/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /^Encounter 1 · / })).toBeTruthy();
  });

  it('reads on when playback has moved past what is loaded, so the current line can be marked', async () => {
    const urls = stub();
    renderTab();
    await ready();
    const jump = screen.getByRole('group', { name: 'Jump to encounter' });
    fireEvent.click(within(jump).getByRole('button', { name: 'Encounter 2' }));
    await screen.findByText('Welcome back.');
    expect(transcriptReads(urls)).toHaveLength(2);
    await waitFor(() => expect(lineFor('Welcome back.').getAttribute('aria-current')).toBe('true'));
  });

  it('shows skeleton lines while the first page loads, and a retry when it fails', async () => {
    let answer: () => Response = () => Response.json({ message: 'boom' }, { status: 500 });
    stub({ transcript: () => answer() });
    renderTab();
    expect(await screen.findByRole('status', { name: 'Loading the transcript' })).toBeTruthy();
    const retry = await screen.findByRole('button', { name: 'Retry' });
    answer = () => Response.json({ ...PAGE_1, hasMore: false, nextCursor: null });
    fireEvent.click(retry);
    expect(await screen.findByText('Any headaches?')).toBeTruthy();
  });

  it('says so when no transcript exists', async () => {
    stub({ transcript: () => Response.json({ consultationId: 'c-1', items: [], nextCursor: null, hasMore: false }) });
    renderTab();
    expect(await screen.findByText('No transcript yet')).toBeTruthy();
  });
});

describe('Folded under the transcript (TASK-1149)', () => {
  const unfold = async () => fireEvent.click(await screen.findByRole('button', { name: 'About this recording' }));

  it('stays folded until asked for, so the lines keep the pane', async () => {
    stub();
    renderTab();
    await ready();
    await screen.findByRole('button', { name: 'About this recording' });
    expect(screen.queryByRole('region', { name: 'In this recording' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Recording' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'Search transcript' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Follow playback' })).toBeTruthy();
  });

  it('lists the moments worth playing, each one a seek', async () => {
    stub();
    renderTab();
    await ready();
    await unfold();
    const moments = await screen.findByRole('region', { name: 'In this recording' });
    expect(within(moments).getByText('Recording started')).toBeTruthy();
    expect(within(moments).getByText('Encounter 2 starts')).toBeTruthy();
    expect(within(moments).getByText('Guardrail flagged')).toBeTruthy();
    fireEvent.click(within(moments).getByRole('button', { name: 'Play from 1:30' }));
    await waitFor(() => expect(audio().getAttribute('src')).toBe('https://blob.test/b'));
  });

  it('gives the length, parts and format, and no consent row', async () => {
    stub();
    renderTab();
    await ready();
    await unfold();
    const facts = screen.getByRole('region', { name: 'Recording' });
    expect(within(facts).getByText('2:00')).toBeTruthy();
    expect(within(facts).getByText('2, one per encounter')).toBeTruthy();
    expect(within(facts).getByText('Opus audio')).toBeTruthy();
    expect(within(facts).queryByText('opus')).toBeNull();
    expect(within(facts).queryByText(/consent/i)).toBeNull();
  });
});

describe('The current line in a transcript from more than one microphone', () => {
  it('is the one with the latest start at or before the position, not the last in the list', async () => {
    const interleaved = {
      consultationId: 'c-1',
      items: [segment(1, 1, 0, 'First microphone, start.'), segment(2, 1, 20_000, 'First microphone, later.'), segment(3, 1, 5_000, 'Second microphone, start.', 'Patient'), segment(4, 1, 10_000, 'Second microphone, later.', 'Patient')],
      nextCursor: null,
      hasMore: false,
    };
    stub({ transcript: () => Response.json(interleaved) });
    renderTab();
    await screen.findByRole('button', { name: 'Play' });
    await screen.findByText('First microphone, later.');
    fireEvent.click(lineFor('First microphone, later.'));
    await waitFor(() => expect(lineFor('First microphone, later.').getAttribute('aria-current')).toBe('true'));
    expect(lineFor('Second microphone, later.').getAttribute('aria-current')).toBeNull();
  });
});

describe('Accessibility (AC-21)', () => {
  it('has no axe violations', async () => {
    stub();
    const { container } = renderTab();
    await ready();
    expect(await axe(container)).toHaveNoViolations();
  });
});
