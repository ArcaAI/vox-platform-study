/**
 * TASK-1143 AC-17, AC-18, AC-19 — the Context tab: final summary with a source time per claim,
 * encounter recaps, pre-summary, case note, structured fields and attachments, each read only when
 * its section opens, because every read is audited.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import type { ConsultationProcessing, ConsultationStatus, EncounterBlock } from '@arcaai/types';
import { createTestQueryClient } from '@/test/render';
import { ConsultationPlayerProvider } from '../../player/player-context';
import { ContextTab } from '../context-tab';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const BASE = '/api/hope/admin/consultations/c-1';

const ENCOUNTERS: EncounterBlock[] = [
  { seq: 1, visitType: 'new', externalRef: null, startedAt: '2026-11-03T09:42:00.000Z', endedAt: '2026-11-03T10:11:00.000Z', recordingStartMs: 0, recordingEndMs: 60_000 },
  { seq: 2, visitType: 'revisit', externalRef: null, startedAt: '2026-11-03T14:05:00.000Z', endedAt: '2026-11-03T14:22:00.000Z', recordingStartMs: 60_000, recordingEndMs: 120_000 },
];

const item = (id: string, kind: string, encounterSeq: number | null, content: string | null | undefined, extra: object = {}) => ({
  entryType: 'item',
  id,
  kind,
  encounterSeq,
  occurredAt: '2026-11-03T14:22:00.000Z',
  source: 'ai',
  latestVersion: {
    number: 3,
    ...(content === undefined ? {} : { content }),
    changeSource: 'manual',
    changedBy: 'u-1',
    changedByName: 'Dr. Asha Rao',
    createdAt: '2026-11-03T14:27:00.000Z',
  },
  versionCount: 3,
  edited: true,
  ...extra,
});

const RUN = { runId: 'r', workflowSlug: 'outpatient-note', workflowVersion: 1, agentSlug: 'note-writer', agentVersion: 1, model: 'm', provider: 'p', durationMs: 1, tokensIn: 1, tokensOut: 1, contextUsed: 1, contextWindow: 1, costMicros: 1, costBasis: null, stopReason: null, startedAt: '2026-11-03T14:22:00.000Z' };
const NOTE_TEXT = '## Subjective\n- Home readings around 145/90. [S7 E1]\n\n## Plan\n- Increase amlodipine to 10 mg.\n- Repeat HbA1c in 3 months. [S8 E2]\n- Referral letter reviewed. [A2]';
const NOTE = item('note-1', 'NOTE', 2, NOTE_TEXT, { run: RUN });
const RECAP = item('recap-1', 'ENCOUNTER_RECAP', 1, '{}');
const PRE = item('pre-1', 'PRE_SUMMARY', null, '## Pre-summary\nLast visit BP 142/88. [S1]', { edited: false });
const SNAPSHOT = item('snap-1', 'PRE_SUMMARY', 1, 'Live note so far', { metadata: { subType: 'LIVE_SOAP_SNAPSHOT' } });
const CASE = item('case-1', 'CASE_NOTE', null, 'Known hypertensive.', { source: 'user' });
const STRUCTURED = item('st-1', 'STRUCTURED', null, JSON.stringify({ bloodPressure: '148/92', mrn: 'MRN-1' }));
const ATTACHMENT_ITEM = item('att-item-1', 'ATTACHMENT', 1, 'Readings 145/90', { recordingOffsetMs: 30_000 });
const APPROVED = { entryType: 'lifecycle', at: '2026-11-03T14:28:00.000Z', type: 'approved', actorName: 'Dr. Asha Rao' };

const ATTACHMENTS = [
  {
    attachmentId: 'a-ready',
    kind: 'image',
    purpose: 'attachment',
    status: 'READY',
    failureCode: null,
    mime: 'image/jpeg',
    sizeBytes: 2_516_582,
    encounterSeq: 1,
    fileName: 'Home BP log.jpg',
    contextItemId: 'att-item-1',
    createdBy: 'u-1',
    createdByName: 'Dr. Asha Rao',
    createdAt: '2026-11-03T09:58:00.000Z',
    completedAt: '2026-11-03T09:58:05.000Z',
  },
  {
    attachmentId: 'a-failed',
    kind: 'image',
    purpose: 'attachment',
    status: 'FAILED',
    failureCode: 'ATTACHMENT_TYPE_UNSUPPORTED',
    mime: 'image/tiff',
    sizeBytes: 100,
    encounterSeq: null,
    fileName: null,
    contextItemId: null,
    createdBy: 'u-1',
    createdByName: 'Dr. Asha Rao',
    createdAt: '2026-11-03T14:09:00.000Z',
    completedAt: null,
  },
  {
    attachmentId: 'a-processing',
    kind: 'audio',
    purpose: 'attachment',
    status: 'PROCESSING',
    failureCode: null,
    mime: 'audio/mp4',
    sizeBytes: 100,
    encounterSeq: 2,
    fileName: 'Dictated memo.m4a',
    contextItemId: null,
    createdBy: 'u-1',
    createdByName: 'Dr. Asha Rao',
    createdAt: '2026-11-03T14:26:00.000Z',
    completedAt: null,
  },
];

const RECORDING = {
  contextItemId: 'rec-1',
  versionNumber: 1,
  codec: 'opus',
  totalMs: 120_000,
  parts: [
    { audioRecordingId: 'a', encounterSeq: 1, startMs: 0, durationMs: 60_000, url: 'https://blob.test/a', expiresAt: '2099-01-01T00:00:00.000Z' },
    { audioRecordingId: 'b', encounterSeq: 2, startMs: 60_000, durationMs: 60_000, url: 'https://blob.test/b', expiresAt: '2099-01-01T00:00:00.000Z' },
  ],
};

const PROVENANCE = { contextItemId: 'note-1', modelName: 'm', redactionApplied: null, entityFaithfulnessScore: null, coverageScore: null, ragTriadScore: null, sensorScores: null, citationsMap: { segmentCitedIds: [] }, generatedAt: null, citedSegments: [] };

interface Options {
  items?: unknown[];
  provenance?: () => Response | Promise<Response>;
  transcript?: (url: URL) => Response | Promise<Response>;
  recap?: () => Response;
  attachments?: () => Response;
  versions?: (url: URL) => Response;
}

const seqSegments = (url: URL) =>
  Response.json({
    consultationId: 'c-1',
    items: (url.searchParams.get('seqs') ?? '')
      .split(',')
      .filter((seq) => seq !== '99')
      .map((seq) => ({ id: `s${seq}`, idx: Number(seq), encounterSeq: 1, offsetMs: Number(seq) * 1000, durationMs: 1000, speaker: 'Doctor', text: 'x' })),
    nextCursor: null,
    hasMore: false,
  });

function stub({ items = [NOTE, RECAP, PRE, SNAPSHOT, CASE, STRUCTURED, ATTACHMENT_ITEM, APPROVED], provenance = () => Response.json(PROVENANCE), transcript = seqSegments, recap, attachments = () => Response.json(ATTACHMENTS), versions }: Options = {}) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      urls.push(url);
      const path = url.pathname;
      if (path === `${BASE}/activity`) return Response.json({ consultationId: 'c-1', status: 'STOPPED', processing: 'IDLE', encounters: ENCOUNTERS, items, nextCursor: null, hasMore: false });
      if (path === `${BASE}/recording`) return Response.json(RECORDING);
      if (path === `${BASE}/transcript`) return transcript(url);
      if (path === `${BASE}/notes/note-1/provenance`) return provenance();
      if (path === `${BASE}/attachments`) return attachments();
      if (path === `${BASE}/attachments/a-ready`) return Response.json({ ...ATTACHMENTS[0], url: 'https://blob.test/bp.jpg', expiresAt: '2099-01-01T00:00:00.000Z' });
      if (path === `${BASE}/encounters/1/recap`) {
        return (
          recap?.() ??
          Response.json({
            encounterSeq: 1,
            contextItemId: 'recap-1',
            versionNumber: 2,
            text: 'Reviewed the home log.',
            generatedAt: '2026-11-03T10:13:00.000Z',
            ledgerContextItemId: 'l-1',
            sections: [
              { key: 'findings', label: 'Findings', text: 'Home BP around 145/90', lines: [{ text: 'Home BP around 145/90', citations: [{ itemId: 's', versionNumber: 1, label: 'S7 E1', kind: 'segment' }] }] },
              { key: 'still_open', text: 'Repeat test', lines: [{ text: 'Repeat test', citations: [] }] },
            ],
          })
        );
      }
      if (path.includes('/coverage-gaps') || path.includes('coverage')) return Response.json({ available: false, gaps: [] });
      if (path.includes('/versions/')) return versions?.(url) ?? Response.json({ versionNumber: 3, changeSource: 'manual', changedBy: 'u-1', createdAt: 'x', contextItemId: 'x', content: 'Loaded from version' });
      return Response.json({ message: 'not stubbed' }, { status: 404 });
    }),
  );
  return urls;
}

const readsOf = (urls: URL[], suffix: string) => urls.filter((url) => url.pathname.endsWith(suffix));

function Harness({ status, processing, initial, onOpenItem, onOpenRuns, onOpenTimeline }: { status: ConsultationStatus; processing: ConsultationProcessing; initial: string; onOpenItem: () => void; onOpenRuns: () => void; onOpenTimeline: () => void }) {
  const [section, setSection] = useState(initial);
  return (
    <ContextTab
      consultationId="c-1"
      encounters={ENCOUNTERS}
      status={status}
      processing={processing}
      section={section}
      onSectionChange={setSection}
      onOpenItem={onOpenItem}
      onOpenRuns={onOpenRuns}
      onOpenTimeline={onOpenTimeline}
    />
  );
}

function renderTab({ status = 'STOPPED', processing = 'IDLE', section = 'summary' }: { status?: ConsultationStatus; processing?: ConsultationProcessing; section?: string } = {}) {
  const onOpenItem = vi.fn();
  const onOpenRuns = vi.fn();
  const onOpenTimeline = vi.fn();
  const queryClient = createTestQueryClient();
  const view = render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={queryClient}>
        <ConsultationPlayerProvider consultationId="c-1" active>
          <Harness status={status} processing={processing} initial={section} onOpenItem={onOpenItem} onOpenRuns={onOpenRuns} onOpenTimeline={onOpenTimeline} />
        </ConsultationPlayerProvider>
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  return { ...view, onOpenItem, onOpenRuns, onOpenTimeline };
}

const nav = () => screen.findByRole('navigation', { name: 'Context sections' });
const openSection = async (name: RegExp) => fireEvent.click(within(await nav()).getByRole('button', { name }));
const audio = () => document.querySelector('audio') as HTMLAudioElement;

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

describe('Section nav (AC-17)', () => {
  it('wraps as chips in a narrow pane, by the pane and not the viewport (TASK-1149)', async () => {
    stub();
    renderTab();
    const sections = await nav();
    expect(sections.className).toContain('flex-wrap');
    expect(sections.closest('.\\@container')).toBeTruthy();
  });

  it('names every section, and marks the one showing', async () => {
    stub();
    renderTab();
    const sections = await nav();
    const buttons = await within(sections).findAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(expect.arrayContaining([expect.stringMatching(/^Final summary/), expect.stringMatching(/^Encounter 1 recap/), expect.stringMatching(/^Pre-summary/), expect.stringMatching(/^Case note/), expect.stringMatching(/^Structured fields/), expect.stringMatching(/^Attachments/)]));
    expect(within(sections).getByRole('button', { name: /^Final summary/ }).getAttribute('aria-current')).toBe('true');
    await openSection(/^Case note/);
    expect(within(sections).getByRole('button', { name: /^Case note/ }).getAttribute('aria-current')).toBe('true');
  });

  it('reads a recap and the attachments only when their section opens', async () => {
    const urls = stub();
    renderTab();
    await screen.findByRole('heading', { name: 'Final summary' });
    expect(readsOf(urls, '/attachments')).toHaveLength(0);
    expect(readsOf(urls, '/recap')).toHaveLength(0);
    await openSection(/^Encounter 1 recap/);
    await waitFor(() => expect(readsOf(urls, '/recap')).toHaveLength(1));
    await openSection(/^Attachments/);
    await waitFor(() => expect(readsOf(urls, '/attachments')).toHaveLength(1));
  });
});

describe('Final summary (AC-17, AC-18)', () => {
  it('shows the note as claims under their headings, labels stripped', async () => {
    stub();
    renderTab();
    expect(await screen.findByRole('heading', { name: 'Subjective' })).toBeTruthy();
    expect(screen.getByText('Home readings around 145/90.')).toBeTruthy();
    expect(screen.queryByText(/\[S7/)).toBeNull();
  });

  it('resolves inline labels through the transcript, once, by segment number', async () => {
    const urls = stub();
    renderTab();
    await screen.findByRole('button', { name: 'Play source at 0:07' });
    const reads = readsOf(urls, '/transcript');
    expect(reads).toHaveLength(1);
    expect(reads[0]?.searchParams.get('seqs')).toBe('7,8');
  });

  it('plays the cited segment', async () => {
    stub();
    renderTab();
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading the recording' })).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Play source at 0:07' }));
    await waitFor(() => expect(audio().getAttribute('src')).toBe('https://blob.test/a'));
    fireEvent.loadedMetadata(audio());
    expect(audio().currentTime).toBe(7);
    expect(play).toHaveBeenCalled();
  });

  it('says a claim with no source has none', async () => {
    stub();
    renderTab();
    const claim = (await screen.findByText('Increase amlodipine to 10 mg.')).closest('[data-slot="note-claim"]') as HTMLElement;
    expect(await within(claim).findByText('No source found')).toBeTruthy();
  });

  it('says so on a signed note too, with who signed it', async () => {
    stub();
    renderTab({ status: 'APPROVED' });
    expect(await screen.findByText(/Approved by Dr\. Asha Rao/)).toBeTruthy();
    expect(screen.getByText(/can no longer be edited/)).toBeTruthy();
    const claim = (await screen.findByText('Increase amlodipine to 10 mg.')).closest('[data-slot="note-claim"]') as HTMLElement;
    expect(await within(claim).findByText('No source found')).toBeTruthy();
  });

  it('a signed copy with no provenance still shows every claim as having no source', async () => {
    stub({
      items: [item('note-1', 'NOTE', 2, '## Plan\nStart statin.'), APPROVED],
      provenance: () => Response.json({ ...PROVENANCE, citationsMap: null }),
    });
    renderTab({ status: 'APPROVED' });
    const claim = (await screen.findByText('Start statin.')).closest('[data-slot="note-claim"]') as HTMLElement;
    expect(await within(claim).findByText('No source found')).toBeTruthy();
  });

  it('says plainly when it is not approved yet', async () => {
    stub({ items: [NOTE] });
    renderTab();
    expect(await screen.findByText('Not approved yet.')).toBeTruthy();
    expect(within(await nav()).getByRole('button', { name: /^Final summary/ }).textContent).toContain('Not approved');
  });

  it('says who wrote and who edited it', async () => {
    stub();
    renderTab();
    await screen.findByRole('heading', { name: 'Final summary' });
    expect(screen.getByText('AI · Note writer')).toBeTruthy();
    expect(screen.getByText('Dr. Asha Rao')).toBeTruthy();
    expect(screen.getByText('Outpatient note')).toBeTruthy();
    expect(document.body.textContent).not.toContain('note-writer');
    expect(document.body.textContent).not.toContain('outpatient-note');
  });

  it('uses the provenance evidence for a line with no label', async () => {
    stub({
      provenance: () =>
        Response.json({
          ...PROVENANCE,
          citationsMap: { claims: [{ id: 'c1', text: 'amlodipine', evidence: [{ segmentId: 'seg-1' }] }] },
          citedSegments: [{ id: 'seg-1', idx: 0, t0Ms: 0, t1Ms: 1, speaker: null, charStart: null, charEnd: null, recordingOffsetMs: 40_000 }],
        }),
    });
    renderTab();
    expect(await screen.findByRole('button', { name: 'Play source at 0:40' })).toBeTruthy();
  });

  it('a label that resolves to no segment has no source', async () => {
    stub({ items: [item('note-1', 'NOTE', 2, 'Claim one. [S99]'), APPROVED] });
    renderTab();
    const claim = (await screen.findByText('Claim one.')).closest('[data-slot="note-claim"]') as HTMLElement;
    expect(await within(claim).findByText('No source found')).toBeTruthy();
  });

  it('a cited attachment is a source, not a missing one', async () => {
    stub();
    renderTab();
    const claim = (await screen.findByText('Referral letter reviewed.')).closest('[data-slot="note-claim"]') as HTMLElement;
    expect(await within(claim).findByText('Attachment A2')).toBeTruthy();
    await screen.findByRole('button', { name: 'Play source at 0:07' });
    expect(within(claim).queryByText('No source found')).toBeNull();
  });

  it('never cries "no source" while still looking', async () => {
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => (release = resolve));
    stub({ provenance: () => pending });
    renderTab();
    const claim = (await screen.findByText('Increase amlodipine to 10 mg.')).closest('[data-slot="note-claim"]') as HTMLElement;
    expect(within(claim).queryByText('No source found')).toBeNull();
    release(Response.json(PROVENANCE));
    expect(await within(claim).findByText('No source found')).toBeTruthy();
  });

  it('says the source was not checked when the lookup fails, rather than none exists', async () => {
    stub({ provenance: () => Response.json({ message: 'boom' }, { status: 500 }) });
    renderTab();
    const claim = (await screen.findByText('Increase amlodipine to 10 mg.')).closest('[data-slot="note-claim"]') as HTMLElement;
    expect(await within(claim).findByText('Source not checked')).toBeTruthy();
    expect(within(claim).queryByText('No source found')).toBeNull();
  });

  it('reads the version when the feed stopped short of decrypting the note', async () => {
    const urls = stub({ items: [item('note-1', 'NOTE', 2, undefined)], versions: () => Response.json({ versionNumber: 3, changeSource: 'manual', changedBy: null, createdAt: 'x', contextItemId: 'note-1', content: 'Read from its version.' }) });
    renderTab();
    expect(await screen.findByText('Read from its version.')).toBeTruthy();
    expect(urls.some((url) => url.pathname === `${BASE}/items/note-1/versions/3`)).toBe(true);
  });

  it('opens the note on its Changes to compare', async () => {
    stub();
    const { onOpenItem } = renderTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Compare versions' }));
    expect(onOpenItem).toHaveBeenCalledWith('note-1', { detailTab: 'changes' });
  });

  it('explains a summary that is not written yet', async () => {
    stub({ items: [] });
    const { onOpenTimeline } = renderTab();
    expect(await screen.findByText('The summary isn’t ready')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'See the timeline' }));
    expect(onOpenTimeline).toHaveBeenCalled();
  });

  it('explains a summary that could not be written', async () => {
    stub({ items: [] });
    const { onOpenRuns } = renderTab({ processing: 'FAILED' });
    expect(await screen.findByText('The summary could not be written')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open AI runs' }));
    expect(onOpenRuns).toHaveBeenCalled();
  });
});

describe('Encounter recap (AC-17)', () => {
  it('shows who wrote it and its lines, each cited one with its time', async () => {
    stub();
    renderTab({ section: 'recap:1' });
    const facts = await screen.findByRole('heading', { name: 'Encounter 1 recap' });
    expect(facts).toBeTruthy();
    expect(await screen.findByText('Home BP around 145/90')).toBeTruthy();
    expect(screen.getByText('Repeat test')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Play source at 0:07' })).toBeTruthy();
    expect(screen.getByText('v2')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Still open' })).toBeTruthy();
  });

  it('goes to the encounter in the recording', async () => {
    stub();
    renderTab({ section: 'recap:1' });
    const go = await screen.findByRole('button', { name: 'Go to encounter in recording' });
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(go);
    expect(play).not.toHaveBeenCalled();
  });

  it('says so when an encounter has no recap', async () => {
    stub({ recap: () => Response.json({ message: 'none' }, { status: 404 }) });
    renderTab({ section: 'recap:1' });
    expect(await screen.findByText('No recap for this encounter')).toBeTruthy();
  });
});

describe('Pre-summary, case note and structured fields (AC-17)', () => {
  it('shows the pre-summary, not the live note filed under the same kind', async () => {
    stub();
    renderTab({ section: 'pre' });
    expect(await screen.findByText(/Last visit BP 142\/88\./)).toBeTruthy();
    expect(screen.queryByText('Live note so far')).toBeNull();
    expect(screen.queryByText(/\[S1\]/)).toBeNull();
  });

  it('shows the case note', async () => {
    stub();
    renderTab({ section: 'case' });
    expect(await screen.findByText('Known hypertensive.')).toBeTruthy();
  });

  it('shows structured fields as a list', async () => {
    stub();
    renderTab({ section: 'fields' });
    expect(await screen.findByText('Blood pressure')).toBeTruthy();
    expect(screen.getByText('148/92')).toBeTruthy();
  });

  it('says when each one is absent', async () => {
    stub({ items: [] });
    renderTab({ section: 'pre' });
    expect(await screen.findByText('No pre-summary')).toBeTruthy();
    await openSection(/^Case note/);
    expect(await screen.findByText('No case note')).toBeTruthy();
    await openSection(/^Structured fields/);
    expect(await screen.findByText('No structured fields')).toBeTruthy();
  });
});

describe('Attachments (AC-19)', () => {
  it('lists every file with its kind, size, encounter and status', async () => {
    stub();
    renderTab({ section: 'attachments' });
    const row = (await screen.findByText('Home BP log.jpg')).closest('button') as HTMLElement;
    expect(row.textContent).toMatch(/Image · 2\.4 MB · Encounter 1/);
    expect(within(row).getByText('Ready')).toBeTruthy();
    expect(within(screen.getByText('Image file').closest('button') as HTMLElement).getByText('Failed')).toBeTruthy();
    expect((screen.getByText('Image file').closest('button') as HTMLElement).textContent).toMatch(/Before recording/);
    expect(within(screen.getByText('Dictated memo.m4a').closest('button') as HTMLElement).getByText('Processing')).toBeTruthy();
    expect(screen.queryByText(/used in/i)).toBeNull();
  });

  it('opens a READY file only when selected, previews it and links to it', async () => {
    const urls = stub();
    renderTab({ section: 'attachments' });
    const row = await screen.findByText('Home BP log.jpg');
    expect(readsOf(urls, '/attachments/a-ready')).toHaveLength(0);
    fireEvent.click(row);
    const preview = await screen.findByRole('img', { name: 'Home BP log.jpg' });
    expect(preview.getAttribute('src')).toBe('https://blob.test/bp.jpg');
    expect(readsOf(urls, '/attachments/a-ready')).toHaveLength(1);
    const open = screen.getByRole('link', { name: /Open file/ });
    expect(open.getAttribute('href')).toBe('https://blob.test/bp.jpg');
    expect(open.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText(/Opening a file is logged/)).toBeTruthy();
  });

  it('reads again each time a file is opened, because every open is audited', async () => {
    const urls = stub();
    renderTab({ section: 'attachments' });
    fireEvent.click(await screen.findByText('Home BP log.jpg'));
    await screen.findByRole('img', { name: 'Home BP log.jpg' });
    expect(readsOf(urls, '/attachments/a-ready')).toHaveLength(1);
    fireEvent.click(screen.getByText('Image file'));
    await screen.findByText(/This file type is not supported/);
    fireEvent.click(screen.getByText('Home BP log.jpg'));
    await screen.findByRole('img', { name: 'Home BP log.jpg' });
    await waitFor(() => expect(readsOf(urls, '/attachments/a-ready')).toHaveLength(2));
  });

  it('describes a file in words: no mime type and no raw user id', async () => {
    stub();
    renderTab({ section: 'attachments' });
    fireEvent.click(await screen.findByText('Home BP log.jpg'));
    const detail = await screen.findByRole('complementary', { name: 'Attachment detail' });
    expect(within(detail).getByText('JPEG image')).toBeTruthy();
    expect(detail.textContent).not.toContain('image/jpeg');
    expect(detail.textContent).not.toContain('u-1');
  });

  it('links a file to its Timeline item, its recording moment and its extracted text', async () => {
    stub();
    const { onOpenItem } = renderTab({ section: 'attachments' });
    fireEvent.click(await screen.findByText('Home BP log.jpg'));
    await screen.findByRole('img', { name: 'Home BP log.jpg' });
    expect(screen.getByText('Readings 145/90')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Play from 0:30' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show in Timeline' }));
    expect(onOpenItem).toHaveBeenCalledWith('att-item-1');
  });

  it('gives a failed file its reason, with nothing to open and no audited read', async () => {
    const urls = stub();
    renderTab({ section: 'attachments' });
    fireEvent.click(await screen.findByText('Image file'));
    expect(await screen.findByText(/This file type is not supported\. Its content did not reach the note\./)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open file/ })).toBeNull();
    expect(urls.some((url) => url.pathname.endsWith('/attachments/a-failed'))).toBe(false);
  });

  it('says a processing file has nothing to open yet', async () => {
    stub();
    renderTab({ section: 'attachments' });
    fireEvent.click(await screen.findByText('Dictated memo.m4a'));
    expect(await screen.findByText(/still being processed/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Open file/ })).toBeNull();
  });

  it('says when there are none', async () => {
    stub({ attachments: () => Response.json([]) });
    renderTab({ section: 'attachments' });
    expect(await screen.findByText('No attachments')).toBeTruthy();
  });

  it('shows skeleton rows, then a retry on failure', async () => {
    stub({ attachments: () => Response.json({ message: 'boom' }, { status: 500 }) });
    renderTab({ section: 'attachments' });
    expect(await screen.findByRole('status', { name: 'Loading attachments' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('Accessibility (AC-21)', () => {
  it('has no axe violations on the summary', async () => {
    stub();
    const { container } = renderTab();
    await screen.findByRole('button', { name: 'Play source at 0:07' });
    expect(await axe(container)).toHaveNoViolations();
  });

  it('has no axe violations on the attachments with a file open', async () => {
    stub();
    const { container } = renderTab({ section: 'attachments' });
    fireEvent.click(await screen.findByText('Home BP log.jpg'));
    await screen.findByRole('img', { name: 'Home BP log.jpg' });
    expect(await axe(container)).toHaveNoViolations();
  });
});
