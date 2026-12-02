/**
 * TASK-1184 W8 E4 (lab E-18 §12.7, caveat #89) — audio sent on a FIRST connect before the gateway's
 * `ready` is held, then sent in order once `ready` arrives (or the grace window ends).
 *
 * The gateway attaches its message handler only after its async handshake and then says `ready`; a
 * binary frame that arrives earlier is discarded uncounted, so the gateway numbers every later frame
 * one lower than the client. Its acks stop one short of the client's last frame, which stays unacked,
 * and 10 s into any quiet spell the ack-stall window closes the socket 4504 with nothing wrong.
 * `connect()` resolves on `open`, and a caller streams from there.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const bytesOf = (d: string | ArrayBufferLike | ArrayBufferView) =>
  ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d as ArrayBuffer);
const binaryIds = (ws: MockWebSocket): number[] =>
  ws.sent
    .filter((d) => typeof d !== 'string')
    .map((d) => {
      const b = bytesOf(d);
      return b[0]! | (b[1]! << 8);
    });
// 80 ms of 16 kHz mono PCM16, as the lab probe sends.
const frame = (id: number) => {
  const a = new Int16Array(1_280);
  const b = new Uint8Array(a.buffer);
  b[0] = id & 0xff;
  b[1] = id >> 8;
  return a;
};

const URL_ = 'wss://example.com/ws?sessionId=sess-s&tenantId=t1&ticket=t0';

describe('SttWebSocketClient — TASK-1184 W8 E4 first-connect audio waits for `ready`', () => {
  let client: SttWebSocketClient;

  beforeEach(() => {
    sockets = [];
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = class extends MockWebSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    };
    vi.useFakeTimers();
    client = new SttWebSocketClient(createMockLogger(), {
      enabled: true,
      baseDelayMs: 100,
      maxDelayMs: 1000,
      refreshTicket: vi.fn(async () => `t${sockets.length}`),
    });
  });

  afterEach(() => {
    client.disconnect();
    globalThis.WebSocket = originalWebSocket;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('lab sequence: a frame sent before `ready`, 251 frames, then a 25 s idle hold → the gateway acks the last frame, no 4504', async () => {
    const p = client.connect(URL_);
    const ws = last();
    ws.open();
    await p;
    // Like the real gateway: a binary frame before `ready` is dropped uncounted; afterwards each frame
    // is numbered by arrival and acked on the next tick.
    let gatewayReady = false;
    let gatewayCount = 0;
    const send = ws.send.bind(ws);
    ws.send = (data) => {
      send(data);
      if (typeof data !== 'string' && gatewayReady) gatewayCount++;
      // TASK-1184 OD-W7-60 — like the real gateway, answer the idle ping the 25 s hold earns.
      if (data === JSON.stringify({ type: 'ping' })) ws.message({ type: 'pong' });
    };

    client.sendAudioFrame(frame(1));
    await vi.advanceTimersByTimeAsync(40);
    gatewayReady = true;
    ws.message({ type: 'ready', sessionId: 'sess-s', fromSeq: 1, audioAckSeq: 0 });
    for (let n = 2; n <= 251; n++) {
      await vi.advanceTimersByTimeAsync(80);
      client.sendAudioFrame(frame(n));
      if (n % 3 === 0) ws.message({ type: 'audio_ack', seq: gatewayCount });
    }
    await vi.advanceTimersByTimeAsync(200);
    ws.message({ type: 'audio_ack', seq: gatewayCount });

    await vi.advanceTimersByTimeAsync(25_000);
    expect(gatewayCount).toBe(251);
    expect(ws.closedWith).toBeNull();
    expect(sockets).toHaveLength(1);
  });

  it('holds frames sent between `open` and `ready`, then sends them in seq order ahead of new audio', async () => {
    const p = client.connect(URL_);
    last().open();
    await p;
    client.sendAudioFrame(frame(1));
    client.sendAudioFrame(frame(2));
    expect(binaryIds(last())).toEqual([]);

    last().message({ type: 'ready', sessionId: 'sess-s', fromSeq: 1, audioAckSeq: 0 });
    client.sendAudioFrame(frame(3));
    expect(binaryIds(last())).toEqual([1, 2, 3]);
    // The held frames are acked like any other: an ack for 3 leaves nothing to replay.
    last().message({ type: 'audio_ack', seq: 2 });
    await vi.advanceTimersByTimeAsync(9_000);
    last().message({ type: 'audio_ack', seq: 3 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(last().closedWith).toBeNull();
  });

  it('an older gateway that never says `ready`: the held frames go out when the grace window ends', async () => {
    const p = client.connect(URL_);
    last().open();
    await p;
    client.sendAudioFrame(frame(1));
    expect(binaryIds(last())).toEqual([]);
    await vi.advanceTimersByTimeAsync(SttWebSocketClient.DEFAULT_READY_GRACE_MS);
    expect(binaryIds(last())).toEqual([1]);
    client.sendAudioFrame(frame(2));
    expect(binaryIds(last())).toEqual([1, 2]);
  });
});
