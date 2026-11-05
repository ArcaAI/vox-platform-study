/**
 * TASK-1143 AC-10, AC-13, OD-5 — placing a position on the consultation-wide timeline: which part
 * plays it, what a missing part does to a seek, and the speech-activity bars behind the slider.
 */
import { describe, expect, it } from 'vitest';
import type { ActivityEntry, ConsultationRecordingPart } from '@arcaai/types';
import {
  encounterStarts,
  isLinkExpired,
  nextPlayableIndex,
  offsetHasAudio,
  partIndexAt,
  playerMoments,
  resolveSeek,
  speechBars,
  speechSpansFromFeed,
  trackMarkers,
  unavailableParts,
} from '../recording-timeline';

const part = (id: string, encounterSeq: number, startMs: number, durationMs: number, url: string | null = `https://blob/${id}`): ConsultationRecordingPart => ({
  audioRecordingId: id,
  encounterSeq,
  startMs,
  durationMs,
  url,
  expiresAt: url ? '2026-11-04T10:00:00.000Z' : null,
});

const PARTS = [part('a', 1, 0, 60_000), part('b', 2, 60_000, 30_000), part('c', 2, 90_000, 30_000)];
const NONE: ReadonlySet<string> = new Set();

describe('partIndexAt', () => {
  it('reads a part as [startMs, startMs + durationMs)', () => {
    expect(partIndexAt(PARTS, 0)).toBe(0);
    expect(partIndexAt(PARTS, 59_999)).toBe(0);
    expect(partIndexAt(PARTS, 60_000)).toBe(1);
  });

  it('answers -1 for an offset no part contains', () => {
    expect(partIndexAt(PARTS, 120_000)).toBe(-1);
    expect(partIndexAt([part('a', 1, 10_000, 5_000)], 2_000)).toBe(-1);
  });
});

describe('resolveSeek', () => {
  it('maps an offset to its part and the time within it', () => {
    expect(resolveSeek(PARTS, 75_000, NONE)).toEqual({ index: 1, localMs: 15_000, skippedMissing: false });
  });

  it('moves a seek into a missing part to the start of the next playable one, and says so', () => {
    const parts = [part('a', 1, 0, 60_000), part('b', 2, 60_000, 30_000, null), part('c', 2, 90_000, 30_000)];
    expect(resolveSeek(parts, 75_000, unavailableParts(parts, NONE))).toEqual({ index: 2, localMs: 0, skippedMissing: true });
  });

  it('treats a part that failed in the browser like one with no link', () => {
    expect(resolveSeek(PARTS, 75_000, new Set(['b']))).toEqual({ index: 2, localMs: 0, skippedMissing: true });
  });

  it('answers null at and past the end, and when nothing can play', () => {
    expect(resolveSeek(PARTS, 120_000, NONE)).toBeNull();
    const parts = [part('a', 1, 0, 60_000, null)];
    expect(resolveSeek(parts, 0, unavailableParts(parts, NONE))).toBeNull();
  });

  it('clamps a negative offset to the first part', () => {
    expect(resolveSeek(PARTS, -5_000, NONE)).toEqual({ index: 0, localMs: 0, skippedMissing: false });
  });

  it('a seek into a gap between parts lands on the next part without claiming a part was missing', () => {
    const parts = [part('a', 1, 0, 10_000), part('b', 2, 20_000, 10_000)];
    expect(resolveSeek(parts, 15_000, NONE)).toEqual({ index: 1, localMs: 0, skippedMissing: false });
  });
});

describe('resolveSeek, moving back', () => {
  const parts = [part('a', 1, 0, 60_000), part('b', 2, 60_000, 30_000, null), part('c', 2, 90_000, 30_000)];
  const missing = unavailableParts(parts, NONE);

  it('lands just before the end of the previous playable part, so it plays on instead of finishing at once', () => {
    expect(resolveSeek(parts, 75_000, missing, 'back')).toEqual({ index: 0, localMs: 59_000, skippedMissing: true });
  });

  it('still lands inside a playable part as usual', () => {
    expect(resolveSeek(parts, 30_000, missing, 'back')).toEqual({ index: 0, localMs: 30_000, skippedMissing: false });
  });

  it('goes forward when nothing before it can play', () => {
    const first = [part('a', 1, 0, 60_000, null), part('b', 2, 60_000, 60_000)];
    expect(resolveSeek(first, 30_000, unavailableParts(first, NONE), 'back')).toEqual({ index: 1, localMs: 0, skippedMissing: true });
  });

  it('never lands before the start of a very short part', () => {
    const short = [part('a', 1, 0, 500), part('b', 2, 500, 30_000, null)];
    expect(resolveSeek(short, 10_000, unavailableParts(short, NONE), 'back')).toEqual({ index: 0, localMs: 0, skippedMissing: true });
  });
});

describe('nextPlayableIndex', () => {
  it('skips missing parts', () => {
    expect(nextPlayableIndex(PARTS, 0, new Set(['b']))).toBe(2);
  });

  it('answers -1 past the last playable part', () => {
    expect(nextPlayableIndex(PARTS, 1, new Set(['c']))).toBe(-1);
    expect(nextPlayableIndex(PARTS, 2, NONE)).toBe(-1);
  });
});

describe('offsetHasAudio', () => {
  it('is true only inside a playable part', () => {
    expect(offsetHasAudio(PARTS, 10_000, NONE)).toBe(true);
    expect(offsetHasAudio(PARTS, 10_000, new Set(['a']))).toBe(false);
    expect(offsetHasAudio(PARTS, 500_000, NONE)).toBe(false);
  });

  it('TASK-1153: a part that expired leaves a gap, and the parts after it keep their place', () => {
    const left = [PARTS[0], PARTS[2]];
    expect(offsetHasAudio(left, 70_000, NONE)).toBe(false);
    expect(offsetHasAudio(left, 100_000, NONE)).toBe(true);
    expect(partIndexAt(left, 70_000)).toBe(-1);
  });

  it('counts the very end of the last part as playable, because "Recording stopped" lands there', () => {
    expect(offsetHasAudio(PARTS, 120_000, NONE)).toBe(true);
  });
});

describe('isLinkExpired', () => {
  const now = Date.parse('2026-11-04T10:00:00.000Z');

  it('treats a link inside its last 5 seconds as expired', () => {
    expect(isLinkExpired({ expiresAt: '2026-11-04T10:00:04.000Z' }, now)).toBe(true);
    expect(isLinkExpired({ expiresAt: '2026-11-04T10:00:30.000Z' }, now)).toBe(false);
  });

  it('never calls a link with no expiry expired', () => {
    expect(isLinkExpired({ expiresAt: null }, now)).toBe(false);
  });
});

describe('encounterStarts', () => {
  it('lists each encounter once, at the first of its parts', () => {
    expect(encounterStarts(PARTS)).toEqual([
      { seq: 1, startMs: 0 },
      { seq: 2, startMs: 60_000 },
    ]);
  });
});

describe('speechBars (OD-5)', () => {
  it('fills a bin by how much of it holds speech, and silence stays silent', () => {
    expect(speechBars([{ offsetMs: 0, durationMs: 10_000 }], 40_000, 4)).toEqual([1, 0, 0, 0]);
    expect(speechBars([{ offsetMs: 5_000, durationMs: 10_000 }], 40_000, 4)).toEqual([0.5, 0.5, 0, 0]);
  });

  it('never goes above a full bar when spans overlap, and ignores a span past the end', () => {
    expect(
      speechBars(
        [
          { offsetMs: 0, durationMs: 10_000 },
          { offsetMs: 0, durationMs: 10_000 },
          { offsetMs: 90_000, durationMs: 10_000 },
        ],
        40_000,
        4,
      ),
    ).toEqual([1, 0, 0, 0]);
  });

  it('draws nothing for an unknown length', () => {
    expect(speechBars([{ offsetMs: 0, durationMs: 10_000 }], 0, 4)).toEqual([0, 0, 0, 0]);
  });
});

describe('speechSpansFromFeed', () => {
  it('reads timing from segment runs and single segments that play, ignoring everything else', () => {
    const run = { entryType: 'segment_run', recordingOffsetMs: 1_000, t0Ms: 100, t1Ms: 900 } as ActivityEntry;
    const off = { entryType: 'segment_run', t0Ms: 100, t1Ms: 900 } as ActivityEntry;
    const single = { entryType: 'item', kind: 'TRANSCRIPT_SEGMENT', recordingOffsetMs: 2_000, segment: { seq: 1, speaker: null, t0Ms: 0, t1Ms: 500 } } as ActivityEntry;
    const note = { entryType: 'item', kind: 'NOTE', recordingOffsetMs: 3_000 } as ActivityEntry;
    expect(speechSpansFromFeed([run, off, single, note])).toEqual([
      { offsetMs: 1_000, durationMs: 800 },
      { offsetMs: 2_000, durationMs: 500 },
    ]);
  });
});

describe('trackMarkers', () => {
  const moment = (id: string, offsetMs: number, label: string, warn = false) => ({ id, offsetMs, label, warn, marker: true });

  it('keeps moments that have room as they are', () => {
    const markers = trackMarkers([moment('a', 0, 'Attachment'), moment('b', 60_000, 'Guardrail flagged', true)], 120_000, 800);
    expect(markers).toEqual([
      { id: 'a', offsetMs: 0, label: 'Attachment', warn: false },
      { id: 'b', offsetMs: 60_000, label: 'Guardrail flagged', warn: true },
    ]);
  });

  it('merges moments too close to tell apart on this width, seeking to the first and warning if any warns', () => {
    const moments = [moment('a', 30_000, 'Attachment'), moment('b', 31_000, 'Guardrail flagged', true), moment('c', 90_000, 'Attachment')];
    expect(trackMarkers(moments, 120_000, 800)).toEqual([
      { id: 'a', offsetMs: 30_000, label: '2 moments: Attachment, Guardrail flagged', warn: true },
      { id: 'c', offsetMs: 90_000, label: 'Attachment', warn: false },
    ]);
  });

  it('merges more on a narrow track than on a wide one', () => {
    const moments = [moment('a', 30_000, 'Attachment'), moment('b', 40_000, 'Attachment')];
    expect(trackMarkers(moments, 120_000, 1_200)).toHaveLength(2);
    expect(trackMarkers(moments, 120_000, 300)).toEqual([{ id: 'a', offsetMs: 30_000, label: '2 moments: Attachment', warn: false }]);
  });

  it('merges nothing before the track has been measured', () => {
    expect(trackMarkers([moment('a', 1_000, 'Attachment'), moment('b', 1_001, 'Attachment')], 120_000, 0)).toHaveLength(2);
  });
});

describe('playerMoments', () => {
  const attachment = { entryType: 'item', id: 'a', kind: 'ATTACHMENT', recordingOffsetMs: 3_000 } as ActivityEntry;
  const flagged = { entryType: 'item', id: 'n', kind: 'NOTE', guardrailStatus: 'WARNED', recordingOffsetMs: 2_000 } as ActivityEntry;
  const clean = { entryType: 'item', id: 'c', kind: 'NOTE', guardrailStatus: 'CLEAN', recordingOffsetMs: 2_500 } as ActivityEntry;
  const started = { entryType: 'lifecycle', type: 'started', at: 'x', recordingOffsetMs: 0 } as ActivityEntry;
  const processing = { entryType: 'lifecycle', type: 'processing_changed', at: 'x', recordingOffsetMs: 1_000 } as ActivityEntry;
  const failure = { entryType: 'attachment_failure', attachmentId: 'f', recordingOffsetMs: 4_000 } as ActivityEntry;
  const outside = { entryType: 'item', id: 'o', kind: 'ATTACHMENT' } as ActivityEntry;

  it('keeps the moments worth finding, in playing order', () => {
    const moments = playerMoments([attachment, flagged, clean, started, processing, failure, outside]);
    expect(moments.map((moment) => moment.label)).toEqual(['Recording started', 'Guardrail flagged', 'Attachment', 'Attachment failed']);
  });

  it('marks the track with what is notable, in warning colour when something went wrong', () => {
    const moments = playerMoments([started, flagged, attachment]);
    expect(moments.map((moment) => [moment.marker, moment.warn])).toEqual([
      [false, false],
      [true, true],
      [true, false],
    ]);
  });
});
