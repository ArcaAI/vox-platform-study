/**
 * TASK-1149 AC-1 to AC-8 — one Consultations list: no tabs, live groups above Finished, chips in the
 * URL, every row a link to the page, and no live connection for anyone but a tenant or super admin.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import type { ConsultationLiveList } from '@arcaai/types';
import { renderWithProviders } from '@/test/render';
import type { Consultation } from '../../api/types';
import { FakeEventSource } from '../../live/__tests__/fake-event-source';
import { liveFrame, liveList, liveSession } from '../../live/__tests__/live-fixtures';
import { ConsultationsScreen } from '../consultations-screen';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function () {
    return { width: 1280, height: 800, top: 0, left: 0, right: 1280, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
});

function sessionOf(roles: string[], overrides: Record<string, unknown> = {}) {
  const elevated = roles.includes('SUPER_ADMIN');
  return {
    user: { id: 'u-1', username: 'u', email: 'u@hope.local', roles, tenantId: elevated ? null : 't-1' },
    isElevated: elevated,
    workingTenantId: elevated ? 't-1' : null,
    workingTenantName: 'Sunrise',
    impersonatingUserId: null,
    impersonatingUsername: null,
    effectiveUser: { id: 'u-1', username: 'u', email: 'u@hope.local', roles, tenantId: elevated ? null : 't-1', departmentId: null },
    effectiveIsElevated: elevated,
    effectiveTenantId: 't-1',
    ...overrides,
  };
}

function listed(overrides: Partial<Consultation> = {}): Consultation {
  return {
    id: 'done-1',
    patientId: 'pt_done000001',
    doctorId: 'd-2',
    doctor: { id: 'd-2', username: 'dr.thomas', firstName: 'Sara', lastName: 'Thomas' },
    departmentId: 'dep-2',
    department: { id: 'dep-2', name: 'Paediatrics' },
    appointmentDate: '2026-11-04',
    status: 'APPROVED',
    createdAt: '2026-11-04T08:00:00.000Z',
    updatedAt: '2026-11-04T09:00:00.000Z',
    ...overrides,
  };
}

let session: ReturnType<typeof sessionOf>;
let liveBody: ConsultationLiveList;
let listBody: { rows: Consultation[]; count: number };
let liveReads = 0;
let listReads = 0;

const MIXED = () =>
  liveList([
    liveSession({ id: 'failed', patientId: 'pt_failed0000', status: 'STOPPED', processing: 'FAILED', processingReason: 'NOTE_GENERATION_FAILED' }),
    liveSession({ id: 'recording', patientId: 'pt_record0000', doctorId: 'd-1', departmentId: 'dep-1' }),
    liveSession({ id: 'other', patientId: 'pt_other00000', doctorId: 'd-9', departmentId: 'dep-9', doctor: { id: 'd-9', username: 'dr.other' }, status: 'PAUSED' }),
    liveSession({ id: 'stopped', patientId: 'pt_stopped000', status: 'STOPPED', processingReason: 'NOTE_READY' }),
  ]);

beforeEach(() => {
  liveReads = 0;
  listReads = 0;
  session = sessionOf(['TENANT_ADMIN']);
  liveBody = MIXED();
  // `stopped` is on this page too (the list knows active sessions), and `open-listed` is still active.
  listBody = {
    rows: [listed(), listed({ id: 'stopped', patientId: 'pt_stopped000', status: 'STOPPED' }), listed({ id: 'open-listed', patientId: 'pt_openlist00', status: 'OPEN' })],
    count: 44,
  };
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/auth/session')) return Response.json(session);
      if (url.includes('/api/auth/stream-ticket')) return Response.json({ ticket: 't', expiresAt: 1, scope: 'x' });
      if (url.includes('users/me/settings')) return Response.json([]);
      if (url.includes('admin/consultations/live')) {
        liveReads += 1;
        return Response.json(liveBody);
      }
      if (url.includes('admin/consultations/aggregate')) {
        return Response.json({
          buckets: [{ key: '2026-11', label: 'Nov', start: '2026-11-01T00:00:00.000Z', end: '2026-11-30T00:00:00.000Z', newVisits: 31, revisits: 17, total: 48 }],
          totals: { total: 48, newVisits: 31, revisits: 17 },
          granularity: 'month',
          refreshedAt: '2026-11-04T00:00:00.000Z',
        });
      }
      if (url.includes('admin/consultations')) {
        listReads += 1;
        return Response.json({ data: listBody.rows, count: listBody.count, limit: 25, page: 1 });
      }
      return Response.json({ message: `unexpected ${url}` }, { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const grid = () => within(screen.getByRole('grid', { name: 'Consultations' }));
const link = (id: string) => document.querySelector<HTMLAnchorElement>(`[data-session-link="${id}"]`);
// Sorted: a group's own order is `stateSince`, which the fixtures do not pin.
const inGroup = (group: string) => Array.from(document.querySelectorAll(`[data-session-link][data-group="${group}"]`), (node) => node.getAttribute('data-session-link') as string).sort();
const chip = (name: RegExp) => within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name });

async function opened(searchParams = '', onUrlUpdate?: (event: { searchParams: URLSearchParams }) => void) {
  const view = renderWithProviders(<ConsultationsScreen />, { searchParams, onUrlUpdate });
  await waitFor(() => expect(document.querySelector('[data-slot="data-grid-row"]')).toBeTruthy());
  return view;
}

async function connected(searchParams = '') {
  const view = await opened(searchParams);
  await waitFor(() => expect(FakeEventSource.instances.length).toBeGreaterThan(0));
  act(() => FakeEventSource.last().open());
  return view;
}

describe('AC-1 one list', () => {
  it('shows the groups in order on one page with no tabs', async () => {
    await opened();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getAllByRole('grid', { name: 'Consultations' })).toHaveLength(1);
    expect(grid().getAllByRole('rowheader').map((header) => header.textContent?.replace(/group,.*/, '').trim())).toEqual([
      'Needs attention 1',
      'In session 2',
      'After the session 1',
      'Finished 40',
    ]);
    expect(inGroup('attention')).toEqual(['failed']);
    expect(inGroup('session')).toEqual(['other', 'recording']);
    expect(inGroup('after')).toEqual(['stopped']);
  });

  it('Finished shows only terminal rows, and never a row already in a live group', async () => {
    await opened();
    expect(inGroup('done')).toEqual(['done-1']);
    expect(link('open-listed')).toBeNull();
    expect(document.querySelectorAll('[data-session-link="stopped"]')).toHaveLength(1);
  });

  it('counts consultations, running sessions and attention in the header', async () => {
    await opened();
    expect(screen.getByText('44 consultations')).toBeTruthy();
    expect(screen.getByText('4 running or open')).toBeTruthy();
    expect(screen.getByText('1 needs attention')).toBeTruthy();
  });

  it('has no axe violations with groups and the feed open', async () => {
    const view = await connected();
    fireEvent.click(screen.getByRole('button', { name: 'Latest changes' }));
    expect(await axe(view.container)).toHaveNoViolations();
  });
});

describe('AC-2 realtime in place', () => {
  it('a frame moves the row to its new group with no reload', async () => {
    await connected();
    expect(inGroup('session')).toContain('recording');
    act(() => FakeEventSource.last().send(liveFrame({ consultationId: 'recording', type: 'stopped', status: 'STOPPED', processing: 'FINALIZING_TRANSCRIPT' })));
    expect(inGroup('after')).toContain('recording');
    expect(inGroup('session')).not.toContain('recording');
    expect(liveReads).toBe(1);
  });

  it('a session that ends leaves the live groups and arrives in Finished from a new list read', async () => {
    await connected();
    const before = listReads;
    listBody = { rows: [listed(), listed({ id: 'recording', patientId: 'pt_record0000', status: 'APPROVED' })], count: 44 };
    act(() => FakeEventSource.last().send(liveFrame({ consultationId: 'recording', type: 'approved', status: 'APPROVED' })));
    await waitFor(() => expect(inGroup('done')).toContain('recording'), { timeout: 4_000 });
    expect(listReads).toBe(before + 1);
    expect(liveReads).toBe(1);
  });

  it('Refresh re-reads the list and the totals, never the audited live list', async () => {
    await connected();
    const before = listReads;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(listReads).toBe(before + 1));
    expect(liveReads).toBe(1);
  });
});

describe('AC-3 chips', () => {
  it('counts each chip, in the URL, default All', async () => {
    const updates: string[] = [];
    await opened('', (event) => updates.push(event.searchParams.toString()));
    expect(chip(/^All 44$/).getAttribute('aria-pressed')).toBe('true');
    chip(/^Needs attention 1$/);
    chip(/^In session 2$/);
    chip(/^After the session 1$/);
    fireEvent.click(chip(/^Finished 40$/));
    await waitFor(() => expect(updates.at(-1)).toContain('show=done'));
    await waitFor(() => expect(inGroup('session')).toEqual([]));
    expect(inGroup('done')).toEqual(['done-1']);
    fireEvent.click(chip(/^All 44$/));
    await waitFor(() => expect(updates.at(-1)).not.toContain('show='));
  });

  it.each([
    ['attention', ['failed']],
    ['session', ['other', 'recording']],
    ['after', ['stopped']],
  ])('?show=%s opens on that group alone', async (show, ids) => {
    await opened(`?show=${show}`);
    expect(Array.from(document.querySelectorAll('[data-session-link]'), (node) => node.getAttribute('data-session-link')).sort()).toEqual(ids);
  });

  it('?view=live and an unknown ?show= open All', async () => {
    await opened('?view=live');
    expect(chip(/^All/).getAttribute('aria-pressed')).toBe('true');
    expect(inGroup('done')).toEqual(['done-1']);
    cleanup();
    await opened('?show=nonsense');
    expect(chip(/^All/).getAttribute('aria-pressed')).toBe('true');
  });

  it('leaves the Finished number off when the live list is truncated', async () => {
    liveBody = liveList(MIXED().sessions, { truncated: true, total: 912 });
    await opened();
    expect(chip(/^Finished$/)).toBeTruthy();
    expect(screen.getByText('912 running or open')).toBeTruthy();
    expect(grid().getAllByRole('rowheader').at(-1)?.textContent).toMatch(/^Finished\s*group/);
  });

  it('says so when a live group is empty, and offers the way back', async () => {
    liveBody = liveList([]);
    await waitForEmptyGroup('?show=session');
    expect(screen.getByText('No active sessions right now')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'See all consultations' })).toBeTruthy();
  });

  async function waitForEmptyGroup(search: string) {
    renderWithProviders(<ConsultationsScreen />, { searchParams: search });
    await screen.findByRole('group', { name: 'Show' });
  }
});

describe('filters', () => {
  const filter = (rules: unknown[]) => `?f=${encodeURIComponent(JSON.stringify(rules))}`;

  it('narrows live rows client-side by doctor and sends the same filter to the list', async () => {
    const view = await opened(filter([['doctorId', 'iLike', 'text', 'd-9']]));
    expect(view).toBeTruthy();
    expect(inGroup('session')).toEqual(['other']);
    expect(inGroup('attention')).toEqual([]);
    const listCall = vi.mocked(fetch).mock.calls.map(([url]) => String(url)).find((url) => /admin\/consultations\?/.test(url));
    expect(new URLSearchParams(listCall?.split('?')[1]).get('doctorId')).toBe('d-9');
  });

  it('narrows live rows by department, patient and status', async () => {
    await opened(filter([['departmentId', 'iLike', 'text', 'dep-9']]));
    expect(inGroup('session')).toEqual(['other']);
    cleanup();
    await opened(filter([['patientId', 'iLike', 'text', 'pt_record0000']]));
    expect(inGroup('session')).toEqual(['recording']);
    cleanup();
    await opened(filter([['status', 'eq', 'select', 'PAUSED']]));
    expect(inGroup('session')).toEqual(['other']);
    expect(inGroup('after')).toEqual([]);
  });

  it('the type filter narrows Finished, cannot judge a live row, and takes the Finished number off', async () => {
    listBody = { rows: [listed(), listed({ id: 'revisit-1', patientId: 'pt_revisit000', parentConsultationId: 'done-1' })], count: 44 };
    await opened(filter([['type', 'eq', 'select', 'revisit']]));
    expect(inGroup('done')).toEqual(['revisit-1']);
    expect(inGroup('session')).toEqual(['other', 'recording']);
    expect(chip(/^Finished$/)).toBeTruthy();
  });
});

describe('AC-4 columns', () => {
  it('has the seven columns in order, in every group', async () => {
    await opened();
    expect(grid().getAllByRole('columnheader').map((header) => header.textContent?.trim())).toEqual([
      'Patient',
      'Status',
      'Doctor',
      'Enc.',
      'Auto-close',
      'Last activity',
      'Consult',
    ]);
  });

  it('fills every column on a live row and on a finished row', async () => {
    const soon = new Date(Date.now() + 30 * 60_000).toISOString();
    liveBody = liveList([liveSession({ id: 'recording', patientId: 'pt_record0000', encounterCount: 3, processing: 'SUMMARIZING', autoCloseAt: soon })]);
    listBody = { rows: [listed({ encounters: [{ seq: 1, visitType: 'new-visit', externalRef: null, startedAt: '2026-11-04T08:00:00.000Z', endedAt: null, recordingStartMs: null, recordingEndMs: null }] })], count: 2 };
    await opened();

    const liveCells = within(link('recording')?.closest('[role="row"]') as HTMLElement).getAllByRole('gridcell').map((cell) => cell.textContent ?? '');
    expect(liveCells[0]).toContain('pt_reco\u2026');
    expect(liveCells[1]).toContain('Recording');
    expect(liveCells[1]).toContain('Summarizing');
    expect(liveCells[2]).toContain('Anjali Varma');
    expect(liveCells[2]).toContain('Cardiology');
    expect(liveCells[3]).toBe('3');
    expect(liveCells[4]).toMatch(/in 30 min/);
    expect(liveCells[5]).toMatch(/ago|just now/);
    expect(liveCells[6]).toBe('recordin\u2026');

    const doneCells = within(link('done-1')?.closest('[role="row"]') as HTMLElement).getAllByRole('gridcell').map((cell) => cell.textContent ?? '');
    expect(doneCells[1]).toContain('Approved');
    expect(doneCells[2]).toContain('Sara Thomas');
    expect(doneCells[2]).toContain('Paediatrics');
    expect(doneCells[3]).toBe('1');
    expect(doneCells[4]).toContain('\u2014');
  });

  it('marks a near deadline on the row, in words as well as tone', async () => {
    liveBody = liveList([liveSession({ id: 'recording', autoCloseAt: new Date(Date.now() + 20 * 60_000).toISOString() })]);
    await opened();
    const cell = within(link('recording')?.closest('[role="row"]') as HTMLElement).getByText(/in 20 min/);
    expect(cell.className).toContain('text-warning-strong');
  });
});

describe('AC-5 a row opens the page', () => {
  it('every row is one real link to the page, and no sheet opens', async () => {
    await opened();
    expect(link('failed')?.getAttribute('href')).toBe('/consultations/failed');
    const done = link('done-1') as HTMLAnchorElement;
    expect(done.getAttribute('href')).toBe('/consultations/done-1');
    expect(within(done.closest('[role="row"]') as HTMLElement).getAllByRole('link')).toHaveLength(1);
    fireEvent.click(done.closest('[role="row"]') as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('AC-6 latest changes', () => {
  it('is off by default, and the toggle puts it beside the table', async () => {
    await connected();
    const toggle = screen.getByRole('button', { name: 'Latest changes' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('complementary', { name: 'Latest changes' })).toBeNull();
    fireEvent.click(toggle);
    expect(await screen.findByRole('complementary', { name: 'Latest changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Latest changes' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('AC-7 clean frame', () => {
  it('shows the totals in a thin strip, with no developer wording', async () => {
    await opened();
    const strip = screen.getByRole('region', { name: 'New vs revisit aggregate' });
    expect(await within(strip).findByText('31 new')).toBeTruthy();
    expect(within(strip).getByText('17 revisit')).toBeTruthy();
    expect(within(strip).getByRole('img', { name: 'New vs revisit consultations' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/GET \/admin|aggregate\?from|buckets|Filter mismatch|empty is not an error/);
  });
});

describe('AC-8 other roles', () => {
  it.each([
    ['a doctor', ['DOCTOR']],
    ['a department admin', ['DEPARTMENT_ADMIN']],
  ])('%s gets the same table with every listed row, and nothing live', async (_who, roles) => {
    session = sessionOf(roles);
    await opened('?view=live&show=attention');
    expect(link('done-1')).toBeTruthy();
    expect(link('open-listed')).toBeTruthy();
    expect(link('stopped')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Pause updates' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Latest changes' })).toBeNull();
    expect(grid().queryByRole('rowheader')).toBeNull();
    expect(grid().getAllByRole('columnheader')).toHaveLength(7);
    expect(liveReads).toBe(0);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  it('goes by the effective identity: a super admin impersonating a doctor gets nothing live', async () => {
    session = sessionOf(['SUPER_ADMIN'], {
      effectiveUser: { id: 'u-2', username: 'd', email: 'd@hope.local', roles: ['DOCTOR'], tenantId: 't-1', departmentId: null },
      effectiveIsElevated: false,
    });
    await opened();
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
    expect(liveReads).toBe(0);
  });

  it('a super admin with no working tenant keeps the cross-tenant totals, with no live call', async () => {
    session = sessionOf(['SUPER_ADMIN'], { workingTenantId: null, effectiveTenantId: null });
    renderWithProviders(<ConsultationsScreen />, { searchParams: '?view=live' });
    expect(await screen.findByText(/Select a working tenant to browse consultations/)).toBeTruthy();
    expect(await screen.findByText('31 new')).toBeTruthy();
    expect(screen.queryByRole('grid', { name: 'Consultations' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
    expect(liveReads).toBe(0);
    expect(listReads).toBe(0);
  });

  it('a refused live read leaves the same table, with no stream and no live chips', async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/auth/session')) return Response.json(session);
      if (url.includes('users/me/settings')) return Response.json([]);
      if (url.includes('admin/consultations/live')) return Response.json({ statusCode: 403, code: 'CONSULTATION_LIVE_FORBIDDEN', message: 'no' }, { status: 403 });
      if (url.includes('admin/consultations/aggregate')) return Response.json({ buckets: [], totals: { total: 0, newVisits: 0, revisits: 0 }, granularity: 'day', refreshedAt: '2026-11-04T00:00:00.000Z' });
      return Response.json({ data: listBody.rows, count: 44, limit: 25, page: 1 });
    });
    await opened();
    expect(link('open-listed')).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Show' })).toBeNull();
    expect(FakeEventSource.instances).toHaveLength(0);
  });
});
