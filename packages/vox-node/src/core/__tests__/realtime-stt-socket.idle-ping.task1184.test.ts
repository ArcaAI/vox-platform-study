/**
 * TASK-1184 OD-W7-60 (F-E6-11, 2026-11-28) — client idle ping in `RealtimeSttSocket`.
 *
 * Lab E-6 r7: an IDLE client (connected, every frame acked, sending nothing) of a gateway pod lost
 * with its node heard of it only at the ingress idle timeout (~180 s), after its stored session state
 * (160 s) had expired, so the resume was refused. The ack-stall timer could not help: it runs only
 * while audio is unacked. Now a ready socket that hears nothing for `idlePingIntervalMs` sends
 * `{"type":"ping"}` and arms the ack-stall timer; any inbound frame (the gateway's `pong`) clears it;
 * on expiry it takes the ack-stall path (local close 4504 + resume). With or without unacked audio,
 * and while capture is paused.
 *
 * Wiring: served `reconnectPolicy.idlePingIntervalMs` → the `idlePingIntervalMs` option → 15 s;
 * clamped to 5 s .. 60 s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_ACK_STALL_CLOSE_CODE } from '@arcaai/types';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket, type RealtimeSttCloseEvent, type RealtimeSttSocketOptions } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

const pcm = (id: number, bytes = 640) => {
  const a = new Uint8Array(bytes);
  a[0] = id;
  return a;
};
const pings = (ws: FakeWebSocket) => ws.sent.filter((d) => typeof d === 'string' && (JSON.parse(d) as { type?: string }).type === 'ping');
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('RealtimeSttSocket — TASK-1184 OD-W7-60 idle ping', () => {
  let refreshTicket: (sessionId: string) => Promise<{ ticket: string; ticketExpiresAt: number }>;
  let closes: RealtimeSttCloseEvent[];
  let errors: unknown[];

  const make = (overrides: Partial<RealtimeSttSocketOptions> = {}) => {
    const socket = new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>(() => {}) : Promise.resolve()),
      refreshTicket,
      resumeDelayMs: 500,
      ...overrides,
    });
    socket.on('close', (event) => closes.push(event));
    socket.on('error', (error) => errors.push(error));
    return socket;
  };

  const connect = async (socket: RealtimeSttSocket) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    return ws;
  };

  /** Connected, one frame sent and acked: nothing unacked, nothing being sent. */
  const idle = async (socket: RealtimeSttSocket) => {
    const ws = await connect(socket);
    socket.sendPcm16(pcm(1));
    ws.emitMessage(JSON.stringify({ type: 'audio_ack', seq: 1 }));
    expect(socket.unackedAudioFrames).toBe(0);
    return ws;
  };

  beforeEach(() => {
    closes = [];
    errors = [];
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

  it('an idle, fully acked socket pings after 15 s; with no reply it closes 4504 and resumes 10 s later', async () => {
    const socket = make();
    const ws = await idle(socket);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(pings(ws)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(pings(ws)).toEqual([JSON.stringify({ type: 'ping' })]);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(ws.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.closeCode).toBe(STT_ACK_STALL_CLOSE_CODE);
    expect(closes).toEqual([{ code: STT_ACK_STALL_CLOSE_CODE, requested: false, resuming: true, takenOver: false }]);
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  // F-E6-12 (lab E-6 r8): 19 of 19 unanswered pings DID close 4504 exactly 10.000 s later (the probe's
  // `sdkCloses`); the analyser read only the transport's own close events. The local close is
  // reported once, through `close`, and the abandoned socket's late transport close is never surfaced.
  it("F-E6-12: the 4504 is the SDK close event; the abandoned socket's late transport close is not re-reported", async () => {
    const socket = make();
    const ws = await idle(socket);
    await vi.advanceTimersByTimeAsync(15_000 + 10_000);
    expect(closes).toEqual([{ code: STT_ACK_STALL_CLOSE_CODE, requested: false, resuming: true, takenOver: false }]);
    // A dead upstream's close handshake completes late (or never); the old socket stays silent.
    ws.emitClose(1006);
    ws.emitMessage(JSON.stringify({ type: 'pong' }));
    await flush();
    expect(closes).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('F-E6-13 check: with unacked audio a ping never extends the running ack-stall window', async () => {
    const socket = make({ ackStallTimeoutMs: 20_000 });
    const ws = await idle(socket);
    // Unacked audio 1 s before the ping is due: the 20 s window starts now and the ping must not move it.
    await vi.advanceTimersByTimeAsync(14_000);
    socket.sendPcm16(pcm(2));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(pings(ws)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(18_999);
    expect(ws.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.closeCode).toBe(STT_ACK_STALL_CLOSE_CODE);
  });

  it('a pong keeps it connected, and it pings again after the next silent interval', async () => {
    const socket = make();
    const ws = await idle(socket);

    await vi.advanceTimersByTimeAsync(15_000);
    for (let round = 1; round <= 4; round++) {
      expect(pings(ws)).toHaveLength(round);
      await vi.advanceTimersByTimeAsync(2_000);
      ws.emitMessage(JSON.stringify({ type: 'pong' }));
      // The pong cleared the armed window: past the 10 s ack-stall, still connected, no new ping yet.
      await vi.advanceTimersByTimeAsync(12_000);
      expect(ws.closed).toBe(false);
      expect(pings(ws)).toHaveLength(round);
      // 15 s after the pong: the next ping.
      await vi.advanceTimersByTimeAsync(3_000);
    }
    expect(ws.closed).toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('any inbound frame postpones the ping', async () => {
    const socket = make();
    const ws = await idle(socket);
    await vi.advanceTimersByTimeAsync(14_000);
    ws.emitMessage(JSON.stringify({ type: 'status', status: 'active', sessionId: 'sess-1' }));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(pings(ws)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(pings(ws)).toHaveLength(1);
  });

  it('applies while capture is paused', async () => {
    const socket = make();
    const ws = await idle(socket);
    socket.sendControl({ type: 'pause' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings(ws)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.closeCode).toBe(STT_ACK_STALL_CLOSE_CODE);
  });

  it('applies on a gateway that does not ack audio', async () => {
    const socket = make();
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1 }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings(ws)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.closeCode).toBe(STT_ACK_STALL_CLOSE_CODE);
  });

  it("an older gateway's UNKNOWN_TYPE answer to the ping counts as a reply and is not surfaced as an error", async () => {
    const socket = make();
    const ws = await idle(socket);
    await vi.advanceTimersByTimeAsync(15_000);
    ws.emitMessage(JSON.stringify({ type: 'error', code: 'UNKNOWN_TYPE', message: 'Unknown message type: ping' }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.closed).toBe(false);
    expect(errors).toEqual([]);
  });

  it('does not ping before ready, and close() clears the timers', async () => {
    const socket = make();
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    await vi.advanceTimersByTimeAsync(9_000); // below the 10 s connect deadline
    expect(pings(ws)).toHaveLength(0);
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    socket.close();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pings(ws)).toHaveLength(0);
    expect(ws.closeCode).toBe(1000);
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('wiring: served policy → option → 15 s', () => {
    const pingsAt = async (socket: RealtimeSttSocket, ms: number) => {
      const ws = await idle(socket);
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(pings(ws)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(pings(ws)).toHaveLength(1);
    };

    it('the served reconnectPolicy.idlePingIntervalMs wins over the option', async () => {
      await pingsAt(make({ session: { ...SESSION, reconnectPolicy: { idlePingIntervalMs: 7_000 } as never }, idlePingIntervalMs: 20_000 }), 7_000);
    });

    it('the option applies when the session carries none', async () => {
      await pingsAt(make({ idlePingIntervalMs: 20_000 }), 20_000);
    });

    it('15 s with neither', async () => {
      await pingsAt(make(), 15_000);
    });

    it('a value outside 5 s .. 60 s is clamped', async () => {
      await pingsAt(make({ idlePingIntervalMs: 1_000 }), 5_000);
    });
  });
});
