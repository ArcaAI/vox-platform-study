/**
 * TASK-1184 — zero-loss audio and resumable closes in the browser STT socket client.
 *
 * W2 (OD-10/OD-13): the client numbers every audio frame it sends, keeps the unacked ones in a
 * 60 s ring (30 s until W8 E4, OD-W7-39), trims it on `{type:'audio_ack', seq}` (and on `ready.audioAckSeq`), and after a
 * reconnect sends `resume.audioFromSeq` and replays the ring BEFORE any newly captured audio.
 * W3 (OD-15/OD-16): 1012 (drain) and 1013 (try again later) are resumable; a 1013 `retryAfterMs`
 * is a floor on the backoff; reconnect is on by default whenever a ticket refresher is wired.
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

describe('SttWebSocketClient — TASK-1184 zero-loss audio', () => {
  let client: SttWebSocketClient;
  let refreshTicket: () => Promise<string>;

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
    refreshTicket = vi.fn(async () => `t${sockets.length}`);
    client = new SttWebSocketClient(createMockLogger(), { enabled: true, baseDelayMs: 100, maxDelayMs: 1000, refreshTicket });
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

  /** Drop the socket and let the reconnect open; the server reports `audioAckSeq` on ready. */
  const reconnect = async (closeCode: number, audioAckSeq: number, reason = '') => {
    last().close(closeCode, reason);
    await vi.advanceTimersByTimeAsync(5_000);
    last().open();
    last().message({ type: 'ready', sessionId: 'sess-z', fromSeq: 1, audioAckSeq });
  };

  it('holds every sent frame until it is acked, and trims on audio_ack', async () => {
    await open();
    for (let i = 1; i <= 4; i++) client.sendAudioFrame(frame(i));
    expect(client.getUnackedAudioFrameCount()).toBe(4);
    last().message({ type: 'audio_ack', seq: 3 });
    expect(client.getUnackedAudioFrameCount()).toBe(1);
    expect(client.getLastAudioAckSeq()).toBe(3);
  });

  it('after a reconnect: resume carries audioFromSeq, the unacked frames replay in order, then new audio', async () => {
    await open();
    for (let i = 1; i <= 5; i++) client.sendAudioFrame(frame(i));
    last().message({ type: 'audio_ack', seq: 2 });

    // The server made 3 durable but the ack never arrived; `ready` says so.
    await reconnect(1006, 3);
    const ws = last();
    const resume = json(ws).find((m) => m.type === 'resume');
    expect(resume).toMatchObject({ type: 'resume', sessionId: 'sess-z', audioFromSeq: 4 });
    expect(binaryIds(ws)).toEqual([4, 5]);

    client.sendAudioFrame(frame(6));
    expect(binaryIds(ws)).toEqual([4, 5, 6]);
    // The resume handshake went out BEFORE the replay.
    expect(ws.sent.findIndex((d: unknown) => typeof d === 'string' && d.includes('"resume"'))).toBeLessThan(
      ws.sent.findIndex((d: unknown) => typeof d !== 'string'),
    );
  });

  it('with nothing unacked, audioFromSeq is the next seq the client will use', async () => {
    await open();
    client.sendAudioFrame(frame(1));
    last().message({ type: 'audio_ack', seq: 1 });
    await reconnect(1006, 1);
    expect(json(last()).find((m) => m.type === 'resume')).toMatchObject({ audioFromSeq: 2 });
  });

  it('bounds the ring at 60 s of 16 kHz PCM16 (W8 E4, OD-W7-39) by evicting the oldest', async () => {
    await open();
    // 61 one-second frames (32 000 bytes each).
    for (let i = 1; i <= 61; i++) client.sendAudioFrame(frame(i, 32_000));
    expect(client.getUnackedAudioBytes()).toBeLessThanOrEqual(60 * 32_000);
    expect(client.getUnackedAudioFrameCount()).toBe(60);
  });

  it('does not number or send audio while capture is paused, so its seq stays aligned with the gateway', async () => {
    await open();
    client.sendAudioFrame(frame(1));
    client.pause();
    expect(client.sendAudioFrame(frame(2))).toBe(true);
    client.resumeCapture();
    client.sendAudioFrame(frame(3));
    expect(binaryIds(last())).toEqual([1, 3]);
    last().message({ type: 'audio_ack', seq: 2 });
    // Gateway seq 2 is the frame stamped 3: nothing is left unacked.
    expect(client.getUnackedAudioFrameCount()).toBe(0);
  });

  it('a PAUSE_UNSUPPORTED error un-pauses the client side too', async () => {
    await open();
    client.pause();
    last().message({ type: 'error', code: 'PAUSE_UNSUPPORTED', message: 'no' });
    client.sendAudioFrame(frame(7));
    expect(binaryIds(last())).toEqual([7]);
  });

  it('drops the ring when the server refuses the resume — the session is gone', async () => {
    await open();
    client.sendAudioFrame(frame(1));
    await reconnect(1006, 0);
    last().message({ type: 'resume_failed', sessionId: 'sess-z', reason: 'unknown_session' });
    expect(client.getUnackedAudioFrameCount()).toBe(0);
  });

  describe('resumable closes (OD-15, OD-16)', () => {
    it('1012 (drain) reconnects and resumes', async () => {
      await open();
      client.sendAudioFrame(frame(1));
      await reconnect(1012, 0);
      expect(sockets).toHaveLength(2);
      expect(json(last()).find((m) => m.type === 'resume')).toMatchObject({ audioFromSeq: 1 });
    });

    it('1013 waits at least the server retryAfterSeconds before the attempt', async () => {
      await open();
      last().close(1013, JSON.stringify({ code: 'AUDIO_BACKPRESSURE', retryAfterSeconds: 2.5 }));
      await vi.advanceTimersByTimeAsync(2_400);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(sockets).toHaveLength(2);
    });

    it('1013 also honours an older retryAfterMs hint', async () => {
      await open();
      last().close(1013, JSON.stringify({ reason: 'STT_CAPACITY_EXCEEDED', retryAfterMs: 3_000 }));
      await vi.advanceTimersByTimeAsync(2_900);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(sockets).toHaveLength(2);
    });

    // Orchestrator follow-up (OD-16): the server's hint is a FLOOR with jitter ABOVE it, for 1012
    // as for 1013 — so a fleet that is full, or a pod that drains, does not get every client back
    // at the same instant. Client backoff here: base 100 ms (see beforeEach).
    it('1013 STT_CAPACITY_EXCEEDED (fleet) — the next reconnect waits at least retryAfterSeconds', async () => {
      await open();
      last().close(1013, JSON.stringify({ code: 'STT_CAPACITY_EXCEEDED', scope: 'fleet', retryAfterSeconds: 7 }));
      await vi.advanceTimersByTimeAsync(6_900);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(sockets).toHaveLength(2);
    });

    it('the jitter goes ON TOP of the server hint, so clients do not all return at the same instant', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      await open();
      last().close(1013, JSON.stringify({ code: 'STT_CAPACITY_EXCEEDED', scope: 'fleet', retryAfterSeconds: 7 }));
      // 7 s + 0.5 x max(50 % of the hint, base delay) = 8.75 s.
      await vi.advanceTimersByTimeAsync(8_600);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(300);
      expect(sockets).toHaveLength(2);
    });

    it('1012 DRAINING — its retryAfterSeconds is honoured too', async () => {
      await open();
      last().close(1012, JSON.stringify({ code: 'DRAINING', retryAfterSeconds: 2 }));
      await vi.advanceTimersByTimeAsync(1_900);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(200);
      expect(sockets).toHaveLength(2);
    });

    it('reconnect is ON by default once a ticket refresher is wired', async () => {
      client.disconnect();
      client = new SttWebSocketClient(createMockLogger(), { refreshTicket });
      await open();
      last().close(1012, '');
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sockets.length).toBeGreaterThan(1);
    });
  });
});
