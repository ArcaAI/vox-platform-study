/**
 * TASK-1184 W8 E1 (OD-W7-34, 2026-11-22) — the ack-stall liveness timeout.
 *
 * Lab E-18: the VM under one gateway pod was powered off. The clients' sockets end at Traefik, which
 * stayed up, so no close and no error ever arrived; every session froze and its acked audio expired.
 * While the gateway acks audio and at least one sent frame is unacked, a client that hears NOTHING
 * for `ackStallTimeoutMs` closes the socket itself (4504 `ACK_STALL`) and runs the ordinary reconnect
 * + resume path, replaying the unacked frames.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STT_ACK_STALL_TIMEOUT_MS, STT_ACK_STALL_CLOSE_CODE } from '@arcaai/types';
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

const binaryIds = (ws: MockWebSocket): number[] =>
  ws.sent.filter((d) => typeof d !== 'string').map((d) => new Uint8Array(ArrayBuffer.isView(d) ? d.buffer : (d as ArrayBuffer))[0]!);
const json = (ws: MockWebSocket) => ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
const frame = (id: number, bytes = 320) => {
  const a = new Int16Array(bytes / 2);
  new Uint8Array(a.buffer)[0] = id;
  return a;
};

const URL_ = 'wss://example.com/ws?sessionId=sess-s&tenantId=t1&ticket=t0';
const POLICY = { maxAttempts: 5, baseDelayMs: 250, maxDelayMs: 1_000, resumeGraceMs: 60_000 };

describe('SttWebSocketClient — TASK-1184 W8 E1 ack-stall liveness timeout', () => {
  let client: SttWebSocketClient;
  let logger: ReturnType<typeof createMockLogger>;
  let onReconnect: ReturnType<typeof vi.fn<(attempt: number) => void>>;
  let onDisconnect: ReturnType<typeof vi.fn<() => void>>;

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
    logger = createMockLogger();
    client = new SttWebSocketClient(logger, {
      enabled: true,
      baseDelayMs: 100,
      maxDelayMs: 1000,
      refreshTicket: vi.fn(async () => `t${sockets.length}`),
    });
    onReconnect = vi.fn<(attempt: number) => void>();
    onDisconnect = vi.fn<() => void>();
    client.onReconnect(onReconnect);
    client.onDisconnect(onDisconnect);
  });

  afterEach(() => {
    client.disconnect();
    globalThis.WebSocket = originalWebSocket;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Open a connection whose gateway acks audio (`ready.audioAckSeq`). */
  const open = async (audioAckSeq: number | 'none' = 0) => {
    const p = client.connect(URL_);
    last().open();
    last().message({ type: 'ready', sessionId: 'sess-s', fromSeq: 1, ...(audioAckSeq !== 'none' ? { audioAckSeq } : {}) });
    await p;
  };

  it('the default timeout is 10 s', () => {
    expect(DEFAULT_STT_ACK_STALL_TIMEOUT_MS).toBe(10_000);
  });

  it('(a) unacked audio + no inbound frame for the timeout → close 4504, reconnect, resume replaying the unacked frames', async () => {
    await open();
    for (let i = 1; i <= 3; i++) client.sendAudioFrame(frame(i));
    last().message({ type: 'audio_ack', seq: 1 });
    const dead = last();

    await vi.advanceTimersByTimeAsync(DEFAULT_STT_ACK_STALL_TIMEOUT_MS - 1);
    expect(dead.closedWith).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(dead.closedWith).toEqual({ code: STT_ACK_STALL_CLOSE_CODE, reason: 'ACK_STALL' });
    expect(STT_ACK_STALL_CLOSE_CODE).toBe(4504);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('ack'), expect.objectContaining({ operation: 'ackStall' }));
    // The unacked frames stay in the replay ring for the resume.
    expect(client.getUnackedAudioFrameCount()).toBe(2);

    // The SAME reconnect path as an abnormal close: backoff, fresh ticket, new socket.
    await vi.advanceTimersByTimeAsync(100);
    expect(onReconnect).toHaveBeenCalledWith(1);
    expect(sockets).toHaveLength(2);
    last().open();
    last().message({ type: 'ready', sessionId: 'sess-s', fromSeq: 1, audioAckSeq: 1 });
    expect(json(last()).find((m) => m.type === 'resume')).toMatchObject({ type: 'resume', sessionId: 'sess-s', audioFromSeq: 2 });
    expect(binaryIds(last())).toEqual([2, 3]);
  });

  it('(b) acks that keep arriving never trip it', async () => {
    await open();
    for (let i = 1; i <= 60; i++) {
      client.sendAudioFrame(frame(i));
      await vi.advanceTimersByTimeAsync(500);
      last().message({ type: 'audio_ack', seq: i });
    }
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closedWith).toBeNull();
  });

  // OD-W7-60 — a SILENT connection is now probed by the idle ping (its own suite); here the gateway
  // is live and answers it, so what is pinned is that nothing unacked never trips the ack window itself.
  it('(c) nothing unacked (all acked, or capture paused) never trips it, however long', async () => {
    await open();
    answerPings(last());
    client.sendAudioFrame(frame(1));
    last().message({ type: 'audio_ack', seq: 1 });
    client.pause();
    client.sendAudioFrame(frame(2)); // not sent while paused
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closedWith).toBeNull();
  });

  it('is not armed on a gateway that does not ack audio', async () => {
    await open('none');
    answerPings(last()); // OD-W7-60 — a live gateway answers the idle ping
    client.sendAudioFrame(frame(1));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets[0]!.closedWith).toBeNull();
  });

  it('(d) any inbound non-ack frame resets the timer', async () => {
    await open();
    client.sendAudioFrame(frame(1));
    await vi.advanceTimersByTimeAsync(9_000);
    last().message({ type: 'transcript', text: 'hello', startTime: 0, endTime: 1, isFinal: false });
    await vi.advanceTimersByTimeAsync(9_000);
    last().message({ type: 'status', status: 'active', sessionId: 'sess-s' });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(sockets[0]!.closedWith).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets[0]!.closedWith?.code).toBe(STT_ACK_STALL_CLOSE_CODE);
  });

  it('(e) disconnect() clears the timer', async () => {
    await open();
    client.sendAudioFrame(frame(1));
    client.disconnect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closedWith?.code).toBe(1000);
    expect(onReconnect).not.toHaveBeenCalled();
  });

  it('(e) stopAndDrain() clears the timer — a slow drain is not cut short by a stall close', async () => {
    client.applyReconnectPolicy({ ...POLICY, ackStallTimeoutMs: 2_000 });
    await open();
    client.sendAudioFrame(frame(1));
    const drained = client.stopAndDrain(30_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sockets[0]!.closedWith).toBeNull();
    last().message({ type: 'status', status: 'closed', sessionId: 'sess-s' });
    await drained;
    expect(sockets[0]!.closedWith?.code).toBe(1000);
    expect(onReconnect).not.toHaveBeenCalled();
  });

  describe('the served policy', () => {
    it('applyReconnectPolicy adopts a served ackStallTimeoutMs', async () => {
      client.applyReconnectPolicy({ ...POLICY, ackStallTimeoutMs: 3_000 });
      await open();
      client.sendAudioFrame(frame(1));
      await vi.advanceTimersByTimeAsync(3_000);
      expect(sockets[0]!.closedWith?.code).toBe(STT_ACK_STALL_CLOSE_CODE);
    });

    it('clamps a served value into 2 s .. 60 s', async () => {
      client.applyReconnectPolicy({ ...POLICY, ackStallTimeoutMs: 10 });
      await open();
      client.sendAudioFrame(frame(1));
      await vi.advanceTimersByTimeAsync(1_999);
      expect(sockets[0]!.closedWith).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets[0]!.closedWith?.code).toBe(STT_ACK_STALL_CLOSE_CODE);
    });

    it('a policy from a gateway that predates the field keeps the 10 s default', async () => {
      client.applyReconnectPolicy(POLICY);
      await open();
      client.sendAudioFrame(frame(1));
      await vi.advanceTimersByTimeAsync(9_999);
      expect(sockets[0]!.closedWith).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets[0]!.closedWith?.code).toBe(STT_ACK_STALL_CLOSE_CODE);
    });
  });
});
