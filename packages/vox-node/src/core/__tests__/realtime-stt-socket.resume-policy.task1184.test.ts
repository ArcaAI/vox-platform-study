/**
 * TASK-1184 W8 E7 — `RealtimeSttSocket`'s automatic resume takes its budget and backoff from the
 * reconnect policy the gateway serves on stream-session create (`session.reconnectPolicy`), as the
 * browser `SttWebSocketClient` already does.
 *
 * Before: a fixed 3 attempts × linear 500 ms (~4.5 s of trying) whatever the gateway served. In the
 * lab a session-store blip blocked ticket refreshes for ~12 s, so a default vox-node client gave up
 * a session the gateway still held.
 *
 * Now: `maxAttempts`, exponential `baseDelayMs × 2^n` capped at `maxDelayMs` (jitter above), and no
 * attempt that would start after `resumeGraceMs` from the drop — all clamped to the shared bounds.
 * Explicit `maxResumeAttempts` / `resumeDelayMs` still win; with neither option nor policy, the
 * platform code defaults apply (`DEFAULT_STT_RECONNECT_POLICY`, the same constant the gateway's
 * settings descriptors use).
 *
 * Every attempt here fails at its ticket refresh (the blip), so each attempt's START time is the
 * time `refreshTicket` is called. `Math.random` is pinned to 0, so the jitter is 0.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STT_RECONNECT_POLICY } from '@arcaai/types';
import { RealtimeSttSocket, type RealtimeSttSocketOptions } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('RealtimeSttSocket — TASK-1184 W8 E7 resume budget follows the served reconnect policy', () => {
  let attemptsAt: number[];
  let errors: unknown[];
  let dropAt: number;

  const make = (overrides: Partial<RealtimeSttSocketOptions> = {}) => {
    const socket = new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      // The session store is down: every ticket refresh answers 503.
      refreshTicket: vi.fn(async () => {
        attemptsAt.push(Date.now() - dropAt);
        throw new Error('503 Stream session store is unavailable; retry shortly.');
      }),
      ...overrides,
    });
    socket.on('error', (error) => errors.push(error));
    return socket;
  };

  /** Connect, say `ready`, then drop the socket with `code` and run the whole resume loop out. */
  const connectThenDrop = async (socket: RealtimeSttSocket, code = 1006, reason?: string) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1 }));
    dropAt = Date.now();
    ws.emitClose(code, reason);
    for (let i = 0; i < 40; i++) {
      await vi.advanceTimersByTimeAsync(1_000);
      await flush();
    }
  };

  beforeEach(() => {
    attemptsAt = [];
    errors = [];
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.useFakeTimers({ now: 1_000_000 });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('(a) a served policy gives that many attempts with exponential, capped delays', async () => {
    const socket = make({
      session: { ...SESSION, reconnectPolicy: { maxAttempts: 4, baseDelayMs: 1_000, maxDelayMs: 3_000, resumeGraceMs: 60_000 } },
    });
    await connectThenDrop(socket);
    // 1 000, +2 000, +min(4 000, 3 000), +3 000.
    expect(attemptsAt).toEqual([1_000, 3_000, 6_000, 9_000]);
    expect(errors).toHaveLength(1);
  });

  it('(a) a served policy is clamped to the shared bounds before use', async () => {
    const socket = make({
      session: { ...SESSION, reconnectPolicy: { maxAttempts: 50, baseDelayMs: 1, maxDelayMs: 1, resumeGraceMs: 60_000 } },
    });
    await connectThenDrop(socket);
    // maxAttempts ≤ 10; baseDelayMs ≥ 250; maxDelayMs ≥ baseDelayMs.
    expect(attemptsAt).toHaveLength(10);
    expect(attemptsAt.slice(0, 3)).toEqual([250, 500, 750]);
  });

  it('(b) explicit maxResumeAttempts / resumeDelayMs win over the served policy', async () => {
    const socket = make({
      session: { ...SESSION, reconnectPolicy: { maxAttempts: 8, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 60_000 } },
      maxResumeAttempts: 2,
      resumeDelayMs: 400,
    });
    await connectThenDrop(socket);
    // The option's documented linear backoff: 400 × attempt.
    expect(attemptsAt).toEqual([400, 1_200]);
    expect(errors).toHaveLength(1);
  });

  it('(b) an explicit maxResumeAttempts alone keeps the policy backoff', async () => {
    const socket = make({
      session: { ...SESSION, reconnectPolicy: { maxAttempts: 8, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 60_000 } },
      maxResumeAttempts: 2,
    });
    await connectThenDrop(socket);
    expect(attemptsAt).toEqual([1_000, 3_000]);
  });

  it('(c) with no policy and no options the platform code defaults apply (5 attempts, 1 s doubling to 15 s)', async () => {
    expect(DEFAULT_STT_RECONNECT_POLICY).toMatchObject({ maxAttempts: 5, baseDelayMs: 1_000, maxDelayMs: 15_000 });
    const socket = make();
    await connectThenDrop(socket);
    // 1 000, +2 000, +4 000, +8 000, +min(16 000, 15 000).
    expect(attemptsAt).toEqual([1_000, 3_000, 7_000, 15_000, 30_000]);
    expect(errors).toHaveLength(1);
  });

  it('(d) no attempt starts after resumeGraceMs from the drop', async () => {
    const socket = make({
      session: { ...SESSION, reconnectPolicy: { maxAttempts: 10, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 5_000 } },
    });
    await connectThenDrop(socket);
    // The third attempt would start at 3 000 + 4 000 = 7 000 ≥ 5 000: the loop ends instead.
    expect(attemptsAt).toEqual([1_000, 3_000]);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toMatch(/resume window/);
  });

  it('(e) a 1013 retry hint still sets the first delay; the policy backoff follows', async () => {
    const socket = make({
      session: { ...SESSION, reconnectPolicy: { maxAttempts: 3, baseDelayMs: 1_000, maxDelayMs: 15_000, resumeGraceMs: 60_000 } },
    });
    await connectThenDrop(socket, 1013, JSON.stringify({ code: 'SESSION_STORE_UNAVAILABLE', retryAfterSeconds: 4 }));
    expect(attemptsAt).toEqual([4_000, 6_000, 10_000]);
  });
});
