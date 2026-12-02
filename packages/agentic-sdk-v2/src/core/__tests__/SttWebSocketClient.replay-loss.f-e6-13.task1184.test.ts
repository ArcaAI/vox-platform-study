/**
 * TASK-1184 F-E6-13 (lab E-6 r8) — a resume must never let a cumulative ack cover audio this client
 * already dropped. The browser twin of `realtime-stt-socket.replay-loss.f-e6-13.task1184.test.ts`.
 *
 * The ring drops unacked frames when it overflows (and when a `resume_failed` says the session is
 * gone). A resume that then numbers its replay from the ring's head (`audioFromSeq` above
 * `lastAudioAckSeq + 1`) makes the gateway skip the hole, and its next ack marks it stored. Such a
 * resume is now refused: no `resume` frame, an `AUDIO_REPLAY_LOST` error, the terminal
 * `onReconnectFailed`. When `ready.audioAckSeq` shows the dropped frames durable, it goes ahead.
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
  closeCode: number | undefined;
  sent: Array<string | ArrayBufferLike | ArrayBufferView> = [];
  constructor(url: string) {
    this.url = url;
  }
  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    this.sent.push(data);
  }
  close(code?: number, reason?: string): void {
    this.readyState = MockWebSocket.CLOSED;
    this.closeCode = code ?? 1000;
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
const json = (ws: MockWebSocket) => ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
const frame = (id: number, bytes = 320) => {
  const a = new Int16Array(bytes / 2);
  new Uint8Array(a.buffer)[0] = id;
  return a;
};

const URL_ = 'wss://example.com/ws?sessionId=sess-z&tenantId=t1&ticket=t0';

describe('SttWebSocketClient — TASK-1184 F-E6-13 no ack over dropped audio', () => {
  let client: SttWebSocketClient;
  let errors: Array<{ code: string; message: string }>;
  let reconnectFailed: number;

  const make = (replayRingMaxBytes?: number) => {
    client = new SttWebSocketClient(
      createMockLogger(),
      { enabled: true, baseDelayMs: 100, maxDelayMs: 1000, refreshTicket: vi.fn(async () => `t${sockets.length}`) },
      false,
      replayRingMaxBytes !== undefined ? { replayRingMaxBytes } : undefined,
    );
    client.onWsError((error) => errors.push(error));
    client.onReconnectFailed(() => reconnectFailed++);
  };

  beforeEach(() => {
    sockets = [];
    errors = [];
    reconnectFailed = 0;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = class extends MockWebSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    };
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    client.disconnect();
    globalThis.WebSocket = originalWebSocket;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const open = async () => {
    const p = client.connect(URL_);
    last().open();
    last().message({ type: 'ready', sessionId: 'sess-z', fromSeq: 1, audioAckSeq: 0 });
    await p;
  };

  const reconnect = async (audioAckSeq: number) => {
    last().close(1006, '');
    await vi.advanceTimersByTimeAsync(5_000);
    last().open();
    last().message({ type: 'ready', sessionId: 'sess-z', fromSeq: 1, audioAckSeq });
  };

  it('an overflowed ring is not resumed over: no resume frame, AUDIO_REPLAY_LOST, onReconnectFailed', async () => {
    make(3 * 320);
    await open();
    for (let i = 1; i <= 5; i++) client.sendAudioFrame(frame(i));
    expect(client.getUnackedAudioFrameCount()).toBe(3);

    await reconnect(0);
    const ws = last();
    expect(json(ws).filter((m) => m.type === 'resume')).toEqual([]);
    expect(errors).toContainEqual(expect.objectContaining({ code: 'AUDIO_REPLAY_LOST' }));
    expect(reconnectFailed).toBe(1);
    expect(ws.readyState).toBe(MockWebSocket.CLOSED);
    // Terminal: no further reconnect.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets).toHaveLength(2);
  });

  it('after resume_failed dropped the ring, a later reconnect is refused rather than acking over the drop', async () => {
    make();
    await open();
    for (let i = 1; i <= 5; i++) client.sendAudioFrame(frame(i));
    last().message({ type: 'audio_ack', seq: 2 });
    await reconnect(0);
    last().message({ type: 'resume_failed', sessionId: 'sess-z', reason: 'unknown_session' });
    client.sendAudioFrame(frame(6));

    await reconnect(2);
    expect(json(last()).filter((m) => m.type === 'resume')).toEqual([]);
    expect(errors).toContainEqual(expect.objectContaining({ code: 'AUDIO_REPLAY_LOST' }));
  });

  it('dropped frames that ready.audioAckSeq shows durable do not block the resume', async () => {
    make(3 * 320);
    await open();
    for (let i = 1; i <= 5; i++) client.sendAudioFrame(frame(i));
    await reconnect(3);
    expect(json(last()).find((m) => m.type === 'resume')).toMatchObject({ audioFromSeq: 4 });
    expect(errors.filter((e) => e.code === 'AUDIO_REPLAY_LOST')).toEqual([]);
    expect(reconnectFailed).toBe(0);
  });
});

// TASK-1184 OD-W7-63 (lab E-6 r12, F-E6-18) — 60 s of replay was not enough across a lagging
// replica plus a failover (0–2 sessions per run with AUDIO_REPLAY_LOST).
describe('SttWebSocketClient — TASK-1184 OD-W7-63 replay ring default', () => {
  it('holds 120 s of 16 kHz mono PCM16 by default', () => {
    expect(SttWebSocketClient.DEFAULT_REPLAY_RING_MAX_BYTES).toBe(16_000 * 2 * 120);
  });
});
