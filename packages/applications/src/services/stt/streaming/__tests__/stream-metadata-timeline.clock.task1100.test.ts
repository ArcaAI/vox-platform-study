/**
 * TASK-1100 AC-6 / OD-6 — the session's audio-to-wall-clock map (clock marks), pure half.
 *
 * A mark says "the audio at session offset `audioSec` was captured at `wallMs`". The client's
 * `{type:'clock'}` frame places a `client` mark; the gateway places a `gateway` mark (its own
 * receipt time) at the first forwarded byte and at each resume, as the fallback. A segment's wall
 * time comes from the nearest mark at or before its start.
 */
import type { ClockMark } from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import { isClockWithinSkew, MAX_CLOCK_MARKS, parseMetadataMarks, placeClockMark, wallTimeOf, wallWindowOf } from '../stream-metadata-timeline';

const client = (audioSec: number, wallMs: number): ClockMark => ({ audioSec, wallMs, source: 'client' });
const gateway = (audioSec: number, wallMs: number): ClockMark => ({ audioSec, wallMs, source: 'gateway' });

describe('TASK-1100 — placeClockMark', () => {
  it('places a client mark at the byte offset it was received at', () => {
    expect(placeClockMark([], client(0, 1_000_000))).toEqual([client(0, 1_000_000)]);
    expect(placeClockMark([client(0, 1_000_000)], client(12.5, 1_012_600))).toEqual([client(0, 1_000_000), client(12.5, 1_012_600)]);
  });

  it('a gateway fallback mark never displaces a client mark at the same offset', () => {
    const marks = [client(0, 1_000_000)];
    // Same array instance = "nothing changed", so the caller writes nothing to Redis.
    expect(placeClockMark(marks, gateway(0, 1_000_180))).toBe(marks);
  });

  it('a client mark replaces a gateway mark at the same offset (the client clock is the common one)', () => {
    expect(placeClockMark([gateway(4, 2_000_000)], client(4, 1_999_950))).toEqual([client(4, 1_999_950)]);
  });

  it('a resume mark is appended after the pause, and never rewinds the clock', () => {
    const before = [client(0, 1_000_000)];
    // 10 s of audio, then a 30 s pause (no audio forwarded), then the resume mark.
    const resumed = placeClockMark(before, gateway(10, 1_040_000));
    expect(resumed).toEqual([client(0, 1_000_000), gateway(10, 1_040_000)]);
    // A stale offset is clamped to the last mark's offset, not placed before it.
    expect(placeClockMark(resumed, client(3, 1_050_000))).toEqual([client(0, 1_000_000), client(10, 1_050_000)]);
  });

  it('ignores a non-finite mark and bounds the list, dropping the oldest', () => {
    const marks = [client(0, 1)];
    expect(placeClockMark(marks, client(Number.NaN, 5))).toBe(marks);
    expect(placeClockMark(marks, client(1, Number.POSITIVE_INFINITY))).toBe(marks);

    let many: ClockMark[] = [];
    for (let i = 0; i < MAX_CLOCK_MARKS + 5; i++) many = placeClockMark(many, client(i, i * 1000));
    expect(many).toHaveLength(MAX_CLOCK_MARKS);
    expect(many[0]).toEqual(client(5, 5000));
  });
});

describe('TASK-1100 — wallTimeOf / wallWindowOf', () => {
  const marks = [client(0, 1_000_000), gateway(10, 1_040_000)];

  it('is undefined before the first mark, and with no marks', () => {
    expect(wallTimeOf([], 3)).toBeUndefined();
    expect(wallTimeOf([client(2, 5_000)], 1.5)).toBeUndefined();
    expect(wallWindowOf([], 1, 2)).toBeUndefined();
  });

  it('extrapolates from the nearest mark at or before the offset', () => {
    expect(wallTimeOf(marks, 0)).toBe(1_000_000);
    expect(wallTimeOf(marks, 2.25)).toBe(1_002_250);
    // After the resume mark, the pause gap is in the wall clock but not in the audio clock.
    expect(wallTimeOf(marks, 10)).toBe(1_040_000);
    expect(wallTimeOf(marks, 11.5)).toBe(1_041_500);
  });

  it('a segment window takes BOTH bounds from the mark at or before its start', () => {
    expect(wallWindowOf(marks, 8, 9.5)).toEqual({ wallStartMs: 1_008_000, wallEndMs: 1_009_500 });
    expect(wallWindowOf(marks, 12, 13)).toEqual({ wallStartMs: 1_042_000, wallEndMs: 1_043_000 });
  });
});

describe('TASK-1100 — isClockWithinSkew (stt.clock.maxSkewMs)', () => {
  it('accepts a capture clock within the bound, either side, and rejects one outside', () => {
    const now = 1_793_012_345_678;
    expect(isClockWithinSkew(now - 119_999, now, 120_000)).toBe(true);
    expect(isClockWithinSkew(now + 120_000, now, 120_000)).toBe(true);
    expect(isClockWithinSkew(now - 120_001, now, 120_000)).toBe(false);
    expect(isClockWithinSkew(now + 500_000, now, 120_000)).toBe(false);
    expect(isClockWithinSkew(Number.NaN, now, 120_000)).toBe(false);
  });
});

describe('TASK-1100 — parseMetadataMarks with clock marks and the capture identity', () => {
  it('round-trips clock marks and the capture member; omits both when absent', () => {
    const record = {
      spans: [],
      audioSec: 12,
      clock: [client(0, 1_000_000), gateway(10, 1_040_000)],
      capture: { captureGroupId: '0193a000-0000-7000-8000-0000000000a0', micId: 'usb-left', speakerRole: 'CLINICIAN' },
    };
    expect(parseMetadataMarks(JSON.parse(JSON.stringify(record)))).toEqual(record);
    expect(parseMetadataMarks({ spans: [], audioSec: 3 })).toEqual({ spans: [], audioSec: 3 });
  });

  it('truncates the clock at the first malformed or rewinding mark, and drops a malformed capture', () => {
    const parsed = parseMetadataMarks({
      spans: [],
      audioSec: 0,
      clock: [client(0, 1), client(5, 2), { audioSec: 4, wallMs: 3, source: 'client' }, client(9, 4)],
      capture: { captureGroupId: '', micId: 'usb-left' },
    });
    expect(parsed.clock).toEqual([client(0, 1), client(5, 2)]);
    expect(parsed).not.toHaveProperty('capture');
    // The rebuilt audio clock resumes at least at the last mark.
    expect(parsed.audioSec).toBe(5);

    expect(parseMetadataMarks({ spans: [], audioSec: 0, clock: [{ audioSec: 0, wallMs: 1, source: 'ntp' }] })).not.toHaveProperty('clock');
    expect(parseMetadataMarks({ spans: [], audioSec: 0, capture: { captureGroupId: 'g', micId: 'm', speakerRole: 'NURSE' } }).capture).toEqual({
      captureGroupId: 'g',
      micId: 'm',
    });
  });
});
