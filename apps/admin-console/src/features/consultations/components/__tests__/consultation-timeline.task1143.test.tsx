/**
 * TASK-1143 AC-9, AC-10, AC-20 — the Timeline tab: every kind of event in time order, grouped by
 * encounter, each with its actor; "Play from" on what plays; a detail panel for the rows that are
 * not items; and the tab set with Encounters gone. The player stays alive across tabs.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { GUARDRAIL_NOTICE_DEFAULT_MESSAGES } from '@arcaai/types';
import { createTestQueryClient } from '@/test/render';
import { ConsultationActivityScreen } from '../activity/consultation-activity-screen';

vi.mock('@arcaai/ui/components/timeline/renderers/image-grid-renderer', () => ({ ImageGridRenderer: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

beforeAll(() => {
  const box = (height: number) => ({ width: 800, height, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return box(this.hasAttribute('data-index') ? 100 : 2000);
  };
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-index') ? 100 : 2000;
    },
  });
});

const BASE = '/api/hope/admin/consultations/c-1';

const OPENED = { entryType: 'lifecycle', at: '2026-11-03T09:36:00.000Z', type: 'opened', actor: { userId: 'u-1' }, actorName: 'Dr. Asha Rao' };
const PRE = {
  entryType: 'item',
  id: 'pre-1',
  kind: 'PRE_SUMMARY',
  encounterSeq: null,
  occurredAt: '2026-11-03T09:38:00.000Z',
  source: 'ai',
  latestVersion: { number: 1, content: 'Last visit BP high', changeSource: 'ai_generated', changedBy: null, createdAt: '2026-11-03T09:38:00.000Z' },
  versionCount: 1,
  edited: false,
  run: {
    runId: 'run-1',
    workflowSlug: 'note',
    workflowVersion: 1,
    agentSlug: 'pre-writer',
    agentVersion: 1,
    model: 'm',
    provider: 'p',
    durationMs: 100,
    tokensIn: 1,
    tokensOut: 1,
    contextUsed: 1,
    contextWindow: 10,
    costMicros: 1,
    costBasis: null,
    stopReason: null,
    startedAt: '2026-11-03T09:38:00.000Z',
  },
};
const STARTED = { entryType: 'lifecycle', at: '2026-11-03T09:42:00.000Z', type: 'started', encounterSeq: 1, actor: { userId: 'u-1' }, actorName: 'Dr. Asha Rao', recordingOffsetMs: 0 };
const ATTACHED = {
  entryType: 'item',
  id: 'att-1',
  kind: 'ATTACHMENT',
  encounterSeq: 1,
  occurredAt: '2026-11-03T09:58:00.000Z',
  source: 'user',
  latestVersion: { number: 1, content: 'Readings', changeSource: 'initial', changedBy: 'u-1', changedByName: 'Dr. Asha Rao', createdAt: '2026-11-03T09:58:00.000Z' },
  versionCount: 1,
  edited: false,
  recordingOffsetMs: 960_000,
};
const SUMMARIZING = {
  entryType: 'lifecycle',
  at: '2026-11-03T10:12:00.000Z',
  type: 'processing_changed',
  encounterSeq: 1,
  status: 'STOPPED',
  processing: 'SUMMARIZING',
  actorName: null,
};
const FAILED_FILE = {
  entryType: 'attachment_failure',
  attachmentId: 'af-1',
  occurredAt: '2026-11-03T14:09:00.000Z',
  kind: 'image',
  status: 'FAILED',
  failureCode: 'ATTACHMENT_TYPE_UNSUPPORTED',
  encounterSeq: 2,
  actor: { userId: 'u-1' },
  actorName: 'Dr. Asha Rao',
  recordingOffsetMs: 1_800_000,
};

const PAGE = {
  consultationId: 'c-1',
  status: 'STOPPED',
  processing: 'IDLE',
  encounters: [
    { seq: 1, visitType: 'new', externalRef: null, startedAt: '2026-11-03T09:42:00.000Z', endedAt: '2026-11-03T10:11:00.000Z', recordingStartMs: 0, recordingEndMs: 1_740_000, gapAfter: { fromAt: '2026-11-03T10:11:00.000Z', toAt: '2026-11-03T14:05:00.000Z', durationMs: 14_040_000 } },
    { seq: 2, visitType: 'revisit', externalRef: null, startedAt: '2026-11-03T14:05:00.000Z', endedAt: '2026-11-03T14:22:00.000Z', recordingStartMs: 1_740_000, recordingEndMs: 2_760_000 },
  ],
  items: [OPENED, PRE, STARTED, ATTACHED, SUMMARIZING, FAILED_FILE],
  nextCursor: null,
  hasMore: false,
};

const RECORDING = {
  contextItemId: 'rec-1',
  versionNumber: 1,
  codec: 'opus',
  totalMs: 2_760_000,
  parts: [
    { audioRecordingId: 'a', encounterSeq: 1, startMs: 0, durationMs: 1_740_000, url: 'https://blob.test/a', expiresAt: '2099-01-01T00:00:00.000Z' },
    { audioRecordingId: 'b', encounterSeq: 2, startMs: 1_740_000, durationMs: 1_020_000, url: 'https://blob.test/b', expiresAt: '2099-01-01T00:00:00.000Z' },
  ],
};

function stub() {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      urls.push(url);
      if (url.pathname === `${BASE}/activity`) {
        const kinds = url.searchParams.get('kinds')?.split(',');
        const kindOf = (entry: (typeof PAGE.items)[number]) => ('kind' in entry && entry.entryType === 'item' ? entry.kind : entry.entryType === 'lifecycle' ? 'LIFECYCLE' : 'ATTACHMENT');
        return Response.json({ ...PAGE, items: PAGE.items.filter((entry) => !kinds || kinds.includes(kindOf(entry))) });
      }
      if (url.pathname === `${BASE}/recording`) return Response.json(RECORDING);
      if (url.pathname === `${BASE}/transcript`) return Response.json({ consultationId: 'c-1', items: [], nextCursor: null, hasMore: false });
      if (url.pathname.includes('/versions')) return Response.json([]);
      if (url.pathname.includes('/runs')) return Response.json([]);
      if (url.pathname.includes('guardrail')) return Response.json({ consultationId: 'c-1', items: [], nextCursor: null, hasMore: false, limit: 100 });
      return Response.json({ message: 'not stubbed' }, { status: 404 });
    }),
  );
  return urls;
}

type FetchImpl = ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined;

const NOTICE = {
  schemaVersion: 1,
  noticeId: 'n-1',
  type: 'guardrail.blocked',
  direction: 'inbound',
  action: 'block',
  checks: [],
  itemIds: ['pre-1'],
  messageKey: 'guardrail.blocked.inbound',
  defaultMessage: GUARDRAIL_NOTICE_DEFAULT_MESSAGES['guardrail.blocked.inbound'],
  requiresAcknowledgement: false,
};
function fetchWithNotices(original: FetchImpl) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://test.local');
    if (url.pathname.endsWith('/guardrail-notices')) return Response.json([NOTICE, { ...NOTICE, noticeId: 'n-2', itemIds: ['att-1'] }]);
    return (original as NonNullable<FetchImpl>)(input, init);
  };
}

function fetchWithItems(original: FetchImpl, ...extra: unknown[]) {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://test.local');
    if (url.pathname === `${BASE}/activity`) return Response.json({ ...PAGE, items: [...PAGE.items, ...extra] });
    return (original as NonNullable<FetchImpl>)(input, init);
  };
}

function renderScreen(searchParams = '') {
  const queryClient = createTestQueryClient();
  return render(
    <NuqsTestingAdapter searchParams={searchParams} hasMemory>
      <QueryClientProvider client={queryClient}>
        <ConsultationActivityScreen consultationId="c-1" />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

const rows = () => screen.getAllByRole('article').filter((el) => el.getAttribute('data-slot') === 'timeline-item');
const articleOf = (title: string) => rows().find((el) => el.querySelector('[id$="-title"]')?.textContent === title) as HTMLElement;
const openTab = (name: string) => {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
};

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

describe('Tabs (AC-20)', () => {
  it('offers Timeline, Recording, Context, Notes & versions, AI runs and Guardrail, with no Encounters tab', async () => {
    stub();
    renderScreen();
    await screen.findByRole('tab', { name: 'Timeline' });
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Timeline', 'Recording', 'Context', 'Notes & versions', 'AI runs', 'Guardrail']);
  });

  it('an old ?tab=encounters link opens the Timeline', async () => {
    stub();
    renderScreen('tab=encounters');
    await screen.findByText('Consultation opened');
    expect(screen.getByRole('tab', { name: 'Timeline' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('The header and the tab list, from the boards', () => {
  // The evidence review reads a gateway route that has never existed, so the link could only ever say Not found.
  it('offers no way to the evidence review, and the way back to the list', async () => {
    stub();
    renderScreen();
    await screen.findByRole('link', { name: 'Back to consultations' });
    expect(screen.queryByRole('link', { name: 'Review evidence' })).toBeNull();
  });

  it('counts the guardrail notices on the tab, and shows no count without any', async () => {
    stub();
    renderScreen();
    await screen.findByText('Consultation opened');
    expect(screen.getByRole('tab', { name: 'Guardrail' })).toBeTruthy();
    cleanup();

    vi.mocked(fetch).mockImplementation(fetchWithNotices(vi.mocked(fetch).getMockImplementation()));
    renderScreen();
    expect(await screen.findByRole('tab', { name: 'Guardrail 2' })).toBeTruthy();
  });
});

describe('Focus on a jump between tabs', () => {
  it('moves to the tab that opened when a control in the old tab sends the person there', async () => {
    stub();
    renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    fireEvent.click(within(articleOf('Attachment failed: Image')).getByRole('button', { name: /^Attachment failed/ }));
    const panel = await screen.findByRole('region', { name: 'Event detail' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Open in Context' }));
    const tab = screen.getByRole('tab', { name: 'Context' });
    await waitFor(() => expect(tab.getAttribute('aria-selected')).toBe('true'));
    await waitFor(() => expect(document.activeElement).toBe(tab));
  });

  it('does not take focus when the tab was chosen with the tab list or the page first opened', async () => {
    stub();
    renderScreen('tab=context');
    await screen.findByRole('tab', { name: 'Context' });
    expect(document.activeElement).toBe(document.body);
  });
});

describe('Event detail in words', () => {
  it('names feedback reasons instead of showing their codes', async () => {
    stub();
    const FEEDBACK = { entryType: 'feedback', id: 'fb-1', occurredAt: '2026-11-03T09:40:00.000Z', actor: { userId: 'u-1' }, rating: 'down', reasonCodes: ['wrong_medication_or_dose', 'too_long'], comment: null, target: null };
    vi.mocked(fetch).mockImplementation(fetchWithItems(vi.mocked(fetch).getMockImplementation(), FEEDBACK));
    renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    const row = articleOf('Feedback');
    expect(row.textContent).not.toContain('wrong_medication_or_dose');
    expect(row.textContent).toContain('Wrong medication or dose, Too long');
    fireEvent.click(within(row).getByRole('button', { name: /^Feedback/ }));
    const panel = await screen.findByRole('region', { name: 'Event detail' });
    expect(panel.textContent).not.toContain('too_long');
    expect(within(panel).getByText('Wrong medication or dose, Too long')).toBeTruthy();
  });
});

describe('Timeline rows (AC-9)', () => {
  it('lists lifecycle moves, processing moves, attachments and failures in time order', async () => {
    stub();
    renderScreen();
    await screen.findByText('Consultation opened');
    const titles = rows().map((el) => el.querySelector('[id$="-title"]')?.textContent);
    expect(titles).toEqual(['Consultation opened', 'Pre-summary', 'Recording started', 'Attachment', 'Summarizing', 'Attachment failed: Image']);
  });

  it('groups by encounter, with what happened before the first one under its own heading', async () => {
    stub();
    renderScreen();
    await screen.findByText('Consultation opened');
    const bands = [...document.querySelectorAll('[data-slot="timeline-band"]')].map((el) => el.textContent);
    expect(bands[0]).toBe('Before recording');
    expect(bands[1]).toMatch(/^Encounter 1 · new · \d\d:\d\d–\d\d:\d\d · 29m$/);
    expect(bands[2]).toBe('Away 3h 54m');
    expect(bands[3]).toMatch(/^Encounter 2 · revisit · \d\d:\d\d–\d\d:\d\d · 17m$/);
  });

  it('names the actor on every row, including the AI and the system', async () => {
    stub();
    renderScreen();
    await screen.findByText('Consultation opened');
    expect(within(articleOf('Consultation opened')).getByText('Dr. Asha Rao')).toBeTruthy();
    expect(within(articleOf('Pre-summary')).getByText('AI · pre-writer')).toBeTruthy();
    expect(within(articleOf('Attachment')).getByText('Dr. Asha Rao')).toBeTruthy();
    expect(within(articleOf('Summarizing')).getByText('System')).toBeTruthy();
    expect(within(articleOf('Attachment failed: Image')).getByText('Dr. Asha Rao')).toBeTruthy();
  });

  it('says why a file failed', async () => {
    stub();
    renderScreen();
    await screen.findByText('Consultation opened');
    expect(within(articleOf('Attachment failed: Image')).getByText(/This file type is not supported/)).toBeTruthy();
  });

  it('filters to session events and to attachments on the gateway', async () => {
    const urls = stub();
    renderScreen();
    await screen.findByText('Consultation opened');
    const group = screen.getByRole('group', { name: 'Activity type' });
    fireEvent.click(within(group).getByRole('button', { name: 'Session' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('kinds')).toBe('LIFECYCLE'));
    await waitFor(() => expect(rows().map((el) => el.querySelector('[id$="-title"]')?.textContent)).toEqual(['Consultation opened', 'Recording started', 'Summarizing']));
    fireEvent.click(within(group).getByRole('button', { name: 'Attachments' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('kinds')).toBe('ATTACHMENT'));
  });
});

describe('Play from (AC-10)', () => {
  it('shows only on a row inside a recorded part', async () => {
    stub();
    renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    expect(within(articleOf('Attachment')).getByRole('button', { name: 'Play from 16:00' })).toBeTruthy();
    expect(within(articleOf('Consultation opened')).queryByRole('button', { name: /^Play from/ })).toBeNull();
    expect(within(articleOf('Pre-summary')).queryByRole('button', { name: /^Play from/ })).toBeNull();
  });

  it('seeks there and plays, without selecting the row', async () => {
    stub();
    renderScreen();
    const button = await screen.findByRole('button', { name: 'Play from 16:00' });
    fireEvent.click(button);
    await waitFor(() => expect(document.querySelector('audio')?.getAttribute('src')).toBe('https://blob.test/a'));
    fireEvent.loadedMetadata(document.querySelector('audio') as HTMLAudioElement);
    expect((document.querySelector('audio') as HTMLAudioElement).currentTime).toBe(960);
    expect(play).toHaveBeenCalledTimes(1);
    expect(articleOf('Attachment').getAttribute('data-selected')).toBe('false');
  });
});

describe('Detail panel for an event that is not an item', () => {
  it('opens on a lifecycle row with when, who, encounter and the recording position, and closes with Escape', async () => {
    stub();
    renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    fireEvent.click(within(articleOf('Recording started')).getByRole('button', { name: /^Recording started/ }));
    const panel = await screen.findByRole('region', { name: 'Event detail' });
    expect(within(panel).getByRole('heading', { name: 'Recording started' })).toBeTruthy();
    expect(within(panel).getByText('Dr. Asha Rao')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Play from 0:00' })).toBeTruthy();
    fireEvent.keyDown(panel, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Event detail' })).toBeNull());
  });

  it('says what a processing move changed, and when it is not in the recording', async () => {
    stub();
    renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    fireEvent.click(within(articleOf('Summarizing')).getByRole('button', { name: /^Summarizing/ }));
    const panel = await screen.findByRole('region', { name: 'Event detail' });
    expect(within(panel).getByText('Stopped · Summarizing')).toBeTruthy();
    expect(within(panel).getByText('Not in the recording')).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: /^Play from/ })).toBeNull();
  });

  it('links a failed file to the attachments in Context', async () => {
    stub();
    renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    fireEvent.click(within(articleOf('Attachment failed: Image')).getByRole('button', { name: /^Attachment failed/ }));
    const panel = await screen.findByRole('region', { name: 'Event detail' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Open in Context' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('true'));
  });

  it('adds the recording position to an item detail', async () => {
    stub();
    renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    fireEvent.click(within(articleOf('Attachment')).getByRole('button', { name: /^Attachment/ }));
    const panel = await screen.findByRole('region', { name: /Attachment/ });
    expect(within(panel).getByText('Play from 16:00')).toBeTruthy();
  });
});

describe('Player across tabs (AC-13, the brief)', () => {
  it('shows on Timeline, Recording and Context, and on other tabs only while something is playing, keeping one audio element', async () => {
    stub();
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    const element = document.querySelector('audio');
    await waitFor(() => expect(play).toHaveBeenCalled());

    openTab('Recording');
    expect(await screen.findByRole('region', { name: 'Consultation recording' })).toBeTruthy();
    openTab('Context');
    expect(await screen.findByRole('region', { name: 'Consultation recording' })).toBeTruthy();
    openTab('Notes & versions');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Notes & versions' }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.getByRole('region', { name: 'Consultation recording' })).toBeTruthy();

    expect(document.querySelector('audio')).toBe(element);
    expect(element?.getAttribute('src')).toBe('https://blob.test/a');
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });

  it('gives a Pause on a tab with no player of its own, and the player stays until that tab is left, so focus has somewhere to be', async () => {
    stub();
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'Play' }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    for (const tab of ['AI runs', 'Guardrail', 'Notes & versions']) {
      openTab(tab);
      await waitFor(() => expect(screen.getByRole('tab', { name: tab }).getAttribute('aria-selected')).toBe('true'));
      expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
    }
    const pause = screen.getByRole('button', { name: 'Pause' });
    pause.focus();
    fireEvent.click(pause);
    expect(await screen.findByRole('button', { name: 'Play' })).toBe(pause);
    expect(document.activeElement).toBe(pause);

    openTab('AI runs');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Consultation recording' })).toBeNull());
    openTab('Notes & versions');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Notes & versions' }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.queryByRole('region', { name: 'Consultation recording' })).toBeNull();
  });

  it('shows no player on those tabs when nothing has played', async () => {
    stub();
    renderScreen('tab=notes');
    await screen.findByRole('tab', { name: 'Timeline' });
    expect(screen.queryByRole('region', { name: 'Consultation recording' })).toBeNull();
  });

  it('does not read the recording on a tab without a player, until one is opened', async () => {
    const urls = stub();
    renderScreen('tab=notes');
    await waitFor(() => expect(urls.some((url) => url.pathname === `${BASE}/activity`)).toBe(true));
    await screen.findByRole('tab', { name: 'Timeline' });
    expect(urls.filter((url) => url.pathname === `${BASE}/recording`)).toHaveLength(0);
    openTab('Timeline');
    await waitFor(() => expect(urls.filter((url) => url.pathname === `${BASE}/recording`)).toHaveLength(1));
  });
});

describe('Accessibility (AC-21)', () => {
  it('has no axe violations on the Timeline', async () => {
    stub();
    const { container } = renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
