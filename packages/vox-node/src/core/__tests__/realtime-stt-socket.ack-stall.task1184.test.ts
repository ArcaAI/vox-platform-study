/**
 * TASK-1184 W8 E1 (OD-W7-34, 2026-11-22) — the ack-stall liveness timeout in `RealtimeSttSocket`,
 * the Node twin of the browser `SttWebSocketClient`'s.
 *
 * Lab E-18: a gateway VM powered off behind a live Traefik — no close, no error, no reconnect, and
 * the sessions' acked audio expired. While the gateway acks audio and at least one sent frame is
 * unacked, a socket that delivers NO inbound frame for `ackStallTimeoutMs` is closed locally (4504
 * `ACK_STALL`) and resumed as after any abnormal close, replaying the unacked frames.
 *
 * Wiring: the session's served `reconnectPolicy.ackStallTimeoutMs` (tenant-governed) → the
 * `ackStallTimeoutMs` constructor option → 10 s; clamped to 2 s .. 60 s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_ACK_STALL_CLOSE_CODE } from '@arcaai/types';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket, type RealtimeSttCloseEvent, type RealtimeSttSocketOptions } from '../realtime-stt-socket';
import { Transport } from '../transport';
import { SttResource } from '../../resources/stt';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

const pcm = (id: number, bytes = 640) => {
  const a = new Uint8Array(bytes);
  a[0] = id;
  return a;
};
const audioIds = (ws: FakeWebSocket) => ws.sent.filter((d) => typeof d !== 'string').map((d) => (d as Uint8Array)[0]);
const controls = (ws: FakeWebSocket) =>
  ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
/** TASK-1184 OD-W7-60 — a LIVE gateway answers the client's idle ping (sent after 15 s of silence) with a pong. */
const answerPings = (ws: FakeWebSocket) => {
  const send = ws.send.bind(ws);
  ws.send = (data: unknown) => {
    send(data);
    if (data === JSON.stringify({ type: 'ping' })) ws.emitMessage(JSON.stringify({ type: 'pong' }));
  };
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('RealtimeSttSocket — TASK-1184 W8 E1 ack-stall liveness timeout', () => {
  let refreshTicket: (sessionId: string) => Promise<{ ticket: string; ticketExpiresAt: number }>;
  let closes: RealtimeSttCloseEvent[];

  const make = (overrides: Partial<RealtimeSttSocketOptions> = {}) => {
    const socket = new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      // Backoff sleeps return at once; the ready-grace wait never wins (the test's `ready` comes first).
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>(() => {}) : Promise.resolve()),
      refreshTicket,
      // TASK-1184 W8 E7 — pinned to the pre-E7 linear 500 ms: the policy default's first backoff
      // (1 000 ms) equals RESUME_READY_GRACE_MS, which the sleep double treats as the grace wait.
      resumeDelayMs: 500,
      ...overrides,
    });
    socket.on('close', (event) => closes.push(event));
    return socket;
  };

  const connect = async (socket: RealtimeSttSocket, audioAckSeq: number | 'none' = 0) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, ...(audioAckSeq !== 'none' ? { audioAckSeq } : {}) }));
    return ws;
  };

  beforeEach(() => {
    closes = [];
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    refreshTicket = vi.fn(async () => ({ ticket: `tkt-${FakeWebSocket.instances.length + 1}`, ticketExpiresAt: 9_000_000_000_000 }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('(a) unacked audio + no inbound frame for 10 s → close 4504, auto-resume, replay of the unacked frames', async () => {
    const socket = make();
    const first = await connect(socket);
    for (let i = 1; i <= 3; i++) socket.sendPcm16(pcm(i));
    first.emitMessage(JSON.stringify({ type: 'audio_ack', seq: 1 }));

    await vi.advanceTimersByTimeAsync(9_999);
    expect(first.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(first.closed).toBe(true);
    expect(first.closeCode).toBe(STT_ACK_STALL_CLOSE_CODE);
    expect(STT_ACK_STALL_CLOSE_CODE).toBe(4504);
    // Reported the way every other drop is: the `close` event, with the code, resuming.
    expect(closes).toEqual([{ code: STT_ACK_STALL_CLOSE_CODE, requested: false, resuming: true, takenOver: false }]);
    expect(socket.unackedAudioFrames).toBe(2);

    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    expect(second).not.toBe(first);
    second.emitOpen();
    await flush();
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 1 }));
    await flush();
    expect(controls(second).find((m) => m.type === 'resume')).toEqual({ type: 'resume', sessionId: 'sess-1', lastSeq: 0, audioFromSeq: 2 });
    expect(audioIds(second)).toEqual([2, 3]);

    // A late close from the abandoned socket stays silent.
    first.emitClose(1006);
    expect(closes).toHaveLength(1);
  });

  it('(b) acks that keep arriving never trip it', async () => {
    const socket = make();
    const ws = await connect(socket);
    for (let i = 1; i <= 60; i++) {
      socket.sendPcm16(pcm(i));
      await vi.advanceTimersByTimeAsync(500);
      ws.emitMessage(JSON.stringify({ type: 'audio_ack', seq: i }));
    }
    expect(ws.closed).toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  // OD-W7-60 — a SILENT socket is now probed by the idle ping (its own suite); here the gateway is
  // live and answers it, so what is pinned is that nothing unacked never trips the ack window itself.
  it('(c) nothing unacked (all acked, then capture paused) never trips it, however long', async () => {
    const socket = make();
    const ws = await connect(socket);
    answerPings(ws);
    socket.sendPcm16(pcm(1));
    ws.emitMessage(JSON.stringify({ type: 'audio_ack', seq: 1 }));
    socket.sendControl({ type: 'pause' });
    socket.sendPcm16(pcm(2)); // not sent while paused
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(ws.closed).toBe(false);
  });

  it('is not armed on a gateway that does not ack audio', async () => {
    const socket = make();
    const ws = await connect(socket, 'none');
    answerPings(ws); // OD-W7-60 — a live gateway answers the idle ping
    socket.sendPcm16(pcm(1));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ws.closed).toBe(false);
  });

  it('(d) any inbound non-ack frame resets the timer', async () => {
    const socket = make();
    const ws = await connect(socket);
    socket.sendPcm16(pcm(1));
    await vi.advanceTimersByTimeAsync(9_000);
    ws.emitMessage(JSON.stringify({ type: 'transcript', text: 'hi', startTime: 0, endTime: 1, isFinal: false, seq: 1 }));
    await vi.advanceTimersByTimeAsync(9_000);
    ws.emitMessage(JSON.stringify({ type: 'status', status: 'active', sessionId: 'sess-1' }));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(ws.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.closeCode).toBe(STT_ACK_STALL_CLOSE_CODE);
  });

  it('(e) close() clears the timer', async () => {
    const socket = make();
    const ws = await connect(socket);
    socket.sendPcm16(pcm(1));
    socket.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ws.closeCode).toBe(1000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('(e) finalize() (and its alias stop()) disarms it — a slow tail is not cut short', async () => {
    const socket = make({ ackStallTimeoutMs: 2_000 });
    const ws = await connect(socket);
    socket.sendPcm16(pcm(1));
    const done = socket.finalize(30_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ws.closed).toBe(false);
    ws.emitMessage(JSON.stringify({ type: 'status', status: 'closed', sessionId: 'sess-1' }));
    await done;
    expect(ws.closed).toBe(false);
  });

  describe('wiring: served policy → option → 10 s', () => {
    const tripsAt = async (socket: RealtimeSttSocket, ms: number) => {
      const ws = await connect(socket);
      socket.sendPcm16(pcm(1));
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(ws.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(ws.closeCode).toBe(STT_ACK_STALL_CLOSE_CODE);
    };

    it('the session served reconnectPolicy.ackStallTimeoutMs wins over the option', async () => {
      await tripsAt(make({ session: { ...SESSION, reconnectPolicy: { ackStallTimeoutMs: 3_000 } }, ackStallTimeoutMs: 5_000 }), 3_000);
    });

    it('the option applies when the session carries none', async () => {
      await tripsAt(make({ ackStallTimeoutMs: 5_000 }), 5_000);
    });

    it('10 s with neither', async () => {
      await tripsAt(make(), 10_000);
    });

    it('a value outside 2 s .. 60 s is clamped', async () => {
      await tripsAt(make({ session: { ...SESSION, reconnectPolicy: { ackStallTimeoutMs: 10 } } }), 2_000);
    });

    it('SttResource.socket(session) forwards the served policy', async () => {
      const stt = new SttResource(new Transport({ baseUrl: 'http://localhost:8868', fetch: vi.fn<typeof fetch>() }));
      const socket = stt.socket(
        {
          ...SESSION,
          status: 'active',
          maxConcurrent: 5,
          currentActive: 1,
          sessionEpochMs: 1,
          reconnectPolicy: { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 60_000, ackStallTimeoutMs: 4_000 },
        },
        { sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>(() => {}) : Promise.resolve()) },
      );
      await tripsAt(socket, 4_000);
    });
  });
});
