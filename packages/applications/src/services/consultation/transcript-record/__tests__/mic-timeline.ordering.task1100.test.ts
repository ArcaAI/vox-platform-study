/**
 * TASK-1100 review B (fix 5) — one segment without a wall time no longer drops its whole encounter
 * to `t0Ms` order, and a segment with neither clock never sorts first.
 *
 * Revised rule: within an encounter that has ANY wall time, every segment is placed on the wall
 * clock — its own `wallStartMs`, else one estimated from the nearest segment of the SAME stream
 * (session, else group + mic) that has both clocks (`wall + (t0 − t0ref)`), else from the nearest
 * such segment of the encounter. An encounter with no wall time at all is ordered by `t0Ms`. A
 * segment with no usable clock sorts LAST in its encounter (then by `segmentSeq`).
 */
import { describe, expect, it } from 'vitest';
import { CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT } from '../../../settings-registry/descriptors/stt-capture-group.descriptors';
import { mergeMicTimeline, type MicTimelineEntry } from '../mic-timeline';

const GROUP = '0193a000-0000-7000-8000-0000000000a0';
const OFF = { ...CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT, enabled: false };
const W = 1_793_012_000_000;

let seq = 1;
const entry = (over: Partial<MicTimelineEntry> & { text: string }): MicTimelineEntry => {
  const segmentSeq = over.segmentSeq ?? seq++;
  return { id: `seg-${segmentSeq}`, encounterSeq: 1, segmentSeq, captureGroupId: GROUP, ...over };
};
const texts = (entries: MicTimelineEntry[]) => mergeMicTimeline(entries, OFF).ordered.map((e) => e.text);

describe('TASK-1100 review B — mergeMicTimeline ordering with a missing wall time', () => {
  it('one wall-less segment keeps the encounter on the wall clock; it is placed by its own session’s offset', () => {
    // The patient's session opened 1.5 s after the doctor's: its t0 is 1 500 ms SMALLER for the same instant.
    const docAt = (wall: number, text: string, extra: Partial<MicTimelineEntry> = {}) =>
      entry({ micId: 'doc', sessionId: 's-doc', text, t0Ms: wall - W, wallStartMs: wall, wallEndMs: wall + 1_000, ...extra });
    const patAt = (wall: number, text: string, extra: Partial<MicTimelineEntry> = {}) =>
      entry({ micId: 'pat', sessionId: 's-pat', text, t0Ms: wall - W - 1_500, wallStartMs: wall, wallEndMs: wall + 1_000, ...extra });
    const merged = texts([
      docAt(W + 2_000, 'doc 1'),
      docAt(W + 6_000, 'doc 2'),
      patAt(W + 4_000, 'pat 1'),
      // Spoken at W + 6 020 — 20 ms after "doc 2" — but ingested without a wall time.
      { ...patAt(W + 6_020, 'pat 2'), wallStartMs: undefined, wallEndMs: undefined },
      docAt(W + 6_040, 'doc 3'),
    ]);
    // On t0 alone "pat 2" (t0 4 520) would land before "pat 1"'s neighbour "doc 2" (t0 6 000) and the
    // ≤ 50 ms interleave of the rest would be lost.
    expect(merged).toEqual(['doc 1', 'pat 1', 'doc 2', 'pat 2', 'doc 3']);
  });

  it('the stream key falls back to group + mic when no session id is given', () => {
    const merged = texts([
      entry({ micId: 'a', text: 'a1', t0Ms: 0, wallStartMs: W + 10_000 }),
      entry({ micId: 'b', text: 'b1', t0Ms: 5_000, wallStartMs: W + 1_000 }),
      // Mic b: t0 7 000 → wall W + 3 000 from b1. On mic a's offset it would be W + 17 000.
      entry({ micId: 'b', text: 'b2', t0Ms: 7_000 }),
    ]);
    expect(merged).toEqual(['b1', 'b2', 'a1']);
  });

  it('a segment of a stream with no walled segment is estimated from the encounter', () => {
    const merged = texts([
      entry({ micId: 'a', text: 'a1', t0Ms: 1_000, wallStartMs: W + 1_000 }),
      entry({ micId: 'a', text: 'a2', t0Ms: 9_000, wallStartMs: W + 9_000 }),
      entry({ micId: 'c', text: 'c1', t0Ms: 5_000 }),
    ]);
    expect(merged).toEqual(['a1', 'c1', 'a2']);
  });

  it('a segment with neither clock sorts LAST in its encounter, never first', () => {
    expect(
      texts([
        entry({ micId: 'a', text: 'no clock', t0Ms: null, segmentSeq: 1 }),
        entry({ micId: 'a', text: 'walled', t0Ms: 100, wallStartMs: W + 100, segmentSeq: 2 }),
      ]),
    ).toEqual(['walled', 'no clock']);
    expect(
      texts([
        entry({ micId: 'a', text: 'no t0', t0Ms: null, segmentSeq: 3 }),
        entry({ micId: 'b', text: 't0 5', t0Ms: 5, segmentSeq: 4 }),
        entry({ encounterSeq: 2, micId: 'a', text: 'enc 2', t0Ms: 0, segmentSeq: 5 }),
      ]),
    ).toEqual(['t0 5', 'no t0', 'enc 2']);
  });
});
