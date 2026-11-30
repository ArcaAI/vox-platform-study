/**
 * TASK-1184 W8 F3 (lab E-19 F-19.5) — the stop-drain waits for `status: closed` for as long as the
 * platform says a finalize may take.
 *
 * The gateway serves that bound on `ready.finalizeTimeoutMs`, derived from STT's governed finalize
 * drain bound (60 s by default, so 70 s served). The drain's fixed 45 s ceiling was shorter than the
 * finalize the platform is allowed to run, so a slow tail ended the drain before its final arrived.
 * Precedence: a per-call ceiling, then a constructor `drain.timeoutMs`, then the served bound, then 45 s.
 * Also pinned: a seq gap after a resume (a superseded partial the replay skipped) is not an error.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SttWebSocketClient } from '../SttWebSocketClient';
import { createMockLogger } from '../../__tests__/setup';

describe('SttWebSocketClient.stopAndDrain — TASK-1184 W8 F3: the served finalize bound', () => {
  let sockets: MockSocket[];

  class MockSocket {
    static readonly OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    onmessage: ((ev: { data: string }) => void) | null = null;
    onopen: (() => void) | null = null;
    onclose: ((ev: unknown) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    constructor() {
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    send(data: string) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
    }
    emit(payload: unknown) {
      this.onmessage?.({ data: JSON.stringify(payload) });
    }
  }

  beforeEach(() => {
    sockets = [];
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', Object.assign(MockSocket, { OPEN: 1, CONNECTING: 0, CLOSING: 2, CLOSED: 3 }) as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function connected(ready: Record<string, unknown> | null, drain?: { timeoutMs?: number }) {
    const client = new SttWebSocketClient(createMockLogger(), undefined, undefined, undefined, drain);
    const opening = client.connect('wss://api.test/ws/stt/stream?sessionId=s1&ticket=t1&tenantId=t-1');
    await vi.advanceTimersByTimeAsync(0);
    if (ready) sockets[0]!.emit({ type: 'ready', sessionId: 's1', fromSeq: 1, audioAckSeq: 0, ...ready });
    await vi.advanceTimersByTimeAsync(0);
    await opening;
    return { client, socket: sockets[0]! };
  }

  const track = (promise: Promise<unknown>) => {
    const state = { settled: false };
    void promise.then(() => {
      state.settled = true;
    });
    return state;
  };

  it('waits past the fixed 45 s ceiling when the gateway serves a longer bound, and ends on closed', async () => {
    const { client, socket } = await connected({ finalizeTimeoutMs: 70_000 });
    const drain = client.stopAndDrain();
    const state = track(drain);

    await vi.advanceTimersByTimeAsync(50_000);
    expect(state.settled).toBe(false);

    socket.emit({ type: 'transcript', seq: 1, text: 'the tail', isFinal: true });
    socket.emit({ type: 'status', status: 'closed' });
    await vi.advanceTimersByTimeAsync(0);
    await drain;
  });

  it('gives up at the served bound', async () => {
    const { client } = await connected({ finalizeTimeoutMs: 70_000 });
    const state = track(client.stopAndDrain());
    await vi.advanceTimersByTimeAsync(69_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(state.settled).toBe(true);
  });

  it('a per-call ceiling wins over the served bound', async () => {
    const { client } = await connected({ finalizeTimeoutMs: 70_000 });
    const state = track(client.stopAndDrain(1_000));
    await vi.advanceTimersByTimeAsync(1_001);
    expect(state.settled).toBe(true);
  });

  it('a constructor drain.timeoutMs wins over the served bound', async () => {
    const { client } = await connected({ finalizeTimeoutMs: 70_000 }, { timeoutMs: 2_000 });
    const state = track(client.stopAndDrain());
    await vi.advanceTimersByTimeAsync(2_001);
    expect(state.settled).toBe(true);
  });

  it('a gateway that serves no bound keeps the 45 s default', async () => {
    const { client } = await connected({});
    const state = track(client.stopAndDrain());
    await vi.advanceTimersByTimeAsync(SttWebSocketClient.DEFAULT_DRAIN_TIMEOUT_MS + 1);
    expect(state.settled).toBe(true);
  });

  it('a transcript seq gap (a superseded partial the resume replay skipped) is delivered, not treated as loss', async () => {
    const { client, socket } = await connected({});
    const got: Array<number | undefined> = [];
    client.onTranscript((t) => got.push((t as { seq?: number }).seq));
    socket.emit({ type: 'transcript', seq: 27, text: 'a', isFinal: false, utteranceIndex: 9 });
    socket.emit({ type: 'resumed', sessionId: 's1', fromSeq: 28 });
    socket.emit({ type: 'transcript', seq: 29, text: 'a b', isFinal: true, utteranceIndex: 9 });
    expect(got).toEqual([27, 29]);
  });
});
