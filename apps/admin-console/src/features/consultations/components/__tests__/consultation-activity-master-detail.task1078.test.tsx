/**
 * TASK-1078 C1 — the consultation detail page redesign: row previews (TASK-1149: one line), filters
 * as a ButtonGroup with per-group sub-filters, the detail in the inspector column driven by `?item=`,
 * and a full-screen sheet below `md`.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import type { ReactElement, ReactNode } from 'react';
import { render } from '@testing-library/react';
import { createTestQueryClient } from '@/test/render';
import { ConsultationActivityScreen } from '../activity/consultation-activity-screen';

vi.mock('@arcaai/ui/components/timeline/renderers/image-grid-renderer', () => ({ ImageGridRenderer: () => null }));

beforeAll(() => {
  const box = (height: number) => ({ width: 800, height, top: 0, left: 0, right: 800, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return box(this.hasAttribute('data-index') ? 100 : 600);
  };
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-index') ? 100 : 600;
    },
  });
});

const RUN = {
  runId: 'run-1',
  workflowSlug: 'consult-note',
  workflowVersion: 3,
  agentSlug: 'soap-writer',
  agentVersion: 2,
  model: 'gemma-4-e2b',
  provider: 'lm-studio',
  durationMs: 2400,
  tokensIn: 12400,
  tokensOut: 900,
  contextUsed: 9100,
  contextWindow: 32768,
  costMicros: 7800,
  costBasis: 'CLOUD',
  stopReason: 'stop',
  startedAt: '2026-10-05T09:16:00.000Z',
  nodeId: 'finalize',
  outcome: 'succeeded',
  status: 'OK',
  endedAt: '2026-10-05T09:16:03.000Z',
};

const NOTICE = {
  noticeId: 'gn-1',
  type: 'guardrail.warned',
  status: 'ACKNOWLEDGED',
  requiresAcknowledgement: true,
  acknowledgedAt: '2026-10-05T09:30:00.000Z',
  acknowledgedBy: 'dr-1',
  resolution: null,
  resolvedAt: null,
};

const item = (id: string, kind: string, content: string, extra: Record<string, unknown> = {}) => ({
  entryType: 'item',
  id,
  kind,
  encounterSeq: 1,
  occurredAt: '2026-10-05T09:16:00.000Z',
  source: 'ai',
  latestVersion: { number: 1, content, changeSource: 'ai', changedBy: null, createdAt: '2026-10-05T09:16:00.000Z' },
  versionCount: 1,
  edited: false,
  ...extra,
});

const PAGE = {
  consultationId: 'c-1',
  status: 'CLOSED_COMPLETE',
  processing: 'IDLE',
  encounters: [
    { seq: 1, visitType: 'new', externalRef: null, startedAt: '2026-10-05T09:00:00.000Z', endedAt: null, recordingStartMs: 0, recordingEndMs: null },
  ],
  items: [
    item('note-1', 'NOTE', 'Plan: start statin\nFollow up in two weeks\nRepeat lipids', {
      run: RUN,
      guardrailStatus: 'WARNED',
      guardrailNotices: [NOTICE],
    }),
    item('pre-1', 'PRE_SUMMARY', 'Chest tightness on exertion', {
      run: { ...RUN, runId: 'run-2', agentSlug: 'pre-writer', nodeId: 'presummary', stopReason: 'length', outcome: 'failed', status: 'TIMEOUT' },
      guardrailNotices: [{ ...NOTICE, noticeId: 'gn-2', status: 'OPEN', acknowledgedAt: null, acknowledgedBy: null }],
    }),
    item('st-1', 'STRUCTURED', JSON.stringify({ bloodPressure: '120/80', heart_rate: 72 }), { source: 'user' }),
  ],
  nextCursor: null,
  hasMore: false,
  aggregates: {
    aiRunCount: 2,
    tokensIn: 24800,
    tokensOut: 1800,
    costMicros: 15600,
    costBasis: ['CLOUD'],
    editedItems: 0,
    feedbackUp: 0,
    feedbackDown: 0,
  },
};

const BASE = '/api/hope/admin/consultations/c-1';

/** The gateway's half of the TASK-1078 filters, as the stub applies them. */
function serverMatches(entry: (typeof PAGE.items)[number], params: URLSearchParams): boolean {
  const run = (entry as { run?: typeof RUN }).run;
  const notices = (entry as { guardrailNotices?: (typeof NOTICE)[] }).guardrailNotices ?? [];
  const status = (entry as { guardrailStatus?: string }).guardrailStatus;
  const kinds = params.get('kinds')?.split(',');
  if (kinds && !kinds.includes(entry.kind)) return false;
  if (params.get('aiRuns') === 'true' && entry.source !== 'ai') return false;
  for (const [key, field] of [
    ['agent', 'agentSlug'],
    ['node', 'nodeId'],
    ['outcome', 'outcome'],
    ['stopReason', 'stopReason'],
  ] as const) {
    const wanted = params.get(key);
    if (wanted && run?.[field] !== wanted) return false;
  }
  const guardrail = params.get('guardrail');
  if (guardrail === 'warned' && status !== 'WARNED') return false;
  if (guardrail === 'blocked' && status !== 'BLOCKED' && status !== 'WITHHELD') return false;
  if (guardrail === 'open' && !notices.some((notice) => notice.status === 'OPEN')) return false;
  return true;
}

function stub() {
  const activity: URLSearchParams[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      if (url.pathname === `${BASE}/activity`) {
        activity.push(url.searchParams);
        return Response.json({ ...PAGE, items: PAGE.items.filter((entry) => serverMatches(entry, url.searchParams)) });
      }
      if (url.pathname === `${BASE}/items/note-1/versions`)
        return Response.json([{ versionNumber: 1, changeSource: 'ai', changedBy: null, createdAt: '2026-10-05T09:16:00.000Z' }]);
      if (url.pathname === `${BASE}/items/note-1/versions/1`) {
        return Response.json({
          versionNumber: 1,
          changeSource: 'ai',
          changedBy: null,
          createdAt: '2026-10-05T09:16:00.000Z',
          contextItemId: 'note-1',
          content: 'Plan: start statin',
        });
      }
      if (url.pathname === `${BASE}/items/note-1/runs`) {
        return Response.json([
          {
            ...RUN,
            id: 'rec-1',
            nodeId: 'finalize',
            nodeLabel: 'Write note',
            activityKind: 'NOTE',
            outputCap: 2048,
            deployment: null,
            endedAt: '2026-10-05T09:16:03.000Z',
            versionNumber: 1,
          },
        ]);
      }
      if (url.pathname === `${BASE}/items/st-1/versions`)
        return Response.json([{ versionNumber: 1, changeSource: 'manual', changedBy: 'dr-1', createdAt: '2026-10-05T09:16:00.000Z' }]);
      if (url.pathname === `${BASE}/items/st-1/versions/1`) {
        return Response.json({
          versionNumber: 1,
          changeSource: 'manual',
          changedBy: 'dr-1',
          createdAt: '2026-10-05T09:16:00.000Z',
          contextItemId: 'st-1',
          content: JSON.stringify({ bloodPressure: '120/80', heart_rate: 72 }),
        });
      }
      if (url.pathname === `${BASE}/items/st-1/runs`) return Response.json([]);
      if (url.pathname.includes('guardrail'))
        return Response.json({ consultationId: 'c-1', items: [], nextCursor: null, hasMore: false, limit: 100 });
      return Response.json({ message: 'not stubbed' }, { status: 404 });
    }),
  );
  return activity;
}

/** The shared harness, but the URL keeps its updates (`hasMemory`), as a real router does. */
function renderWithProviders(
  ui: ReactElement,
  { searchParams = '', onUrlUpdate }: { searchParams?: string; onUrlUpdate?: (event: { searchParams: URLSearchParams }) => void } = {},
) {
  const queryClient = createTestQueryClient();
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <NuqsTestingAdapter searchParams={searchParams} onUrlUpdate={onUrlUpdate} hasMemory>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </NuqsTestingAdapter>
  );
  return render(ui, { wrapper: Wrapper });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.innerWidth = 1024;
});

const titles = () =>
  Array.from(document.querySelectorAll('article[data-slot="timeline-item"]')).map((el) => el.querySelector('[id$="-title"]')?.textContent ?? '');

/** TASK-1079 U1 — each timeline row is one selection button (`selectMode="row"`). */
const rowButton = (title: string) => {
  const article = Array.from(document.querySelectorAll('article[data-slot="timeline-item"]')).find(
    (el) => el.querySelector('[id$="-title"]')?.textContent === title,
  );
  return article!.querySelector<HTMLButtonElement>('[data-slot="timeline-item-row-select"]')!;
};

/** TASK-1079 — the AI runs tab lists one row per produced item; its first cell names the item kind. */
const runTitles = () =>
  Array.from(document.querySelectorAll('[data-slot="run-list"] button[data-item-id]')).map(
    (el) => el.querySelector('.font-medium')?.textContent ?? '',
  );

const openTab = (root: HTMLElement | Document, name: string) => {
  const tab = within(root as HTMLElement).getByRole('tab', { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
};

describe('ConsultationActivityScreen — TASK-1078 redesign', () => {
  it('previews each row in one clamped line', async () => {
    stub();
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    const preview = screen.getAllByRole('article').find((el) => el.querySelector('[id$="-title"]')?.textContent === 'Note')!.querySelector('[data-slot="activity-preview"]')!;
    expect(preview.textContent).toBe('Plan: start statin');
    expect(preview.className).toContain('line-clamp-1');
  });

  it('renders the filters with the timeline, before the inspector, as a button group', async () => {
    stub();
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    const group = screen.getByRole('group', { name: /activity type/i });
    expect(group.getAttribute('data-slot')).toBe('button-group');
    expect(group.closest('[data-slot="activity-timeline"]')).toBeTruthy();
    const tabList = screen.getByRole('tablist', { name: 'Inspector sections' });
    expect(group.compareDocumentPosition(tabList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(group).getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('Notes narrows the feed to note kinds and offers note / pre-summary / case note sub-filters', async () => {
    const activity = stub();
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    fireEvent.click(screen.getByRole('button', { name: 'Notes' }));
    await waitFor(() => expect(activity.at(-1)?.get('kinds')).toBe('NOTE,PRE_SUMMARY,CASE_NOTE'));
    const sub = screen.getByRole('group', { name: /note type/i });
    for (const name of ['All notes', 'Note', 'Pre-summary', 'Case note']) expect(within(sub).getByRole('button', { name })).toBeTruthy();
    fireEvent.click(within(sub).getByRole('button', { name: 'Pre-summary' }));
    await waitFor(() => expect(activity.at(-1)?.get('kinds')).toBe('PRE_SUMMARY'));
  });

  it('AI runs is its own tab (OD-1): it asks for AI-produced run kinds and narrows by agent, node, outcome and stop reason server-side', async () => {
    const activity = stub();
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    // The Timeline no longer carries an AI-runs filter group.
    expect(within(screen.getByRole('group', { name: /activity type/i })).queryByRole('button', { name: 'AI runs' })).toBeNull();
    openTab(document, 'AI runs');
    await waitFor(() => expect(activity.at(-1)?.get('aiRuns')).toBe('true'));
    expect(activity.at(-1)?.get('grouping')).toBe('none');
    expect(activity.at(-1)?.get('kinds')).toBe('NOTE,PRE_SUMMARY,CASE_NOTE,FACT_LEDGER,ENCOUNTER_RECAP,STRUCTURED');
    await waitFor(() => expect(runTitles()).toEqual(['Note', 'Pre-summary']));
    const agents = await screen.findByRole('group', { name: /^agent$/i });
    fireEvent.click(within(agents).getByRole('button', { name: 'pre-writer' }));
    await waitFor(() => expect(activity.at(-1)?.get('agent')).toBe('pre-writer'));
    await waitFor(() => expect(runTitles()).toEqual(['Pre-summary']));
    // The selected agent stays offered even though the narrowed page carries only its rows.
    fireEvent.click(within(screen.getByRole('group', { name: /^agent$/i })).getByRole('button', { name: 'All agents' }));
    fireEvent.click(within(await screen.findByRole('group', { name: /^node$/i })).getByRole('button', { name: 'finalize' }));
    await waitFor(() => expect(activity.at(-1)?.get('node')).toBe('finalize'));
    await waitFor(() => expect(runTitles()).toEqual(['Note']));
    fireEvent.click(within(screen.getByRole('group', { name: /^node$/i })).getByRole('button', { name: 'All nodes' }));
    fireEvent.click(within(screen.getByRole('group', { name: /^outcome$/i })).getByRole('button', { name: 'Failed' }));
    await waitFor(() => expect(activity.at(-1)?.get('outcome')).toBe('failed'));
    await waitFor(() => expect(runTitles()).toEqual(['Pre-summary']));
    fireEvent.click(within(screen.getByRole('group', { name: /^outcome$/i })).getByRole('button', { name: 'Any outcome' }));
    fireEvent.click(within(screen.getByRole('group', { name: /stop reason/i })).getByRole('button', { name: 'stop' }));
    await waitFor(() => expect(activity.at(-1)?.get('stopReason')).toBe('stop'));
    await waitFor(() => expect(runTitles()).toEqual(['Note']));
  });

  it('Guardrail keeps flagged items, and warned / blocked / open are gateway filters', async () => {
    const activity = stub();
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    fireEvent.click(screen.getByRole('button', { name: 'Guardrail' }));
    // Any outcome: the warned note and the pre-summary with an OPEN notice.
    await waitFor(() => expect(titles()).toEqual(['Note', 'Pre-summary']));
    expect(activity.at(-1)?.get('guardrail')).toBeNull();
    const sub = screen.getByRole('group', { name: /guardrail outcome/i });
    for (const name of ['Warned', 'Blocked', 'Open']) expect(within(sub).getByRole('button', { name })).toBeTruthy();
    fireEvent.click(within(sub).getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(activity.at(-1)?.get('guardrail')).toBe('open'));
    await waitFor(() => expect(titles()).toEqual(['Pre-summary']));
    fireEvent.click(within(sub).getByRole('button', { name: 'Blocked' }));
    await waitFor(() => expect(activity.at(-1)?.get('guardrail')).toBe('blocked'));
    await waitFor(() => expect(titles()).toHaveLength(0));
  });

  it('shows the run details in the inspector column, and keeps the selection in ?item=', async () => {
    stub();
    const onUrlUpdate = vi.fn();
    const { container } = renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />, { onUrlUpdate });
    await screen.findAllByRole('article');
    fireEvent.click(rowButton('Note'));
    const detail = await screen.findByRole('region', { name: 'Note details' });
    await waitFor(() => expect(onUrlUpdate.mock.calls.some(([event]) => event.searchParams.get('item') === 'note-1')).toBe(true));
    expect(detail.closest('[data-slot="consultation-inspector"]')).toBeTruthy();
    openTab(detail, 'AI run');
    await waitFor(() => expect(onUrlUpdate.mock.calls.some(([event]) => event.searchParams.get('dt') === 'run')).toBe(true));
    const overview = await within(detail).findByRole('region', { name: /^ai run$/i });
    for (const text of [
      'finalize',
      'succeeded · OK',
      'gemma-4-e2b',
      'lm-studio',
      'consult-note',
      'v3',
      'soap-writer',
      '2.4 s',
      '12,400 / 900',
      '9,100 / 32,768',
      '28%',
      '$0.0078',
      'CLOUD',
      'stop',
      'run-1',
    ]) {
      expect(overview.textContent).toContain(text);
    }
    const runs = await within(detail).findByRole('region', { name: /ai runs that produced version 1/i });
    expect(runs.textContent).toContain('gemma-4-e2b');
    expect(runs.textContent).toContain('finalize');
    expect(runs.textContent).toContain('succeeded');
    expect(overview.textContent).toContain('Ended');
    // TASK-1078 — the item's guardrail notices, with who acknowledged them and when (TASK-1079: Guardrail tab).
    openTab(detail, 'Guardrail');
    const item = (await within(detail).findByRole('heading', { name: /guardrail notices \(1\)/i })).parentElement!;
    expect(item.textContent).toContain('guardrail.warned');
    expect(item.textContent).toContain('acknowledged · needs acknowledgement');
    expect(item.textContent).toContain('dr-1');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders structured content as key / value with the raw JSON in a collapsible editor', async () => {
    stub();
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />, { searchParams: '?item=st-1' });
    const detail = await screen.findByRole('region', { name: 'Structured data details' });
    const content = await within(detail).findByRole('region', { name: /content of v1/i });
    expect(within(content).getByText('Blood pressure')).toBeTruthy();
    expect(within(detail).queryByRole('textbox', { name: /raw json/i })).toBeNull();
    fireEvent.click(within(content).getByRole('button', { name: /raw json/i }));
    const editor = await within(detail).findByRole('textbox', { name: /raw json/i });
    expect((editor as HTMLTextAreaElement).value).toContain('"bloodPressure"');
  });

  it('closing the detail returns to the inspector tabs', async () => {
    stub();
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />, { searchParams: '?item=note-1' });
    await screen.findByRole('region', { name: 'Note details' });
    fireEvent.click(screen.getByRole('button', { name: /close item details/i }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Note details' })).toBeNull());
    expect(await screen.findByRole('tablist', { name: 'Inspector sections' })).toBeTruthy();
  });

  it('below md the detail opens as a full-screen sheet instead of a column', async () => {
    window.innerWidth = 375;
    stub();
    renderWithProviders(<ConsultationActivityScreen consultationId="c-1" />, { searchParams: '?item=note-1' });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByRole('region', { name: 'Note details' })).toBeTruthy();
    expect(document.querySelector('[data-slot="consultation-inspector"]')).toBeNull();
  });
});
