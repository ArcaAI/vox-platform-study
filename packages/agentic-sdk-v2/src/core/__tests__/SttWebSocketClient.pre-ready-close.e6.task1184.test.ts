/**
 * TASK-1184 W10a (lab E-6, F-E6-4) — audio captured before a FIRST `ready` survives a socket that
 * closes before `ready`.
 *
 * E-6: the stream of 49–55 sessions per case started at seq 2 or later, and the cumulative ack
 * covered the missing head. The first socket was refused 1013 before `ready` (the gateway's ticket
 * store was down). Frames captured meanwhile were held for the handshake but — `ready` not having
 * said yet that the gateway acks audio — never joined the replay ring; the resume's `ready` switched
 * acks on, the handshake announced `audioFromSeq = audioSeq + 1` and the held frames were dropped.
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

describe('SttWebSocketClient — TASK-1184 W10a F-E6-4: a pre-`ready` close keeps the held head for the resume', () => {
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

  it('frame 1 before the first `ready`, close 1013 before `ready`, resume → audioFromSeq 1 and frame 1 replayed', async () => {
    void client.connect(URL_).catch(() => {});
    last().open();
    client.sendAudioFrame(frame(1)); // captured before the gateway said `ready`
    last().close(1013, JSON.stringify({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 1 }));
    await vi.advanceTimersByTimeAsync(5_000);
    const ws = last();
    expect(sockets.length).toBeGreaterThan(1);
    ws.open();
    ws.message({ type: 'ready', sessionId: 'sess-z', fromSeq: 1, audioAckSeq: 0 });
    client.sendAudioFrame(frame(2));

    expect(json(ws).find((m) => m.type === 'resume')).toMatchObject({ audioFromSeq: 1 });
    expect(wire(ws)).toEqual(['resume', 1, 2]);
  });
});
