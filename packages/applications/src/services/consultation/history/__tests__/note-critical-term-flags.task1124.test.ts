/**
 * TASK-1124 AC-7, AC-8, AC-9 — the note's flags tied to the lines that cite them. Notes and segments
 * are synthetic, from TASK-1118 scripts. The note itself is read, never changed.
 */
import { describe, expect, it } from 'vitest';
import { buildNoteCriticalTermFlags, citedSegmentSeqs } from '../note-critical-term-flags';

const NOTE = ['## Plan', 'Weight now about 366kg [S12 E1].', 'No drug change.', 'Review of left knee flexion [S14 E1, S15 E1].'].join('\n');
const FLAG_366 = { kind: 'quantity_out_of_band', reason: 'weight_kg', start: 11, end: 16 };
const base = { noteId: 'n1', consultationId: 'c1', noteContent: NOTE, report: null, transcriptFlagCount: 0, segments: [] };

describe('citedSegmentSeqs', () => {
  it('reads labels, lists and ranges, and ignores other labels', () => {
    expect(citedSegmentSeqs('a [S12 E1] b [S3, S4 E2] c [S7-S9] d [R1] e [A2]')).toEqual([12, 3, 4, 7, 8, 9]);
    expect(citedSegmentSeqs('no citation here')).toEqual([]);
  });
});

describe('buildNoteCriticalTermFlags', () => {
  it('puts a flag beside the line citing its segment, and repeats the line byte for byte', () => {
    const view = buildNoteCriticalTermFlags({
      ...base,
      transcriptFlagCount: 3,
      segments: [{ segmentSeq: 12, text: 'now abouts 366kg', flags: [FLAG_366] }],
    });
    expect(view.lines).toEqual([
      {
        lineIndex: 1,
        line: 'Weight now about 366kg [S12 E1].',
        flags: [{ source: 'transcript', kind: 'quantity_out_of_band', reason: 'weight_kg', text: '366kg', label: 'S12' }],
      },
    ]);
    expect(view.counts).toEqual({ flaggedLines: 1, flags: 1, transcriptFlags: 3 });
    expect(view.lines.map((l) => NOTE.split('\n')[l.lineIndex])).toEqual(view.lines.map((l) => l.line));
  });

  it('slices by code point, so a span after Malayalam text is the right one', () => {
    const text = 'ലൻസ്റ്റെ takes 366kg';
    const start = Array.from(text).indexOf('3');
    const view = buildNoteCriticalTermFlags({
      ...base,
      segments: [{ segmentSeq: 12, text, flags: [{ ...FLAG_366, start, end: start + 5 }] }],
    });
    expect(view.lines[0].flags[0].text).toBe('366kg');
  });

  it('drops a flag whose position no longer fits the text', () => {
    const view = buildNoteCriticalTermFlags({
      ...base,
      segments: [{ segmentSeq: 12, text: 'short', flags: [{ ...FLAG_366, start: 40, end: 45 }] }],
    });
    expect(view.lines).toEqual([]);
  });

  it('shows no flag for a segment no line cites', () => {
    const view = buildNoteCriticalTermFlags({ ...base, segments: [{ segmentSeq: 99, text: 'now abouts 366kg', flags: [FLAG_366] }] });
    expect(view.lines).toEqual([]);
  });

  const laterality = { kind: 'laterality_conflict', reason: 'cited_segments_say_right', text: 'left knee', bodyPart: 'knee', labels: ['S14', 'S15'] };
  const reportWith = (flag: object) => ({ lateralityFlags: [flag] });

  it('places a laterality flag on the line holding its span', () => {
    const start = Array.from(NOTE).join('').indexOf('left knee');
    const view = buildNoteCriticalTermFlags({ ...base, report: reportWith({ ...laterality, start, end: start + 9 }) });
    expect(view.lines).toEqual([
      {
        lineIndex: 3,
        line: 'Review of left knee flexion [S14 E1, S15 E1].',
        flags: [{ source: 'laterality', kind: 'laterality_conflict', reason: 'cited_segments_say_right', text: 'left knee', label: 'S14, S15' }],
      },
    ]);
  });

  it('finds the span again after an edit moved it, and drops it once it is gone', () => {
    const moved = buildNoteCriticalTermFlags({ ...base, report: reportWith({ ...laterality, start: 0, end: 9 }) });
    expect(moved.lines[0].lineIndex).toBe(3);
    const gone = buildNoteCriticalTermFlags({
      ...base,
      noteContent: 'Review of right knee.',
      report: reportWith({ ...laterality, start: 0, end: 9 }),
    });
    expect(gone.lines).toEqual([]);
  });

  it('ignores a stored report with no flags, or one of another shape', () => {
    for (const report of [null, {}, { lateralityFlags: 'x' }, { lateralityFlags: [{ text: 5 }] }]) {
      expect(buildNoteCriticalTermFlags({ ...base, report }).lines).toEqual([]);
    }
  });

  it('answers unavailable when the note cannot be read', () => {
    const view = buildNoteCriticalTermFlags({ ...base, noteContent: null, transcriptFlagCount: 2 });
    expect(view.available).toBe(false);
    expect(view.lines).toEqual([]);
    expect(view.counts.transcriptFlags).toBe(2);
  });
});
