/**
 * TASK-1184 W8 E5 — the gateway must not drop frames that arrive before its message handler exists.
 *
 * `handleConnection` awaits the ticket consume, the binding/meta lookups and the store claim before
 * it attaches `client.on('message', …)`. A client that streams on `open` (an older SDK build, a
 * third-party client) used to lose those frames uncounted, so the gateway's audio seq ran behind the
 * client's and the client's last frames were never acked (lab E-18's false 4504). The gateway now
 * buffers every inbound frame from the moment the connection is accepted, bounded by
 * `sttStreaming.audioInFlightMaxBytes`, and drains it in arrival order once the handshake completes.
 */
import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import { register } from 'prom-client';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_AUDIO_DURABILITY_LEVEL_KEY, STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY, STT_GATEWAY_DEFAULTS } from '@arcaai/applications';
import { SttWsGateway, WS_CLOSE_CODES } from '../stt-ws.gateway';

const PREHANDSHAKE_FRAMES_TOTAL = 'stt_gateway_prehandshake_frames_total';

/** A ws stand-in that really dispatches `message` events to whatever listeners are attached. */
class FakeSocket extends EventEmitter {
  send = vi.fn();
  close = vi.fn();
  ping = vi.fn();
  terminate = vi.fn();
  readyState = 1;
  OPEN = 1;
  bufferedAmount = 0;
  binary(fill: number, bytes = 640): void {
    this.emit('message', Buffer.alloc(bytes, fill), true);
  }
  text(msg: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(msg)), false);
  }
}

const settingsWith = (rows: Record<string, number> = {}) => {
  const resolved: Record<string, number | string> = { ...STT_GATEWAY_DEFAULTS, [STT_AUDIO_DURABILITY_LEVEL_KEY]: 'none', ...rows };
  return {
    hasSetting: vi.fn((key: string) => key in resolved),
    getValueWithDefault: vi.fn(<T>(key: string, fallback: T) => (key in resolved ? (resolved[key] as unknown as T) : fallback)),
  };
};

const sent = (socket: FakeSocket): Array<Record<string, unknown>> =>
  socket.send.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as Record<string, unknown>);

async function counterValue(name: string): Promise<number> {
  const metric = register.getSingleMetric(name);
  if (!metric) return Number.NaN;
  const { values } = await metric.get();
  return values.reduce((sum, v) => sum + v.value, 0);
}

describe('SttWsGateway — TASK-1184 W8 E5 pre-handshake frame buffer', () => {
  let gateway: SttWsGateway;
  let bridgeService: Record<string, ReturnType<typeof vi.fn>>;
  /** The pending ticket consume; resolving it lets the handshake continue. */
  let releaseTicket: Array<(valid: boolean) => void>;

  const build = (rows: Record<string, number> = {}) => {
    releaseTicket = [];
    const results = new Subject<Record<string, unknown>>();
    bridgeService = {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => results.asObservable()),
      unsubscribeFromResults: vi.fn(),
      isAudioBacklogSaturated: vi.fn(() => false),
    };
    const streamTicketService = {
      // Slow handshake: the consume resolves only when the test says so.
      consumeTicket: vi.fn(
        (ticket: string) =>
          new Promise((resolve) => {
            releaseTicket.push((valid) =>
              resolve(
                valid
                  ? {
                      userId: 'user-1',
                      tenantId: 'tenant-1',
                      scope: `stt_session:${ticket.replace(/^t-/, '')}`,
                      exp: Date.now() + 30_000,
                      impersonatedBy: null,
                    }
                  : null,
              ),
            );
          }),
      ),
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

  /** Start a handshake; it stays parked on the ticket consume until `release(valid)`. */
  const startConnect = (sessionId = 'sess-pre') => {
    const socket = new FakeSocket();
    const done = gateway.handleConnection(socket as never, { url: `/ws/stt/stream?sessionId=${sessionId}&ticket=t-${sessionId}` } as never);
    const release = async (valid = true) => {
      releaseTicket.shift()!(valid);
      await done;
    };
    return { socket, release };
  };

  /** [seq, first byte] of every frame forwarded to STT, in call order. */
  const forwarded = () => bridgeService.writeAudioFrame.mock.calls.map((c: unknown[]) => [c[1], (c[2] as Buffer)[0]]);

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

  it('(a) forwards frames sent before the handshake resolved as seq 1..3, then later frames as 4.. in order', async () => {
    const before = await counterValue(PREHANDSHAKE_FRAMES_TOTAL);
    const { socket, release } = startConnect();
    socket.binary(1);
    socket.binary(2);
    socket.binary(3);
    expect(bridgeService.writeAudioFrame).not.toHaveBeenCalled();

    await release();
    socket.binary(4);
    socket.binary(5);

    expect(forwarded()).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
      [4, 4],
      [5, 5],
    ]);
    // `ready` still leads the outbound stream, as for a client that waited for it.
    expect(sent(socket)[0]).toMatchObject({ type: 'ready', audioAckSeq: 0 });
    expect((await counterValue(PREHANDSHAKE_FRAMES_TOTAL)) - before).toBe(3);
  });

  it('(b) handles an early `resume` text frame in order, before the audio that followed it', async () => {
    // A first life of the session forwards 1..2, then the socket drops inside the grace window.
    const first = startConnect('sess-resume');
    await first.release();
    first.socket.binary(1);
    first.socket.binary(2);
    gateway.handleDisconnect(first.socket as never);

    // The reconnect sends its resume and replays from its oldest unacked frame without waiting.
    const again = startConnect('sess-resume');
    again.socket.text({ type: 'resume', sessionId: 'sess-resume', lastSeq: 0, audioFromSeq: 2 });
    again.socket.binary(22);
    again.socket.binary(33);
    await again.release();
    again.socket.binary(44);

    // The resume re-aligned the counter BEFORE the audio behind it: 22 is the replay of seq 2 (already
    // written, so not written twice) and 33, 44 continue at 3, 4. Handled after the audio, the resume
    // would have found 22 and 33 held unnumbered and dropped them.
    expect(forwarded()).toEqual([
      [1, 1],
      [2, 2],
      [3, 33],
      [4, 44],
    ]);
    const types = sent(again.socket).map((f) => f.type);
    expect(types.slice(0, 2)).toEqual(['ready', 'resumed']);
  });

  it('(c) a buffer over `audioInFlightMaxBytes` closes 1013 AUDIO_BACKPRESSURE before the handshake completes', async () => {
    build({ [STT_AUDIO_IN_FLIGHT_MAX_BYTES_KEY]: 1_000 });
    const { socket, release } = startConnect('sess-cap');
    socket.binary(1);
    expect(socket.close).not.toHaveBeenCalled();
    socket.binary(2);

    expect(socket.close).toHaveBeenCalledTimes(1);
    const [code, reason] = socket.close.mock.calls[0] as [number, string];
    expect(code).toBe(WS_CLOSE_CODES.TRY_AGAIN_LATER);
    expect(JSON.parse(reason)).toMatchObject({ code: 'AUDIO_BACKPRESSURE', retryAfterSeconds: expect.any(Number) });
    expect(JSON.parse(reason).retryAfterSeconds).toBeGreaterThanOrEqual(1);

    await release();
    socket.binary(3);
    // Nothing is forwarded and the shed socket never becomes a session.
    expect(bridgeService.writeAudioFrame).not.toHaveBeenCalled();
    expect(sent(socket).some((f) => f.type === 'ready')).toBe(false);
    expect(socket.close).toHaveBeenCalledTimes(1);
  });

  it('(d) a handshake failure discards the buffer and closes as today', async () => {
    const { socket, release } = startConnect('sess-bad');
    socket.binary(1);
    socket.text({ type: 'stop' });
    await release(false);
    socket.binary(2);

    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(socket.close.mock.calls[0]).toEqual([WS_CLOSE_CODES.AUTH_FAILED, expect.any(String)]);
    expect(bridgeService.writeAudioFrame).not.toHaveBeenCalled();
    expect(bridgeService.writeControlCommand).not.toHaveBeenCalled();
    expect(socket.send).not.toHaveBeenCalled();
    expect(socket.listenerCount('message')).toBe(0);
  });
});
