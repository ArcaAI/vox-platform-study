/**
 * TASK-1100 review B (fix 2) — a capture `resume-capture` re-arms the capture-clock auto-send, so the
 * first audio after the resume carries a FRESH client clock (one clock per stretch of audio, never
 * the pre-pause mark extrapolated across the pause). Off by default, like the auto-send itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RealtimeSttSocket } from '../realtime-stt-socket';
import type { RealtimeSttSocketOptions } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

let t = 1_793_000_000_000;
async function connected(extra: Partial<RealtimeSttSocketOptions> = {}) {
  const socket = new RealtimeSttSocket({ baseUrl: 'http://localhost:8868', session: SESSION, now: () => t, sleep: async () => undefined, ...extra });
  const connecting = socket.connect();
  const wire = await FakeWebSocket.opened();
  wire.emitOpen();
  await connecting;
  return { socket, wire };
}

/** The wire, in order: JSON frames by type, binary frames as 'audio'. */
const wireOrder = (wire: FakeWebSocket) => wire.sent.map((f) => (typeof f === 'string' ? (JSON.parse(f) as { type: string }).type : 'audio'));

beforeEach(() => {
  t = 1_793_000_000_000;
  FakeWebSocket.reset();
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RealtimeSttSocket — resume-capture re-arms the capture clock', () => {
  it('the first audio after resume-capture is preceded by a fresh clock frame', async () => {
    const { socket, wire } = await connected({ captureClock: true });
    socket.sendPcm16(new Int16Array(4));
    socket.sendControl({ type: 'pause' });
    t += 30_000;
    socket.sendControl({ type: 'resume-capture' });
    socket.sendPcm16(new Int16Array(4));
    socket.sendPcm16(new Int16Array(4));
    expect(wireOrder(wire)).toEqual(['clock', 'audio', 'pause', 'resume-capture', 'clock', 'audio', 'audio']);
    const clocks = wire.sent
      .filter((f): f is string => typeof f === 'string')
      .map((f) => JSON.parse(f))
      .filter((f) => f.type === 'clock');
    expect(clocks.map((c) => c.captureMs)).toEqual([1_793_000_000_000, 1_793_000_030_000]);
  });

  it('without captureClock a resume-capture adds no clock frame (ungrouped wire unchanged)', async () => {
    const { socket, wire } = await connected();
    socket.sendPcm16(new Int16Array(4));
    socket.sendControl({ type: 'pause' });
    socket.sendControl({ type: 'resume-capture' });
    socket.sendPcm16(new Int16Array(4));
    expect(wireOrder(wire)).toEqual(['audio', 'pause', 'resume-capture', 'audio']);
  });
});
