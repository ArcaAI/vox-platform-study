/**
 * TASK-1184 W3 — resume on ANY gateway pod, fenced ownership, and the SIGTERM drain (OD-12, AC-1,
 * AC-2 unit half).
 *
 * Two `SttWsGateway` instances (pods A and B) share ONE session store, one tenant binding and one
 * STT result stream — exactly what two pods share through Redis. The store double has the Lua's
 * semantics (`support/fake-session-state-store.ts`, pinned against Redis by the store's own
 * integration suite).
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_AUDIO_DURABILITY_LEVEL_KEY, STT_GATEWAY_DEFAULTS, STT_RESUME_GRACE_MS_KEY } from '@arcaai/applications';
import { GRACE_EXPIRY_RECHECK_MS, SttWsGateway, WS_CLOSE_CODES, WS_GENERIC_AUTH_REASON, WS_SESSION_SUPERSEDED_REASON } from '../stt-ws.gateway';
import { FakeSessionStateStore } from './support/fake-session-state-store';

interface MockSocket {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  ping: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  readyState: number;
  OPEN: number;
  bufferedAmount: number;
}

const createMockSocket = (): MockSocket => {
  const socket: MockSocket = {
    send: vi.fn(),
    close: vi.fn(() => {
      socket.readyState = 3;
    }),
    on: vi.fn(),
    ping: vi.fn(),
    terminate: vi.fn(),
    readyState: 1,
    OPEN: 1,
    bufferedAmount: 0,
  };
  return socket;
};

// The W2 ungated ack (level `none`): this suite is about the hand-over, not about WAITAOF.
const SETTINGS: Record<string, unknown> = { ...STT_GATEWAY_DEFAULTS, [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none' };
const settings = () => ({
  hasSetting: vi.fn((key: string) => key in SETTINGS),
  getValueWithDefault: vi.fn(<T>(key: string, fallback: T) => (key in SETTINGS ? (SETTINGS[key] as T) : fallback)),
});

const frames = (socket: MockSocket): Array<Record<string, unknown>> =>
  socket.send.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as Record<string, unknown>);
const transcripts = (socket: MockSocket) => frames(socket).filter((f) => f.type === 'transcript');
const final = (utteranceIndex: number, text: string) => ({
  type: 'transcript',
  text,
  isFinal: true,
  startTime: utteranceIndex,
  endTime: utteranceIndex + 1,
  utteranceIndex,
});
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('SttWsGateway — TASK-1184 W3 resume on any pod', () => {
  let store: FakeSessionStateStore;
  let results: Subject<Record<string, unknown>>;
  let removeSession: ReturnType<typeof vi.fn>;
  let bindingClear: ReturnType<typeof vi.fn>;
  let users: Map<string, string>;

  const pod = () => {
    const bridge = {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => results.asObservable()),
      unsubscribeFromResults: vi.fn(),
      isAudioBacklogSaturated: vi.fn(() => false),
    };
    const gateway = new SttWsGateway(
      { getSessionStatus: vi.fn(), removeSession } as never,
      bridge as never,
      {
        consumeTicket: vi.fn(async (ticket: string) => ({
          userId: users.get(ticket) ?? 'user-1',
          tenantId: 'tenant-1',
          scope: `stt_session:${ticket.split(':')[0]}`,
          exp: Date.now() + 30_000,
          impersonatedBy: null,
        })),
      } as never,
      {
        lookupBinding: vi.fn(async () => ({ tenantId: 'tenant-1', userId: 'user-1' })),
        lookupSessionMeta: vi.fn().mockResolvedValue(null),
        lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
        bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
        markAudioForwarded: vi.fn().mockResolvedValue(undefined),
        clear: bindingClear,
      } as never,
      { enqueue: vi.fn() } as never,
      { publishLocalCount: vi.fn().mockResolvedValue(undefined), publishLocalTenantCounts: vi.fn().mockResolvedValue(undefined) } as never,
      undefined,
      settings() as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store as never,
    );
    return { gateway, bridge };
  };

  let ticketCounter = 0;
  const connect = async (gateway: SttWsGateway, sessionId = 'sess-x', user?: string) => {
    const socket = createMockSocket();
    const ticket = `${sessionId}:${++ticketCounter}`;
    if (user) users.set(ticket, user);
    await gateway.handleConnection(socket as never, { url: `/ws/stt/stream?sessionId=${sessionId}&ticket=${ticket}` } as never);
    await flush();
    return socket;
  };
  const send = (gateway: SttWsGateway, socket: MockSocket, msg: Record<string, unknown>) =>
    gateway.handleMessage(socket as never, JSON.stringify(msg));

  beforeEach(() => {
    vi.useFakeTimers();
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
    store = new FakeSessionStateStore();
    results = new Subject();
    removeSession = vi.fn().mockResolvedValue(undefined);
    bindingClear = vi.fn().mockResolvedValue(undefined);
    users = new Map();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('AC-1 — open on A, reconnect lands on B', () => {
    it('B resumes the session: replays what the client missed and continues the seq, with no duplicate and no gap', async () => {
      const a = pod();
      const b = pod();
      const onA = await connect(a.gateway);
      results.next(final(0, 'one'));
      results.next(final(1, 'two'));
      results.next(final(2, 'three'));
      await flush();
      expect(transcripts(onA).map((t) => t.seq)).toEqual([1, 2, 3]);
      a.gateway.handleDisconnect(onA as never);
      await flush();

      // The client saw seq 2 only (3 was in flight when the socket died).
      const onB = await connect(b.gateway);
      expect(frames(onB).find((f) => f.type === 'ready')).toMatchObject({ fromSeq: 4 });
      await send(b.gateway, onB, { type: 'resume', sessionId: 'sess-x', lastSeq: 2 });
      expect(frames(onB).find((f) => f.type === 'resumed')).toEqual({ type: 'resumed', sessionId: 'sess-x', fromSeq: 3 });
      results.next(final(3, 'four'));
      await flush();

      const seen = transcripts(onB).map((t) => [t.seq, t.text]);
      expect(seen).toEqual([
        [3, 'three'],
        [4, 'four'],
      ]);
    });

    it('B continues audio above what A forwarded, so STT never drops B’s frames as duplicates', async () => {
      const a = pod();
      const b = pod();
      const onA = await connect(a.gateway);
      for (let i = 0; i < 3; i++) await a.gateway.handleMessage(onA as never, Buffer.alloc(640) as never, true);
      await flush();
      await vi.advanceTimersByTimeAsync(STT_GATEWAY_DEFAULTS['sttStreaming.audioAckIntervalMs']);
      a.gateway.handleDisconnect(onA as never);
      await flush();

      const onB = await connect(b.gateway);
      expect(frames(onB).find((f) => f.type === 'ready')).toMatchObject({ audioAckSeq: 3 });
      // W2d — the resume handshake comes first on a reconnect (the published protocol); audio sent
      // before it is held, not numbered blind.
      await send(b.gateway, onB, { type: 'resume', sessionId: 'sess-x', lastSeq: 0, audioFromSeq: 4 });
      await b.gateway.handleMessage(onB as never, Buffer.alloc(640) as never, true);
      expect(b.bridge.writeAudioFrame.mock.calls.map((c) => c[1])).toEqual([4]);
    });

    it('A’s grace expiry no longer finalizes a session B owns (fenced), and A forgets it', async () => {
      const a = pod();
      const b = pod();
      const onA = await connect(a.gateway);
      a.gateway.handleDisconnect(onA as never);
      await flush();
      await connect(b.gateway);

      await vi.advanceTimersByTimeAsync(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY] + 10);
      await flush();
      expect(removeSession).not.toHaveBeenCalled();
      expect(bindingClear).not.toHaveBeenCalled();
      expect(a.gateway.getActiveSessionCount()).toBe(0);
      expect(store.rows.get('sess-x')?.owner).toBeTruthy();
    });

    it('a grace expiry on the OWNER still finalizes, and deletes the stored state', async () => {
      const a = pod();
      const onA = await connect(a.gateway);
      a.gateway.handleDisconnect(onA as never);
      await vi.advanceTimersByTimeAsync(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY] + 10);
      await flush();
      expect(removeSession).toHaveBeenCalledWith('sess-x', true, 'tenant-1');
      expect(store.rows.has('sess-x')).toBe(false);
    });

    // TASK-1184 E-8 rerun (2026-11-24): a pod partitioned from Valkey reached grace expiry, its ownership
    // check failed fast (F7's command timeout) and it FINALIZED sessions the client had already resumed
    // on a healthy pod — 5 of 10 lost ~2.8 min of audio. An unanswerable check must never finalize.
    it('a grace expiry whose ownership check FAILS does not finalize; it re-checks until the store answers', async () => {
      const a = pod();
      const onA = await connect(a.gateway);
      a.gateway.handleDisconnect(onA as never);
      await flush();
      const remove = vi
        .spyOn(store, 'remove')
        .mockRejectedValueOnce(new Error('Command timed out'))
        .mockRejectedValueOnce(new Error('Command timed out'));

      await vi.advanceTimersByTimeAsync(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY] + 10);
      await flush();
      expect(removeSession).not.toHaveBeenCalled();
      expect(bindingClear).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(GRACE_EXPIRY_RECHECK_MS + 10);
      await flush();
      expect(removeSession).not.toHaveBeenCalled();

      // The store answers: still ours → now (and only now) finalize.
      await vi.advanceTimersByTimeAsync(GRACE_EXPIRY_RECHECK_MS + 10);
      await flush();
      expect(remove).toHaveBeenCalledTimes(3);
      expect(removeSession).toHaveBeenCalledWith('sess-x', true, 'tenant-1');
    });

    it('a failed check at grace expiry, then the client resumes on B: when the store answers, A hands over — no finalize', async () => {
      const a = pod();
      const b = pod();
      const onA = await connect(a.gateway);
      a.gateway.handleDisconnect(onA as never);
      await flush();
      vi.spyOn(store, 'remove').mockRejectedValueOnce(new Error('Command timed out'));

      await vi.advanceTimersByTimeAsync(STT_GATEWAY_DEFAULTS[STT_RESUME_GRACE_MS_KEY] + 10);
      await flush();
      await connect(b.gateway);
      await vi.advanceTimersByTimeAsync(GRACE_EXPIRY_RECHECK_MS + 10);
      await flush();

      expect(removeSession).not.toHaveBeenCalled();
      expect(bindingClear).not.toHaveBeenCalled();
      expect(a.gateway.getActiveSessionCount()).toBe(0);
      expect(store.rows.get('sess-x')?.owner).toBeTruthy();
    });

    it('404-over-403: a different user cannot take the stored session over (generic 4401)', async () => {
      const a = pod();
      const b = pod();
      await connect(a.gateway, 'sess-x');
      const intruder = await connect(b.gateway, 'sess-x', 'user-2');
      expect(intruder.close).toHaveBeenCalledWith(WS_CLOSE_CODES.AUTH_FAILED, WS_GENERIC_AUTH_REASON);
    });
  });

  describe('duplicate owner — close 4409 on the pod that lost the lease', () => {
    it('A, still holding a live socket, is fenced on its next write: 4409 and no finalize', async () => {
      const a = pod();
      const b = pod();
      const onA = await connect(a.gateway);
      await connect(b.gateway);

      results.next(final(0, 'after takeover'));
      await flush();
      expect(onA.close).toHaveBeenCalledWith(WS_CLOSE_CODES.SESSION_SUPERSEDED, WS_SESSION_SUPERSEDED_REASON);
      expect(removeSession).not.toHaveBeenCalled();
      expect(a.gateway.getActiveSessionCount()).toBe(0);
    });
  });

  describe('SIGTERM drain (OD-12, OD-16)', () => {
    it('flushes the audio ack, closes 1012 with a reconnect hint, releases the lease and never finalizes', async () => {
      const a = pod();
      const onA = await connect(a.gateway);
      await a.gateway.handleMessage(onA as never, Buffer.alloc(640) as never, true);
      await a.gateway.onModuleDestroy();

      const sent = frames(onA);
      expect(sent.filter((f) => f.type === 'audio_ack').at(-1)).toEqual({ type: 'audio_ack', seq: 1 });
      expect(onA.close).toHaveBeenCalledWith(WS_CLOSE_CODES.SERVICE_RESTART, expect.any(String));
      expect(JSON.parse(String(onA.close.mock.calls[0]![1]))).toEqual({ code: 'DRAINING', retryAfterSeconds: 0 });
      expect(removeSession).not.toHaveBeenCalled();
      expect(bindingClear).not.toHaveBeenCalled();
      expect(store.rows.get('sess-x')?.owner).toBe('');
    });

    it('stops admitting: a handshake during the drain is closed 1012 before its ticket is consumed', async () => {
      const a = pod();
      await a.gateway.onModuleDestroy();
      const late = await connect(a.gateway, 'sess-late');
      expect(late.close).toHaveBeenCalledWith(WS_CLOSE_CODES.SERVICE_RESTART, expect.any(String));
      expect(store.rows.has('sess-late')).toBe(false);
    });

    it('after a drain, the session resumes on another pod', async () => {
      const a = pod();
      const b = pod();
      const onA = await connect(a.gateway);
      results.next(final(0, 'kept'));
      await flush();
      await a.gateway.onModuleDestroy();

      const onB = await connect(b.gateway);
      await send(b.gateway, onB, { type: 'resume', sessionId: 'sess-x', lastSeq: 0 });
      expect(frames(onB).find((f) => f.type === 'resumed')).toBeDefined();
      expect(transcripts(onB).map((t) => t.text)).toEqual(['kept']);
    });
  });

  // F-E6-13 (lab E-6 r8, 2026-11-28): resumes that reached a live pod while the store claim timed out
  // (54 + 22 "Session-state claim failed" lines, `Command timed out`) got a fresh pod-local session and
  // `resume_failed / unknown_session` — "the session is gone" when it was only unreachable. The client
  // dropped its replay ring; a later same-pod rebind accepted `audioFromSeq` above the hole and acked
  // over it (5 991 + 2 893 acked frames never stored). A store that could not answer is retryable.
  describe('F-E6-13 — a resume onto a session whose store claim failed', () => {
    it('closes 1013 SESSION_STORE_UNAVAILABLE instead of resume_failed, finalizes nothing, and the retry resumes from the store', async () => {
      const a = pod();
      const b = pod();
      const onA = await connect(a.gateway);
      results.next(final(0, 'one'));
      for (let i = 0; i < 3; i++) await a.gateway.handleMessage(onA as never, Buffer.alloc(640) as never, true);
      await flush();
      await vi.advanceTimersByTimeAsync(STT_GATEWAY_DEFAULTS['sttStreaming.audioAckIntervalMs']);
      a.gateway.handleDisconnect(onA as never);
      await flush();

      vi.spyOn(store, 'claim').mockRejectedValueOnce(new Error('Command timed out'));
      const onB = await connect(b.gateway);
      await send(b.gateway, onB, { type: 'resume', sessionId: 'sess-x', lastSeq: 1, audioFromSeq: 4 });

      expect(frames(onB).filter((f) => f.type === 'resume_failed')).toEqual([]);
      expect(onB.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.stringContaining('"SESSION_STORE_UNAVAILABLE"'));
      expect(removeSession).not.toHaveBeenCalled();
      expect(b.gateway.getActiveSessionCount()).toBe(0);

      // The store answers again: the retry continues the stored session (no pod-local leftover to rebind).
      const retry = await connect(b.gateway);
      expect(frames(retry).find((f) => f.type === 'ready')).toMatchObject({ audioAckSeq: 3 });
      await send(b.gateway, retry, { type: 'resume', sessionId: 'sess-x', lastSeq: 1, audioFromSeq: 4 });
      expect(frames(retry).find((f) => f.type === 'resumed')).toEqual({ type: 'resumed', sessionId: 'sess-x', fromSeq: 2 });
      expect(frames(retry).filter((f) => f.type === 'resume_failed')).toEqual([]);
    });

    it('a session that is really gone (the store answered: nothing held) is still refused as unknown_session', async () => {
      const b = pod();
      const onB = await connect(b.gateway, 'sess-gone');
      await send(b.gateway, onB, { type: 'resume', sessionId: 'sess-gone', lastSeq: 5, audioFromSeq: 9 });
      expect(frames(onB).find((f) => f.type === 'resume_failed')).toMatchObject({ reason: 'unknown_session' });
      expect(onB.close).not.toHaveBeenCalled();
    });
  });
});
