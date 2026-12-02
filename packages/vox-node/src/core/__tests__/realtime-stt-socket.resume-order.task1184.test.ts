/**
 * TASK-1184 W2d (E-4 §6.1 part 1) — no audio frame precedes the resume handshake.
 *
 * E-4: `open()` set the socket on `open`, so `sendPcm16` wrote from that moment, while `resume()`
 * only sent `{type:'resume', audioFromSeq}` after `ready` (and a microtask later than the `ready`
 * listeners). Frames from an app's capture loop, or from a `ready` listener, went out first and the
 * gateway numbered them blind. Now a frame sent before the handshake is held in the replay ring and
 * goes out after it, in seq order, exactly once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

const pcm = (id: number) => {
  const a = new Uint8Array(640);
  a[0] = id;
  return a;
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
/** The socket's outbound frames in order: `resume` for the handshake, a number for a PCM frame. */
const wire = (ws: FakeWebSocket) =>
  ws.sent
    .map((d) => (typeof d === 'string' ? (JSON.parse(d) as { type: string }).type : (d as Uint8Array)[0]))
    .filter((x) => x === 'resume' || typeof x === 'number');

describe('RealtimeSttSocket — TASK-1184 W2d: resume handshake before any audio', () => {
  let refreshTicket: (sessionId: string) => Promise<{ ticket: string; ticketExpiresAt: number }>;

  const make = () =>
    new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>(() => {}) : Promise.resolve()),
      refreshTicket,
      // TASK-1184 W8 E7 — pinned to the pre-E7 linear 500 ms: the policy default's first backoff
      // (1 000 ms) equals RESUME_READY_GRACE_MS, which the sleep double treats as the grace wait.
      resumeDelayMs: 500,
    });

  const connect = async (socket: RealtimeSttSocket, audioAckSeq: number | undefined = 0) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, ...(audioAckSeq !== undefined ? { audioAckSeq } : {}) }));
    return ws;
  };

  beforeEach(() => {
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    refreshTicket = vi.fn(async () => ({ ticket: `tkt-${FakeWebSocket.instances.length + 1}`, ticketExpiresAt: 9_000_000_000_000 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('a frame sent between socket open and `ready` goes out after the handshake, not before it', async () => {
    const socket = make();
    const first = await connect(socket);
    socket.sendPcm16(pcm(1));
    socket.sendPcm16(pcm(2));
    first.emitMessage(JSON.stringify({ type: 'audio_ack', seq: 1 }));

    first.emitClose(1013, JSON.stringify({ code: 'AUDIO_BACKPRESSURE', retryAfterSeconds: 0 }));
    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    second.emitOpen();
    await flush();
    socket.sendPcm16(pcm(3)); // the app's capture loop: the socket is open, the handshake is not out
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 1 }));
    await flush();
    socket.sendPcm16(pcm(4));

    expect(wire(second)).toEqual(['resume', 2, 3, 4]);
    const resume = second.sent.map((d) => (typeof d === 'string' ? JSON.parse(d) : null)).find((m) => m?.type === 'resume');
    expect(resume).toMatchObject({ audioFromSeq: 2 });
  });

  it('a frame sent from a `ready` listener goes out after the handshake', async () => {
    const socket = make();
    const first = await connect(socket);
    socket.sendPcm16(pcm(1));
    let fromListener = false;
    socket.on('ready', () => {
      if (FakeWebSocket.instances.length < 2 || fromListener) return;
      fromListener = true;
      socket.sendPcm16(pcm(2));
    });

    first.emitClose(1012, JSON.stringify({ code: 'DRAINING', retryAfterSeconds: 0 }));
    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    second.emitOpen();
    await flush();
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    await flush();

    expect(wire(second)).toEqual(['resume', 1, 2]);
  });

  it('an older gateway (no `audioAckSeq` on ready) still gets the frames held during the handshake, after it', async () => {
    const socket = make();
    const first = await connect(socket, undefined);
    socket.sendPcm16(pcm(1));
    first.emitClose(1006);
    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    second.emitOpen();
    await flush();
    socket.sendPcm16(pcm(2));
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1 }));
    await flush();

    expect(wire(second)).toEqual(['resume', 2]);
  });
});
