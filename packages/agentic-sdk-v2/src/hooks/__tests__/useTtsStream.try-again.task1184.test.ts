/**
 * TASK-1184 W8 F8 (OD-W7-46) — `useTtsStream().open()` retries a ticket-store outage.
 *
 * The gateway closes the TTS handshake 1013 `{"code":"TICKET_STORE_UNAVAILABLE","retryAfterSeconds":n}`
 * when the ticket store is down, and the mint answers 503 + `Retry-After`. `open()` waits at least the
 * hint, mints a FRESH ticket and reopens, bounded like `SttWebSocketClient` (5 retries); a 4401 close
 * and a 401 mint still reject `open()` at once.
 *
 * @vitest-environment jsdom
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPlayer, mockStore } = vi.hoisted(() => {
  const mockPlayer = { start: vi.fn(async () => undefined), enqueuePcm16: vi.fn(), end: vi.fn(), stop: vi.fn(async () => undefined) };
  const mockStore = {
    apiClient: null as { post: ReturnType<typeof vi.fn>; getWsUrl: () => string | undefined; getBaseUrl: () => string } | null,
  };
  return { mockPlayer, mockStore };
});

vi.mock('../../store', () => ({ useAgenticStore: vi.fn(() => mockStore) }));
vi.mock('../../core/TtsPlaybackPlayer', () => ({
  TtsPlaybackPlayer: vi.fn(function () {
    return mockPlayer;
  }),
}));

import { useTtsStream } from '../useTtsStream';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  OPEN = 1;
  CONNECTING = 0;
  url: string;
  binaryType = '';
  readyState = 1;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
}

const tryAgain = (retryAfterSeconds: number) => ({ code: 1013, reason: JSON.stringify({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds }) });
const httpError = (status: number, retryAfter?: string) =>
  Object.assign(new Error(`HTTP ${status}`), { context: { status, ...(retryAfter ? { retryAfter } : {}) } });

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

const latest = (): FakeWebSocket => FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!;

describe('TASK-1184 W8 F8 — useTtsStream retries "try again later"', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.clearAllMocks();
    FakeWebSocket.instances = [];
    (globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    let n = 0;
    mockStore.apiClient = {
      post: vi.fn(async () => ({ ticket: `tk-${++n}` })),
      getWsUrl: () => undefined,
      getBaseUrl: () => 'http://gw:8868/api/v1',
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a 1013 close before ready waits the hint, mints a FRESH ticket on the same session, and resolves on ready', async () => {
    const { result } = renderHook(() => useTtsStream());
    let opened!: Promise<void>;
    await act(async () => {
      opened = result.current.open({ voice: 'en-female-1' });
      await flush();
      latest().onopen?.();
      latest().onclose?.(tryAgain(2));
      await vi.advanceTimersByTimeAsync(1_999);
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(result.current.isConnecting).toBe(true);
    expect(result.current.error).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await flush();
      const second = latest();
      second.onopen?.();
      second.onmessage?.({ data: JSON.stringify({ type: 'ready' }) });
      await opened;
    });

    expect(FakeWebSocket.instances).toHaveLength(2);
    const [first, second] = FakeWebSocket.instances.map((ws) => new URL(ws.url));
    expect(second!.searchParams.get('ticket')).toBe('tk-2');
    expect(second!.searchParams.get('sessionId')).toBe(first!.searchParams.get('sessionId'));
    expect(mockStore.apiClient!.post).toHaveBeenCalledTimes(2);
    expect(result.current.isStreaming).toBe(true);
  });

  it('a 4401 close before ready rejects open() without a retry', async () => {
    const { result } = renderHook(() => useTtsStream());
    await act(async () => {
      const p = result.current.open({ voice: 'v' });
      await flush();
      latest().onclose?.({ code: 4401, reason: 'Authentication failed' });
      await expect(p).rejects.toThrow('tts websocket closed before ready');
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(mockStore.apiClient!.post).toHaveBeenCalledTimes(1);
  });

  it('a 503 mint is retried after Retry-After; a 401 mint rejects at once', async () => {
    mockStore.apiClient!.post.mockRejectedValueOnce(httpError(503, '3'));
    const { result } = renderHook(() => useTtsStream());
    let opened!: Promise<void>;
    await act(async () => {
      opened = result.current.open({ voice: 'v' });
      await flush();
      expect(FakeWebSocket.instances).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(3_000);
      await flush();
      latest().onopen?.();
      latest().onmessage?.({ data: JSON.stringify({ type: 'ready' }) });
      await opened;
    });
    expect(mockStore.apiClient!.post).toHaveBeenCalledTimes(2);

    mockStore.apiClient!.post.mockReset().mockRejectedValue(httpError(401));
    await act(async () => {
      await expect(result.current.open({ voice: 'v' })).rejects.toThrow('HTTP 401');
    });
    expect(mockStore.apiClient!.post).toHaveBeenCalledTimes(1);
  });

  it('gives up after 5 retries and rejects open()', async () => {
    const { result } = renderHook(() => useTtsStream());
    await act(async () => {
      const p = result.current.open({ voice: 'v' });
      const settled = p.catch((e: Error) => e);
      for (let i = 0; i < 6; i++) {
        await flush();
        latest().onclose?.(tryAgain(1));
        await vi.advanceTimersByTimeAsync(1_000);
      }
      const err = await settled;
      expect(err).toBeInstanceOf(Error);
    });
    expect(FakeWebSocket.instances).toHaveLength(6); // the first open + 5 retries
    expect(result.current.isConnecting).toBe(false);
    expect(result.current.error).not.toBeNull();
  });

  it('close() during the wait cancels the retry', async () => {
    const { result } = renderHook(() => useTtsStream());
    await act(async () => {
      const p = result.current.open({ voice: 'v' }).catch((e: Error) => e);
      await flush();
      latest().onclose?.(tryAgain(1));
      await result.current.close();
      await vi.advanceTimersByTimeAsync(10_000);
      await p;
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(mockStore.apiClient!.post).toHaveBeenCalledTimes(1);
  });
});
