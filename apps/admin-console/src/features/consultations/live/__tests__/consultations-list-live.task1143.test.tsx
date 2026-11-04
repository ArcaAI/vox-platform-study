/**
 * TASK-1143 AC-1, AC-2, AC-5, AC-6, AC-7, AC-21, carried into the one list by TASK-1149: the live rows
 * and their connection, against fetch and EventSource stubs.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { ConsultationLiveList } from '@arcaai/types';
import { renderWithProviders } from '@/test/render';
import { ConsultationsScreen } from '../../components/consultations-screen';
import { FakeEventSource } from './fake-event-source';
import { liveFrame, liveList, liveSession } from './live-fixtures';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function () {
    return { width: 1280, height: 800, top: 0, left: 0, right: 1280, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
});

const SESSION = {
  user: { id: 'u-1', username: 'u', email: 'u@hope.local', roles: ['TENANT_ADMIN'], tenantId: 't-1' },
  isElevated: false,
  workingTenantId: null,
  workingTenantName: 'Sunrise',
  impersonatingUserId: null,
  impersonatingUsername: null,
  effectiveUser: { id: 'u-1', username: 'u', email: 'u@hope.local', roles: ['TENANT_ADMIN'], tenantId: 't-1', departmentId: null },
  effectiveIsElevated: false,
  effectiveTenantId: 't-1',
};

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
      if (url.includes('/api/auth/session')) return Response.json(SESSION);
      if (url.includes('users/me/settings')) return Response.json([]);
      if (url.includes('/api/auth/stream-ticket')) {
        ticketCalls += 1;
        return Response.json({ ticket: `tkt-${ticketCalls}`, expiresAt: 1, scope: 'x' });
      }
      if (url.includes('admin/consultations/live')) return read();
      if (url.includes('admin/consultations/aggregate')) {
        return Response.json({ buckets: [], totals: { total: 0, newVisits: 0, revisits: 0 }, granularity: 'day', refreshedAt: '2026-11-04T00:00:00.000Z' });
      }
      if (url.includes('admin/consultations')) return Response.json({ data: [], count: 0, limit: 25, page: 1 });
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
  return renderWithProviders(<ConsultationsScreen />, { searchParams });
}

/** The chips and the rows or the empty body: the grid is past its layout read and the live read. */
async function settled() {
  await screen.findByRole('group', { name: 'Show' });
  await waitFor(() => expect(document.querySelector('[data-slot="data-grid-row"], [data-slot="empty"]')).toBeTruthy());
}

async function connected(searchParams = '') {
  const view = renderScreen(searchParams);
  await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
  act(() => FakeEventSource.last().open());
  await settled();
  return view;
}

const send = (frame: unknown) => act(() => FakeEventSource.last().send(frame));
const GROUP_KEY = [
  [/Needs attention/, 'attention'],
  [/In session/, 'session'],
  [/After the session/, 'after'],
] as const;
const keyOf = (name: RegExp) => GROUP_KEY.find(([pattern]) => pattern.source === name.source)?.[1] as string;
/** The rows of one group: the grid draws a flat list of rows under a heading row. */
const rowsOf = (name: RegExp) => Array.from(document.querySelectorAll(`[data-session-link][data-group="${keyOf(name)}"]`)).map((link) => link.closest('[role="row"]') as HTMLElement);
const hasGroup = (name: RegExp) => rowsOf(name).length > 0;
const linkOf = (name: RegExp, index = 0) => within(rowsOf(name)[index]).getByRole('link');
const feed = () => screen.getByRole('complementary', { name: 'Latest changes' });
const openFeed = () => fireEvent.click(screen.getByRole('button', { name: 'Latest changes' }));

const MIXED = () =>
  liveList([
    liveSession({ id: 'failed', patientId: 'pt_failed0000', status: 'STOPPED', processing: 'FAILED', processingReason: 'NOTE_GENERATION_FAILED' }),
    liveSession({ id: 'hold', patientId: 'pt_hold000000', status: 'STOPPED', processing: 'AWAITING_REVIEW', processingReason: 'GUARDRAIL_HOLD' }),
    liveSession({ id: 'recording', patientId: 'pt_record0000' }),
    liveSession({ id: 'paused', patientId: 'pt_paused0000', status: 'PAUSED' }),
    liveSession({ id: 'open', patientId: 'pt_open000000', status: 'OPEN', lastSegmentAt: null, encounterCount: 0 }),
    liveSession({ id: 'stopped', patientId: 'pt_stopped000', status: 'STOPPED', processingReason: 'NOTE_READY' }),
  ]);

describe('Live rows', () => {
  it('lists active sessions in their groups, with links and masked patient ids', async () => {
    serve(MIXED());
    await connected();

    expect(screen.getByRole('heading', { level: 1, name: 'Consultations' })).toBeTruthy();
    expect(screen.getByText('6 running or open')).toBeTruthy();
    expect(screen.getByText('2 need attention')).toBeTruthy();
    expect(rowsOf(/Needs attention/)).toHaveLength(2);
    expect(rowsOf(/In session/)).toHaveLength(3);
    expect(rowsOf(/After the session/)).toHaveLength(1);

    const link = linkOf(/After the session/);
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
    const attention = rowsOf(/Needs attention/);
    expect(within(attention[0]).getByText(/Processing failed/)).toBeTruthy();
    expect(within(attention[0]).getByText(/Note generation failed/)).toBeTruthy();
    expect(within(attention[1]).getByText(/Guardrail hold/)).toBeTruthy();
  });

  it('labels recording in words beside the dot, so state is never colour alone', async () => {
    await connected();
    const [row] = rowsOf(/In session/);
    expect(within(row).getByText('Recording')).toBeTruthy();
    expect(row.querySelector('[data-color-role="success"]')).toBeTruthy();
  });

  it('moves a row and adds to the feed when a frame arrives, with no further read', async () => {
    const fetchMock = vi.mocked(fetch);
    await connected();
    openFeed();
    const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).includes('admin/consultations/live')).length;
    expect(reads()).toBe(1);

    send(liveFrame({ type: 'stopped', status: 'STOPPED', processing: 'FINALIZING_TRANSCRIPT' }));
    expect(rowsOf(/After the session/)).toHaveLength(1);
    expect(within(await screen.findByRole('complementary', { name: 'Latest changes' })).getByText('Recording stopped')).toBeTruthy();
    expect(reads()).toBe(1);
  });

  it('shows the same masked id in the feed', async () => {
    await connected();
    openFeed();
    await screen.findByRole('complementary', { name: 'Latest changes' });
    send(liveFrame());
    expect(within(feed()).getByText('pt_44s1\u2026')).toBeTruthy();
  });

  it('announces a change politely, without the patient, with the feed closed', async () => {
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
    expect(hasGroup(/Needs attention/)).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(within(rowsOf(/Needs attention/)[0]).getByText(/No transcript for/)).toBeTruthy();
    expect(screen.getByTestId('live-announcer').textContent).toMatch(/needs attention/i);

    send(liveFrame({ type: 'activity', status: 'RECORDING', at: new Date().toISOString() }));
    expect(hasGroup(/Needs attention/)).toBe(false);
    expect(within(rowsOf(/In session/)[0]).getByText(/\d+ s ago/)).toBeTruthy();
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

    expect(rowsOf(/In session/)).toHaveLength(1);
    expect(screen.getByText(/Paused at \d\d:\d\d:\d\d\. 2 updates waiting\./)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Resume updates' }));
    expect(rowsOf(/After the session/)).toHaveLength(1);
    expect(screen.queryByText(/updates waiting/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Pause updates' })).toBeTruthy();
  });

  it('pause freezes the clock too: silence does not move', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve(liveList([liveSession()], { silentAfterMs: 5_000 }));
    await connected();
    fireEvent.click(screen.getByRole('button', { name: 'Pause updates' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(hasGroup(/Needs attention/)).toBe(false);
  });

  it('keeps listening with no active sessions', async () => {
    serve(liveList([]));
    await connected();
    expect(screen.getByText('No consultations yet')).toBeTruthy();
    expect(FakeEventSource.last().closed).toBe(false);
  });

  it('says when a chip empties the list', async () => {
    await connected('?show=after');
    expect(screen.getByText('No sessions in this group')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'See all consultations' })).toBeTruthy();
  });

  it('notes a capped list clearly', async () => {
    serve(liveList([liveSession()], { truncated: true, total: 912 }));
    await connected();
    expect(screen.getByText('Showing 1 of 912 active sessions: the most recently active ones. Chips and groups count only these.')).toBeTruthy();
  });

  it('shows skeletons while the first read is in flight', async () => {
    read = () => Response.json(liveList([liveSession()]));
    const fetchMock = vi.mocked(fetch);
    const real = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).includes('admin/consultations/live')) return new Promise<Response>(() => undefined);
      return (real as typeof fetch)(input, init);
    });
    renderScreen();
    await waitFor(() => expect(document.querySelector('[data-slot="skeleton"]')).toBeTruthy());
    await screen.findByRole('grid', { name: 'Consultations' });
    expect(document.querySelector('[data-slot="data-grid-row"]')).toBeNull();
  });

  it('a refused read opens no stream and shows no restricted card: the list stands', async () => {
    read = () => Response.json({ statusCode: 403, code: 'CONSULTATION_LIVE_FORBIDDEN', message: 'no' }, { status: 403 });
    renderScreen();
    expect(await screen.findByText('No consultations yet')).toBeTruthy();
    expect(screen.queryByText('Restricted')).toBeNull();
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('a missing working tenant asks for one, above the list', async () => {
    read = () => Response.json({ statusCode: 400, code: 'CONSULTATION_LIVE_TENANT_REQUIRED', message: 'pick' }, { status: 400 });
    renderScreen();
    expect(await screen.findByText(/Select a working tenant to see running sessions/)).toBeTruthy();
    expect(screen.getByText(/Live monitoring runs one tenant at a time/)).toBeTruthy();
  });

  it('a failed first read offers a retry, above the list', async () => {
    read = () => Response.json({ message: 'boom' }, { status: 400 });
    renderScreen();
    expect(await screen.findByRole('button', { name: /Retry/ })).toBeTruthy();
    expect(screen.getByText(/Couldn.t load the live sessions/)).toBeTruthy();
  });

  it('says read-only in the footer', async () => {
    await connected();
    expect(screen.getByText('Read-only. Rows of running and open sessions update as they change, with session state only, never clinical content.')).toBeTruthy();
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
    expect(within(rowsOf(/Needs attention/)[0]).getByText('Workflow failed')).toBeTruthy();

    send({ type: 'governing_run', consultationId: 'running', governingRunStatus: 'TIMED_OUT', at: new Date().toISOString(), seq: 11 });
    expect(rowsOf(/Needs attention/).some((row) => within(row).queryByText('Workflow timed out'))).toBe(true);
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
    expect(document.activeElement).toBe(linkOf(/After the session/));
  });

  it('moves focus to the table when the focused session left and others remain', async () => {
    serve(liveList([liveSession({ id: 'a', patientId: 'pt_aaaaaaaaaa' }), liveSession({ id: 'b', patientId: 'pt_bbbbbbbbbb' })]));
    await connected();
    screen.getByRole('link', { name: /pt_aaaa/ }).focus();
    send(liveFrame({ consultationId: 'a', type: 'approved', status: 'APPROVED' }));
    expect(screen.queryByRole('link', { name: /pt_aaaa/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('grid', { name: 'Consultations' }));
  });

  it('keeps focus on the table when the last session left and nothing is listed', async () => {
    await connected();
    screen.getByRole('link', { name: /pt_44s1/ }).focus();
    send(liveFrame({ type: 'approved', status: 'APPROVED' }));
    expect(screen.getByText('No consultations yet')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('grid', { name: 'Consultations' }));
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
