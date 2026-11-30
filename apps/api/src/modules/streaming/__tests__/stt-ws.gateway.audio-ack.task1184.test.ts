/**
 * TASK-1184 W2 — zero-loss audio on the STT WS gateway (OD-9, OD-10, AC-3, AC-6).
 *
 * The gateway tells the client which audio is DURABLE: `{type:'audio_ack', seq}` carries the
 * highest seq such that every frame forwarded at or below it has a resolved XADD. The client keeps
 * every unacked frame and replays it after a reconnect (`resume.audioFromSeq`), and STT drops the
 * duplicates by seq (OD-14). Memory is bounded: a per-session in-flight cap and the audio writer's
 * global backlog both shed the session with close 1013 and a JSON reason, never a silent drop.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  STT_AUDIO_ACK_INTERVAL_MS_KEY,
  STT_AUDIO_DURABILITY_LEVEL_KEY,
  STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY,
  STT_GATEWAY_DEFAULTS,
} from '@arcaai/applications';
import { SttWsGateway, WS_CLOSE_CODES } from '../stt-ws.gateway';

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

const createMockSocket = (): MockSocket => ({
  send: vi.fn(),
  close: vi.fn(),
  on: vi.fn(),
  ping: vi.fn(),
  terminate: vi.fn(),
  readyState: 1,
  OPEN: 1,
  bufferedAmount: 0,
});

// W2's ungated ack: level `none` pinned (the code default is `local` since W2d / E-3; the
// WAITAOF-gated ack has its own suite, `stt-ws.gateway.audio-durability.task1184.test.ts`).
const settingsWith = (rows: Record<string, number> = {}) => {
  const resolved: Record<string, number | string> = { ...STT_GATEWAY_DEFAULTS, [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none', ...rows };
  return {
    hasSetting: vi.fn((key: string) => key in resolved),
    getValueWithDefault: vi.fn(<T>(key: string, fallback: T) => (key in resolved ? (resolved[key] as unknown as T) : fallback)),
  };
};

interface Deferred {
  resolve: () => void;
  reject: (err: Error) => void;
}

const frames = (socket: MockSocket): Array<Record<string, unknown>> =>
  socket.send.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as Record<string, unknown>);
const acks = (socket: MockSocket) => frames(socket).filter((f) => f.type === 'audio_ack');

describe('SttWsGateway — TASK-1184 W2 audio ack, bounded queue and replay', () => {
  let gateway: SttWsGateway;
  let writes: Array<{ seq: number; deferred: Deferred }>;
  let bridgeService: Record<string, ReturnType<typeof vi.fn>>;
  let saturated: boolean;

  const ACK_MS = STT_GATEWAY_DEFAULTS[STT_AUDIO_ACK_INTERVAL_MS_KEY];

  const build = (rows: Record<string, number> = {}) => {
    writes = [];
    saturated = false;
    const results = new Subject<Record<string, unknown>>();
    bridgeService = {
      writeAudioFrame: vi.fn(
        (_sid: string, seq: number) =>
          new Promise<void>((resolve, reject) => {
            writes.push({ seq, deferred: { resolve, reject } });
          }),
      ),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => results.asObservable()),
      unsubscribeFromResults: vi.fn(),
      isAudioBacklogSaturated: vi.fn(() => saturated),
    };
    const streamTicketService = {
      consumeTicket: vi.fn(async (ticket: string) => ({
        userId: 'user-1',
        tenantId: 'tenant-1',
        scope: `stt_session:${ticket.replace(/^t-/, '')}`,
        exp: Date.now() + 30_000,
        impersonatedBy: null,
      })),
    };
    const sessionBinding = {
      lookupBinding: vi.fn().mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-1' }),
      lookupSessionMeta: vi.fn().mockResolvedValue(null),
      lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
      bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
      markAudioForwarded: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
    };
    gateway = new SttWsGateway(
      { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as never,
      bridgeService as never,
      streamTicketService as never,
      sessionBinding as never,
      { enqueue: vi.fn() } as never,
      { publishLocalCount: vi.fn().mockResolvedValue(undefined), publishLocalTenantCounts: vi.fn().mockResolvedValue(undefined) } as never,
      undefined,
      settingsWith(rows) as never,
    );
  };

  const connect = async (sessionId = 'sess-ack'): Promise<MockSocket> => {
    const socket = createMockSocket();
    await gateway.handleConnection(socket as never, { url: `/ws/stt/stream?sessionId=${sessionId}&ticket=t-${sessionId}` } as never);
    return socket;
  };
  const sendPcm = (socket: MockSocket, bytes = 640) => gateway.handleMessage(socket as never, Buffer.alloc(bytes, 1) as never, true);
  const sendJson = (socket: MockSocket, msg: Record<string, unknown>) => gateway.handleMessage(socket as never, JSON.stringify(msg));
  /** Resolve the XADD of every write whose seq is in `seqs`, then let the promise callbacks run. */
  const resolve = async (...seqs: number[]) => {
    for (const w of writes.filter((x) => seqs.includes(x.seq))) w.deferred.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
    build();
  });

  afterEach(async () => {
    await gateway.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('audio_ack (OD-10, AC-3)', () => {
    it('acks the highest seq whose XADD resolved, batched on the ack interval', async () => {
      const socket = await connect();
      await sendPcm(socket);
      await sendPcm(socket);
      await sendPcm(socket);
      await resolve(1, 2, 3);

      expect(acks(socket)).toEqual([]);
      await vi.advanceTimersByTimeAsync(ACK_MS);
      expect(acks(socket)).toEqual([{ type: 'audio_ack', seq: 3 }]);
    });

    it('never acks past a frame whose write is still pending, even when later ones resolved', async () => {
      const socket = await connect();
      await sendPcm(socket);
      await sendPcm(socket);
      await sendPcm(socket);
      await resolve(1, 3);
      await vi.advanceTimersByTimeAsync(ACK_MS);
      expect(acks(socket).at(-1)).toEqual({ type: 'audio_ack', seq: 1 });

      await resolve(2);
      await vi.advanceTimersByTimeAsync(ACK_MS);
      expect(acks(socket).at(-1)).toEqual({ type: 'audio_ack', seq: 3 });
    });

    it('sends no ack frame on a tick where nothing new became durable', async () => {
      const socket = await connect();
      await sendPcm(socket);
      await resolve(1);
      await vi.advanceTimersByTimeAsync(ACK_MS * 5);
      expect(acks(socket)).toEqual([{ type: 'audio_ack', seq: 1 }]);
    });

    it('reports the durable seq on `ready`, so a reconnecting client knows what to replay', async () => {
      const socket = await connect();
      expect(frames(socket).find((f) => f.type === 'ready')).toMatchObject({ audioAckSeq: 0 });
      await sendPcm(socket);
      await resolve(1);
      gateway.handleDisconnect(socket as never);

      const again = await connect();
      expect(frames(again).find((f) => f.type === 'ready')).toMatchObject({ audioAckSeq: 1 });
    });
  });

  describe('bounded queue + explicit shed (OD-9, AC-6)', () => {
    it('a failed XADD sheds the session with 1013 and a JSON reason, after acking what IS durable', async () => {
      const socket = await connect();
      await sendPcm(socket);
      await sendPcm(socket);
      await resolve(1);
      writes.find((w) => w.seq === 2)!.deferred.reject(new Error('READONLY'));
      await Promise.resolve();
      await Promise.resolve();

      expect(acks(socket).at(-1)).toEqual({ type: 'audio_ack', seq: 1 });
      expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
      const reason = JSON.parse(String(socket.close.mock.calls[0]![1])) as Record<string, unknown>;
      expect(reason).toEqual({ code: 'AUDIO_WRITE_FAILED', retryAfterSeconds: 1 });
    });

    it('sheds a session whose un-acked audio exceeds the per-session in-flight cap, without forwarding the frame', async () => {
      build({ [STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY]: 2_000 });
      const socket = await connect();
      await sendPcm(socket, 640);
      await sendPcm(socket, 640);
      await sendPcm(socket, 640);
      expect(bridgeService.writeAudioFrame).toHaveBeenCalledTimes(3);

      await sendPcm(socket, 640);
      expect(bridgeService.writeAudioFrame).toHaveBeenCalledTimes(3);
      expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.TRY_AGAIN_LATER, expect.any(String));
      expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toEqual({ code: 'AUDIO_BACKPRESSURE', retryAfterSeconds: 1 });

      // Frames still in the socket buffer after the close are not forwarded either.
      await sendPcm(socket, 640);
      expect(bridgeService.writeAudioFrame).toHaveBeenCalledTimes(3);
    });

    it('frees the cap as writes resolve', async () => {
      build({ [STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY]: 2_000 });
      const socket = await connect();
      for (let i = 0; i < 3; i++) await sendPcm(socket, 640);
      await resolve(1, 2, 3);
      for (let i = 0; i < 3; i++) await sendPcm(socket, 640);
      expect(bridgeService.writeAudioFrame).toHaveBeenCalledTimes(6);
      expect(socket.close).not.toHaveBeenCalled();
    });

    it('sheds when the audio writer backlog is saturated gateway-wide', async () => {
      const socket = await connect();
      saturated = true;
      await sendPcm(socket);
      expect(bridgeService.writeAudioFrame).not.toHaveBeenCalled();
      expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toEqual({ code: 'AUDIO_BACKPRESSURE', retryAfterSeconds: 1 });
    });

    it('the shed close is resumable: the session survives into the grace window', async () => {
      const socket = await connect();
      saturated = true;
      await sendPcm(socket);
      gateway.handleDisconnect(socket as never);
      saturated = false;

      const again = await connect();
      expect(frames(again).find((f) => f.type === 'ready')).toBeDefined();
      // W2d — resume first (the published protocol); the shed frame 1 was never written, so it is replayed.
      await sendJson(again, { type: 'resume', sessionId: 'sess-ack', lastSeq: 0, audioFromSeq: 1 });
      await sendPcm(again);
      expect(bridgeService.writeAudioFrame).toHaveBeenCalledTimes(1);
    });
  });

  describe('replay after a reconnect (`resume.audioFromSeq`)', () => {
    it('numbers the replayed frames from audioFromSeq and skips the ones already durable', async () => {
      const socket = await connect();
      for (let i = 0; i < 4; i++) await sendPcm(socket);
      await resolve(1, 2, 3);
      gateway.handleDisconnect(socket as never);

      const again = await connect();
      // The client last SAW ack 2 (the ack for 3 was lost with the socket), so it replays 3, 4 and goes on.
      await sendJson(again, { type: 'resume', sessionId: 'sess-ack', lastSeq: 0, audioFromSeq: 3 });
      await sendPcm(again);
      await sendPcm(again);
      await sendPcm(again);

      const seqs = bridgeService.writeAudioFrame.mock.calls.map((c) => c[1]);
      // 3 is durable (acked server-side) → not written again; 4 was in flight → written again; 5 is new.
      expect(seqs).toEqual([1, 2, 3, 4, 4, 5]);
    });

    it('does not advance the audio clock for a replayed frame', async () => {
      const socket = await connect();
      for (let i = 0; i < 2; i++) await sendPcm(socket, 3_200);
      gateway.handleDisconnect(socket as never);
      const again = await connect();
      await sendJson(again, { type: 'resume', sessionId: 'sess-ack', lastSeq: 0, audioFromSeq: 1 });
      await sendPcm(again, 3_200);
      await sendPcm(again, 3_200);
      await sendPcm(again, 3_200);
      // 3 distinct frames of 100 ms reached the session; the replay of 1 and 2 adds nothing.
      expect(
        (gateway as unknown as { sessionsById: Map<string, { audioBytesForwarded: number }> }).sessionsById.get('sess-ack')!.audioBytesForwarded,
      ).toBe(3 * 3_200);
    });

    it('the end-of-stream frame lands above every seq already forwarded', async () => {
      const socket = await connect();
      for (let i = 0; i < 3; i++) await sendPcm(socket);
      gateway.handleDisconnect(socket as never);
      const again = await connect();
      await sendJson(again, { type: 'resume', sessionId: 'sess-ack', lastSeq: 0, audioFromSeq: 2 });
      await sendJson(again, { type: 'stop' });
      const last = bridgeService.writeAudioFrame.mock.calls.at(-1)!;
      expect(last[1]).toBe(4);
      expect(last[5]).toBe(true);
    });
  });
});
