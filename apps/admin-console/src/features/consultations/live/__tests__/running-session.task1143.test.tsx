/**
 * TASK-1143 AC-15, AC-21, OD-1, TASK-1149 AC-12, AC-15 — a consultation in progress, opened by an admin:
 * the same page, with the live transcript in the inspector's Transcript tab, and state from the TENANT stream filtered to this consultation (the per-consultation lifecycle stream needs
 * a write scope an admin need not hold), and the transcript from its own read stream.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { createTestQueryClient, renderWithProviders } from '@/test/render';
import { ConsultationActivityScreen } from '../../components/activity/consultation-activity-screen';
import { FakeEventSource } from './fake-event-source';
import { liveFrame, liveList, liveSession } from './live-fixtures';

vi.mock('@arcaai/ui/components/timeline/renderers/image-grid-renderer', () => ({ ImageGridRenderer: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const height = this.hasAttribute('data-index') ? 100 : 600;
    return { width: 800, height, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-index') ? 100 : 600;
    },
  });
  HTMLMediaElement.prototype.load = () => undefined;
  HTMLMediaElement.prototype.pause = () => undefined;
  HTMLMediaElement.prototype.play = () => Promise.resolve();
});

const BASE = '/api/hope/admin/consultations/c-1';

const LIFECYCLE = {
  entryType: 'lifecycle',
  id: 'lc-1',
  kind: 'LIFECYCLE',
  type: 'opened',
  encounterSeq: 1,
  occurredAt: '2026-10-05T09:00:00.000Z',
  source: 'user',
};

function feedPage(status: string) {
  return {
    consultationId: 'c-1',
    status,
    processing: 'IDLE',
    processingReason: null,
    encounters: [{ seq: 1, visitType: 'new', externalRef: null, startedAt: '2026-10-05T09:00:00.000Z', endedAt: null, recordingStartMs: 0, recordingEndMs: null }],
    items: [LIFECYCLE],
    nextCursor: null,
    hasMore: false,
    aggregates: { aiRunCount: 0, tokensIn: 0, tokensOut: 0, costMicros: 0, costBasis: [], editedItems: 0, feedbackUp: 0, feedbackDown: 0 },
  };
}

const SESSION = {
  user: { id: 'u-1', username: 'a', email: 'a@hope.local', roles: ['TENANT_ADMIN'], tenantId: 't-1' },
  isElevated: false,
  workingTenantId: null,
  workingTenantName: null,
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'a', email: 'a@hope.local', roles: ['TENANT_ADMIN'], tenantId: 't-1', departmentId: null },
  effectiveIsElevated: false,
  effectiveTenantId: 't-1',
};

const PARTS = [
  { audioRecordingId: 'a-1', encounterSeq: 1, startMs: 0, durationMs: 1_082_000, url: 'https://audio.test/1', expiresAt: null },
  { audioRecordingId: 'a-2', encounterSeq: 2, startMs: 1_082_000, durationMs: 851_000, url: 'https://audio.test/2', expiresAt: null },
];

let status: string;
let session: typeof SESSION;
let list: ReturnType<typeof liveList>;
let calls: string[];

beforeEach(() => {
  status = 'RECORDING';
  session = SESSION;
  list = liveList([liveSession({ currentEncounterSeq: 3, encounterCount: 3, stateSince: new Date(Date.now() - 1_093_000).toISOString() })]);
  calls = [];
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local');
      calls.push(url.pathname);
      if (url.pathname === '/api/auth/session') return Response.json(session);
      if (url.pathname === '/api/auth/stream-ticket') {
        const { scope } = JSON.parse(String(init?.body)) as { scope: string };
        return Response.json({ ticket: `tkt:${scope}`, expiresAt: 1, scope });
      }
      if (url.pathname === '/api/hope/admin/consultations/live') return Response.json(list);
      if (url.pathname === `${BASE}/activity`) return Response.json(feedPage(status));
      if (url.pathname === `${BASE}/recording`) return Response.json({ contextItemId: 'r', versionNumber: 1, codec: 'opus', totalMs: 1_933_000, parts: PARTS });
      if (url.pathname === `${BASE}/transcript`) return Response.json({ consultationId: 'c-1', items: [], nextCursor: null, hasMore: false });
      if (url.pathname === `${BASE}/attachments`) {
        return Response.json([{ attachmentId: 'f-1', kind: 'document', purpose: 'attachment', status: 'READY', failureCode: null, mime: 'application/pdf', sizeBytes: 10, encounterSeq: 1, fileName: 'Biopsy report.pdf', contextItemId: null, createdBy: null, createdByName: null, createdAt: '2026-10-05T09:00:00.000Z', completedAt: null }]);
      }
      if (url.pathname.endsWith('/guardrail/notices') || url.pathname.includes('guardrail')) return Response.json({ items: [], data: [] });
      return Response.json({}, { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tenantStream = () => FakeEventSource.instances.filter((source) => source.url.includes('/live/events')).at(-1);
const transcriptStream = () => FakeEventSource.instances.filter((source) => source.url.includes('/transcript/live')).at(-1);

async function opened() {
  const view = renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
  await waitFor(() => expect(tenantStream()).toBeTruthy());
  act(() => tenantStream()?.open());
  await waitFor(() => expect(transcriptStream()).toBeTruthy());
  act(() => transcriptStream()?.open());
  return view;
}

const sendState = (frame: Parameters<typeof liveFrame>[0]) => act(() => tenantStream()?.send(liveFrame(frame)));
const sendLine = (idx: number, text: string, speaker: string | null = 'Doctor') =>
  act(() => transcriptStream()?.send({ type: 'segment', id: `s-${idx}`, idx, encounterSeq: 3, offsetMs: 0, durationMs: 1, speaker, text }));

describe('the running session view', () => {
  it('drives state from the tenant stream, and never opens the write-scoped lifecycle stream', async () => {
    await opened();
    expect(tenantStream()?.query('ticket')).toBe('tkt:consultation_live:t-1');
    expect(FakeEventSource.instances.some((source) => /consultations\/c-1\/events/.test(source.url))).toBe(false);
    expect(calls).not.toContain('/api/hope/consultations/c-1/events');
  });

  it('shows the tracker with the current stage, the time recording and the footer', async () => {
    await opened();
    const stages = screen.getByRole('list', { name: 'Session stages' });
    expect(within(stages).getAllByRole('listitem').map((item) => item.textContent)).toEqual(
      expect.arrayContaining(['Opened', 'Recording', 'Stopped', 'Finalizing transcript', 'Summarizing', 'Awaiting review', 'Approved']),
    );
    expect(within(stages).getByText('Recording').closest('li')?.getAttribute('aria-current')).toBe('step');
    expect(screen.getByText(/Encounter 3 recording for 18:1\d/)).toBeTruthy();
    expect(screen.getByText('Read-only. You cannot change this session from here. Items are decrypted for this view and the read is audited.')).toBeTruthy();
  });

  it('opens the inspector on Transcript while the session runs, and the choice of another tab stands', async () => {
    // The URL keeps its updates here, as a real router does.
    render(
      <NuqsTestingAdapter hasMemory>
        <QueryClientProvider client={createTestQueryClient()}>
          <ConsultationActivityScreen consultationId="c-1" />
        </QueryClientProvider>
      </NuqsTestingAdapter>,
    );
    await waitFor(() => expect(tenantStream()).toBeTruthy());
    act(() => tenantStream()?.open());
    await waitFor(() => expect(transcriptStream()).toBeTruthy());
    expect(screen.getByRole('tab', { name: 'Transcript' }).getAttribute('aria-selected')).toBe('true');
    const context = screen.getByRole('tab', { name: 'Context' });
    fireEvent.mouseDown(context);
    fireEvent.click(context);
    await waitFor(() => expect(context.getAttribute('aria-selected')).toBe('true'));
    expect(screen.queryByRole('heading', { name: 'Live transcript' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Session stages' })).toBeTruthy();
    sendState({ type: 'paused', status: 'PAUSED' });
    expect(context.getAttribute('aria-selected')).toBe('true');
  });

  it('keeps Transcript open when recording stops, now the stored transcript, instead of moving the reader', async () => {
    await opened();
    sendState({ type: 'stopped', status: 'STOPPED' });
    expect(screen.getByRole('tab', { name: 'Transcript' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('searchbox', { name: 'Search transcript' })).toBeTruthy();
  });

  it('a session that has ended opens on Context', async () => {
    status = 'STOPPED';
    list = liveList([]);
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    expect(await screen.findByRole('navigation', { name: 'Context sections' })).toBeTruthy();
    expect(calls).not.toContain(`${BASE}/transcript`);
  });

  it('reads neither the stored transcript nor the Context on the way to the live transcript', async () => {
    await opened();
    expect(calls).not.toContain(`${BASE}/transcript`);
    expect(calls.filter((path) => path === `${BASE}/activity`)).toHaveLength(1);
  });

  it('shows the live transcript by default, with no control to hide it', async () => {
    await opened();
    expect(screen.getByRole('heading', { name: 'Live transcript' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /(show|hide).*transcript/i })).toBeNull();
    sendLine(1, 'How have you felt since the last cycle?');
    sendLine(2, 'More tired in the first week.', 'Patient');
    expect(screen.getByText('How have you felt since the last cycle?')).toBeTruthy();
    expect(within(screen.getByTestId('live-transcript-lines')).getByText('Patient')).toBeTruthy();
  });

  it('does not read the transcript aloud: aria-live is off on it, polite on state changes', async () => {
    await opened();
    expect(screen.getByTestId('live-transcript-lines').getAttribute('aria-live')).toBe('off');
    sendState({ type: 'paused', status: 'PAUSED' });
    const announcer = screen.getByTestId('running-announcer');
    expect(announcer.getAttribute('aria-live')).toBe('polite');
    expect(announcer.textContent?.trim()).toBe('Recording paused');
  });

  it('updates the header from a frame, and only this consultation counts', async () => {
    await opened();
    sendState({ consultationId: 'c-other', type: 'stopped', status: 'STOPPED' });
    expect(screen.getByText(/Encounter 3 recording for/)).toBeTruthy();
    sendState({ seq: 12, type: 'paused', status: 'PAUSED', encounterSeq: 3 });
    expect(screen.getByText(/Encounter 3 paused for 0:0\d/)).toBeTruthy();
  });

  it('offers Refresh with no count at the start: frames carry only state changes, so no count does not mean nothing new', async () => {
    await opened();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
    expect(screen.queryByText(/state change/)).toBeNull();
    expect(screen.queryByRole('button', { name: /new event/ })).toBeNull();
  });

  it('counts state changes beside Refresh, and reads nothing until it is used', async () => {
    await opened();
    const reads = () => calls.filter((path) => path === `${BASE}/activity`).length;
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    const before = reads();

    sendState({ type: 'paused', status: 'PAUSED' });
    sendState({ seq: 12, type: 'started', status: 'RECORDING', version: 7 });
    expect(reads()).toBe(before);
    expect(screen.getByText('2 state changes since the last refresh')).toBeTruthy();

    const refresh = screen.getByRole('button', { name: 'Refresh' });
    refresh.focus();
    fireEvent.click(refresh);
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(screen.queryByText(/state changes? since/)).toBeNull();
    expect(document.activeElement).toBe(refresh);
  });

  it('Refresh also re-reads the guardrail notices, so the count on their tab does not go stale', async () => {
    await opened();
    const reads = () => calls.filter((path) => path === `${BASE}/guardrail-notices`).length;
    await waitFor(() => expect(reads()).toBeGreaterThan(0));
    const before = reads();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
  });

  it('counts one state change in the singular, and activity not at all', async () => {
    await opened();
    sendState({ type: 'activity', status: 'RECORDING' });
    expect(screen.queryByText(/state changes? since/)).toBeNull();
    sendState({ seq: 12, type: 'paused', status: 'PAUSED' });
    expect(screen.getByText('1 state change since the last refresh')).toBeTruthy();
  });

  it('jumps to the newest row, because the list is oldest first and a refresh adds at the bottom', async () => {
    await opened();
    const list = await screen.findByRole('feed');
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 4_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Go to latest' }));
    expect(list.scrollTop).toBe(4_000);
  });

  it('clears the count when the session ends and the feed refreshes by itself', async () => {
    status = 'STOPPED';
    list = liveList([liveSession({ status: 'STOPPED' })]);
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await waitFor(() => expect(tenantStream()).toBeTruthy());
    act(() => tenantStream()?.open());
    sendState({ type: 'processing_changed', status: 'STOPPED', processing: 'SUMMARIZING' });
    expect(screen.getByText('1 state change since the last refresh')).toBeTruthy();
    sendState({ seq: 12, type: 'approved', status: 'APPROVED', version: 7 });
    await waitFor(() => expect(screen.queryByText(/state changes? since/)).toBeNull());
  });

  it('going to the latest transcript line keeps focus in the transcript when the control goes away', async () => {
    await opened();
    const pane = screen.getByTestId('live-transcript-lines');
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, get: () => 4_000 });
    fireEvent.scroll(pane);
    const go = screen.getByRole('button', { name: 'Go to the latest line' });
    go.focus();
    fireEvent.click(go);
    expect(screen.queryByRole('button', { name: 'Go to the latest line' })).toBeNull();
    expect(document.activeElement).toBe(pane);
  });

  it('attachments that failed to load can be tried again', async () => {
    let failing = true;
    const original = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://test.local');
      if (url.pathname === `${BASE}/attachments` && failing) return Response.json({ message: 'boom' }, { status: 400 });
      return (original as typeof fetch)(input, init);
    });
    await opened();
    const card = await screen.findByRole('region', { name: 'Attachments' });
    const again = await within(card).findByRole('button', { name: 'Try again' });
    failing = false;
    fireEvent.click(again);
    expect(await within(card).findByText('Biopsy report.pdf')).toBeTruthy();
  });

  it('with no attachments, says when that was true', async () => {
    const original = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://test.local');
      if (url.pathname === `${BASE}/attachments`) return Response.json([]);
      return (original as typeof fetch)(input, init);
    });
    await opened();
    const card = await screen.findByRole('region', { name: 'Attachments' });
    expect(await within(card).findByText('None when last checked')).toBeTruthy();
    expect(within(card).queryByText('None yet.')).toBeNull();
  });

  it('lists finished parts as playable through the player, and the running encounter as not yet', async () => {
    await opened();
    const card = await screen.findByRole('region', { name: 'Recording' });
    await within(card).findByRole('button', { name: 'Play encounter 1' });
    expect(within(card).getByText('Encounter 1 · 18:02')).toBeTruthy();
    expect(within(card).getByText('Encounter 2 · 14:11')).toBeTruthy();
    expect(within(card).getByText('Encounter 3 · in progress')).toBeTruthy();
    expect(within(card).getByText('Playable after it stops')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Play encounter 3' })).toBeNull();
  });

  it('lists attachments with their status', async () => {
    await opened();
    const card = await screen.findByRole('region', { name: 'Attachments' });
    expect(await within(card).findByText('Biopsy report.pdf')).toBeTruthy();
    expect(within(card).getByText('Ready')).toBeTruthy();
  });

  it('a closed frame ends the transcript and says why, keeping the lines', async () => {
    await opened();
    sendLine(1, 'A line');
    const source = transcriptStream();
    act(() => source?.send({ type: 'closed', reason: 'not_recording', status: 'OPEN', lastSeq: 1, at: 'x' }));
    expect(source?.closed).toBe(true);
    expect(screen.getByText('Recording has not started yet.')).toBeTruthy();
    expect(screen.getByText('A line')).toBeTruthy();
  });

  it('when recording stops, the view returns to the plain screen and the recording is read again', async () => {
    await opened();
    const reads = () => calls.filter((path) => path === `${BASE}/recording`).length;
    await waitFor(() => expect(reads()).toBe(1));
    sendState({ type: 'stopped', status: 'STOPPED' });
    expect(screen.queryByRole('heading', { name: 'Live transcript' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Session stages' })).toBeNull();
    await waitFor(() => expect(reads()).toBe(2));
    expect(transcriptStream()?.closed).toBe(true);
  });

  it('a session that starts recording while open turns into the running view', async () => {
    status = 'OPEN';
    list = liveList([liveSession({ status: 'OPEN', lastSegmentAt: null })]);
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await waitFor(() => expect(tenantStream()).toBeTruthy());
    act(() => tenantStream()?.open());
    expect(screen.queryByRole('heading', { name: 'Live transcript' })).toBeNull();
    expect(transcriptStream()).toBeUndefined();

    sendState({ type: 'started', status: 'RECORDING' });
    expect(screen.getByRole('heading', { name: 'Live transcript' })).toBeTruthy();
    await waitFor(() => expect(transcriptStream()).toBeTruthy());
  });

  it('a silent session says so in the strip, on the tick and with no frame', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    list = liveList([liveSession({ stateSince: new Date(Date.now() - 60_000).toISOString(), lastSegmentAt: new Date(Date.now() - 1_000).toISOString() })], { silentAfterMs: 5_000 });
    await opened();
    expect(screen.queryByText(/No transcript for/)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(screen.getByText(/No transcript for \d+ s/)).toBeTruthy();
  });

  it('says when its state may be out of date, and Try again reconnects', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await opened();
    for (let drop = 0; drop < 6; drop += 1) {
      act(() => tenantStream()?.fail());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
    }
    expect(screen.getByText(/Live updates stopped at/)).toBeTruthy();
    const before = FakeEventSource.instances.length;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(FakeEventSource.instances.length).toBe(before + 1);
  });

  it('closes both streams on unmount', async () => {
    const view = await opened();
    const streams = [tenantStream(), transcriptStream()];
    view.unmount();
    expect(streams.every((source) => source?.closed)).toBe(true);
  });

  it('a consultation that has ended opens no stream and reads no live list', async () => {
    status = 'APPROVED';
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findByRole('tab', { name: 'Context' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(calls).not.toContain('/api/hope/admin/consultations/live');
    expect(screen.queryByRole('heading', { name: 'Live transcript' })).toBeNull();
  });

  it('other roles get the plain screen: no stream and no live read', async () => {
    session = {
      ...SESSION,
      user: { ...SESSION.user, roles: ['DOCTOR'] },
      effectiveUser: { ...SESSION.effectiveUser, roles: ['DOCTOR'] },
    };
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findByRole('tab', { name: 'Context' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(calls).not.toContain('/api/hope/admin/consultations/live');
  });

  it('has no axe violations', async () => {
    const view = await opened();
    sendLine(1, 'A line');
    await screen.findByRole('button', { name: 'Play encounter 1' });
    expect(await axe(view.container)).toHaveNoViolations();
  });
});
