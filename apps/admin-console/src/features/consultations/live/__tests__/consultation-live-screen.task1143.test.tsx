/**
 * TASK-1143 AC-1, AC-2, AC-5, AC-6, AC-7, AC-21 — the Live view against fetch and EventSource stubs.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { Tabs, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import type { ConsultationLiveList } from '@arcaai/types';
import { renderWithProviders } from '@/test/render';
import { ConsultationLiveScreen } from '../consultation-live-screen';
import { FakeEventSource } from './fake-event-source';
import { liveFrame, liveList, liveSession } from './live-fixtures';

let read: () => Response;
let ticketCalls = 0;

beforeEach(() => {
  ticketCalls = 0;
  read = () => Response.json(liveList([liveSession()]));
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/auth/stream-ticket')) {
        ticketCalls += 1;
        return Response.json({ ticket: `tkt-${ticketCalls}`, expiresAt: 1, scope: 'x' });
      }
      if (url.includes('admin/consultations/live')) return read();
      return Response.json({ message: `unexpected ${url}` }, { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function serve(list: ConsultationLiveList) {
  read = () => Response.json(list);
}

function renderScreen(searchParams = '') {
  return renderWithProviders(
    <Tabs value="live">
      <ConsultationLiveScreen
        tenantId="t-1"
        tabs={(count) => (
          <TabsList variant="line">
            <TabsTrigger value="live">Live {count ?? ''}</TabsTrigger>
            <TabsTrigger value="all">All consultations</TabsTrigger>
          </TabsList>
        )}
      />
    </Tabs>,
    { searchParams },
  );
}

async function connected(searchParams = '') {
  const view = renderScreen(searchParams);
  await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
  act(() => FakeEventSource.last().open());
  return view;
}

const send = (frame: unknown) => act(() => FakeEventSource.last().send(frame));
const groupOf = (name: RegExp) => screen.getByRole('rowgroup', { name });

const MIXED = () =>
  liveList([
    liveSession({ id: 'failed', patientId: 'pt_failed0000', status: 'STOPPED', processing: 'FAILED', processingReason: 'NOTE_GENERATION_FAILED' }),
    liveSession({ id: 'hold', patientId: 'pt_hold000000', status: 'STOPPED', processing: 'AWAITING_REVIEW', processingReason: 'GUARDRAIL_HOLD' }),
    liveSession({ id: 'recording', patientId: 'pt_record0000' }),
    liveSession({ id: 'paused', patientId: 'pt_paused0000', status: 'PAUSED' }),
    liveSession({ id: 'open', patientId: 'pt_open000000', status: 'OPEN', lastSegmentAt: null, encounterCount: 0 }),
    liveSession({ id: 'stopped', patientId: 'pt_stopped000', status: 'STOPPED', processingReason: 'NOTE_READY' }),
  ]);

describe('Live view', () => {
  it('lists active sessions in their groups, with counts, links and masked patient ids', async () => {
    serve(MIXED());
    await connected();

    expect(screen.getByRole('heading', { level: 1, name: 'Consultations' })).toBeTruthy();
    expect(screen.getByText('6 active sessions · 2 need attention')).toBeTruthy();
    expect(within(groupOf(/Needs attention/)).getAllByRole('link')).toHaveLength(2);
    expect(within(groupOf(/In session/)).getAllByRole('link')).toHaveLength(3);
    expect(within(groupOf(/After the session/)).getAllByRole('link')).toHaveLength(1);

    const link = within(groupOf(/After the session/)).getByRole('link');
    expect(link.getAttribute('href')).toBe('/consultations/stopped');
    expect(link.textContent).toContain('pt_stop\u2026');
    expect(document.body.textContent).not.toContain('pt_stopped000');
    expect(screen.getAllByText('Anjali Varma').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Cardiology').length).toBeGreaterThan(0);
  });

  it('has no control to hide patient names: there are none to hide', async () => {
    await connected();
    expect(screen.queryByRole('button', { name: /patient names/i })).toBeNull();
  });

  it('says why a session needs attention, in words', async () => {
    serve(MIXED());
    await connected();
    const attention = groupOf(/Needs attention/);
    expect(within(attention).getByText(/Processing failed/)).toBeTruthy();
    expect(within(attention).getByText(/Note generation failed/)).toBeTruthy();
    expect(within(attention).getByText(/Guardrail hold/)).toBeTruthy();
  });

  it('labels recording in words beside the dot, so state is never colour alone', async () => {
    await connected();
    const row = within(groupOf(/In session/)).getByRole('link').closest('tr') as HTMLElement;
    expect(within(row).getByText('Recording')).toBeTruthy();
    expect(row.querySelector('[data-color-role="success"]')).toBeTruthy();
  });

  it('filters by tile, in the URL', async () => {
    serve(MIXED());
    const updates: string[] = [];
    const view = renderWithProviders(
      <Tabs value="live">
        <ConsultationLiveScreen tenantId="t-1" tabs={() => <TabsList variant="line"><TabsTrigger value="live">Live</TabsTrigger></TabsList>} />
      </Tabs>,
      { onUrlUpdate: (event) => updates.push(event.searchParams.toString()) },
    );
    expect(view).toBeTruthy();
    await screen.findByRole('rowgroup', { name: /Needs attention/ });

    const tile = screen.getByRole('button', { name: /2\s*Need attention/ });
    expect(tile.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(tile);
    await waitFor(() => expect(screen.queryByRole('rowgroup', { name: /In session/ })).toBeNull());
    expect(screen.getByRole('rowgroup', { name: /Needs attention/ })).toBeTruthy();
    expect(updates.at(-1)).toContain('group=attention');
    expect(screen.getByRole('button', { name: /2\s*Need attention/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('opens already filtered from the URL', async () => {
    serve(MIXED());
    await connected('?group=after');
    expect(screen.queryByRole('rowgroup', { name: /In session/ })).toBeNull();
    expect(screen.getByRole('rowgroup', { name: /After the session/ })).toBeTruthy();
  });

  it('moves a row and adds to the feed when a frame arrives, with no further read', async () => {
    const fetchMock = vi.mocked(fetch);
    await connected();
    const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('admin/consultations/live')).length;
    expect(reads()).toBe(1);

    send(liveFrame({ type: 'stopped', status: 'STOPPED', processing: 'FINALIZING_TRANSCRIPT' }));
    expect(within(groupOf(/After the session/)).getByRole('link')).toBeTruthy();
    expect(within(screen.getByRole('complementary', { name: 'Latest changes' })).getByText('Recording stopped')).toBeTruthy();
    expect(reads()).toBe(1);
  });

  it('shows the same masked id in the feed', async () => {
    await connected();
    send(liveFrame());
    const feed = screen.getByRole('complementary', { name: 'Latest changes' });
    expect(within(feed).getByText('pt_44s1\u2026')).toBeTruthy();
  });

  it('announces a change politely, without the patient', async () => {
    await connected();
    send(liveFrame());
    const region = screen.getByTestId('live-announcer');
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.textContent?.trim()).toBe('Recording paused');
  });

  it('a session goes silent on the tick with no frame, and returns on an activity frame', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve(liveList([liveSession()], { silentAfterMs: 5_000 }));
    await connected();
    expect(screen.queryByRole('rowgroup', { name: /Needs attention/ })).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    const attention = groupOf(/Needs attention/);
    expect(within(attention).getByText(/No transcript for/)).toBeTruthy();
    expect(screen.getByTestId('live-announcer').textContent).toMatch(/needs attention/i);

    send(liveFrame({ type: 'activity', status: 'RECORDING', at: new Date().toISOString() }));
    expect(screen.queryByRole('rowgroup', { name: /Needs attention/ })).toBeNull();
    expect(within(groupOf(/In session/)).getByText(/Transcript \d+ s ago/)).toBeTruthy();
  });

  it('shows the age of its data while reconnecting, and the attempt', async () => {
    await connected();
    act(() => FakeEventSource.last().fail());
    expect(screen.getByText('Reconnecting to live updates.')).toBeTruthy();
    expect(screen.getByText(/States below are from \d\d:\d\d:\d\d and may be out of date\. Attempt 1\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: /pt_44s1/ })).toBeTruthy();
  });

  it('names the reconnect in the header too', async () => {
    await connected();
    expect(screen.getByText('Live')).toBeTruthy();
    act(() => FakeEventSource.last().fail());
    expect(screen.getByText('Reconnecting')).toBeTruthy();
  });

  it('keeps Resume within reach when the connection drops during a pause', async () => {
    await connected();
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
    act(() => FakeEventSource.last().fail());
    expect(screen.getByText('Reconnecting to live updates.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    expect(screen.getByRole('button', { name: 'Pause updates' })).toBeTruthy();
  });

  it('stops pulsing the dot once the data is not current', async () => {
    await connected();
    expect(document.querySelector('[data-slot="status-dot-pulse"]')).toBeTruthy();
    act(() => FakeEventSource.last().fail());
    expect(document.querySelector('[data-slot="status-dot-pulse"]')).toBeNull();
  });

  it('says when the connection is lost, and Try again opens a new one with a new ticket', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await connected();
    for (let drop = 0; drop < 6; drop += 1) {
      act(() => FakeEventSource.last().fail());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
    }
    expect(screen.getByText(/Live updates stopped at \d\d:\d\d:\d\d\./)).toBeTruthy();
    expect(screen.getByText('Nothing here is current. Sessions may have started or ended since.')).toBeTruthy();
    const opened = FakeEventSource.instances.length;
    const tickets = ticketCalls;

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(FakeEventSource.instances.length).toBe(opened + 1);
    expect(ticketCalls).toBe(tickets + 1);
    act(() => FakeEventSource.last().open());
    expect(screen.queryByText(/Live updates stopped at/)).toBeNull();
  });

  it('pause freezes the rows, counts what waits, and resume applies it', async () => {
    await connected();
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
    send(liveFrame({ seq: 11 }));
    send(liveFrame({ type: 'stopped', status: 'STOPPED', version: 7, seq: 12 }));

    expect(within(groupOf(/In session/)).getByRole('link')).toBeTruthy();
    expect(screen.getByText(/Paused at \d\d:\d\d:\d\d\. 2 updates waiting\./)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    expect(within(groupOf(/After the session/)).getByRole('link')).toBeTruthy();
    expect(screen.queryByText(/updates waiting/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Pause updates' })).toBeTruthy();
  });

  it('pause freezes the clock too: time in state and silence do not move', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve(liveList([liveSession()], { silentAfterMs: 5_000 }));
    await connected();
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(screen.queryByRole('rowgroup', { name: /Needs attention/ })).toBeNull();
  });

  it('shows the no-sessions state, and keeps listening', async () => {
    serve(liveList([]));
    await connected();
    expect(screen.getByText('No active sessions right now')).toBeTruthy();
    expect(screen.getByText('A session appears here as soon as a doctor opens it. This page keeps listening.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'See all consultations' })).toBeTruthy();
    expect(FakeEventSource.last().closed).toBe(false);
  });

  it('says when a filter empties the list', async () => {
    await connected('?group=after');
    expect(screen.getByText('No sessions in this group')).toBeTruthy();
  });

  it('notes a capped list clearly', async () => {
    serve(liveList([liveSession()], { truncated: true, total: 912 }));
    await connected();
    expect(screen.getByText('Showing 1 of 912 active sessions: the most recently active ones. Tiles and groups count only these.')).toBeTruthy();
  });

  it('shows skeletons while the first read is in flight', async () => {
    read = () => Response.json(liveList([liveSession()]));
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(() => undefined));
    renderScreen();
    expect(screen.getByRole('status', { name: 'Loading live sessions' })).toBeTruthy();
  });

  it('a refused read shows the restricted state and opens no stream', async () => {
    read = () => Response.json({ statusCode: 403, code: 'CONSULTATION_LIVE_FORBIDDEN', message: 'no' }, { status: 403 });
    renderScreen();
    expect(await screen.findByText('Restricted')).toBeTruthy();
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('a missing working tenant shows the select-a-tenant state', async () => {
    read = () => Response.json({ statusCode: 400, code: 'CONSULTATION_LIVE_TENANT_REQUIRED', message: 'pick' }, { status: 400 });
    renderScreen();
    expect(await screen.findByText('Select a working tenant')).toBeTruthy();
    expect(screen.getByText('Live monitoring runs one tenant at a time.')).toBeTruthy();
  });

  it('a failed first read offers a retry', async () => {
    read = () => Response.json({ message: 'boom' }, { status: 400 });
    renderScreen();
    expect(await screen.findByRole('button', { name: /Retry/ })).toBeTruthy();
  });

  it('says read-only in the footer', async () => {
    await connected();
    expect(screen.getByText('Read-only. Shows session state only, never clinical content.')).toBeTruthy();
  });

  it('closes the stream on unmount', async () => {
    const view = await connected();
    const source = FakeEventSource.last();
    view.unmount();
    expect(source.closed).toBe(true);
  });

  it('names a failed workflow in the row, in the words the list uses, and moves it on a frame', async () => {
    serve(liveList([liveSession({ id: 'run-failed', patientId: 'pt_runfail000', status: 'PAUSED', governingRunStatus: 'FAILED' }), liveSession({ id: 'running', patientId: 'pt_running000' })]));
    await connected();
    const attention = groupOf(/Needs attention/);
    expect(within(attention).getByText('Workflow failed')).toBeTruthy();

    send({ type: 'governing_run', consultationId: 'running', governingRunStatus: 'TIMED_OUT', at: new Date().toISOString(), seq: 11 });
    expect(within(groupOf(/Needs attention/)).getByText('Workflow timed out')).toBeTruthy();
    expect(screen.getByTestId('live-announcer').textContent).toContain('Workflow');
  });

  it('never shows a raw id when a doctor has no name', async () => {
    serve(liveList([liveSession({ doctor: null, doctorId: '7f3c9a10-aaaa-bbbb-cccc-000000000001' })]));
    await connected();
    expect(screen.getByText('Unknown doctor')).toBeTruthy();
    expect(document.body.textContent).not.toContain('7f3c9a10');
  });

  it('says so when the connection comes back after Try again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await connected();
    for (let drop = 0; drop < 6; drop += 1) {
      act(() => FakeEventSource.last().fail());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000);
      });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    act(() => FakeEventSource.last().open());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(screen.getByTestId('live-announcer').textContent).toContain('Live updates are back');
  });

  it('does not say the connection is back the first time it opens', async () => {
    await connected();
    expect(screen.getByTestId('live-announcer').textContent).not.toContain('back');
  });

  it('pause and resume are one control, so focus stays on it', async () => {
    await connected();
    const toggle = screen.getByRole('button', { name: 'Pause updates' });
    toggle.focus();
    fireEvent.click(toggle);
    expect(toggle.textContent).toBe('Resume updates');
    expect(document.activeElement).toBe(toggle);
    expect(screen.getAllByRole('button', { name: 'Resume updates' })).toHaveLength(1);
    fireEvent.click(toggle);
    expect(toggle.textContent).toBe('Pause updates');
    expect(document.activeElement).toBe(toggle);
  });

  it('keeps focus on a session whose row moved to another group', async () => {
    await connected();
    const link = screen.getByRole('link', { name: /pt_44s1/ });
    link.focus();
    expect(document.activeElement).toBe(link);
    send(liveFrame({ type: 'stopped', status: 'STOPPED' }));
    const moved = within(groupOf(/After the session/)).getByRole('link');
    expect(document.activeElement).toBe(moved);
  });

  it('moves focus to the table when the focused session left and others remain', async () => {
    serve(liveList([liveSession({ id: 'a', patientId: 'pt_aaaaaaaaaa' }), liveSession({ id: 'b', patientId: 'pt_bbbbbbbbbb' })]));
    await connected();
    screen.getByRole('link', { name: /pt_aaaa/ }).focus();
    send(liveFrame({ consultationId: 'a', type: 'approved', status: 'APPROVED' }));
    expect(screen.queryByRole('link', { name: /pt_aaaa/ })).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-slot="live-sessions-table"]'));
  });

  it('keeps focus in the view when the last session left and nothing is listed', async () => {
    await connected();
    screen.getByRole('link', { name: /pt_44s1/ }).focus();
    send(liveFrame({ type: 'approved', status: 'APPROVED' }));
    expect(screen.getByText('No active sessions right now')).toBeTruthy();
    expect(document.activeElement).toBe(document.querySelector('[data-slot="live-sessions"]'));
  });

  it('leaves focus alone when another session changes', async () => {
    serve(liveList([liveSession({ id: 'a', patientId: 'pt_aaaaaaaaaa' }), liveSession({ id: 'b', patientId: 'pt_bbbbbbbbbb' })]));
    await connected();
    const toggle = screen.getByRole('button', { name: 'Pause updates' });
    toggle.focus();
    send(liveFrame({ consultationId: 'a', type: 'stopped', status: 'STOPPED' }));
    expect(document.activeElement).toBe(toggle);
  });

  it('has no axe violations with rows, and when paused', async () => {
    serve(MIXED());
    const view = await connected();
    send(liveFrame({ consultationId: 'recording' }));
    expect(await axe(view.container)).toHaveNoViolations();
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
    expect(await axe(view.container)).toHaveNoViolations();
  });
});
