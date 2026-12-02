/**
 * TASK-1184 W2d (E-4 §6.1 part 1) — no audio frame precedes the resume handshake.
 *
 * On a reconnect the socket is usable from `onopen`, but the `{type:'resume', audioFromSeq}`
 * handshake waits for `ready`. A frame the capture loop sent in between went out FIRST, and the
 * gateway numbered it blind (E-4 lost acked audio that way). Such a frame is now held, stays in the
 * replay ring, and goes out after the handshake, in seq order, exactly once.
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
  constructor(url: string) {
    this.url = url;
  }
  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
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

/** The first byte of each binary frame sent — the tests stamp each frame's identity there. */
const binaryIds = (ws: MockWebSocket): number[] =>
  ws.sent.filter((d) => typeof d !== 'string').map((d) => new Uint8Array(ArrayBuffer.isView(d) ? d.buffer : (d as ArrayBuffer))[0]!);
const json = (ws: MockWebSocket) => ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
const frame = (id: number, bytes = 320) => {
  const a = new Int16Array(bytes / 2);
  new Uint8Array(a.buffer)[0] = id;
  return a;
};

const URL_ = 'wss://example.com/ws?sessionId=sess-z&tenantId=t1&ticket=t0';

/** Outbound frames in order: 'resume' for the handshake, the frame id for audio. */
const wire = (ws: MockWebSocket) =>
  ws.sent
    .map((d) =>
      typeof d === 'string' ? (JSON.parse(d) as { type: string }).type : new Uint8Array(ArrayBuffer.isView(d) ? d.buffer : (d as ArrayBuffer))[0]!,
    )
    .filter((x) => x === 'resume' || typeof x === 'number');

describe('SttWebSocketClient — TASK-1184 W2d: resume handshake before any audio', () => {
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
    vi.spyOn(Math, 'random').mockReturnValue(0);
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

  const open = async (audioAckSeq: number | undefined = 0) => {
    const p = client.connect(URL_);
    last().open();
    last().message({ type: 'ready', sessionId: 'sess-z', fromSeq: 1, ...(audioAckSeq !== undefined ? { audioAckSeq } : {}) });
    await p;
  };

  it('a frame sent between onopen and `ready` goes out after the handshake, never before it', async () => {
    await open();
    client.sendAudioFrame(frame(1));
    client.sendAudioFrame(frame(2));
    last().message({ type: 'audio_ack', seq: 1 });

    last().close(1013, JSON.stringify({ code: 'AUDIO_BACKPRESSURE', retryAfterSeconds: 1 }));
    await vi.advanceTimersByTimeAsync(5_000);
    const ws = last();
    ws.open();
    client.sendAudioFrame(frame(3)); // the capture loop: socket open, handshake not out yet
    ws.message({ type: 'ready', sessionId: 'sess-z', fromSeq: 1, audioAckSeq: 1 });
    client.sendAudioFrame(frame(4));

    expect(wire(ws)).toEqual(['resume', 2, 3, 4]);
    expect(json(ws).find((m) => m.type === 'resume')).toMatchObject({ audioFromSeq: 2 });
  });

  it('an older gateway (no `audioAckSeq`) still gets the frames held during the handshake, after it', async () => {
    await open(undefined);
    client.sendAudioFrame(frame(1));
    last().close(1006);
    await vi.advanceTimersByTimeAsync(5_000);
    const ws = last();
    ws.open();
    client.sendAudioFrame(frame(2));
    ws.message({ type: 'ready', sessionId: 'sess-z', fromSeq: 1 });

    expect(wire(ws)).toEqual(['resume', 2]);
  });
});
