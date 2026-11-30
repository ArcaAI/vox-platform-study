/**
 * TASK-1184 W2d (E-4 §6.1 part 2) — the written cursor advances only over CONTIGUOUS seqs.
 *
 * E-4 lost acked audio: `settle` set `writtenSeq = head.seq` for whatever seq resolved next, so a
 * write numbered ahead of a hole (461 → 573) jumped the cursor over 462–572; `WAITAOF` then acked
 * 573 and the client's replay of 462–572 was skipped as "already written". A seq is written only
 * when its own XADD resolved, and the cursor (hence the ack) never passes one that did not.
 */
import { describe, expect, it } from 'vitest';
import { AudioAckTracker } from '../audio-ack-tracker';

const writeAll = (tracker: AudioAckTracker, ...seqs: number[]) => {
  for (const seq of seqs) tracker.settle(tracker.submit(seq, 10), true);
};
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('AudioAckTracker — contiguous written cursor (E-4)', () => {
  it('a write numbered ahead of a hole does not move the cursor over the hole', () => {
    const tracker = new AudioAckTracker();
    writeAll(tracker, 1, 2, 3, 7);
    expect(tracker.writtenSeq).toBe(3);
    expect(tracker.ackedSeq).toBe(3);
    expect(tracker.isWritten(5)).toBe(false);
    // 7 itself was written: a replay of it needs no second write.
    expect(tracker.isWritten(7)).toBe(true);
  });

  it('filling the hole carries the cursor over everything already written above it', () => {
    const tracker = new AudioAckTracker();
    writeAll(tracker, 1, 2, 3, 7, 8);
    writeAll(tracker, 4, 5, 6);
    expect(tracker.writtenSeq).toBe(8);
    expect(tracker.ackedSeq).toBe(8);
    expect(tracker.takeAck()).toBe(8);
  });

  it('gated: a confirmed wait cannot ack past the hole either', () => {
    const tracker = new AudioAckTracker(0, 0, true);
    writeAll(tracker, 1, 2, 9);
    tracker.confirmDurable(tracker.writtenSeq);
    expect(tracker.ackedSeq).toBe(2);
  });

  it('the E-4 sequence: forget, replay 1, early frames ahead of the gap, replay 2 — the gap is written, never skipped', () => {
    const tracker = new AudioAckTracker(0, 0, true);
    writeAll(tracker, ...range(1, 397));
    tracker.confirmDurable(tracker.writtenSeq); // acked 397
    writeAll(tracker, ...range(398, 420));
    tracker.forgetUnconfirmed(); // writer reconnected with unconfirmed audio
    writeAll(tracker, ...range(398, 461)); // resume 1 replays from 398, shed again after 461
    writeAll(tracker, 573, 574, 575); // resume 2: early frames numbered ahead of the hole
    expect(tracker.writtenSeq).toBe(461);
    tracker.confirmDurable(tracker.writtenSeq);
    expect(tracker.ackedSeq).toBe(461);

    // The replay of the gap is NOT skipped as already written.
    const skipped = range(462, 572).filter((seq) => tracker.isWritten(seq));
    expect(skipped).toEqual([]);
    writeAll(tracker, ...range(462, 572));
    expect(tracker.writtenSeq).toBe(575);
    tracker.confirmDurable(tracker.writtenSeq);
    expect(tracker.ackedSeq).toBe(575);
  });

  it('forgetUnconfirmed also forgets writes resolved ahead of the cursor', () => {
    const tracker = new AudioAckTracker(0, 0, true);
    writeAll(tracker, 1, 2, 5);
    tracker.confirmDurable(2);
    tracker.forgetUnconfirmed();
    expect(tracker.isWritten(5)).toBe(false);
  });

  it('resumeFrom: the client holds nothing below audioFromSeq, so the cursor may stand just below it', () => {
    // The client trimmed below audioFromSeq because some pod acked it (a store write lagged) or its
    // ring overflowed. Nothing below it will ever be replayed: waiting for it would stall the ack.
    const tracker = new AudioAckTracker(3, 3);
    writeAll(tracker, 12);
    tracker.resumeFrom(10);
    expect(tracker.writtenSeq).toBe(9);
    writeAll(tracker, 10, 11);
    expect(tracker.writtenSeq).toBe(12);
  });

  it('resumeFrom never moves the cursor backwards', () => {
    const tracker = new AudioAckTracker();
    writeAll(tracker, 1, 2, 3, 4);
    tracker.resumeFrom(2);
    expect(tracker.writtenSeq).toBe(4);
    expect(tracker.isWritten(3)).toBe(true);
  });
});
