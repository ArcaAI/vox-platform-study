/**
 * TASK-1184 W8 E2 (OD-W7-38, 2026-11-23) — ack-paced resume replay.
 *
 * Lab E-18 node repeat: on every resume the client replayed its whole ring at once into the
 * gateway's per-session in-flight cap (`sttStreaming.audioInFlightMaxBytes`, 160 KiB), and the
 * gateway shed it (1013 AUDIO_BACKPRESSURE) 6–7 times in a row. The replay now goes out in windows of
 * at most `REPLAY_WINDOW_BYTES` (128 KiB); the next window waits for an `audio_ack` covering the
 * previous window's last seq. Live audio produced meanwhile queues behind the replay, in seq order.
 * A replay under one window is one burst, exactly as before.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REPLAY_WINDOW_BYTES, STT_ACK_STALL_CLOSE_CODE } from '@arcaai/types';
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
  drop(code = 1006): void {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code, reason: '' }));
  }
}

const originalWebSocket = globalThis.WebSocket;
let sockets: MockWebSocket[] = [];
const last = () => sockets[sockets.length - 1]!;

const bytesOf = (d: string | ArrayBufferLike | ArrayBufferView) =>
  ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d as ArrayBuffer);
const binary = (ws: MockWebSocket) => ws.sent.filter((d) => typeof d !== 'string').map(bytesOf);
const binaryIds = (ws: MockWebSocket) => binary(ws).map((b) => b[0]!);
const binaryBytes = (ws: MockWebSocket) => binary(ws).reduce((n, b) => n + b.byteLength, 0);
const json = (ws: MockWebSocket) => ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
const frame = (id: number, bytes = 320) => {
  const a = new Int16Array(new ArrayBuffer(bytes));
  new Uint8Array(a.buffer)[0] = id;
  return a;
};
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** 30 frames of this size are 960 000 B: 30 s of audio, half the default 60 s replay ring (OD-W7-39). */
const BIG = 32_000;

const URL_ = 'wss://example.com/ws?sessionId=sess-p&tenantId=t1&ticket=t0';

describe('SttWebSocketClient — TASK-1184 W8 E2 ack-paced resume replay', () => {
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

  /** Connect, send the frames (left unacked), drop, and resume onto a second socket. */
  const resumeWith = async (frames: Int16Array<ArrayBuffer>[]) => {
    const p = client.connect(URL_);
    last().open();
    last().message({ type: 'ready', sessionId: 'sess-p', fromSeq: 1, audioAckSeq: 0 });
    await p;
    for (const f of frames) client.sendAudioFrame(f);
    last().drop();
    await vi.advanceTimersByTimeAsync(100);
    const second = last();
    expect(sockets).toHaveLength(2);
    second.open();
    second.message({ type: 'ready', sessionId: 'sess-p', fromSeq: 1, audioAckSeq: 0 });
    return second;
  };
  const ack = (ws: MockWebSocket, seq: number) => ws.message({ type: 'audio_ack', seq });

  it('the window is 128 KiB', () => {
    expect(REPLAY_WINDOW_BYTES).toBe(131_072);
  });

  it('(c) 960 000 B unacked: one window at a time, each released by an ack covering the last, drained in order with no duplicate seq', async () => {
    const second = await resumeWith(range(1, 30).map((id) => frame(id, BIG)));
    expect(json(second).find((m) => m.type === 'resume')).toMatchObject({ type: 'resume', sessionId: 'sess-p', audioFromSeq: 1 });

    expect(binaryIds(second)).toEqual([1, 2, 3, 4]);
    expect(binaryBytes(second)).toBeLessThanOrEqual(REPLAY_WINDOW_BYTES);

    ack(second, 3);
    expect(binaryIds(second)).toEqual([1, 2, 3, 4]);

    ack(second, 4);
    expect(binaryIds(second)).toEqual(range(1, 8));
    for (let lastSeq = 8; lastSeq < 30; lastSeq = Math.min(lastSeq + 4, 30)) {
      const before = binaryBytes(second);
      ack(second, lastSeq);
      expect(binaryBytes(second) - before).toBeLessThanOrEqual(REPLAY_WINDOW_BYTES);
    }
    expect(binaryIds(second)).toEqual(range(1, 30));
    expect(new Set(binaryIds(second)).size).toBe(30);
  });

  it('(d) live frames sent during the replay go out after it, in seq order', async () => {
    const second = await resumeWith(range(1, 30).map((id) => frame(id, BIG)));
    expect(client.sendAudioFrame(frame(31))).toBe(true);
    client.sendAudioFrame(frame(32));
    expect(binaryIds(second)).toEqual([1, 2, 3, 4]);
    for (const lastSeq of [4, 8, 12, 16, 20, 24, 28]) ack(second, lastSeq);
    expect(binaryIds(second)).toEqual(range(1, 32));
    client.sendAudioFrame(frame(33));
    expect(binaryIds(second)).toEqual(range(1, 33));
  });

  it('(e) a replay smaller than one window goes out in one burst, exactly as before', async () => {
    const second = await resumeWith([frame(1), frame(2), frame(3)]);
    expect(binaryIds(second)).toEqual([1, 2, 3]);
    client.sendAudioFrame(frame(4));
    expect(binaryIds(second)).toEqual([1, 2, 3, 4]);
  });

  it('(f) the ack-stall timeout still fires during a paced replay with no inbound frame', async () => {
    const second = await resumeWith(range(1, 30).map((id) => frame(id, BIG)));
    expect(binaryIds(second)).toEqual([1, 2, 3, 4]);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(second.closedWith).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(second.closedWith?.code).toBe(STT_ACK_STALL_CLOSE_CODE);
    expect(binaryIds(second)).toEqual([1, 2, 3, 4]);
  });

  it('a pause sent during the replay goes out after the queued audio (both sides keep counting in step)', async () => {
    const second = await resumeWith(range(1, 30).map((id) => frame(id, BIG)));
    client.pause();
    const pauseIndex = second.sent.findIndex((d) => typeof d === 'string' && d.includes('"pause"'));
    const lastAudioIndex = second.sent.reduce<number>((at, d, i) => (typeof d !== 'string' ? i : at), -1);
    expect(binaryIds(second)).toEqual(range(1, 30));
    expect(pauseIndex).toBeGreaterThan(lastAudioIndex);
  });
});
