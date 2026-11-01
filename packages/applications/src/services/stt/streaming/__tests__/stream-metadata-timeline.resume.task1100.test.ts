/**
 * TASK-1100 review B (fix 2) — a capture resume invalidates the clock marks placed while paused.
 *
 * The audio clock freezes during a pause, so a client mark taken WHILE paused sits at the frozen
 * offset and dates the post-resume audio at the paused instant. At `resume-capture` the gateway drops
 * every mark at or after the pause offset; its fresh resume mark (or the client's post-resume clock)
 * then owns that offset.
 */
import type { ClockMark } from '@arcaai/types';
import { describe, expect, it } from 'vitest';
import { dropClockMarksFrom, placeClockMark, wallWindowOf } from '../stream-metadata-timeline';

const client = (audioSec: number, wallMs: number): ClockMark => ({ audioSec, wallMs, source: 'client' });
const gateway = (audioSec: number, wallMs: number): ClockMark => ({ audioSec, wallMs, source: 'gateway' });

describe('TASK-1100 review B — dropClockMarksFrom', () => {
  it('drops the marks at or after the pause offset and keeps the earlier ones', () => {
    const marks = [client(0, 1_000_000), client(10, 1_010_000), client(20, 1_020_000)];
    expect(dropClockMarksFrom(marks, 20)).toEqual([client(0, 1_000_000), client(10, 1_010_000)]);
    expect(dropClockMarksFrom(marks, 15)).toEqual([client(0, 1_000_000), client(10, 1_010_000)]);
  });

  it('returns THE SAME array when nothing is at or after the offset (nothing to write)', () => {
    const marks = [client(0, 1_000_000)];
    expect(dropClockMarksFrom(marks, 5)).toBe(marks);
    expect(dropClockMarksFrom(marks, Number.NaN)).toBe(marks);
  });

  it('a gateway resume mark then lands where the paused client mark used to win', () => {
    // Paused at 20 s (T+20 s). A periodic client mark fired DURING the pause at T+25 s, at the frozen offset.
    const paused = [client(0, 1_000_000), client(20, 1_025_000)];
    // Without the drop the resume mark at the same offset is discarded and post-resume audio is dated T+25 s.
    expect(placeClockMark(paused, gateway(20, 1_060_000))).toBe(paused);
    const resumed = placeClockMark(dropClockMarksFrom(paused, 20), gateway(20, 1_060_000));
    expect(wallWindowOf(resumed, 21, 22)).toEqual({ wallStartMs: 1_061_000, wallEndMs: 1_062_000 });
  });
});
