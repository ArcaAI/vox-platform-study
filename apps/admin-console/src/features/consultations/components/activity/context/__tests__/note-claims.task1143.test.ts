/**
 * TASK-1143 AC-18 — a note read as sections of claims, each with the sources it cites: inline
 * `[S7 E1]` labels first, then the provenance's claim evidence for a line that carries none.
 */
import { describe, expect, it } from 'vitest';
import { claimOffsets, parseNoteClaims, provenanceClaimOffsets } from '../note-claims';

describe('parseNoteClaims', () => {
  it('groups lines under markdown headings and strips the labels from what is shown', () => {
    const sections = parseNoteClaims('## Subjective\n\n- Home readings around 145/90. [S7 E1]\n- No headaches. [S9 E1] [S10 E1]\n\n## Plan\nStart statin.');
    expect(sections.map((section) => section.heading)).toEqual(['Subjective', 'Plan']);
    expect(sections[0]?.claims.map((claim) => [claim.text, claim.segmentSeqs])).toEqual([
      ['Home readings around 145/90.', [7]],
      ['No headaches.', [9, 10]],
    ]);
    expect(sections[1]?.claims[0]).toMatchObject({ text: 'Start statin.', segmentSeqs: [] });
  });

  it('treats a bare bold label as a heading', () => {
    const sections = parseNoteClaims('**Assessment:**\nBP above target. [S2]');
    expect(sections[0]?.heading).toBe('Assessment');
    expect(sections[0]?.claims[0]?.text).toBe('BP above target.');
  });

  it('keeps lines before the first heading under no heading, and skips rules and blanks', () => {
    const sections = parseNoteClaims('Seen today.\n\n---\n\n# Plan\nReview.');
    expect(sections[0]).toMatchObject({ heading: null });
    expect(sections[0]?.claims.map((claim) => claim.text)).toEqual(['Seen today.']);
  });

  it('keeps an attachment or recap source apart from a segment', () => {
    const claim = parseNoteClaims('Report shows HbA1c 7.8%. [A2] [R1]')[0]?.claims[0];
    expect(claim?.segmentSeqs).toEqual([]);
    expect(claim?.otherSources).toEqual(['A2', 'R1']);
  });

  it('marks a placeholder line as saying nothing that needs a source', () => {
    const [placeholder, real] = parseNoteClaims('Allergies: Not stated\nAllergy: penicillin.')[0]?.claims ?? [];
    expect(placeholder?.isClaim).toBe(false);
    expect(real?.isClaim).toBe(true);
  });

  it('unwraps a JSON note', () => {
    const sections = parseNoteClaims(JSON.stringify({ summary: '## Plan\nReview. [S3]' }));
    expect(sections[0]?.heading).toBe('Plan');
    expect(sections[0]?.claims[0]?.segmentSeqs).toEqual([3]);
  });

  it('answers nothing for no content', () => {
    expect(parseNoteClaims(null)).toEqual([]);
    expect(parseNoteClaims('   ')).toEqual([]);
  });
});

describe('provenanceClaimOffsets', () => {
  const cited = [
    { id: 'seg-1', idx: 0, t0Ms: 0, t1Ms: 100, speaker: null, charStart: null, charEnd: null, recordingOffsetMs: 7_000 },
    { id: 'seg-2', idx: 1, t0Ms: 0, t1Ms: 100, speaker: null, charStart: null, charEnd: null, recordingOffsetMs: null },
  ];

  it('places each claim at the segments its evidence names', () => {
    const map = { claims: [{ id: 'c', text: 'penicillin', evidence: [{ segmentId: 'seg-1' }, { segmentId: 'seg-2' }, { segmentId: 'nope' }] }] };
    expect(provenanceClaimOffsets(map, cited)).toEqual([{ text: 'penicillin', offsets: [7_000] }]);
  });

  it('answers nothing for a note with no recorded provenance', () => {
    expect(provenanceClaimOffsets(null, [])).toEqual([]);
    expect(provenanceClaimOffsets({ segmentCitedIds: ['seg-1'] }, cited)).toEqual([]);
  });
});

describe('claimOffsets', () => {
  const bySeq = new Map([[7, 7_000]]);
  const evidence = [{ text: 'Penicillin', offsets: [9_000] }];

  it('prefers the labels the note carries', () => {
    expect(claimOffsets({ text: 'Allergy: penicillin.', segmentSeqs: [7] }, bySeq, evidence)).toEqual([7_000]);
  });

  it('falls back to evidence whose words the line contains, ignoring case', () => {
    expect(claimOffsets({ text: 'Allergy: penicillin.', segmentSeqs: [] }, bySeq, evidence)).toEqual([9_000]);
  });

  it('falls back too when a label resolves to nothing', () => {
    expect(claimOffsets({ text: 'Allergy: penicillin.', segmentSeqs: [99] }, bySeq, evidence)).toEqual([9_000]);
  });

  it('finds nothing for a line nothing supports', () => {
    expect(claimOffsets({ text: 'Increase amlodipine.', segmentSeqs: [] }, bySeq, evidence)).toEqual([]);
  });
});
