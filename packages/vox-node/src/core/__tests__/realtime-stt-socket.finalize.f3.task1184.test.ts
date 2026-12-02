/**
 * TASK-1184 W8 F3 (lab E-19 F-19.5, W1) — `finalize()` waits for the terminal marker for as long as
 * the platform says a finalize may take, and a resume skipping a superseded partial's seq is not loss.
 *
 * E-19: in every dropfin session and 2 base sessions `finalize()` gave up on its fixed 5 s wait (the
 * probe then waited 5 s more in `waitForClosed`), and 1–3 messages, often the tail final, arrived
 * afterwards. The gateway now serves the bound on `ready.finalizeTimeoutMs`, derived from STT's own
 * governed drain bound; this socket waits that long for `status: closed`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const controls = (ws: FakeWebSocket) =>
  ws.sent.filter((d): d is string => typeof d === 'string').map((d) => (JSON.parse(d) as { type: string }).type);

describe('RealtimeSttSocket — TASK-1184 W8 F3: finalize waits for the terminal marker', () => {
  const make = () =>
    new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>(() => {}) : Promise.resolve()),
      refreshTicket: vi.fn(async () => ({ ticket: `tkt-${FakeWebSocket.instances.length + 1}`, ticketExpiresAt: 9_000_000_000_000 })),
      resumeDelayMs: 500,
    });

  const connect = async (socket: RealtimeSttSocket, ready: Record<string, unknown> = {}) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0, ...ready }));
    return ws;
  };

  const settledFlag = (promise: Promise<unknown>) => {
    const state = { settled: false };
    void promise.then(() => {
      state.settled = true;
    });
    return state;
  };

  beforeEach(() => {
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits the SERVED finalizeTimeoutMs, not its 5 s fallback, and resolves on closed after the tail', async () => {
    vi.useFakeTimers();
    const socket = make();
    const ws = await connect(socket, { finalizeTimeoutMs: 70_000 });
    const tail: string[] = [];
    let resolvedBeforeTail = false;
    const finalized = socket.finalize();
    const state = settledFlag(finalized);
    socket.on('transcript', (t) => {
      if (state.settled) resolvedBeforeTail = true;
      tail.push(String((t as { text?: string }).text));
    });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.settled).toBe(false);

    ws.emitMessage(JSON.stringify({ type: 'transcript', seq: 1, text: 'the tail', isFinal: true }));
    ws.emitMessage(JSON.stringify({ type: 'status', status: 'closed' }));
    await finalized;
    expect(tail).toEqual(['the tail']);
    expect(resolvedBeforeTail).toBe(false);
  });

  it('still gives up at the served bound (resolves, never rejects)', async () => {
    vi.useFakeTimers();
    const socket = make();
    await connect(socket, { finalizeTimeoutMs: 20_000 });
    const state = settledFlag(socket.finalize());
    await vi.advanceTimersByTimeAsync(19_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(state.settled).toBe(true);
  });

  it('an explicit timeout argument wins over the served one', async () => {
    vi.useFakeTimers();
    const socket = make();
    await connect(socket, { finalizeTimeoutMs: 70_000 });
    const state = settledFlag(socket.finalize(1_000));
    await vi.advanceTimersByTimeAsync(1_001);
    expect(state.settled).toBe(true);
  });

  it('a gateway that serves no bound keeps the 5 s fallback', async () => {
    vi.useFakeTimers();
    const socket = make();
    await connect(socket);
    const state = settledFlag(socket.finalize());
    await vi.advanceTimersByTimeAsync(5_001);
    expect(state.settled).toBe(true);
  });

  it('a drop DURING finalize does not end it: the resumed socket re-sends stop and finalize resolves on its closed', async () => {
    const socket = make();
    const first = await connect(socket, { finalizeTimeoutMs: 70_000 });
    const finalized = socket.finalize();
    const state = settledFlag(finalized);
    expect(controls(first)).toEqual(['stop']);

    // The transport drops before the gateway answered (the stop may never have reached it).
    first.emitClose(1006);
    await flush();
    expect(state.settled).toBe(false);

    const second = FakeWebSocket.instances.at(-1)!;
    expect(second).not.toBe(first);
    second.emitOpen();
    await flush();
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0, finalizeTimeoutMs: 70_000 }));
    await flush();
    expect(controls(second)).toEqual(['resume', 'stop']);
    expect(state.settled).toBe(false);

    second.emitMessage(JSON.stringify({ type: 'resumed', sessionId: 'sess-1', fromSeq: 1 }));
    second.emitMessage(JSON.stringify({ type: 'transcript', seq: 1, text: 'the tail', isFinal: true }));
    second.emitMessage(JSON.stringify({ type: 'status', status: 'closed' }));
    await finalized;
  });

  it('a resume replay that skips a superseded partial seq is delivered without an error (by design, not loss)', async () => {
    const socket = make();
    const errors: unknown[] = [];
    const gaps: unknown[] = [];
    const got: number[] = [];
    socket.on('error', (e) => errors.push(e));
    socket.on('gap', (g) => gaps.push(g));
    socket.on('transcript', (t) => got.push(Number((t as { seq?: number }).seq)));
    const first = await connect(socket);
    first.emitMessage(JSON.stringify({ type: 'transcript', seq: 27, text: 'a', isFinal: false, utteranceIndex: 9 }));

    first.emitClose(1006);
    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    second.emitOpen();
    await flush();
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 30, audioAckSeq: 0 }));
    await flush();
    // seq 28 was a partial the replay dropped (superseded by the final at 29): the wire jumps 27 → 29.
    second.emitMessage(JSON.stringify({ type: 'resumed', sessionId: 'sess-1', fromSeq: 28 }));
    second.emitMessage(JSON.stringify({ type: 'transcript', seq: 29, text: 'a b', isFinal: true, utteranceIndex: 9 }));

    expect(got).toEqual([27, 29]);
    expect(socket.lastSeq).toBe(29);
    expect(errors).toEqual([]);
    expect(gaps).toEqual([]);
  });
});
