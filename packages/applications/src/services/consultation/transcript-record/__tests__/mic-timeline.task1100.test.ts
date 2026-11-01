/**
 * TASK-1100 AC-7 / AC-8 / US-22-AC3 — the pure merge of a capture group's per-mic segments.
 *
 * Order: `(encounterSeq, wallStartMs, segmentSeq)` when every segment of the encounter carries a
 * wall time, else `(encounterSeq, t0Ms, segmentSeq)`. Then cross-mic de-duplication: two segments
 * of DIFFERENT mics of one group that overlap by ≥ `overlapRatio` and whose text matches by
 * ≥ `similarity` render once, under the louder mic. Every distinct turn is kept.
 */
import { describe, expect, it } from 'vitest';
import { CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT } from '../../../settings-registry/descriptors/stt-capture-group.descriptors';
import { mergeMicTimeline, textSimilarity, type MicTimelineEntry } from '../mic-timeline';

const GROUP = '0193a000-0000-7000-8000-0000000000a0';
const POLICY = { ...CONSULTATION_TRANSCRIPT_CROSS_MIC_DEDUP_DEFAULT };
const OFF = { ...POLICY, enabled: false };

let nextSeq = 1;
const entry = (over: Partial<MicTimelineEntry> & { text: string }): MicTimelineEntry => {
  const segmentSeq = over.segmentSeq ?? nextSeq++;
  return {
    id: `seg-${segmentSeq}`,
    encounterSeq: 1,
    segmentSeq,
    t0Ms: 0,
    t1Ms: 0,
    captureGroupId: GROUP,
    ...over,
  };
};

const texts = (merged: { ordered: MicTimelineEntry[] }) => merged.ordered.map((e) => e.text);

/** A mic whose session clock started `offsetMs` after the doctor's: same wall instant, smaller session offset. */
const onMic = (micId: string, offsetMs: number, wallStartMs: number, wallEndMs: number, text: string, segmentSeq: number, levelDbfs = -20) =>
  entry({
    micId,
    text,
    segmentSeq,
    wallStartMs,
    wallEndMs,
    // The recording timeline (session-relative) is what the record used to sort by.
    t0Ms: wallStartMs - 1_000_000 - offsetMs,
    t1Ms: wallEndMs - 1_000_000 - offsetMs,
    levelDbfs,
  });

describe('TASK-1100 — mergeMicTimeline ordering', () => {
  for (const offsetMs of [0, 20, 40]) {
    it(`interleaves two mics by wall time with a ${offsetMs} ms session offset`, () => {
      const T = 1_000_000;
      // Ingested per mic in batches: every doctor segment got a lower segmentSeq than every patient one.
      const doctor = [
        onMic('usb-left', 0, T + 0, T + 1_400, 'How are you feeling today', 1),
        onMic('usb-left', 0, T + 3_000, T + 4_200, 'Any fever at night', 2),
        onMic('usb-left', 0, T + 6_000, T + 7_000, 'Let us check your chest', 3),
      ];
      const patient = [
        onMic('usb-right', offsetMs, T + 1_500 + offsetMs, T + 2_800, 'Tired and coughing', 4),
        onMic('usb-right', offsetMs, T + 4_300 + offsetMs, T + 5_500, 'Yes most nights', 5),
      ];
      const merged = mergeMicTimeline([...doctor, ...patient], POLICY);
      expect(texts(merged)).toEqual([
        'How are you feeling today',
        'Tired and coughing',
        'Any fever at night',
        'Yes most nights',
        'Let us check your chest',
      ]);
      // segmentSeq (the citation identity) is never rewritten.
      expect(merged.ordered.map((e) => e.segmentSeq)).toEqual([1, 4, 2, 5, 3]);
    });
  }

  it('overlapping speech: both distinct turns are kept, ordered by start', () => {
    const merged = mergeMicTimeline(
      [
        onMic('usb-left', 0, 1_000_000, 1_003_000, 'Take this one twice a day after food', 1, -18),
        onMic('usb-right', 0, 1_002_500, 1_004_000, 'Before or after breakfast', 2, -19),
      ],
      POLICY,
    );
    expect(texts(merged)).toEqual(['Take this one twice a day after food', 'Before or after breakfast']);
    expect(merged.duplicateOf.size).toBe(0);
  });

  it('a pause on one mic does not reorder: the wall clock carries the gap the session clock does not', () => {
    // Mic A pauses for 30 s after its first line; its session clock freezes, so its next line has a
    // SMALL t0Ms but a LATE wall time. Mic B kept talking during the pause.
    const a1 = entry({ micId: 'a', text: 'A before pause', t0Ms: 0, t1Ms: 2_000, wallStartMs: 1_000_000, wallEndMs: 1_002_000 });
    const a2 = entry({ micId: 'a', text: 'A after pause', t0Ms: 3_000, t1Ms: 5_000, wallStartMs: 1_033_000, wallEndMs: 1_035_000 });
    const b1 = entry({ micId: 'b', text: 'B during pause', t0Ms: 10_000, t1Ms: 12_000, wallStartMs: 1_010_000, wallEndMs: 1_012_000 });
    const b2 = entry({ micId: 'b', text: 'B later still', t0Ms: 20_000, t1Ms: 21_000, wallStartMs: 1_020_000, wallEndMs: 1_021_000 });
    expect(texts(mergeMicTimeline([a1, a2, b1, b2], POLICY))).toEqual(['A before pause', 'B during pause', 'B later still', 'A after pause']);
  });

  it('an encounter with a segment that has no wall time falls back to t0Ms order', () => {
    const merged = mergeMicTimeline(
      [
        entry({ micId: 'a', text: 'second', t0Ms: 2_000, t1Ms: 2_500, wallStartMs: 1_000_000, wallEndMs: 1_000_500 }),
        entry({ micId: 'b', text: 'first', t0Ms: 1_000, t1Ms: 1_500 }),
      ],
      POLICY,
    );
    expect(texts(merged)).toEqual(['first', 'second']);
  });

  it('encounters stay in encounter order; wall time only orders WITHIN one', () => {
    const merged = mergeMicTimeline(
      [
        entry({ encounterSeq: 2, micId: 'a', text: 'enc2', wallStartMs: 500, wallEndMs: 600 }),
        entry({ encounterSeq: 1, micId: 'a', text: 'enc1', wallStartMs: 9_000, wallEndMs: 9_100 }),
      ],
      POLICY,
    );
    expect(texts(merged)).toEqual(['enc1', 'enc2']);
  });

  it('a consultation with no grouped segment is returned in its input order, untouched', () => {
    const ungrouped = [
      entry({ captureGroupId: undefined, text: 'one', t0Ms: 5_000 }),
      entry({ captureGroupId: undefined, text: 'two', t0Ms: 1_000 }),
      entry({ captureGroupId: undefined, text: 'three', t0Ms: 3_000 }),
    ];
    const merged = mergeMicTimeline(ungrouped, POLICY);
    expect(texts(merged)).toEqual(['one', 'two', 'three']);
    expect(merged.duplicateOf.size).toBe(0);
  });
});

describe('TASK-1100 — mergeMicTimeline cross-mic de-duplication (AC-8)', () => {
  const doctorLine = 'Take the metformin twice a day with meals';

  it('keeps the copy from the LOUDER mic and reports the other as its duplicate', () => {
    const near = onMic('usb-left', 0, 1_000_000, 1_003_000, doctorLine, 1, -17.5);
    const bleed = onMic('usb-right', 20, 1_000_080, 1_002_950, 'Take the metformin twice a day with meal', 2, -38.2);
    const merged = mergeMicTimeline([near, bleed], POLICY);
    expect(merged.ordered.map((e) => e.id)).toEqual([near.id]);
    expect(merged.duplicateOf.get(bleed.id)).toBe(near.id);

    // The same pair with the levels swapped keeps the other mic.
    const swapped = mergeMicTimeline(
      [
        { ...near, levelDbfs: -40 },
        { ...bleed, levelDbfs: -12 },
      ],
      POLICY,
    );
    expect(swapped.ordered.map((e) => e.id)).toEqual([bleed.id]);
    expect(swapped.duplicateOf.get(near.id)).toBe(bleed.id);
  });

  it('is off by setting: both copies render', () => {
    const near = onMic('usb-left', 0, 1_000_000, 1_003_000, doctorLine, 1, -17.5);
    const bleed = onMic('usb-right', 0, 1_000_050, 1_003_000, doctorLine, 2, -38.2);
    const merged = mergeMicTimeline([near, bleed], OFF);
    expect(merged.ordered).toHaveLength(2);
    expect(merged.duplicateOf.size).toBe(0);
  });

  it('never merges: the same mic, too little overlap, or different words', () => {
    const sameMic = mergeMicTimeline([onMic('a', 0, 1_000_000, 1_002_000, 'yes', 1), onMic('a', 0, 1_000_100, 1_002_000, 'yes', 2, -40)], POLICY);
    expect(sameMic.ordered).toHaveLength(2);

    // The patient repeating the doctor's words a beat later is a real turn.
    const echoTurn = mergeMicTimeline(
      [onMic('a', 0, 1_000_000, 1_002_000, 'twice a day', 1, -15), onMic('b', 0, 1_001_600, 1_003_600, 'twice a day', 2, -30)],
      POLICY,
    );
    expect(echoTurn.ordered).toHaveLength(2);

    const different = mergeMicTimeline(
      [onMic('a', 0, 1_000_000, 1_002_000, 'any chest pain', 1, -15), onMic('b', 0, 1_000_000, 1_002_000, 'no not really', 2, -30)],
      POLICY,
    );
    expect(different.ordered).toHaveLength(2);
  });

  it('a missing level loses to a measured one; equal levels keep the earlier segment', () => {
    const measured = onMic('a', 0, 1_000_000, 1_002_000, doctorLine, 2, -30);
    const unmeasured = { ...onMic('b', 0, 1_000_000, 1_002_000, doctorLine, 1), levelDbfs: undefined };
    expect(mergeMicTimeline([unmeasured, measured], POLICY).ordered.map((e) => e.id)).toEqual([measured.id]);

    const first = onMic('a', 0, 1_000_000, 1_002_000, doctorLine, 1, -25);
    const second = onMic('b', 0, 1_000_000, 1_002_000, doctorLine, 2, -25);
    expect(mergeMicTimeline([second, first], POLICY).ordered.map((e) => e.id)).toEqual([first.id]);
  });
});

describe('TASK-1100 US-22-AC3 — a long two-mic session comes out chronological with no missing turn', () => {
  it('20 minutes of alternating turns, every mic with its own bleed copy, ingested out of order', () => {
    // Deterministic pseudo-random jitter so the run is reproducible.
    let state = 7;
    const rand = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const T = 1_793_000_000_000;
    const turns: MicTimelineEntry[] = [];
    const bleeds: MicTimelineEntry[] = [];
    let wall = T;
    let seq = 1;
    for (let turn = 0; wall < T + 20 * 60_000; turn++) {
      const mic = turn % 2 === 0 ? 'doctor-mic' : 'patient-mic';
      const other = turn % 2 === 0 ? 'patient-mic' : 'doctor-mic';
      const duration = 1_500 + Math.floor(rand() * 3_000);
      const text = `turn ${turn} spoken into ${mic}`;
      turns.push(onMic(mic, 0, wall, wall + duration, text, seq++, -15 - rand() * 5));
      // The other mic hears it too, quieter, with ±30 ms edge jitter.
      const jitter = Math.floor(rand() * 60) - 30;
      bleeds.push(onMic(other, 0, wall + jitter, wall + duration + jitter, text, seq++, -40 - rand() * 5));
      // Overlap the next turn by up to 400 ms (interruption) or leave a gap.
      wall += duration - 400 + Math.floor(rand() * 1_200);
    }
    // Batches land per mic, interleaved arbitrarily: reverse to make input order meaningless.
    const merged = mergeMicTimeline([...bleeds, ...turns].reverse(), POLICY);

    expect(merged.ordered.map((e) => e.text)).toEqual(turns.map((e) => e.text));
    expect(merged.ordered.every((e) => (e.levelDbfs ?? 0) > -30)).toBe(true);
    expect(merged.duplicateOf.size).toBe(bleeds.length);
    for (let i = 1; i < merged.ordered.length; i++) {
      expect(merged.ordered[i].wallStartMs!).toBeGreaterThanOrEqual(merged.ordered[i - 1].wallStartMs!);
    }
  });
});

describe('TASK-1100 — textSimilarity', () => {
  it('is 1 for the same words modulo case, punctuation and spacing, and low for different words', () => {
    expect(textSimilarity('Take it, twice a day.', 'take it twice  a day')).toBe(1);
    expect(textSimilarity('twice a day', 'twice a days')).toBeGreaterThan(0.8);
    expect(textSimilarity('any chest pain', 'no not really')).toBeLessThan(0.5);
    expect(textSimilarity('', '')).toBe(1);
  });
});
