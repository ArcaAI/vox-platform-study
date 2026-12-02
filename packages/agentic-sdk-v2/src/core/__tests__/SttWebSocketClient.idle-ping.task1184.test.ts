/**
 * TASK-1184 OD-W7-60 (F-E6-11, 2026-11-28) — the client idle ping.
 *
 * Lab E-6 r7: an IDLE client (connected, every frame acked, sending nothing) of a gateway pod lost
 * with its node heard of it only at the ingress idle timeout (~180 s), after its stored session state
 * (160 s) had expired, so the resume was refused. The ack-stall timer runs only while audio is
 * unacked, so it never fired. Now a ready connection that hears nothing for `idlePingIntervalMs`
 * sends `{"type":"ping"}` and arms the ack-stall timer; any inbound frame (the gateway's `pong`)
 * clears it; on expiry it takes the ack-stall path (local close 4504 + reconnect/resume). With or
 * without unacked audio, and while capture is paused. Served as `reconnectPolicy.idlePingIntervalMs`
 * (clamped 5 s .. 60 s); 15 s when none is served.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STT_IDLE_PING_INTERVAL_MS, STT_ACK_STALL_CLOSE_CODE } from '@arcaai/types';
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
const pings = (ws: MockWebSocket) => ws.sent.filter((d) => typeof d === 'string' && (JSON.parse(d) as { type?: string }).type === 'ping');
const frame = (id: number, bytes = 320) => {
  const a = new Int16Array(bytes / 2);
  new Uint8Array(a.buffer)[0] = id;
  return a;
};

const URL_ = 'wss://example.com/ws?sessionId=sess-s&tenantId=t1&ticket=t0';
const POLICY = { maxAttempts: 5, baseDelayMs: 250, maxDelayMs: 1_000, resumeGraceMs: 60_000 };

describe('SttWebSocketClient — TASK-1184 OD-W7-60 idle ping', () => {
  let client: SttWebSocketClient;
  let logger: ReturnType<typeof createMockLogger>;
  let onReconnect: ReturnType<typeof vi.fn<(attempt: number) => void>>;
  let onWsError: ReturnType<typeof vi.fn<(error: unknown) => void>>;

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
    onWsError = vi.fn<(error: unknown) => void>();
    client.onReconnect(onReconnect);
    client.onWsError(onWsError);
  });

  afterEach(() => {
    client.disconnect();
    globalThis.WebSocket = originalWebSocket;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const open = async (audioAckSeq: number | 'none' = 0) => {
    const p = client.connect(URL_);
    last().open();
    last().message({ type: 'ready', sessionId: 'sess-s', fromSeq: 1, ...(audioAckSeq !== 'none' ? { audioAckSeq } : {}) });
    await p;
  };

  /** Connected, one frame sent and acked: nothing unacked, nothing being sent. */
  const idle = async () => {
    await open();
    client.sendAudioFrame(frame(1));
    last().message({ type: 'audio_ack', seq: 1 });
    expect(client.getUnackedAudioFrameCount()).toBe(0);
    return last();
  };

  it('the default interval is 15 s', () => {
    expect(DEFAULT_STT_IDLE_PING_INTERVAL_MS).toBe(15_000);
  });

  it('an idle, fully acked connection pings after 15 s; with no reply it closes 4504 and reconnects 10 s later', async () => {
    const ws = await idle();

    await vi.advanceTimersByTimeAsync(14_999);
    expect(pings(ws)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(pings(ws)).toEqual([JSON.stringify({ type: 'ping' })]);

    await vi.advanceTimersByTimeAsync(9_999);
    expect(ws.closedWith).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(ws.closedWith).toEqual({ code: STT_ACK_STALL_CLOSE_CODE, reason: 'ACK_STALL' });

    // The SAME reconnect path as an ack stall with audio unacked.
    await vi.advanceTimersByTimeAsync(100);
    expect(onReconnect).toHaveBeenCalledWith(1);
    expect(sockets).toHaveLength(2);
  });

  it('a pong keeps it connected, and it pings again after the next silent interval', async () => {
    const ws = await idle();

    await vi.advanceTimersByTimeAsync(15_000);
    for (let round = 1; round <= 4; round++) {
      expect(pings(ws)).toHaveLength(round);
      await vi.advanceTimersByTimeAsync(2_000);
      ws.message({ type: 'pong' });
      // The pong cleared the armed window: past the 10 s ack-stall, still connected, no new ping yet.
      await vi.advanceTimersByTimeAsync(12_000);
      expect(ws.closedWith).toBeNull();
      expect(pings(ws)).toHaveLength(round);
      // 15 s after the pong: the next ping.
      await vi.advanceTimersByTimeAsync(3_000);
    }
    expect(sockets).toHaveLength(1);
    expect(onWsError).not.toHaveBeenCalled();
    // A pong is a known frame: it is not logged as an unknown message type.
    expect(logger.warn).not.toHaveBeenCalledWith('Unknown WebSocket message type', expect.anything());
  });

  it('applies while capture is paused', async () => {
    const ws = await idle();
    client.pause();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings(ws)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.closedWith?.code).toBe(STT_ACK_STALL_CLOSE_CODE);
  });

  it('applies on a gateway that does not ack audio', async () => {
    await open('none');
    const ws = last();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings(ws)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.closedWith?.code).toBe(STT_ACK_STALL_CLOSE_CODE);
  });

  it("an older gateway's UNKNOWN_TYPE answer to the ping counts as a reply and is not surfaced as an error", async () => {
    const ws = await idle();
    await vi.advanceTimersByTimeAsync(15_000);
    ws.message({ type: 'error', code: 'UNKNOWN_TYPE', message: 'Unknown message type: ping' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ws.closedWith).toBeNull();
    expect(onWsError).not.toHaveBeenCalled();
  });

  it('disconnect() clears the timers', async () => {
    const ws = await idle();
    client.disconnect();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(pings(ws)).toHaveLength(0);
    expect(ws.closedWith?.code).toBe(1000);
    expect(onReconnect).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  describe('applyReconnectPolicy', () => {
    it('adopts a served idlePingIntervalMs', async () => {
      client.applyReconnectPolicy({ ...POLICY, idlePingIntervalMs: 7_000 });
      const ws = await idle();
      await vi.advanceTimersByTimeAsync(6_999);
      expect(pings(ws)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(pings(ws)).toHaveLength(1);
    });

    it('clamps it into 5 s .. 60 s', async () => {
      client.applyReconnectPolicy({ ...POLICY, idlePingIntervalMs: 10 });
      const ws = await idle();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(pings(ws)).toHaveLength(1);
    });

    it('an older gateway that serves none keeps the 15 s default', async () => {
      client.applyReconnectPolicy(POLICY);
      const ws = await idle();
      await vi.advanceTimersByTimeAsync(14_999);
      expect(pings(ws)).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(pings(ws)).toHaveLength(1);
    });
  });
});
