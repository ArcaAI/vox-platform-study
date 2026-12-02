/**
 * TASK-1184 W8 E3 — the tracker exposes what the ack metrics need: the age of the oldest
 * forwarded-but-unacked frame, the unacked frame count, and the in-flight write/byte gauges.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { sttGatewayAudioInFlightBytes, sttGatewayAudioWritesInFlight } from '@arcaai/applications';
import { AudioAckTracker } from '../audio-ack-tracker';

const gaugeValue = async (g: { get(): Promise<{ values: Array<{ value: number }> }> }) => (await g.get()).values[0]?.value ?? 0;

describe('AudioAckTracker — W8 E3 observability', () => {
  let now: number;
  const clock = () => now;

  beforeEach(() => {
    now = 1_000;
    sttGatewayAudioWritesInFlight.reset();
    sttGatewayAudioInFlightBytes.reset();
  });

  it('ackLagSeconds is the age of the oldest forwarded frame above ackedSeq; 0 when nothing is unacked', () => {
    const t = new AudioAckTracker(0, 0, false, clock);
    expect(t.ackLagSeconds()).toBe(0);
    const a = t.submit(1, 10);
    now += 2_000;
    const b = t.submit(2, 10);
    now += 1_000;
    expect(t.ackLagSeconds()).toBeCloseTo(3);
    t.settle(a, true); // ungated: ack -> 1
    expect(t.ackLagSeconds()).toBeCloseTo(1); // frame 2 is now the oldest, forwarded 1 s ago
    t.settle(b, true);
    expect(t.ackLagSeconds()).toBe(0);
  });

  it('a replay does not reset the age of the original frame', () => {
    const t = new AudioAckTracker(0, 0, true, clock);
    t.submit(1, 10);
    now += 4_000;
    t.submit(1, 10); // replay of seq 1
    expect(t.ackLagSeconds()).toBeCloseTo(4);
  });

  it('unackedFrames is highestForwardedSeq - ackedSeq', () => {
    const t = new AudioAckTracker(5, 5, false, clock);
    expect(t.unackedFrames()).toBe(0);
    t.submit(6, 1);
    t.submit(7, 1);
    expect(t.unackedFrames()).toBe(2);
  });

  it('gauges follow submit / settle ok / failure / forgetUnconfirmed', async () => {
    const t = new AudioAckTracker(0, 0, false, clock);
    const a = t.submit(1, 100);
    const b = t.submit(2, 50);
    expect(await gaugeValue(sttGatewayAudioWritesInFlight)).toBe(2);
    expect(await gaugeValue(sttGatewayAudioInFlightBytes)).toBe(150);
    t.settle(a, true);
    expect(await gaugeValue(sttGatewayAudioWritesInFlight)).toBe(1);
    expect(await gaugeValue(sttGatewayAudioInFlightBytes)).toBe(50);
    t.settle(b, false); // failure drops the generation
    expect(await gaugeValue(sttGatewayAudioWritesInFlight)).toBe(0);
    expect(await gaugeValue(sttGatewayAudioInFlightBytes)).toBe(0);

    const c = t.submit(3, 70);
    t.forgetUnconfirmed();
    expect(await gaugeValue(sttGatewayAudioWritesInFlight)).toBe(0);
    expect(await gaugeValue(sttGatewayAudioInFlightBytes)).toBe(0);
    t.settle(c, true); // stale generation: ignored, must not go negative
    expect(await gaugeValue(sttGatewayAudioWritesInFlight)).toBe(0);
    expect(await gaugeValue(sttGatewayAudioInFlightBytes)).toBe(0);
  });
});
