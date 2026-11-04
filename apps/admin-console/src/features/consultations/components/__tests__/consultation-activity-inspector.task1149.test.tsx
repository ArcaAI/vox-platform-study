/**
 * TASK-1149 AC-9 to AC-14, AC-16, AC-17 — one consultation page: the player on top, the timeline on the
 * left and an inspector on the right, with no page-level tabs. Clinical sections read only when they open.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

const RUN = {
  runId: 'run-1',
  workflowSlug: 'note',
  workflowVersion: 1,
  agentSlug: 'note-writer',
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
};
const OPENED = { entryType: 'lifecycle', at: '2026-11-03T09:36:00.000Z', type: 'opened', actor: { userId: 'u-1' }, actorName: 'Dr. Asha Rao' };
const NOTE = {
  entryType: 'item',
  id: 'note-1',
  kind: 'NOTE',
  encounterSeq: 1,
  occurredAt: '2026-11-03T09:58:00.000Z',
  source: 'ai',
  latestVersion: { number: 2, content: 'Plan: start statin', changeSource: 'user_edit', changedBy: 'u-1', changedByName: 'Dr. Asha Rao', createdAt: '2026-11-03T09:58:00.000Z' },
  versionCount: 2,
  edited: true,
  run: RUN,
  recordingOffsetMs: 960_000,
};
const FAILED_FILE = {
  entryType: 'attachment_failure',
  attachmentId: 'af-1',
  occurredAt: '2026-11-03T10:09:00.000Z',
  kind: 'image',
  status: 'FAILED',
  failureCode: 'ATTACHMENT_TYPE_UNSUPPORTED',
  encounterSeq: 1,
  actor: { userId: 'u-1' },
  actorName: 'Dr. Asha Rao',
};

const PAGE = {
  consultationId: 'c-1',
  status: 'STOPPED',
  processing: 'IDLE',
  encounters: [{ seq: 1, visitType: 'new', externalRef: null, startedAt: '2026-11-03T09:42:00.000Z', endedAt: '2026-11-03T10:11:00.000Z', recordingStartMs: 0, recordingEndMs: 1_740_000 }],
  items: [OPENED, NOTE, FAILED_FILE],
  nextCursor: null,
  hasMore: false,
  aggregates: { aiRunCount: 3, tokensIn: 10, tokensOut: 20, costMicros: 1, costBasis: [], editedItems: 1, feedbackUp: 2, feedbackDown: 1 },
};

const RECORDING = {
  contextItemId: 'rec-1',
  versionNumber: 1,
  codec: 'opus',
  totalMs: 1_740_000,
  parts: [{ audioRecordingId: 'a', encounterSeq: 1, startMs: 0, durationMs: 1_740_000, url: 'https://blob.test/a', expiresAt: '2099-01-01T00:00:00.000Z' }],
};

const TRANSCRIPT = {
  consultationId: 'c-1',
  items: [{ id: 's1', idx: 1, encounterSeq: 1, offsetMs: 0, durationMs: 4_000, speaker: 'Doctor', text: 'Good morning' }],
  nextCursor: null,
  hasMore: false,
};

const isContextRead = (url: URL) => url.pathname === `${BASE}/activity` && url.searchParams.get('kinds')?.includes('LIFECYCLE') === true && url.searchParams.get('limit') === '100';
const isRunsRead = (url: URL) => url.pathname === `${BASE}/activity` && url.searchParams.get('aiRuns') === 'true';

function stub({ items = PAGE.items, processing = 'IDLE', transcriptMore = false }: { items?: unknown[]; processing?: string; transcriptMore?: boolean } = {}) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      urls.push(url);
      if (url.pathname === `${BASE}/activity`) {
        const kinds = url.searchParams.get('kinds')?.split(',');
        const kindOf = (entry: unknown) => {
          const row = entry as { entryType: string; kind?: string };
          return row.entryType === 'item' ? row.kind : row.entryType === 'lifecycle' ? 'LIFECYCLE' : 'ATTACHMENT';
        };
        return Response.json({ ...PAGE, processing, items: items.filter((entry) => !kinds || kinds.includes(kindOf(entry) as string)) });
      }
      if (url.pathname === `${BASE}/recording`) return Response.json(RECORDING);
      if (url.pathname === `${BASE}/transcript`) return Response.json(url.searchParams.get('cursor') ? { ...TRANSCRIPT, items: [] } : { ...TRANSCRIPT, nextCursor: transcriptMore ? 'c-2' : null, hasMore: transcriptMore });
      if (url.pathname === `${BASE}/attachments`) return Response.json([]);
      if (url.pathname === `${BASE}/items/note-1/versions`) {
        return Response.json([
          { versionNumber: 1, changeSource: 'ai_generated', changedBy: null, createdAt: '2026-11-03T09:50:00.000Z' },
          { versionNumber: 2, changeSource: 'user_edit', changedBy: 'u-1', createdAt: '2026-11-03T09:58:00.000Z' },
        ]);
      }
      if (url.pathname === `${BASE}/items/note-1/versions/2`) {
        return Response.json({ versionNumber: 2, changeSource: 'user_edit', changedBy: 'u-1', createdAt: '2026-11-03T09:58:00.000Z', contextItemId: 'note-1', content: 'Plan: start statin' });
      }
      if (url.pathname === `${BASE}/items/note-1/versions/2/diff`) {
        return Response.json({ contextItemId: 'note-1', from: { versionNumber: 1, content: 'Plan: observe' }, to: { versionNumber: 2, content: 'Plan: start statin' } });
      }
      if (url.pathname.includes('/runs')) return Response.json([]);
      if (url.pathname === BASE) return Response.json({ id: 'c-1', patientId: 'alaas:E123456P01', doctorId: 'd-1', status: 'STOPPED', appointmentDate: '2026-11-03', createdAt: '2026-11-03T09:36:00.000Z', updatedAt: '2026-11-03T10:11:00.000Z', contextItems: [] });
      if (url.pathname.includes('guardrail')) return Response.json({ consultationId: 'c-1', items: [], nextCursor: null, hasMore: false, limit: 100 });
      return Response.json({ message: 'not stubbed' }, { status: 404 });
    }),
  );
  return urls;
}

function renderScreen(searchParams = '', onUrlUpdate?: (event: { searchParams: URLSearchParams; options: { history?: string } }) => void) {
  const queryClient = createTestQueryClient();
  return render(
    <NuqsTestingAdapter searchParams={searchParams} onUrlUpdate={onUrlUpdate} hasMemory>
      <QueryClientProvider client={queryClient}>
        <ConsultationActivityScreen consultationId="c-1" />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
}

const rowOf = (title: string) =>
  Array.from(document.querySelectorAll<HTMLElement>('article[data-slot="timeline-item"]')).find((el) => el.querySelector('[id$="-title"]')?.textContent === title) as HTMLElement;
const selectRow = (title: string) => fireEvent.click(rowOf(title).querySelector('[data-slot="timeline-item-row-select"]') as HTMLElement);
const inspectorTabs = () => within(screen.getByRole('tablist', { name: 'Inspector sections' }));
const openPanel = (name: string) => {
  const tab = inspectorTabs().getByRole('tab', { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
};
const selectedPanel = () => inspectorTabs().getAllByRole('tab').find((tab) => tab.getAttribute('aria-selected') === 'true')?.textContent;

async function goMobile() {
  window.innerWidth = 375;
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
  });
}

let play: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.innerWidth = 1024;
  play = vi.fn(async () => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play as unknown as () => Promise<void>);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.innerWidth = 1024;
});

describe('One page (AC-9)', () => {
  it('has no page-level tabs: player, then timeline with its filters, then the inspector', async () => {
    stub();
    renderScreen();
    const player = await screen.findByRole('region', { name: 'Consultation recording' });
    const feed = await screen.findByRole('feed');
    const inspector = screen.getByRole('tablist', { name: 'Inspector sections' });
    expect(screen.queryByRole('tab', { name: 'Timeline' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Recording' })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Notes/ })).toBeNull();
    expect(player.compareDocumentPosition(feed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(feed.compareDocumentPosition(inspector) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Activity type' })).toBeTruthy();
  });

  it('shows the totals on one line, under the status', async () => {
    stub();
    renderScreen();
    await screen.findByRole('feed');
    const totals = document.querySelector('dl[aria-label="Consultation totals"]') as HTMLElement;
    expect(totals.className).toContain('whitespace-nowrap');
    expect(totals.textContent).toContain('AI runs3');
  });

  it('has no axe violations', async () => {
    stub();
    const { container } = renderScreen();
    await screen.findByRole('button', { name: 'Play from 16:00' });
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('Playback stays (AC-11)', () => {
  it('pins the player, so it stays when the page itself has to scroll', async () => {
    stub();
    renderScreen();
    const player = await screen.findByRole('region', { name: 'Consultation recording' });
    expect(player.closest('[data-slot="activity-player"]')?.className).toContain('sticky');
  });

  it('keeps playing while the inspector changes, with one audio element and one read of the recording', async () => {
    const urls = stub();
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'Play from 16:00' }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    const audio = document.querySelector('audio');
    const player = screen.getByRole('region', { name: 'Consultation recording' });

    for (const name of ['Transcript', 'AI runs', 'Guardrail', 'Context']) {
      openPanel(name);
      await waitFor(() => expect(selectedPanel()).toBe(name));
    }
    selectRow('Note');
    await screen.findByRole('region', { name: 'Note details' });

    expect(document.querySelector('audio')).toBe(audio);
    expect(screen.getByRole('region', { name: 'Consultation recording' })).toBe(player);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    expect(urls.filter((url) => url.pathname === `${BASE}/recording`)).toHaveLength(1);
  });

  it('offers Play from that position on a row that has one, without selecting it', async () => {
    stub();
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'Play from 16:00' }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    expect(rowOf('Note').getAttribute('data-selected')).toBe('false');
    expect(within(rowOf('Consultation opened')).queryByRole('button', { name: /^Play from/ })).toBeNull();
  });
});

describe('Timeline rows (AC-10)', () => {
  it('previews an item in one line', async () => {
    stub();
    renderScreen();
    await screen.findByRole('feed');
    await waitFor(() => expect(rowOf('Note')).toBeTruthy());
    const preview = rowOf('Note').querySelector('[data-slot="activity-preview"]') as HTMLElement;
    expect(preview.textContent).toBe('Plan: start statin');
    expect(preview.className).toContain('line-clamp-1');
  });

  it('finds notes with the Notes filter, on the gateway', async () => {
    const urls = stub();
    renderScreen();
    await screen.findByRole('feed');
    fireEvent.click(within(screen.getByRole('group', { name: 'Activity type' })).getByRole('button', { name: 'Notes' }));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get('kinds')).toBe('NOTE,PRE_SUMMARY,CASE_NOTE'));
  });
});

describe('Inspector tabs (AC-12)', () => {
  it('offers Context, Transcript, AI runs and Guardrail, and opens on Context', async () => {
    stub();
    renderScreen();
    await screen.findByRole('feed');
    expect(inspectorTabs().getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Context', 'Transcript', 'AI runs', 'Guardrail']);
    expect(selectedPanel()).toBe('Context');
    expect(await screen.findByRole('navigation', { name: 'Context sections' })).toBeTruthy();
  });

  it('keeps the tab in the URL as ?panel=, and opens from it', async () => {
    stub();
    const onUrlUpdate = vi.fn();
    renderScreen('', onUrlUpdate);
    await screen.findByRole('feed');
    openPanel('AI runs');
    await waitFor(() => expect(onUrlUpdate.mock.calls.some(([event]) => event.searchParams.get('panel') === 'runs')).toBe(true));
    cleanup();

    stub();
    renderScreen('panel=transcript');
    await screen.findByRole('searchbox', { name: 'Search transcript' });
    expect(selectedPanel()).toBe('Transcript');
  });

  it('reads a clinical section only when its tab opens', async () => {
    const urls = stub();
    renderScreen();
    await screen.findByRole('navigation', { name: 'Context sections' });
    expect(urls.filter((url) => url.pathname === `${BASE}/transcript`)).toHaveLength(0);
    expect(urls.filter(isRunsRead)).toHaveLength(0);
    expect(urls.filter((url) => url.pathname === `${BASE}/attachments`)).toHaveLength(0);
    openPanel('Transcript');
    await screen.findByText('Good morning');
    expect(urls.filter((url) => url.pathname === `${BASE}/transcript`)).toHaveLength(1);
    expect(urls.filter(isRunsRead)).toHaveLength(0);
    openPanel('AI runs');
    await waitFor(() => expect(urls.filter(isRunsRead)).toHaveLength(1));
  });

  it('opens on AI runs without ever reading the Context', async () => {
    const urls = stub();
    renderScreen('panel=runs');
    await waitFor(() => expect(urls.filter(isRunsRead)).toHaveLength(1));
    expect(urls.filter(isContextRead)).toHaveLength(0);
  });

  it('counts the guardrail notices on its tab', async () => {
    stub();
    const original = vi.mocked(fetch).getMockImplementation() as typeof fetch;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://test.local');
      if (url.pathname.endsWith('/guardrail-notices')) return Response.json([{ schemaVersion: 1, noticeId: 'n-1', type: 'guardrail.blocked', direction: 'inbound', action: 'block', checks: [], itemIds: [], messageKey: 'guardrail.blocked.inbound', defaultMessage: GUARDRAIL_NOTICE_DEFAULT_MESSAGES['guardrail.blocked.inbound'], requiresAcknowledgement: false }]);
      return original(input, init);
    });
    renderScreen();
    expect(await screen.findByRole('tab', { name: 'Guardrail 1' })).toBeTruthy();
  });
});

describe('Selecting a row (AC-13)', () => {
  it('replaces the tabs with its detail, including versions, and Close returns to the tab and the row', async () => {
    stub();
    renderScreen('panel=runs');
    await screen.findByRole('feed');
    await waitFor(() => expect(rowOf('Note')).toBeTruthy());
    selectRow('Note');
    const panel = await screen.findByRole('region', { name: 'Note details' });
    expect(screen.queryByRole('tablist', { name: 'Inspector sections' })).toBeNull();
    expect(await within(panel).findAllByRole('button', { name: /^v[12]\b/ })).toHaveLength(2);

    fireEvent.click(within(panel).getByRole('button', { name: 'Close item details' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Note details' })).toBeNull());
    expect(selectedPanel()).toBe('AI runs');
    await waitFor(() => expect(document.activeElement).toBe(rowOf('Note')));
  });

  it('does not read the section again when the row closes, and keeps what was typed in it', async () => {
    const urls = stub();
    renderScreen('panel=transcript');
    const search = await screen.findByRole('searchbox', { name: 'Search transcript' });
    fireEvent.change(search, { target: { value: 'morning' } });
    await waitFor(() => expect(rowOf('Note')).toBeTruthy());
    selectRow('Note');
    const panel = await screen.findByRole('region', { name: 'Note details' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Close item details' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Note details' })).toBeNull());
    expect((screen.getByRole('searchbox', { name: 'Search transcript' }) as HTMLInputElement).value).toBe('morning');
    expect(urls.filter((url) => url.pathname === `${BASE}/transcript`)).toHaveLength(1);
  });

  it('reads no further transcript pages for playback while the detail covers the tab', async () => {
    const urls = stub({ transcriptMore: true });
    renderScreen('panel=transcript');
    await screen.findByText('Good morning');
    await waitFor(() => expect(rowOf('Note')).toBeTruthy());
    selectRow('Note');
    await screen.findByRole('region', { name: 'Note details' });
    fireEvent.click(await within(rowOf('Note')).findByRole('button', { name: 'Play from 16:00' }));
    await waitFor(() => expect(play).toHaveBeenCalled());
    fireEvent.loadedMetadata(document.querySelector('audio') as HTMLAudioElement);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(urls.filter((url) => url.pathname === `${BASE}/transcript`)).toHaveLength(1);
  });

  it('a deep link opens the row, reads no section behind it, and Close opens the tabs', async () => {
    const urls = stub();
    renderScreen('item=note-1&dt=changes');
    const panel = await screen.findByRole('region', { name: 'Note details' });
    expect(((await within(panel).findByRole('combobox', { name: /compare/i })) as HTMLSelectElement).value).toBe('1');
    expect(urls.filter(isContextRead)).toHaveLength(0);
    fireEvent.click(within(panel).getByRole('button', { name: 'Close item details' }));
    await waitFor(() => expect(selectedPanel()).toBe('Context'));
    await waitFor(() => expect(urls.filter(isContextRead)).toHaveLength(1));
  });

  it('with no row to return to, focus goes to the tab', async () => {
    stub({ items: [OPENED] });
    renderScreen('item=note-1');
    const panel = await screen.findByRole('region', { name: 'Item details' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Close item details' }));
    await waitFor(() => expect(document.activeElement).toBe(inspectorTabs().getByRole('tab', { name: 'Context' })));
  });
});

describe('Links inside the inspector', () => {
  it('Compare versions opens the note on its Changes, and Close comes back', async () => {
    stub();
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
    const panel = await screen.findByRole('region', { name: 'Note details' });
    expect(await within(panel).findByRole('combobox', { name: /compare/i })).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'Close item details' }));
    await waitFor(() => expect(selectedPanel()).toBe('Context'));
  });

  it('Open AI runs switches the tab and moves focus to it', async () => {
    stub({ items: [OPENED], processing: 'FAILED' });
    renderScreen();
    fireEvent.click(await screen.findByRole('button', { name: 'Open AI runs' }));
    await waitFor(() => expect(selectedPanel()).toBe('AI runs'));
    await waitFor(() => expect(document.activeElement).toBe(inspectorTabs().getByRole('tab', { name: 'AI runs' })));
  });

  it('See the timeline clears the filters and moves focus to the first row', async () => {
    const urls = stub({ items: [OPENED] });
    renderScreen('group=session');
    fireEvent.click(await screen.findByRole('button', { name: 'See the timeline' }));
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'Activity type' })).getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true'));
    await waitFor(() => expect(urls.some((url) => url.pathname === `${BASE}/activity` && !url.searchParams.has('kinds'))).toBe(true));
    await waitFor(() => expect(document.activeElement).toBe(rowOf('Consultation opened')));
  });

  it('Open in Context on a failed file goes to the attachments section, on the Context tab', async () => {
    const urls = stub();
    renderScreen('panel=runs');
    await waitFor(() => expect(rowOf('Attachment failed: Image')).toBeTruthy());
    selectRow('Attachment failed: Image');
    const panel = await screen.findByRole('region', { name: 'Event detail' });
    fireEvent.click(within(panel).getByRole('button', { name: 'Open in Context' }));
    await waitFor(() => expect(selectedPanel()).toBe('Context'));
    await waitFor(() => expect(document.activeElement).toBe(inspectorTabs().getByRole('tab', { name: 'Context' })));
    await waitFor(() => expect(urls.filter((url) => url.pathname === `${BASE}/attachments`)).toHaveLength(1));
  });
});

describe('Old links (AC-14)', () => {
  it.each([
    ['recording', 'Transcript', 'transcript'],
    ['context', 'Context', 'context'],
    ['runs', 'AI runs', 'runs'],
    ['guardrail', 'Guardrail', 'guardrail'],
  ])('?tab=%s opens %s, and the URL moves to ?panel= with no history entry', async (old, label, panel) => {
    stub();
    const onUrlUpdate = vi.fn();
    renderScreen(`tab=${old}`, onUrlUpdate);
    await screen.findByRole('feed');
    expect(selectedPanel()).toBe(label);
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    const [event] = onUrlUpdate.mock.calls.at(-1) as [{ searchParams: URLSearchParams; options: { history?: string } }];
    expect(event.searchParams.get('panel')).toBe(panel);
    expect(event.searchParams.has('tab')).toBe(false);
    expect(event.options.history).toBe('replace');
  });

  it('never reads the Context on the way to the tab the link named', async () => {
    const urls = stub();
    renderScreen('tab=runs');
    await waitFor(() => expect(urls.filter(isRunsRead)).toHaveLength(1));
    expect(urls.filter(isContextRead)).toHaveLength(0);
  });

  it('?tab=notes turns on the Notes filter', async () => {
    const urls = stub();
    const onUrlUpdate = vi.fn();
    renderScreen('tab=notes', onUrlUpdate);
    await screen.findByRole('group', { name: 'Activity type' });
    expect(within(screen.getByRole('group', { name: 'Activity type' })).getByRole('button', { name: 'Notes' }).getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    const [event] = onUrlUpdate.mock.calls.at(-1) as [{ searchParams: URLSearchParams; options: { history?: string } }];
    expect(event.searchParams.get('group')).toBe('notes');
    expect(event.searchParams.has('tab')).toBe(false);
    expect(event.searchParams.has('panel')).toBe(false);
    expect(event.options.history).toBe('replace');
    expect(urls.some((url) => url.pathname === `${BASE}/activity` && url.searchParams.get('kinds') === 'NOTE,PRE_SUMMARY,CASE_NOTE')).toBe(true);
    expect(selectedPanel()).toBe('Context');
  });

  it.each(['encounters', 'timeline', 'nonsense'])('?tab=%s opens the default', async (old) => {
    stub();
    const onUrlUpdate = vi.fn();
    renderScreen(`tab=${old}`, onUrlUpdate);
    await screen.findByRole('feed');
    expect(selectedPanel()).toBe('Context');
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    const [event] = onUrlUpdate.mock.calls.at(-1) as [{ searchParams: URLSearchParams }];
    expect(event.searchParams.has('tab')).toBe(false);
    expect(event.searchParams.has('panel')).toBe(false);
  });

  it('rewrites once: the person’s own choice afterwards stands', async () => {
    stub();
    const onUrlUpdate = vi.fn();
    renderScreen('tab=recording', onUrlUpdate);
    await screen.findByRole('feed');
    await waitFor(() => expect(onUrlUpdate).toHaveBeenCalled());
    openPanel('AI runs');
    await waitFor(() => expect(selectedPanel()).toBe('AI runs'));
    openPanel('Context');
    await waitFor(() => expect(selectedPanel()).toBe('Context'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(selectedPanel()).toBe('Context');
    const [event] = onUrlUpdate.mock.calls.at(-1) as [{ searchParams: URLSearchParams }];
    expect(event.searchParams.get('panel')).toBe('context');
    expect(event.searchParams.has('tab')).toBe(false);
  });

  it('a ?panel= already in the URL beats an old ?tab=', async () => {
    stub();
    renderScreen('tab=recording&panel=guardrail');
    await screen.findByRole('feed');
    expect(selectedPanel()).toBe('Guardrail');
  });
});

describe('Session info (AC-16)', () => {
  it('opens the former row sheet from the header, and focus comes back', async () => {
    stub();
    renderScreen();
    const button = await screen.findByRole('button', { name: 'Session info' });
    await screen.findByRole('feed');
    expect(screen.queryByRole('dialog')).toBeNull();
    button.focus();
    fireEvent.click(button);
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByRole('tab', { name: 'Overview' })).toBeTruthy();
    expect(within(sheet).getByRole('tab', { name: 'Prompt inspector' })).toBeTruthy();
    expect(await within(sheet).findByText('Patient')).toBeTruthy();
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('keeps Review evidence and the way back', async () => {
    stub();
    renderScreen();
    expect(await screen.findByRole('link', { name: 'Back to consultations' })).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'Review evidence' })).toBeTruthy();
  });

  it('is not offered on a consultation that cannot be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ message: 'Not found' }, { status: 404 })),
    );
    renderScreen();
    expect(await screen.findByText('Consultation not found')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Session info' })).toBeNull();
  });
});

describe('Below md (AC-17)', () => {
  it('shows the timeline with the player, then buttons, and reads no section until one opens', async () => {
    const urls = stub();
    await goMobile();
    renderScreen();
    await screen.findByRole('region', { name: 'Consultation recording' });
    await screen.findByRole('feed');
    expect(screen.queryByRole('tablist', { name: 'Inspector sections' })).toBeNull();
    const buttons = within(screen.getByRole('group', { name: 'Inspector' })).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Context', 'Transcript', 'AI runs', 'Guardrail']);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(urls.filter(isContextRead)).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the section in a full-screen sheet, and closing it comes back to the button', async () => {
    const urls = stub();
    await goMobile();
    renderScreen();
    const group = await screen.findByRole('group', { name: 'Inspector' });
    const button = within(group).getByRole('button', { name: 'Transcript' });
    button.focus();
    fireEvent.click(button);
    const sheet = await screen.findByRole('dialog', { name: /Transcript/ });
    expect(await within(sheet).findByText('Good morning')).toBeTruthy();
    expect(urls.filter((url) => url.pathname === `${BASE}/transcript`)).toHaveLength(1);
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('an old link opens the sheet it names', async () => {
    stub();
    await goMobile();
    renderScreen('tab=recording');
    expect(await screen.findByRole('dialog', { name: /Transcript/ })).toBeTruthy();
  });

  it('a row still opens its detail in the sheet', async () => {
    stub();
    await goMobile();
    renderScreen();
    await screen.findByRole('feed');
    await waitFor(() => expect(rowOf('Note')).toBeTruthy());
    selectRow('Note');
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByRole('region', { name: 'Note details' })).toBeTruthy();
  });

  it('a row opened from a section goes back to that section', async () => {
    stub();
    await goMobile();
    renderScreen('panel=context');
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(await within(sheet).findByRole('button', { name: 'Compare versions' }));
    const detail = await screen.findByRole('region', { name: 'Note details' });
    fireEvent.keyDown(detail, { key: 'Escape' });
    expect(await screen.findByRole('navigation', { name: 'Context sections' })).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
