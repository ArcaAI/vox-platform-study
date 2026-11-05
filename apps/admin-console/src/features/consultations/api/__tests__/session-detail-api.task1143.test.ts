/**
 * TASK-1143 — the admin read plane behind the session detail goes through the BFF, one page at a time.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isRecordingExpired, chunkSegmentSeqs, getAttachment, getConsultationRecording, getConsultationTranscript, getEncounterRecap, getNoteProvenance, getTranscriptSegmentsBySeq, isRecordingNotReady, listAttachments } from '../session-detail';
import { GatewayError } from '@/shared/api';

const BASE = '/api/hope/admin/consultations/c%201';

function stubFetch(body: (url: URL) => unknown = () => ({})) {
  const urls: URL[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), 'http://test.local');
      urls.push(url);
      return Response.json(body(url));
    }),
  );
  return urls;
}

afterEach(() => vi.unstubAllGlobals());

describe('session detail reads', () => {
  it('reads the recording, and a fresh link only when asked', async () => {
    const urls = stubFetch();
    await getConsultationRecording('c 1');
    await getConsultationRecording('c 1', { resign: true });
    expect(urls[0]?.pathname).toBe(`${BASE}/recording`);
    expect(urls[0]?.searchParams.has('resign')).toBe(false);
    expect(urls[1]?.searchParams.get('resign')).toBe('true');
  });

  it('reads the transcript by cursor and encounter', async () => {
    const urls = stubFetch(() => ({ items: [], nextCursor: null, hasMore: false }));
    await getConsultationTranscript('c 1', { cursor: 'abc', encounterSeq: 2 });
    expect(urls[0]?.pathname).toBe(`${BASE}/transcript`);
    expect(urls[0]?.searchParams.get('cursor')).toBe('abc');
    expect(urls[0]?.searchParams.get('encounterSeq')).toBe('2');
  });

  it('reads attachments, one attachment, a recap and a provenance on their own routes', async () => {
    const urls = stubFetch();
    await listAttachments('c 1');
    await getAttachment('c 1', 'a/1');
    await getEncounterRecap('c 1', 2);
    await getNoteProvenance('c 1', 'n 1');
    expect(urls.map((url) => url.pathname)).toEqual([`${BASE}/attachments`, `${BASE}/attachments/a%2F1`, `${BASE}/encounters/2/recap`, `${BASE}/notes/n%201/provenance`]);
  });

  it('keeps every segment-number read within the 50 the route allows', () => {
    const seqs = Array.from({ length: 120 }, (_, index) => index + 1);
    const chunks = chunkSegmentSeqs([...seqs, 7, 7]);
    expect(chunks.map((chunk) => chunk.length)).toEqual([50, 50, 20]);
    expect(chunks.flat()).toEqual(seqs);
  });

  it('resolves segment numbers across as many reads as it takes', async () => {
    const urls = stubFetch((url) => ({
      items: (url.searchParams.get('seqs') ?? '').split(',').map((seq) => ({ id: `s${seq}`, idx: Number(seq), offsetMs: Number(seq) * 1000 })),
      nextCursor: null,
      hasMore: false,
    }));
    const segments = await getTranscriptSegmentsBySeq(
      'c 1',
      Array.from({ length: 60 }, (_, index) => index + 1),
    );
    expect(urls).toHaveLength(2);
    expect(segments).toHaveLength(60);
    expect(urls[0]?.searchParams.get('limit')).toBe('50');
  });
});

describe('isRecordingNotReady', () => {
  it('recognises the coded 404 and any other 404 on this route', () => {
    expect(isRecordingNotReady(new GatewayError(404, 'none', 'Not Found', { code: 'RECORDING_NOT_READY' }))).toBe(true);
    expect(isRecordingNotReady(new GatewayError(404, 'none'))).toBe(true);
  });

  it('is false for anything else', () => {
    expect(isRecordingNotReady(new GatewayError(500, 'boom'))).toBe(false);
    expect(isRecordingNotReady(new Error('boom'))).toBe(false);
  });
});

describe('isRecordingExpired (TASK-1153)', () => {
  it('is true for a 410 and false for the not-ready 404', () => {
    const gone = Object.assign(Object.create(GatewayError.prototype), { status: 410 });
    const missing = Object.assign(Object.create(GatewayError.prototype), { status: 404 });
    expect(isRecordingExpired(gone)).toBe(true);
    expect(isRecordingExpired(missing)).toBe(false);
    expect(isRecordingNotReady(gone)).toBe(false);
  });
});
