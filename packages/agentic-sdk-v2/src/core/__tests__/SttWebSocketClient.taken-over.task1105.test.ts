/**
 * TASK-1105 — the 4409 `CAPTURE_TAKEN_OVER` close is surfaced and never reconnected.
 *
 * @vitest-environment jsdom
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SttWebSocketClient } from '../SttWebSocketClient';
import { createMockLogger } from '../../__tests__/setup';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  url: string;
  readyState = 0;
  onopen: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  binaryType: BinaryType = 'blob';
  bufferedAmount = 0;
  sent: Array<string | ArrayBufferLike> = [];
  constructor(url: string) {
    this.url = url;
  }
  send(data: string | ArrayBufferLike): void {
    this.sent.push(data);
  }
  close(code?: number): void {
    this.readyState = 3;
    this.onclose?.(new CloseEvent('close', { code: code ?? 1000 }));
  }
  simulateOpen(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }
  simulateMessage(data: string): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }
}

const original = globalThis.WebSocket;
let ws: MockWebSocket | null = null;

beforeEach(() => {
  ws = null;
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = class extends MockWebSocket {
    constructor(url: string) {
      super(url);
      ws = this;
    }
  };
});
afterEach(() => {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = original;
});

async function connectedClient() {
  const refreshTicket = vi.fn(async () => ({ ticket: 't2', expiresAt: 4_000_000_000_000 }) as never);
  const client = new SttWebSocketClient(createMockLogger(), { enabled: true, maxAttempts: 2, baseDelayMs: 1, refreshTicket, requireTenantClaim: false });
  const p = client.connect('wss://api.example.com/ws/stream?tenantId=t');
  ws!.simulateOpen();
  await p;
  return { client, refreshTicket };
}

describe('SttWebSocketClient takeover close (TASK-1105)', () => {
  it('4409 fires onCaptureTakenOver, never reconnects and is not reported as a plain disconnect-reconnect', async () => {
    vi.useFakeTimers();
    const { client, refreshTicket } = await connectedClient();
    const taken = vi.fn();
    const reconnect = vi.fn();
    client.onCaptureTakenOver(taken);
    client.onReconnect(reconnect);
    ws!.onclose?.(new CloseEvent('close', { code: 4409, reason: 'CAPTURE_TAKEN_OVER' }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(taken).toHaveBeenCalledTimes(1);
    expect(reconnect).not.toHaveBeenCalled();
    expect(refreshTicket).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it.each([
    ['the ordinary supersede reason', 'Superseded by a new recording session'],
    ['no reason', ''],
  ])('4409 with %s is NOT a takeover: behaves as before TASK-1105 (disconnect + reconnect)', async (_label, reason) => {
    vi.useFakeTimers();
    const { client } = await connectedClient();
    const taken = vi.fn();
    const reconnect = vi.fn();
    const disconnect = vi.fn();
    client.onCaptureTakenOver(taken);
    client.onReconnect(reconnect);
    client.onDisconnect(disconnect);
    ws!.onclose?.(new CloseEvent('close', { code: 4409, reason }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(taken).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(reconnect).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('another close code still reconnects and does not fire onCaptureTakenOver', async () => {
    vi.useFakeTimers();
    const { client } = await connectedClient();
    const taken = vi.fn();
    const reconnect = vi.fn();
    client.onCaptureTakenOver(taken);
    client.onReconnect(reconnect);
    ws!.onclose?.(new CloseEvent('close', { code: 1006 }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reconnect).toHaveBeenCalled();
    expect(taken).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
