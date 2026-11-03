/**
 * TASK-1079 C1 — the consultation session page redesign: tabs Timeline / Notes & versions / AI runs /
 * Guardrail (TASK-1143 adds Recording and Context and removes Encounters, OD-3), whole-row selection, two-line previews without headings (D-5), the item
 * detail with Content / Changes / AI run / Guardrail, no "Not found" for an item without version rows
 * (D-3), provenance in words with display names (D-4 / OD-6), and the 404 / decrypt-cap states.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import type { ReactElement, ReactNode } from 'react';
import { createTestQueryClient } from '@/test/render';
import { ConsultationActivityScreen } from '../activity/consultation-activity-screen';

vi.mock('@arcaai/ui/components/timeline/renderers/image-grid-renderer', () => ({ ImageGridRenderer: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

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
  agentSlug: 'pre-writer',
  agentVersion: 2,
  model: 'gemma-4-e2b',
  provider: 'lm-studio',
  durationMs: 3100,
  tokensIn: 2400,
  tokensOut: 310,
  contextUsed: 2400,
  contextWindow: 32768,
  costMicros: 1000,
  costBasis: 'CLOUD',
  stopReason: 'stop',
  startedAt: '2026-10-05T09:16:00.000Z',
  nodeId: 'presummary',
  outcome: 'succeeded',
  status: 'OK',
};

const ENCOUNTERS = [
  {
    seq: 1,
    visitType: 'new',
    externalRef: null,
    startedAt: '2026-10-05T09:00:00.000Z',
    endedAt: '2026-10-05T09:15:00.000Z',
    recordingStartMs: 0,
    recordingEndMs: 900000,
    gapAfter: { fromAt: '2026-10-05T09:15:00.000Z', toAt: '2026-10-05T12:20:00.000Z', durationMs: 11_100_000 },
  },
  {
    seq: 2,
    visitType: 'revisit',
    externalRef: null,
    startedAt: '2026-10-05T12:20:00.000Z',
    endedAt: null,
    recordingStartMs: 900000,
    recordingEndMs: null,
  },
];

const PRE = {
  entryType: 'item',
  id: 'pre-1',
  kind: 'PRE_SUMMARY',
  encounterSeq: 1,
  occurredAt: '2026-10-05T09:16:00.000Z',
  source: 'ai',
  latestVersion: {
    number: 1,
    content: '## Pre-summary\n\n- Chest pain for 2 days\n- Hypertensive, on amlodipine 5 mg\n- No fever',
    changeSource: 'ai_generated',
    changedBy: null,
    createdAt: '2026-10-05T09:16:00.000Z',
  },
  versionCount: 1,
  edited: false,
  run: RUN,
};

const NOTE = {
  entryType: 'item',
  id: 'note-1',
  kind: 'NOTE',
  encounterSeq: 2,
  occurredAt: '2026-10-05T12:30:00.000Z',
  source: 'ai',
  latestVersion: {
    number: 2,
    content: 'Plan: start statin',
    changeSource: 'user_edit',
    changedBy: 'u-9',
    changedByName: 'Dr Asha Menon',
    createdAt: '2026-10-05T12:40:00.000Z',
  },
  versionCount: 2,
  edited: true,
};

const CAPPED = {
  entryType: 'item',
  id: 'cn-1',
  kind: 'CASE_NOTE',
  encounterSeq: 2,
  occurredAt: '2026-10-05T12:35:00.000Z',
  source: 'user',
  // The page hit its decrypt cap: no `content` key at all.
  latestVersion: { number: 1, changeSource: 'initial', changedBy: 'u-9', createdAt: '2026-10-05T12:35:00.000Z' },
  versionCount: 1,
  edited: false,
};

const PAGE = {
  consultationId: 'c-1',
  status: 'STOPPED',
  processing: 'IDLE',
  encounters: ENCOUNTERS,
  items: [PRE, NOTE, CAPPED],
  nextCursor: null,
  hasMore: false,
  aggregates: {
    aiRunCount: 1,
    tokensIn: 2400,
    tokensOut: 310,
    costMicros: 1000,
    costBasis: ['CLOUD'],
    editedItems: 1,
    feedbackUp: 0,
    feedbackDown: 0,
  },
};

const BASE = '/api/hope/admin/consultations/c-1';

type Handler = (url: URL) => Response | Promise<Response> | undefined;

function stub(overrides: Handler = () => undefined) {
  const activity: URLSearchParams[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      const override = await overrides(url);
      if (override) return override;
      if (url.pathname === `${BASE}/activity`) {
        activity.push(url.searchParams);
        const kinds = url.searchParams.get('kinds')?.split(',');
        const aiOnly = url.searchParams.get('aiRuns') === 'true';
        const items = PAGE.items.filter((entry) => (!kinds || kinds.includes(entry.kind)) && (!aiOnly || entry.source === 'ai'));
        return Response.json({ ...PAGE, items });
      }
      // pre-1: no version rows at all (an older gateway), and its v1 is a 404.
      if (url.pathname === `${BASE}/items/pre-1/versions`) return Response.json([]);
      if (url.pathname === `${BASE}/items/pre-1/versions/1`) return Response.json({ message: 'Not found' }, { status: 404 });
      if (url.pathname === `${BASE}/items/pre-1/runs`) {
        return Response.json([
          {
            ...RUN,
            id: 'rec-1',
            activityKind: 'PRE_SUMMARY',
            outputCap: null,
            deployment: null,
            endedAt: '2026-10-05T09:16:03.000Z',
            versionNumber: 1,
          },
        ]);
      }
      if (url.pathname === `${BASE}/items/note-1/versions`) {
        return Response.json([
          { versionNumber: 1, changeSource: 'ai_generated', changedBy: null, changedByName: null, createdAt: '2026-10-05T12:30:00.000Z' },
          { versionNumber: 2, changeSource: 'user_edit', changedBy: 'u-9', changedByName: 'Dr Asha Menon', createdAt: '2026-10-05T12:40:00.000Z' },
        ]);
      }
      if (url.pathname === `${BASE}/items/note-1/versions/2`) {
        return Response.json({
          versionNumber: 2,
          changeSource: 'user_edit',
          changedBy: 'u-9',
          changedByName: 'Dr Asha Menon',
          createdAt: '2026-10-05T12:40:00.000Z',
          contextItemId: 'note-1',
          content: 'Plan: start statin',
        });
      }
      if (url.pathname === `${BASE}/items/note-1/runs`) return Response.json([]);
      // cn-1: ONLY the gateway's synthesized current version (lane B).
      if (url.pathname === `${BASE}/items/cn-1/versions`) {
        return Response.json([
          {
            versionNumber: 1,
            changeSource: 'initial',
            changedBy: 'u-9',
            changedByName: 'Dr Asha Menon',
            createdAt: '2026-10-05T12:35:00.000Z',
            synthesized: true,
          },
        ]);
      }
      if (url.pathname === `${BASE}/items/cn-1/versions/1`) {
        return Response.json({
          versionNumber: 1,
          changeSource: 'initial',
          changedBy: 'u-9',
          createdAt: '2026-10-05T12:35:00.000Z',
          contextItemId: 'cn-1',
          content: 'LDL 162 mg/dL',
          synthesized: true,
        });
      }
      if (url.pathname === `${BASE}/items/cn-1/runs`) return Response.json([]);
      if (url.pathname.includes('guardrail'))
        return Response.json({ consultationId: 'c-1', items: [], nextCursor: null, hasMore: false, limit: 100 });
      return Response.json({ message: 'not stubbed' }, { status: 404 });
    }),
  );
  return activity;
}

function renderScreen(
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
});

const openTab = (root: HTMLElement, name: string) => {
  const tab = within(root).getByRole('tab', { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
};

const rowButton = (title: string) => {
  const article = screen.getAllByRole('article').find((el) => el.querySelector('[id$="-title"]')?.textContent === title);
  return article!.querySelector<HTMLButtonElement>('[data-slot="timeline-item-row-select"]')!;
};

describe('ConsultationActivityScreen — TASK-1079 redesign', () => {
  it('offers the screen tabs in order, with a pinned status footer', async () => {
    stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    const list = screen.getAllByRole('tablist')[0];
    expect(
      within(list)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Timeline', 'Recording', 'Context', 'Notes & versions', 'AI runs', 'Guardrail']);
    expect(screen.getByText(/decrypted for this view and the read is audited/i)).toBeTruthy();
  });

  it('previews a pre-summary by its first two content lines, never its heading (D-5)', async () => {
    stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    const pre = screen.getAllByRole('article').find((el) => el.querySelector('[id$="-title"]')?.textContent === 'Pre-summary')!;
    const preview = pre.querySelector('[data-slot="activity-preview"]')!;
    expect(preview.textContent).toBe('Chest pain for 2 days\nHypertensive, on amlodipine 5 mg');
    expect(preview.textContent).not.toContain('##');
  });

  it('says a capped row was not loaded rather than empty', async () => {
    stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    expect(screen.getByText('Preview not loaded — open to read')).toBeTruthy();
  });

  it('an item without version rows shows its current content with a note — never "Not found" (D-3)', async () => {
    stub();
    const { container } = renderScreen(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    fireEvent.click(rowButton('Pre-summary'));
    const panel = await screen.findByRole('region', { name: 'Pre-summary details' });
    expect(await within(panel).findByText(/no recorded history/i)).toBeTruthy();
    expect(within(panel).getByRole('region', { name: 'Content of v1' }).textContent).toContain('Chest pain for 2 days');
    expect(within(panel).queryByText(/^not found$/i)).toBeNull();
    // Provenance in words, not `unknown`.
    expect(panel.textContent).toContain('AI generated');
    expect(panel.textContent).toContain('System');
    openTab(panel, 'Changes');
    expect(await within(panel).findByText(/no recorded history/i)).toBeTruthy();
    expect(within(panel).queryByRole('combobox')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('only a synthesized version: content with the no-history note, no version list, nothing to diff', async () => {
    stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />, { searchParams: '?item=cn-1' });
    const panel = await screen.findByRole('region', { name: 'Case note details' });
    expect(await within(panel).findByText(/no recorded history/i)).toBeTruthy();
    expect(await within(panel).findByText('LDL 162 mg/dL')).toBeTruthy();
    expect(within(panel).queryByRole('heading', { name: /^versions/i })).toBeNull();
    openTab(panel, 'Changes');
    expect(await within(panel).findByText(/no recorded history/i)).toBeTruthy();
  });

  it('shows the author display name, with the actor id on hover (OD-6)', async () => {
    stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />, { searchParams: '?item=note-1' });
    const panel = await screen.findByRole('region', { name: 'Note details' });
    const names = await within(panel).findAllByText('Dr Asha Menon');
    expect(names[0].getAttribute('title')).toBe('u-9');
    expect(panel.textContent).toContain('Edited by clinician');
  });

  it('Notes & versions lists note-like items grouped by encounter; a card opens the item detail', async () => {
    const activity = stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    openTab(document.body, 'Notes & versions');
    await waitFor(() => expect(activity.at(-1)?.get('kinds')).toBe('NOTE,PRE_SUMMARY,CASE_NOTE,ENCOUNTER_RECAP'));
    expect(activity.at(-1)?.get('grouping')).toBe('none');
    const enc2 = await screen.findByRole('region', { name: 'Encounter 2 · revisit' });
    expect(within(enc2).getAllByRole('button').length).toBe(2);
    const enc1 = screen.getByRole('region', { name: 'Encounter 1 · new' });
    const card = within(enc1).getByRole('button');
    expect(card.textContent).toContain('Chest pain for 2 days');
    fireEvent.click(card);
    expect(await screen.findByRole('region', { name: 'Pre-summary details' })).toBeTruthy();
    expect(card.getAttribute('aria-pressed')).toBe('true');
  });

  it('AI runs lists AI-produced items only; a run row opens the item on its AI run tab', async () => {
    stub();
    const onUrlUpdate = vi.fn();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />, { onUrlUpdate });
    await screen.findAllByRole('article');
    openTab(document.body, 'AI runs');
    const list = await screen.findByRole('list', { name: /ai runs \(1\)/i });
    const row = within(list).getByRole('button');
    expect(row.textContent).toContain('pre-writer');
    expect(row.textContent).toContain('3.1 s');
    fireEvent.click(row);
    const panel = await screen.findByRole('region', { name: 'Pre-summary details' });
    await waitFor(() => expect(onUrlUpdate.mock.calls.some(([event]) => event.searchParams.get('dt') === 'run')).toBe(true));
    expect(await within(panel).findByRole('region', { name: /^ai run$/i })).toBeTruthy();
  });

  // TASK-1143 OD-3 — the Encounters tab and its "Show in timeline" are gone, but `?encounterSeq=` still
  // narrows the Timeline, and the Timeline's bands now carry what each encounter card showed.
  it('narrows the Timeline to one encounter from the URL, and the filter chip clears it', async () => {
    const activity = stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />, { searchParams: 'encounterSeq=2' });
    await screen.findAllByRole('article');
    await waitFor(() => expect(activity.some((params) => params.get('encounterSeq') === '2')).toBe(true));
    const chip = await screen.findByRole('button', { name: /encounter 2 only/i });
    expect(screen.getByRole('tab', { name: 'Timeline' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(chip);
    await waitFor(() => expect(screen.queryByRole('button', { name: /encounter 2 only/i })).toBeNull());
    await waitFor(() => expect(screen.getAllByRole('article').some((el) => el.textContent?.includes('Chest pain'))).toBe(true));
  });

  it('shows each encounter on the Timeline with its times, and the time away between two', async () => {
    stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    const bands = Array.from(document.querySelectorAll('[data-slot="timeline-band"]')).map((el) => el.textContent);
    expect(bands[0]).toMatch(/^Encounter 1 · new · \d\d:\d\d–\d\d:\d\d · 15m$/);
    expect(bands).toContain('Away 3h 05m');
    expect(bands.at(-1)).toMatch(/^Encounter 2 · revisit · \d\d:\d\d · in progress$/);
  });

  it('Escape closes the detail and returns focus to the row that opened it', async () => {
    stub();
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />);
    await screen.findAllByRole('article');
    fireEvent.click(rowButton('Note'));
    const panel = await screen.findByRole('region', { name: 'Note details' });
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Note details'));
    fireEvent.keyDown(panel, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Note details' })).toBeNull());
    await waitFor(() => expect(document.activeElement?.getAttribute('data-slot')).toBe('timeline-item'));
    expect(document.activeElement?.querySelector('[id$="-title"]')?.textContent).toBe('Note');
  });

  it('a 404 consultation renders the not-found state instead of tabs', async () => {
    stub((url) => (url.pathname === `${BASE}/activity` ? Response.json({ message: 'Not found' }, { status: 404 }) : undefined));
    renderScreen(<ConsultationActivityScreen consultationId="c-1" />);
    expect(await screen.findByText('Consultation not found')).toBeTruthy();
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});
