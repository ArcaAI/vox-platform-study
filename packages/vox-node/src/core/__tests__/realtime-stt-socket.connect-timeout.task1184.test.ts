/**
 * TASK-1184 W8 E2 (OD-W7-37, 2026-11-23) — the connect/handshake timeout in `RealtimeSttSocket`,
 * the Node twin of the browser `SttWebSocketClient`'s.
 *
 * Lab E-18 node repeat: Traefik proxied each WebSocket upgrade to a powered-off pod and failed it
 * only at its own 30 s dial timeout, so resume attempts landed at +11, +40 and +70 s — past the 30 s
 * replay ring. Every connect attempt (first connect and every resume) now has a deadline: a socket
 * that has not delivered the gateway's `ready` within `connectTimeoutMs` of being created is closed
 * locally (4408 `CONNECT_TIMEOUT`), its late events are ignored, and the attempt counts as failed in
 * the EXISTING resume loop.
 *
 * Wiring: the session's served `reconnectPolicy.connectTimeoutMs` (tenant-governed) → the
 * `connectTimeoutMs` constructor option → 10 s; clamped to 1 s .. 30 s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STT_CONNECT_TIMEOUT_MS, STT_CONNECT_TIMEOUT_CLOSE_CODE } from '@arcaai/types';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket, type RealtimeSttCloseEvent, type RealtimeSttSocketOptions } from '../realtime-stt-socket';
import { Transport } from '../transport';
import { SttResource } from '../../resources/stt';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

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
const ready = (ws: FakeWebSocket, audioAckSeq = 0) => ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq }));
const controls = (ws: FakeWebSocket) =>
  ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);

describe('RealtimeSttSocket — TASK-1184 W8 E2 connect/handshake timeout', () => {
  let sleeps: number[];
  let closes: RealtimeSttCloseEvent[];
  let errors: unknown[];
  let refreshTicket: (sessionId: string) => Promise<{ ticket: string; ticketExpiresAt: number }>;

  const make = (overrides: Partial<RealtimeSttSocketOptions> = {}) => {
    const socket = new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      // Backoff sleeps return at once (recorded); the ready-grace wait never wins.
      sleep: (ms: number) => {
        if (ms === RESUME_READY_GRACE_MS) return new Promise<void>(() => {});
        sleeps.push(ms);
        return Promise.resolve();
      },
      refreshTicket,
      // Not 500: attempt 2's backoff (2 x 500) would equal RESUME_READY_GRACE_MS, which the sleep
      // double above treats as the never-ending grace wait.
      resumeDelayMs: 300,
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
    ready(ws);
    return ws;
  };

  beforeEach(() => {
    sleeps = [];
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

  it('the default is 10 s', () => {
    expect(DEFAULT_STT_CONNECT_TIMEOUT_MS).toBe(10_000);
    expect(STT_CONNECT_TIMEOUT_CLOSE_CODE).toBe(4408);
  });

  describe('(a) an attempt with no `ready` is abandoned at connectTimeoutMs', () => {
    it('a first connect whose upgrade never opens rejects at 10 s, like a refused connect', async () => {
      const socket = make();
      const outcome = socket.connect().then(
        () => 'resolved',
        (error: Error) => error.message,
      );
      const ws = await FakeWebSocket.opened();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(ws.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(ws.closed).toBe(true);
      expect(ws.closeCode).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      expect(await outcome).toMatch(/10000 ms/);
      expect(socket.connected).toBe(false);
      // A first connect is not auto-resumed (a refused one is not either).
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    });

    it('a resume attempt whose upgrade never opens is abandoned, and the next attempt follows the existing backoff', async () => {
      const socket = make();
      const first = await connect(socket);
      first.emitClose(1006);
      await flush();
      const stuck = FakeWebSocket.instances.at(-1)!;
      expect(stuck).not.toBe(first);
      expect(sleeps).toEqual([300]);

      await vi.advanceTimersByTimeAsync(9_999);
      expect(stuck.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(stuck.closeCode).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      await flush();
      // Attempt 2 of the SAME loop: 300 x 2 backoff, a fresh ticket, a new socket.
      expect(sleeps).toEqual([300, 600]);
      const next = FakeWebSocket.instances.at(-1)!;
      expect(next).not.toBe(stuck);
      expect(FakeWebSocket.instances).toHaveLength(3);
      next.emitOpen();
      await flush();
      ready(next);
      await flush();
      expect(controls(next).find((m) => m.type === 'resume')).toMatchObject({ type: 'resume', sessionId: 'sess-1' });
      expect(socket.connected).toBe(true);
    });

    it('a resume attempt that opens but never sends `ready` is abandoned too', async () => {
      const socket = make();
      const first = await connect(socket);
      first.emitClose(1006);
      await flush();
      const silent = FakeWebSocket.instances.at(-1)!;
      silent.emitOpen();
      await flush();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(silent.closeCode).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      await flush();
      expect(sleeps).toEqual([300, 600]);
      expect(FakeWebSocket.instances).toHaveLength(3);
      // No resume handshake ever went to the silent socket.
      expect(controls(silent).find((m) => m.type === 'resume')).toBeUndefined();
    });

    it('a first connect that opens but never sends `ready` is abandoned and auto-resumed', async () => {
      const socket = make();
      const connecting = socket.connect();
      const ws = await FakeWebSocket.opened();
      ws.emitOpen();
      await connecting;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(ws.closeCode).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      expect(closes).toEqual([{ code: STT_CONNECT_TIMEOUT_CLOSE_CODE, requested: false, resuming: true, takenOver: false }]);
      await flush();
      expect(FakeWebSocket.instances).toHaveLength(2);
    });

    it('timed-out attempts spend the resume budget: after maxResumeAttempts the loop gives up with an error', async () => {
      const socket = make({ maxResumeAttempts: 2 });
      const first = await connect(socket);
      first.emitClose(1006);
      await flush();
      await vi.advanceTimersByTimeAsync(10_000);
      await flush();
      await vi.advanceTimersByTimeAsync(10_000);
      await flush();
      expect(FakeWebSocket.instances).toHaveLength(3);
      expect(errors).toHaveLength(1);
      expect(String((errors[0] as Error).message)).toMatch(/10000 ms/);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeWebSocket.instances).toHaveLength(3);
    });

    it('a gateway that opens and lets the ready-grace pass still cannot reset the budget without `ready`', async () => {
      // The grace wait resolves at once here (an older-gateway path): the handshake goes out without
      // `ready`, and the deadline then abandons the socket. Those attempts still count.
      const socket = make({ maxResumeAttempts: 2, sleep: async () => undefined });
      const first = await connect(socket);
      first.emitClose(1006);
      for (let i = 0; i < 2; i++) {
        await flush();
        const ws = FakeWebSocket.instances.at(-1)!;
        ws.emitOpen();
        await flush();
        await vi.advanceTimersByTimeAsync(10_000);
      }
      await flush();
      await vi.advanceTimersByTimeAsync(60_000);
      await flush();
      expect(FakeWebSocket.instances).toHaveLength(3);
      expect(errors.length).toBeGreaterThanOrEqual(1);
    });

    it('`ready` within the deadline disarms it', async () => {
      const socket = make();
      const ws = await connect(socket);
      answerPings(ws); // OD-W7-60 — a live gateway answers the idle ping
      await vi.advanceTimersByTimeAsync(60_000);
      expect(ws.closed).toBe(false);
      expect(socket.connected).toBe(true);
    });
  });

  describe('(b) late events from an abandoned socket are ignored', () => {
    it('a late `open` after the deadline does not attach the socket', async () => {
      const socket = make();
      const outcome = socket.connect().catch(() => 'rejected');
      const ws = await FakeWebSocket.opened();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await outcome).toBe('rejected');
      ws.emitOpen();
      ready(ws);
      expect(socket.connected).toBe(false);
      expect(() => socket.sendPcm16(new Uint8Array(640))).toThrow(/not connected/);
    });

    it('a late `ready`, transcript or close from a socket abandoned after open stays silent', async () => {
      const socket = make();
      const readies: unknown[] = [];
      const transcripts: unknown[] = [];
      socket.on('ready', (r) => readies.push(r));
      socket.on('transcript', (t) => transcripts.push(t));
      const connecting = socket.connect();
      const ws = await FakeWebSocket.opened();
      ws.emitOpen();
      await connecting;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(closes).toHaveLength(1);
      ready(ws);
      ws.emitMessage(JSON.stringify({ type: 'transcript', text: 'late', isFinal: true, seq: 1 }));
      ws.emitClose(1006);
      expect(readies).toEqual([]);
      expect(transcripts).toEqual([]);
      expect(closes).toHaveLength(1);
    });
  });

  describe('wiring: served policy → option → 10 s', () => {
    const rejectsAt = async (socket: RealtimeSttSocket, ms: number) => {
      const outcome = socket.connect().catch(() => 'rejected');
      const ws = await FakeWebSocket.opened();
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(ws.closed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(ws.closeCode).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      expect(await outcome).toBe('rejected');
    };

    it('the session served reconnectPolicy.connectTimeoutMs wins over the option', async () => {
      await rejectsAt(make({ session: { ...SESSION, reconnectPolicy: { connectTimeoutMs: 2_000 } }, connectTimeoutMs: 8_000 }), 2_000);
    });

    it('the option applies when the session carries none', async () => {
      await rejectsAt(make({ connectTimeoutMs: 8_000 }), 8_000);
    });

    it('5 s with neither', async () => {
      await rejectsAt(make(), 10_000);
    });

    it('a value outside 1 s .. 30 s is clamped', async () => {
      await rejectsAt(make({ session: { ...SESSION, reconnectPolicy: { connectTimeoutMs: 10 } } }), 1_000);
    });

    it('SttResource.socket(session) forwards the served policy', async () => {
      const stt = new SttResource(new Transport({ baseUrl: 'http://localhost:8868', fetch: vi.fn<typeof fetch>() }));
      const socket = stt.socket({
        ...SESSION,
        status: 'active',
        maxConcurrent: 5,
        currentActive: 1,
        sessionEpochMs: 1,
        reconnectPolicy: { maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 60_000, connectTimeoutMs: 3_000 },
      });
      await rejectsAt(socket, 3_000);
    });
  });
});
