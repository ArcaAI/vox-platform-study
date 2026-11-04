import { afterEach, describe, expect, it, vi } from 'vitest';
import { getConsultationReview } from '../client';

const ID = 'consultation-1';

const noteEntry = (id: string, occurredAt: string, latestVersion: Record<string, unknown>) => ({
  entryType: 'item',
  kind: 'NOTE',
  id,
  occurredAt,
  latestVersion: { number: 2, ...latestVersion },
});

function stub(routes: Record<string, unknown>) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const key = Object.keys(routes).find((path) => url.includes(path));
    return key ? Response.json(routes[key]) : Response.json({ message: 'not found', statusCode: 404 }, { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return () => fetchMock.mock.calls.map(([input]) => String(input));
}

const emptyProvenance = { citationsMap: null, citedSegments: [] };

afterEach(() => vi.unstubAllGlobals());

describe('getConsultationReview', () => {
  it('reads the newest note, its provenance and the segments it cites, and never the route that does not exist', async () => {
    const calls = stub({
      '/activity': {
        items: [noteEntry('old', '2026-11-01T00:00:00Z', { content: 'Old line [S1 E1]' }), noteEntry('new', '2026-11-02T00:00:00Z', { content: 'BP is 148/92 [S7 E1]' })],
        hasMore: false,
        nextCursor: null,
      },
      '/notes/new/provenance': emptyProvenance,
      '/transcript': { items: [{ id: 'i7', idx: 7, encounterSeq: 1, offsetMs: 1000, durationMs: 5, speaker: 'Doctor', text: '148 over 92' }], hasMore: false, nextCursor: null },
    });

    const review = await getConsultationReview(ID);

    expect(review.noteId).toBe('new');
    expect(review.claims.map((claim) => [claim.text, claim.source])).toEqual([['BP is 148/92', 'cited']]);
    expect(calls().some((url) => url.includes('admin/harness'))).toBe(false);
    expect(calls().find((url) => url.includes('/activity'))).toContain('kinds=NOTE');
    expect(calls().find((url) => url.includes('/transcript'))).toMatch(/seqs=7/);
  });

  it('reads the version when the feed left the text out at its decrypt cap', async () => {
    const calls = stub({
      '/activity': { items: [noteEntry('n1', '2026-11-02T00:00:00Z', {})], hasMore: false, nextCursor: null },
      '/items/n1/versions/2': { content: 'Plain line' },
      '/notes/n1/provenance': emptyProvenance,
    });

    const review = await getConsultationReview(ID);

    expect(review.claims[0]?.text).toBe('Plain line');
    expect(calls().some((url) => url.includes('/transcript'))).toBe(false);
  });

  it('follows the feed to its last page', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/activity') && !url.includes('cursor=')) return Response.json({ items: [], hasMore: true, nextCursor: 'next' });
      if (url.includes('/activity')) return Response.json({ items: [noteEntry('n2', '2026-11-02T00:00:00Z', { content: 'Late line' })], hasMore: false, nextCursor: null });
      return Response.json(emptyProvenance);
    });
    vi.stubGlobal('fetch', fetchMock);

    expect((await getConsultationReview(ID)).noteId).toBe('n2');
  });

  it('answers no note, without reading provenance, when there is none', async () => {
    const calls = stub({ '/activity': { items: [], hasMore: false, nextCursor: null } });

    const review = await getConsultationReview(ID);

    expect(review).toEqual({ consultationId: ID, noteId: null, claims: [] });
    expect(calls()).toHaveLength(1);
  });

  it('AC-6 lets the gateway 404 through for another tenant or an unknown id', async () => {
    stub({});
    await expect(getConsultationReview(ID)).rejects.toMatchObject({ status: 404 });
  });
});
