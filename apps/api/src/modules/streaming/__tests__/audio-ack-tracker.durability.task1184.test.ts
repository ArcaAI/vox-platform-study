/**
 * TASK-1184 W2b (§5.3 gap, OD-10) — the ack tracker separates WRITTEN from DURABLE.
 *
 * W2 acked a frame once its XADD resolved. Under `appendfsync everysec` a node power loss can still
 * lose a resolved write, so with a durability level other than `none` the ack may advance only to a
 * seq that a `WAITAOF` confirmed: the seq that was XADD-resolved when that wait was issued. With
 * `none` nothing changes — a resolved XADD is the ack, as before.
 */
import { describe, expect, it } from 'vitest';
import { AudioAckTracker } from '../audio-ack-tracker';

const writeAll = (tracker: AudioAckTracker, ...seqs: number[]) => {
  for (const seq of seqs) tracker.settle(tracker.submit(seq, 10), true);
};

describe('AudioAckTracker — durability gate (W2b)', () => {
  it('ungated (`none`): a resolved XADD advances the ack, exactly as in W2', () => {
    const tracker = new AudioAckTracker();
    writeAll(tracker, 1, 2, 3);
    expect(tracker.writtenSeq).toBe(3);
    expect(tracker.ackedSeq).toBe(3);
    expect(tracker.takeAck()).toBe(3);
  });

  it('gated: a resolved XADD advances only the written cursor, never the ack', () => {
    const tracker = new AudioAckTracker(0, 0, true);
    writeAll(tracker, 1, 2, 3);
    expect(tracker.writtenSeq).toBe(3);
    expect(tracker.ackedSeq).toBe(0);
    expect(tracker.takeAck()).toBeNull();
    expect(tracker.hasUnconfirmed).toBe(true);
  });

  it('gated: a confirmed wait acks up to the seq resolved BEFORE the wait was issued, not past it', () => {
    const tracker = new AudioAckTracker(0, 0, true);
    writeAll(tracker, 1, 2);
    const issuedAt = tracker.writtenSeq;
    writeAll(tracker, 3, 4); // resolved while the WAITAOF was in flight: not covered by it
    tracker.confirmDurable(issuedAt);
    expect(tracker.ackedSeq).toBe(2);
    expect(tracker.takeAck()).toBe(2);
    expect(tracker.hasUnconfirmed).toBe(true);
  });

  it('confirmDurable never moves the ack backwards, nor past what was written', () => {
    const tracker = new AudioAckTracker(5, 5, true);
    tracker.confirmDurable(3);
    expect(tracker.ackedSeq).toBe(5);
    tracker.confirmDurable(9);
    expect(tracker.ackedSeq).toBe(5);
  });

  it('a replay at or below the WRITTEN cursor needs no second write, even before it is confirmed', () => {
    const tracker = new AudioAckTracker(0, 0, true);
    writeAll(tracker, 1, 2);
    expect(tracker.isWritten(2)).toBe(true);
    expect(tracker.isWritten(3)).toBe(false);
  });

  it('turning the gate off promotes everything written to acked (a level change to `none`)', () => {
    const tracker = new AudioAckTracker(0, 0, true);
    writeAll(tracker, 1, 2);
    tracker.setGated(false);
    expect(tracker.ackedSeq).toBe(2);
    writeAll(tracker, 3);
    expect(tracker.ackedSeq).toBe(3);
  });

  it('forgetUnconfirmed drops written-but-unconfirmed frames and every pending write, so the replay is written again', () => {
    const tracker = new AudioAckTracker(0, 0, true);
    writeAll(tracker, 1, 2, 3);
    tracker.confirmDurable(1);
    const late = tracker.submit(4, 10);
    tracker.forgetUnconfirmed();
    expect(tracker.writtenSeq).toBe(1);
    expect(tracker.isWritten(2)).toBe(false);
    expect(tracker.inFlightBytes).toBe(0);
    // A write submitted before the reset resolves late: it must not jump the cursor over 2..3.
    expect(tracker.settle(late, true)).toBe(false);
    expect(tracker.writtenSeq).toBe(1);
    // The audio clock already counted 2..4: a replay of them is still recognised as a replay.
    expect(tracker.highestForwardedSeq).toBe(4);
  });
});
