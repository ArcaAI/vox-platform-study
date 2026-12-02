/**
 * TASK-1184 W8 E2 (OD-W7-37, 2026-11-23) — the connect/handshake timeout.
 *
 * Lab E-18 node repeat: Traefik proxied each WebSocket upgrade to a powered-off pod and failed it
 * only at its own 30 s dial timeout, so reconnects landed at +11, +40 and +70 s — past the 30 s
 * replay ring. Every connect attempt (first connect and every reconnect) now has a deadline: a socket
 * that has not delivered the gateway's `ready` within `connectTimeoutMs` of being created is closed
 * locally (4408 `CONNECT_TIMEOUT`), its late events are ignored, and the attempt counts as failed in
 * the EXISTING reconnect/backoff loop. Served as `reconnectPolicy.connectTimeoutMs`; default 10 s.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STT_CONNECT_TIMEOUT_MS, STT_CONNECT_TIMEOUT_CLOSE_CODE } from '@arcaai/types';
import { SttWebSocketClient } from '../SttWebSocketClient';
import { createMockLogger } from '../../__tests__/setup';

class MockWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  url: string;
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  binaryType: BinaryType = 'blob';
  bufferedAmount = 0;
  sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  closedWith: { code?: number; reason?: string } | null = null;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code: code ?? 1000, reason: reason ?? '' }));
  }
  open(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }
  message(payload: Record<string, unknown>): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }));
  }
  /** The server (or the proxy) closes the socket. */
  drop(code = 1006): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code, reason: '' }));
  }
}

const originalWebSocket = globalThis.WebSocket;
let sockets: MockWebSocket[] = [];
const last = () => sockets[sockets.length - 1]!;
/** TASK-1184 OD-W7-60 — a LIVE gateway answers the client's idle ping (sent after 15 s of silence) with a pong. */
const answerPings = (ws: MockWebSocket) => {
  const send = ws.send.bind(ws);
  ws.send = (data) => {
    send(data);
    if (data === JSON.stringify({ type: 'ping' })) ws.message({ type: 'pong' });
  };
};
const json = (ws: MockWebSocket) => ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);

const URL_ = 'wss://example.com/ws?sessionId=sess-c&tenantId=t1&ticket=t0';
const POLICY = { maxAttempts: 5, baseDelayMs: 250, maxDelayMs: 1_000, resumeGraceMs: 60_000 };
const READY = { type: 'ready', sessionId: 'sess-c', fromSeq: 1, audioAckSeq: 0 };

describe('SttWebSocketClient — TASK-1184 W8 E2 connect/handshake timeout', () => {
  let client: SttWebSocketClient;
  let onReconnect: ReturnType<typeof vi.fn<(attempt: number) => void>>;
  let onDisconnect: ReturnType<typeof vi.fn<() => void>>;
  let onReconnectFailed: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    sockets = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = class extends MockWebSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    };
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    client = new SttWebSocketClient(createMockLogger(), {
      enabled: true,
      baseDelayMs: 100,
      maxDelayMs: 1000,
      refreshTicket: vi.fn(async () => `t${sockets.length}`),
    });
    onReconnect = vi.fn<(attempt: number) => void>();
    onDisconnect = vi.fn<() => void>();
    onReconnectFailed = vi.fn<() => void>();
    client.onReconnect(onReconnect);
    client.onDisconnect(onDisconnect);
    client.onReconnectFailed(onReconnectFailed);
  });

  afterEach(() => {
    client.disconnect();
    globalThis.WebSocket = originalWebSocket;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const openReady = async () => {
    const p = client.connect(URL_);
    last().open();
    last().message(READY);
    await p;
  };

  /** Drop the live socket and let the backoff timer create the next attempt's socket. */
  const dropAndReach = async (delayMs: number) => {
    last().drop();
    await vi.advanceTimersByTimeAsync(delayMs);
    return last();
  };

  it('the default is 10 s', () => {
    expect(DEFAULT_STT_CONNECT_TIMEOUT_MS).toBe(10_000);
    expect(STT_CONNECT_TIMEOUT_CLOSE_CODE).toBe(4408);
  });

  describe('(a) an attempt with no `ready` is abandoned at connectTimeoutMs', () => {
    it('a first connect whose upgrade never opens rejects at 10 s, like a refused connect', async () => {
      const outcome = client.connect(URL_).then(
        () => 'resolved',
        (error: Error) => error.message,
      );
      await vi.advanceTimersByTimeAsync(9_999);
      expect(last().closedWith).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(last().closedWith).toEqual({ code: STT_CONNECT_TIMEOUT_CLOSE_CODE, reason: 'CONNECT_TIMEOUT' });
      expect(await outcome).toMatch(/timed out after 10000ms/);
      expect(client.isConnected()).toBe(false);
      expect(onReconnect).not.toHaveBeenCalled();
    });

    it('a reconnect whose upgrade never opens is abandoned, and the next attempt follows the existing backoff', async () => {
      await openReady();
      const stuck = await dropAndReach(100);
      expect(onReconnect).toHaveBeenCalledWith(1);
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(stuck.closedWith).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(stuck.closedWith?.code).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      // Attempt 2 of the SAME episode, on the exponential backoff (100 → 200 ms).
      expect(onReconnect).toHaveBeenLastCalledWith(2);
      await vi.advanceTimersByTimeAsync(199);
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(3);
      last().open();
      last().message(READY);
      expect(json(last()).find((m) => m.type === 'resume')).toMatchObject({ type: 'resume', sessionId: 'sess-c' });
      expect(client.isConnected()).toBe(true);
    });

    it('a reconnect that opens but never sends `ready` is abandoned too, and counts as a failed attempt', async () => {
      await openReady();
      const silent = await dropAndReach(100);
      silent.open();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(silent.closedWith?.code).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      expect(onReconnect).toHaveBeenLastCalledWith(2);
      expect(client.getReconnectAttempts()).toBe(2);
    });

    it('a first connect that opens but never sends `ready` is abandoned and reconnected', async () => {
      const p = client.connect(URL_);
      const ws = last();
      ws.open();
      await p;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(ws.closedWith?.code).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      expect(onDisconnect).toHaveBeenCalledTimes(1);
      expect(onReconnect).toHaveBeenCalledWith(1);
    });

    it('timed-out attempts spend the reconnect budget: onReconnectFailed once it is gone', async () => {
      client.applyReconnectPolicy({ ...POLICY, maxAttempts: 2, baseDelayMs: 250 });
      await openReady();
      last().drop();
      await vi.advanceTimersByTimeAsync(250 + 10_000);
      await vi.advanceTimersByTimeAsync(500 + 10_000);
      expect(sockets).toHaveLength(3);
      expect(onReconnectFailed).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(3);
    });

    it('`ready` within the deadline disarms it', async () => {
      await openReady();
      answerPings(last()); // OD-W7-60 — a live gateway answers the idle ping
      await vi.advanceTimersByTimeAsync(60_000);
      expect(last().closedWith).toBeNull();
      expect(client.isConnected()).toBe(true);
    });

    it('disconnect() during the connect window disarms it', async () => {
      const p = client.connect(URL_);
      last().open();
      await p;
      client.disconnect();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(1);
      expect(sockets[0]!.closedWith?.code).toBe(1000);
      expect(onReconnect).not.toHaveBeenCalled();
    });
  });

  describe('(b) late events from an abandoned socket are ignored', () => {
    it('a late `open` / `ready` after the deadline does not attach the socket', async () => {
      const outcome = client.connect(URL_).catch(() => 'rejected');
      const ws = last();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await outcome).toBe('rejected');
      ws.open();
      ws.message(READY);
      expect(client.isConnected()).toBe(false);
      expect(client.getReady()).toBeNull();
    });

    it('a late `ready` or transcript from a socket abandoned after open stays silent', async () => {
      const onTranscript = vi.fn();
      client.onTranscript(onTranscript);
      const p = client.connect(URL_);
      const ws = last();
      ws.open();
      await p;
      await vi.advanceTimersByTimeAsync(10_000);
      ws.message(READY);
      ws.message({ type: 'transcript', text: 'late', startTime: 0, endTime: 1, isFinal: true, seq: 1 });
      ws.drop();
      expect(onTranscript).not.toHaveBeenCalled();
      expect(client.getReady()).toBeNull();
      expect(onDisconnect).toHaveBeenCalledTimes(1);
    });
  });

  describe('the served policy', () => {
    const rejectsAt = async (ms: number) => {
      const outcome = client.connect(URL_).catch(() => 'rejected');
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(last().closedWith).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(last().closedWith?.code).toBe(STT_CONNECT_TIMEOUT_CLOSE_CODE);
      expect(await outcome).toBe('rejected');
    };

    it('applyReconnectPolicy adopts a served connectTimeoutMs', async () => {
      client.applyReconnectPolicy({ ...POLICY, connectTimeoutMs: 2_000 });
      await rejectsAt(2_000);
    });

    it('clamps a served value into 1 s .. 30 s', async () => {
      client.applyReconnectPolicy({ ...POLICY, connectTimeoutMs: 10 });
      await rejectsAt(1_000);
    });

    it('a policy from a gateway that predates the field keeps the 10 s default', async () => {
      client.applyReconnectPolicy(POLICY);
      await rejectsAt(10_000);
    });

    it('an explicit connect `timeoutMs` still wins for that call', async () => {
      client.applyReconnectPolicy({ ...POLICY, connectTimeoutMs: 2_000 });
      const outcome = client.connect(URL_, { timeoutMs: 7_000 }).catch(() => 'rejected');
      await vi.advanceTimersByTimeAsync(6_999);
      expect(last().closedWith).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toBe('rejected');
    });
  });
});
