/**
 * TASK-1100 L6 — `RealtimeSttSocket.sendClock`, the optional capture-clock auto-send, and the
 * `speaker_role` validation on `setMetadata` (PB-1). Hermetic: `FakeWebSocket` replaces the platform socket.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RealtimeSttSocket } from '../realtime-stt-socket';
import type { RealtimeSttSocketOptions } from '../realtime-stt-socket';
import type { SttTranscriptResult } from '../../types/stt';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

async function connected(extra: Partial<RealtimeSttSocketOptions> = {}) {
  const socket = new RealtimeSttSocket({
    baseUrl: 'http://localhost:8868',
    session: SESSION,
    now: () => 1_793_000_000_000,
    sleep: async () => undefined,
    ...extra,
  });
  const connecting = socket.connect();
  const wire = await FakeWebSocket.opened();
  wire.emitOpen();
  await connecting;
  return { socket, wire };
}

const frames = (wire: FakeWebSocket) => wire.sent.filter((f): f is string => typeof f === 'string').map((f) => JSON.parse(f));

beforeEach(() => {
  FakeWebSocket.reset();
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('RealtimeSttSocket#sendClock', () => {
  it('sends {type:"clock", captureMs} and nothing else', async () => {
    const { socket, wire } = await connected();
    socket.sendClock(1_793_012_345_678);
    expect(frames(wire)).toEqual([{ type: 'clock', captureMs: 1_793_012_345_678 }]);
  });

  it('defaults captureMs to the injected clock', async () => {
    const { socket, wire } = await connected();
    socket.sendClock();
    expect(frames(wire)).toEqual([{ type: 'clock', captureMs: 1_793_000_000_000 }]);
  });

  it('rejects a non-finite captureMs locally', async () => {
    const { socket } = await connected();
    expect(() => socket.sendClock(Number.NaN)).toThrow(RangeError);
  });
});

describe('RealtimeSttSocket capture clock auto-send (opt in)', () => {
  it('stays silent by default: audio goes out with no clock frame', async () => {
    const { socket, wire } = await connected();
    socket.sendPcm16(new Int16Array(4));
    expect(frames(wire)).toEqual([]);
  });

  it('sends a clock frame immediately before the first audio frame, once', async () => {
    const { socket, wire } = await connected({ captureClock: true });
    socket.sendPcm16(new Int16Array(4));
    socket.sendPcm16(new Int16Array(4));
    expect(wire.sent).toHaveLength(3);
    expect(JSON.parse(wire.sent[0] as string)).toEqual({ type: 'clock', captureMs: 1_793_000_000_000 });
    expect(typeof wire.sent[1]).not.toBe('string');
  });

  it('re-sends a clock frame on the next audio after a resume', async () => {
    const { socket } = await connected({ captureClock: true, refreshTicket: async () => ({ ticket: 't2', ticketExpiresAt: 4_000_000_000_000 }) });
    socket.sendPcm16(new Int16Array(4));
    const resuming = socket.resume();
    const wire2 = await vi.waitFor(() => {
      const w = FakeWebSocket.instances.at(-1)!;
      if (w === FakeWebSocket.instances[0]) throw new Error('not yet');
      return w;
    });
    wire2.emitOpen();
    await resuming;
    socket.sendPcm16(new Int16Array(4));
    const sent = frames(wire2).map((f) => f.type);
    expect(sent).toEqual(['resume', 'clock']);
  });

  it('repeats the clock every captureClock.intervalMs while connected, and stops on close', async () => {
    vi.useFakeTimers();
    let t = 1_793_000_000_000;
    const { socket, wire } = await connected({ captureClock: { intervalMs: 10_000 }, now: () => t });
    // TASK-1184 W8 E2 (OD-W7-37) — a socket that never says `ready` is abandoned at the 5 s connect
    // deadline, so a connection that lives 10 s must be a ready one.
    wire.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1 }));
    t += 10_000;
    vi.advanceTimersByTime(10_000);
    expect(frames(wire)).toEqual([{ type: 'clock', captureMs: 1_793_000_010_000 }]);
    socket.close();
    wire.emitClose(1000);
    vi.advanceTimersByTime(30_000);
    expect(frames(wire).filter((f) => f.type === 'clock')).toHaveLength(1);
  });
});

describe('RealtimeSttSocket#setMetadata speaker_role (PB-1)', () => {
  it('sends a valid speaker_role verbatim', async () => {
    const { socket, wire } = await connected();
    socket.setMetadata({ speaker_role: 'PATIENT', speaker_label: 'Mr Rao' });
    expect(frames(wire)).toEqual([{ type: 'metadata', metadata: { speaker_role: 'PATIENT', speaker_label: 'Mr Rao' } }]);
  });

  it('throws a TypeError locally for a value outside SpeakerRole, sending nothing', async () => {
    const { socket, wire } = await connected();
    expect(() => socket.setMetadata({ speaker_role: 'nurse' })).toThrow(TypeError);
    expect(() => socket.setMetadata({ speaker_role: 'clinician' })).toThrow(TypeError);
    expect(wire.sent).toEqual([]);
  });

  it('leaves metadata without speaker_role untouched', async () => {
    const { socket, wire } = await connected();
    socket.setMetadata({ mic_id: 'mic-1' });
    expect(frames(wire)).toHaveLength(1);
  });
});

describe('RealtimeSttSocket transcript capture fields', () => {
  it('surfaces CaptureTranscriptFields untouched on the transcript event', async () => {
    const { socket, wire } = await connected();
    const seen: SttTranscriptResult[] = [];
    socket.on('transcript', (t) => seen.push(t));
    wire.emitMessage(
      JSON.stringify({
        type: 'transcript',
        seq: 1,
        text: 'hi',
        speakerRole: 'CLINICIAN',
        micId: 'm1',
        captureGroupId: 'g',
        wallStartMs: 10,
        wallEndMs: 20,
        levelDbfs: -30,
      }),
    );
    expect(seen[0]).toMatchObject({ speakerRole: 'CLINICIAN', micId: 'm1', captureGroupId: 'g', wallStartMs: 10, wallEndMs: 20, levelDbfs: -30 });
  });

  it('surfaces levelDbfs on an ungrouped final, with no capture identity', async () => {
    const { socket, wire } = await connected();
    const seen: SttTranscriptResult[] = [];
    socket.on('transcript', (t) => seen.push(t));
    wire.emitMessage(JSON.stringify({ type: 'transcript', seq: 1, text: 'hi', isFinal: true, levelDbfs: -30 }));
    expect(seen[0]).toMatchObject({ isFinal: true, levelDbfs: -30 });
    for (const k of ['micId', 'captureGroupId', 'wallStartMs', 'wallEndMs']) expect(seen[0]).not.toHaveProperty(k);
  });
});
