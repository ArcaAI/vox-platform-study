import type { AdminCitedSegment, ConsultationTranscriptSegment } from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import { buildReviewClaims, citedSegmentSeqs, quoteSpans } from '../review-claims';

const segment = (idx: number, text: string | null = `line ${idx}`): ConsultationTranscriptSegment => ({
  id: `item-${idx}`,
  idx,
  encounterSeq: 1,
  offsetMs: idx * 1000,
  durationMs: 500,
  speaker: 'Doctor',
  text,
});

const cited: AdminCitedSegment = { id: 'row-1', idx: 0, t0Ms: 4000, t1Ms: 5000, speaker: 'Patient', charStart: 0, charEnd: 10, recordingOffsetMs: 64000 };

const provenance = (text: string, quote = text, extra: Record<string, unknown> = {}) => ({
  claims: [{ id: 'claim-1', text, confidence: 0.9, status: 'verified', evidence: [{ startOffset: 3, endOffset: 9, quote, segmentId: 'row-1', ...extra }] }],
});

describe('buildReviewClaims', () => {
  it('AC-1 lists the note lines and skips placeholders and headings', () => {
    const claims = buildReviewClaims('## Plan\n- Start metformin [S1 E1]\nAllergies: Not stated\n', null, [], [segment(1)]);
    expect(claims.map((claim) => claim.text)).toEqual(['Start metformin']);
    expect(claims[0]?.section).toBe('Plan');
  });

  it('AC-2 a label naming a real segment is evidence, whatever the provenance holds', () => {
    const [claim] = buildReviewClaims('BP is 148/92 [S7 E1]', null, [], [segment(7, 'pressure is 148 over 92')]);
    expect(claim?.source).toBe('cited');
    expect(claim?.segments.map((s) => s.idx)).toEqual([7]);
  });

  it('AC-3 an unlabelled line matching provenance words is only partly linked, and carries the quote and its place', () => {
    const [claim] = buildReviewClaims('Patient denies chest pain today', provenance('chest pain'), [cited], []);
    expect(claim?.source).toBe('partial');
    expect(claim?.quotes).toEqual([{ text: 'chest pain', speaker: 'Patient', offsetMs: 64000 }]);
    expect(claim?.confidence).toBe(0.9);
  });

  it('AC-3 a quote with no segment id still counts: a revisit has no ids, and its evidence is real', () => {
    const [claim] = buildReviewClaims('Patient denies chest pain', provenance('chest pain', 'chest pain', { segmentId: undefined }), [], []);
    expect(claim?.source).toBe('partial');
    expect(claim?.quotes).toEqual([{ text: 'chest pain', speaker: null, offsetMs: null }]);
  });

  it('AC-3 matches on whole words, so one short mention does not ground an unrelated line', () => {
    const [claim] = buildReviewClaims('Reviewed subpart of the chart', provenance('BP', 'BP'), [cited], []);
    expect(claim?.source).toBe('none');
  });

  it('AC-3 ignores evidence the harness could not place', () => {
    const [claim] = buildReviewClaims('Patient denies chest pain', provenance('chest pain', 'chest pain', { startOffset: -1 }), [cited], []);
    expect(claim?.source).toBe('none');
  });

  it('AC-4 no label and no evidence is no source', () => {
    expect(buildReviewClaims('Family history of MI', { claims: [] }, [], [])[0]?.source).toBe('none');
    expect(buildReviewClaims('Family history of MI', null, [], [])[0]?.source).toBe('none');
  });

  it('AC-4 a label naming a segment that does not exist is no source', () => {
    expect(buildReviewClaims('BP is 148/92 [S99 E1]', null, [], [segment(7)])[0]?.source).toBe('none');
  });

  it('AC-5 a line citing only an attachment names it and is not untraced', () => {
    const [claim] = buildReviewClaims('HbA1c is 7.8% [A2]', null, [], []);
    expect(claim?.source).toBe('other');
    expect(claim?.otherSources).toEqual(['A2']);
  });

  it('keeps the lowest confidence when several evidence entries match, and none when provenance gives none', () => {
    const map = { claims: [...provenance('chest pain').claims, { text: 'pain', confidence: 0.4, evidence: [{ startOffset: 1, quote: 'pain' }] }] };
    expect(buildReviewClaims('Denies chest pain', map, [cited], [])[0]?.confidence).toBe(0.4);
    expect(buildReviewClaims('Denies chest pain', null, [], [])[0]?.confidence).toBeNull();
  });

  it('reads a citations map of any shape without throwing', () => {
    for (const map of [undefined, 'x', { claims: 'x' }, { claims: [null, { text: 1 }, { text: 'a', evidence: 'b' }] }]) {
      expect(buildReviewClaims('Some line', map, [], [])[0]?.source).toBe('none');
    }
  });
});

describe('citedSegmentSeqs', () => {
  it('names every segment a note cites, once each', () => {
    expect(citedSegmentSeqs('A [S7 E1]\nB [S7 E1] [S3 E1]\nC [A2]')).toEqual([3, 7]);
  });
});

describe('quoteSpans', () => {
  it('finds each occurrence, ignoring case', () => {
    expect(quoteSpans('Chest pain, chest PAIN', ['chest pain'])).toEqual([
      { startOffset: 0, endOffset: 10 },
      { startOffset: 12, endOffset: 22 },
    ]);
  });

  it('finds nothing for an absent or empty quote', () => {
    expect(quoteSpans('Chest pain', ['fever', ''])).toEqual([]);
  });
});
