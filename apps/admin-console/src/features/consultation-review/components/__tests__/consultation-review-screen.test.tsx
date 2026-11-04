/**
 * Consultation review — click-to-source evidence.
 *
 * The behaviour that matters clinically is the NEGATIVE case: a line whose
 * source never resolved must say so. Showing a transcript with no warning reads
 * as "no evidence needed" rather than "evidence missing", which is exactly the
 * wrong inference for someone auditing an AI-drafted note.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import { ConsultationReviewScreen } from '../consultation-review-screen';

const CONSULTATION = 'consultation-1';

const NOTE = [
  '## Assessment',
  '- BP is 148/92 [S7 E1]',
  '- Patient denies chest pain',
  '- Family history of MI',
  '- HbA1c is 7.8% [A2]',
  'Allergies: Not stated',
].join('\n');

const SEGMENT = { id: 'i7', idx: 7, encounterSeq: 1, offsetMs: 252000, durationMs: 500, speaker: 'Doctor', text: 'Your pressure today is 148 over 92.' };
const OTHER = { id: 'i8', idx: 8, encounterSeq: 1, offsetMs: 303000, durationMs: 500, speaker: 'Patient', text: 'I have been walking every day.' };

const PROVENANCE = {
  citationsMap: { claims: [{ text: 'chest pain', confidence: 0.91, evidence: [{ startOffset: 4, quote: 'chest pain', segmentId: 'row-1' }] }] },
  citedSegments: [{ id: 'row-1', idx: 0, t0Ms: 1, t1Ms: 2, speaker: 'Patient', charStart: 0, charEnd: 4, recordingOffsetMs: 64000 }],
};

interface StubOptions {
  note?: string | null;
  activityStatus?: number;
  provenanceStatus?: number;
}

function stubFetch({ note = NOTE, activityStatus = 200, provenanceStatus = 200 }: StubOptions = {}) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url === '/api/auth/session') return Response.json({ user: { id: 'u-1', roles: ['TENANT_ADMIN'] }, isElevated: false });
    if (url.includes('/activity')) {
      if (activityStatus !== 200) return Response.json({ message: 'failed', statusCode: activityStatus }, { status: activityStatus });
      const items = note === null ? [] : [{ entryType: 'item', kind: 'NOTE', id: 'note-1', occurredAt: '2026-11-02T00:00:00Z', latestVersion: { number: 1, content: note } }];
      return Response.json({ items, hasMore: false, nextCursor: null });
    }
    if (url.includes('/provenance')) {
      if (provenanceStatus !== 200) return Response.json({ message: 'failed', statusCode: provenanceStatus }, { status: provenanceStatus });
      return Response.json(PROVENANCE);
    }
    if (url.includes('seqs=')) return Response.json({ items: [SEGMENT], hasMore: false, nextCursor: null });
    if (url.includes('/transcript')) {
      return url.includes('cursor=')
        ? Response.json({ items: [OTHER], hasMore: false, nextCursor: null })
        : Response.json({ items: [SEGMENT], hasMore: true, nextCursor: 'page-2' });
    }
    return Response.json({ message: 'not found', statusCode: 404 }, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const render = (id = CONSULTATION) => renderWithProviders(<ConsultationReviewScreen consultationId={id} />);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ConsultationReviewScreen', () => {
  it('AC-1 lists the note lines with each one`s state, and no placeholder line', async () => {
    stubFetch();
    render();

    expect(await screen.findByText('BP is 148/92')).toBeDefined();
    expect(screen.getByText('Evidence linked')).toBeDefined();
    expect(screen.getByText('Partly linked')).toBeDefined();
    expect(screen.getByText('No source')).toBeDefined();
    expect(screen.getByText('Attachment A2')).toBeDefined();
    expect(screen.queryByText('Allergies: Not stated')).toBeNull();
    expect(screen.getByText('confidence 0.91')).toBeDefined();
  });

  it('AC-2 selecting a labelled line shows its segment, highlighted, with speaker and time', async () => {
    stubFetch();
    const { container } = render();

    fireEvent.click(await screen.findByText('BP is 148/92'));

    const cited = container.querySelectorAll('[data-cited="true"]');
    expect(cited).toHaveLength(1);
    expect(cited[0]?.textContent).toContain('Doctor, 4:12');
    expect(cited[0]?.textContent).toContain(SEGMENT.text);
  });

  it('AC-3 selecting a partly linked line shows the quote and says the line has no citation', async () => {
    stubFetch();
    const { container } = render();

    fireEvent.click(await screen.findByText('Patient denies chest pain'));

    expect(screen.getByRole('note').textContent).toMatch(/no citation of its own/i);
    expect(container.querySelector('mark[data-highlight="true"]')?.textContent).toBe('chest pain');
    expect(container.querySelector('[data-testid="transcript-pane"]')?.textContent).toContain('Patient, 1:04');
  });

  it('AC-4 WARNS when the selected line has no source', async () => {
    stubFetch();
    render();

    fireEvent.click(await screen.findByText('Family history of MI'));

    expect(screen.getByRole('alert').textContent).toMatch(/no transcript source/i);
  });

  it('AC-4 counts the untraced lines in the footer, and not the attachment one', async () => {
    stubFetch();
    render();

    expect(await screen.findByText('1 of 4 claims could not be traced to the transcript')).toBeDefined();
  });

  it('AC-5 a line citing an attachment says so and raises no warning', async () => {
    stubFetch();
    render();

    fireEvent.click(await screen.findByText('HbA1c is 7.8%'));

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('Attachment A2');
  });

  it('AC-6 a consultation that is not yours reads as not found, with the way back to the list', async () => {
    stubFetch({ activityStatus: 404 });
    render();

    expect(await screen.findByText('Not found')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Back to consultations' }).getAttribute('href')).toBe('/consultations');
  });

  it('AC-7 reads the transcript a page at a time, in full, when nothing is selected', async () => {
    stubFetch();
    const { container } = render();
    const pane = () => container.querySelector('[data-testid="transcript-pane"]')?.textContent ?? '';

    await waitFor(() => expect(pane()).toContain(SEGMENT.text));
    expect(pane()).not.toContain(OTHER.text);

    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    await waitFor(() => expect(pane()).toContain(OTHER.text));
    expect(pane()).toContain(SEGMENT.text);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('AC-7 clearing the selection brings the transcript back', async () => {
    stubFetch();
    const { container } = render();

    const line = await screen.findByText('BP is 148/92');
    fireEvent.click(line);
    expect(container.querySelectorAll('[data-cited="true"]')).toHaveLength(1);

    fireEvent.click(line);
    expect(container.querySelectorAll('[data-cited="true"]')).toHaveLength(0);
  });

  it('AC-8 a consultation with no note says so', async () => {
    stubFetch({ note: null });
    render();

    expect(await screen.findByText('No note yet')).toBeDefined();
  });

  it('AC-8 no consultation id says so, and reads nothing', async () => {
    const fetchMock = stubFetch();
    render('');

    expect(await screen.findByText('No consultation selected')).toBeDefined();
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('admin/consultations'))).toBe(false);
  });

  it('shows an error, never a false "No source", when the provenance cannot be read', async () => {
    stubFetch({ provenanceStatus: 500 });
    render();

    expect(await screen.findByRole('button', { name: /retry/i })).toBeDefined();
    expect(screen.queryByText('No source')).toBeNull();
  });

  it('links back to the consultation', async () => {
    stubFetch();
    render();

    await screen.findByText('BP is 148/92');
    expect(screen.getByRole('link', { name: 'Back to consultation' }).getAttribute('href')).toBe(`/consultations/${CONSULTATION}`);
  });

  it('has no axe violations', async () => {
    stubFetch();
    const { container } = render();
    await screen.findByText('BP is 148/92');

    expect(await axe(container)).toHaveNoViolations();
  });
});
