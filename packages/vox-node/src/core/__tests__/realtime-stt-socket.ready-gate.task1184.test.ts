/**
 * TASK-1184 W8 E4 (lab E-18 §12.7, caveat #89) — audio sent on a FIRST connect before the gateway's
 * `ready` is held, then sent in order once `ready` arrives.
 *
 * The gateway attaches its message handler only after its async handshake (ticket, session meta,
 * store claim) and then says `ready` (`stt-ws.gateway.ts` `attachMessageHandler` → `sendReady`). A
 * binary frame that arrives earlier is discarded uncounted, so the gateway numbers every later frame
 * one lower than this socket does. Its acks then stop one short of the client's last frame: the
 * last frame stays unacked forever, and 10 s into any idle hold the ack-stall window closes the
 * socket 4504 with nothing wrong (lab: 8/8 and 5/8 sessions; Redis held 1..2250 of 2251 sent in
 * 40/48 E-18 sessions). `connect()` resolved on `open`, and callers start sending right then.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket, type RealtimeSttCloseEvent } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };
const FRAME_BYTES = 2_560; // 80 ms of 16 kHz mono PCM16, as the lab probe sends

const pcm = (id: number) => {
  const a = new Uint8Array(FRAME_BYTES);
  a[0] = id & 0xff;
  a[1] = id >> 8;
  return a;
};
const frameId = (d: unknown) => (d as Uint8Array)[0]! | ((d as Uint8Array)[1]! << 8);
const audio = (ws: FakeWebSocket) => ws.sent.filter((d) => typeof d !== 'string');

describe('RealtimeSttSocket — TASK-1184 W8 E4 first-connect audio waits for `ready`', () => {
  let closes: RealtimeSttCloseEvent[];
  let releaseGrace: (() => void) | undefined;

  const make = () => {
    const socket = new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      // The ready-grace wait is released by the test; every other sleep returns at once.
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>((resolve) => (releaseGrace = resolve)) : Promise.resolve()),
      refreshTicket: async () => ({ ticket: 'tkt-2', ticketExpiresAt: 9_000_000_000_000 }),
    });
    socket.on('close', (event) => closes.push(event));
    return socket;
  };

  const open = async (socket: RealtimeSttSocket) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    return ws;
  };

  beforeEach(() => {
    closes = [];
    releaseGrace = undefined;
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lab sequence: a frame sent before `ready`, 251 frames, then a 25 s idle hold → the gateway acks the last frame, no 4504', async () => {
    const socket = make();
    const ws = await open(socket);
    // Like the real gateway: a binary frame before `ready` is dropped uncounted; afterwards each frame
    // is numbered by arrival and acked on the next tick.
    let gatewayReady = false;
    let gatewayCount = 0;
    const send = ws.send.bind(ws);
    ws.send = (data: unknown) => {
      send(data);
      if (typeof data !== 'string' && gatewayReady) gatewayCount++;
      // TASK-1184 OD-W7-60 — like the real gateway, answer the idle ping the 25 s hold earns.
      if (data === JSON.stringify({ type: 'ping' })) ws.emitMessage(JSON.stringify({ type: 'pong' }));
    };

    socket.sendPcm16(pcm(1)); // the probe's first frame goes out the moment connect() resolves
    await vi.advanceTimersByTimeAsync(40);
    gatewayReady = true;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    for (let n = 2; n <= 251; n++) {
      await vi.advanceTimersByTimeAsync(80);
      socket.sendPcm16(pcm(n));
      if (n % 3 === 0) ws.emitMessage(JSON.stringify({ type: 'audio_ack', seq: gatewayCount }));
    }
    await vi.advanceTimersByTimeAsync(200);
    ws.emitMessage(JSON.stringify({ type: 'audio_ack', seq: gatewayCount }));

    await vi.advanceTimersByTimeAsync(25_000);
    expect(gatewayCount).toBe(251);
    expect(socket.unackedAudioFrames).toBe(0);
    expect(ws.closed).toBe(false);
    expect(closes).toEqual([]);
  });

  it('holds frames sent between `open` and `ready`, then sends them in seq order ahead of new audio', async () => {
    const socket = make();
    const ws = await open(socket);
    socket.sendPcm16(pcm(1));
    socket.sendPcm16(pcm(2));
    expect(audio(ws)).toHaveLength(0);

    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    socket.sendPcm16(pcm(3));
    expect(audio(ws).map(frameId)).toEqual([1, 2, 3]);
    expect(socket.unackedAudioFrames).toBe(3);
  });

  it('a frame sent from a `ready` listener goes out after the held ones', async () => {
    const socket = make();
    const ws = await open(socket);
    socket.on('ready', () => socket.sendPcm16(pcm(2)));
    socket.sendPcm16(pcm(1));
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    expect(audio(ws).map(frameId)).toEqual([1, 2]);
  });

  it('an older gateway that never says `ready`: the held frames go out at the grace deadline', async () => {
    const socket = make();
    const ws = await open(socket);
    socket.sendPcm16(pcm(1));
    expect(audio(ws)).toHaveLength(0);
    releaseGrace?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(audio(ws).map(frameId)).toEqual([1]);
    socket.sendPcm16(pcm(2));
    expect(audio(ws).map(frameId)).toEqual([1, 2]);
  });
});
