/**
 * TASK-1184 W8 F8 (OD-W7-46) — the workflow-run socket retries a ticket-store outage.
 *
 * The gateway closes the handshake 1013 `{"code":"TICKET_STORE_UNAVAILABLE","retryAfterSeconds":n}`
 * when the ticket store is down, and the mint answers 503 + `Retry-After`. Both are retryable: wait at
 * least the hint (jitter above it), mint a FRESH ticket, reopen — bounded like `SttWebSocketClient`
 * (5 attempts). 4401 and a 401 mint stay terminal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkflowRunSocketClient } from '../WorkflowRunSocketClient';

type Listener = (event: unknown) => void;

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  closed = false;
  private readonly listeners = new Map<string, Set<Listener>>();
  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }
  close(): void {
    this.closed = true;
  }
  emit(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }
}

const tryAgain = (retryAfterSeconds: number) => ({ code: 1013, reason: JSON.stringify({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds }) });
const ticket = (n: number) => ({ ticket: `t${n}`, expiresAt: 0, scope: 'workflow_run:r', url: `/ws/workflows?slug=wf&runId=r&ticket=t${n}` });
const httpError = (status: number, retryAfter?: string) =>
  Object.assign(new Error(`HTTP ${status}`), { context: { status, ...(retryAfter ? { retryAfter } : {}) } });

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe('TASK-1184 W8 F8 — WorkflowRunSocketClient retries "try again later"', () => {
  let post: ReturnType<typeof vi.fn>;
  let api: { post: typeof post; getBaseUrl: () => string };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    FakeWebSocket.instances = [];
    (globalThis as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    let n = 0;
    post = vi.fn(async () => ticket(++n));
    api = { post, getBaseUrl: () => 'https://api.example.com/api/v1' };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a 1013 close waits the hint, mints a FRESH ticket and reopens with the last cursor', async () => {
    const client = new WorkflowRunSocketClient('wf', 'r', api as never);
    const onError = vi.fn();
    client.onError(onError);
    client.connect();
    await flush();
    const first = FakeWebSocket.instances[0]!;
    first.emit('message', { data: JSON.stringify({ event: 'step', id: 'cur-1', data: { type: 'step' } }) });
    first.emit('close', tryAgain(2));

    await vi.advanceTimersByTimeAsync(1_999);
    expect(post).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await flush();

    expect(post).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = new URL(FakeWebSocket.instances[1]!.url);
    expect(second.searchParams.get('ticket')).toBe('t2');
    expect(second.searchParams.get('lastEventId')).toBe('cur-1');
    expect(onError).not.toHaveBeenCalled();
  });

  it('a 4401 close is terminal: no re-mint, no new socket', async () => {
    const client = new WorkflowRunSocketClient('wf', 'r', api as never);
    client.connect();
    await flush();
    FakeWebSocket.instances[0]!.emit('close', { code: 4401, reason: 'Authentication failed' });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(post).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('a 503 mint is retried after Retry-After; a 401 mint is terminal', async () => {
    post.mockRejectedValueOnce(httpError(503, '3'));
    const client = new WorkflowRunSocketClient('wf', 'r', api as never);
    const onError = vi.fn();
    client.onError(onError);
    client.connect();
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(3_000);
    await flush();
    expect(post).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(onError).not.toHaveBeenCalled();

    const terminal = new WorkflowRunSocketClient('wf', 'r2', { ...api, post: vi.fn().mockRejectedValue(httpError(401)) } as never);
    const onTerminal = vi.fn();
    terminal.onError(onTerminal);
    terminal.connect();
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onTerminal).toHaveBeenCalledTimes(1);
  });

  it('gives up after 5 retries and reports the error', async () => {
    const client = new WorkflowRunSocketClient('wf', 'r', api as never);
    const onError = vi.fn();
    client.onError(onError);
    client.connect();
    await flush();
    for (let i = 0; i < 6; i++) {
      FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!.emit('close', tryAgain(1));
      await vi.advanceTimersByTimeAsync(1_000);
      await flush();
    }

    expect(FakeWebSocket.instances).toHaveLength(6); // the first open + 5 retries
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('disconnect() during the wait cancels the retry', async () => {
    const client = new WorkflowRunSocketClient('wf', 'r', api as never);
    client.connect();
    await flush();
    FakeWebSocket.instances[0]!.emit('close', tryAgain(1));
    client.disconnect();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(post).toHaveBeenCalledTimes(1);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
