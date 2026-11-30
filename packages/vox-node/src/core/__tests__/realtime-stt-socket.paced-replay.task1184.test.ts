/**
 * TASK-1184 W8 E2 (OD-W7-38, 2026-11-23) — ack-paced resume replay in `RealtimeSttSocket`, the
 * Node twin of the browser `SttWebSocketClient`'s.
 *
 * Lab E-18 node repeat: on every resume the socket replayed its whole ring at once into the
 * gateway's per-session in-flight cap (160 KiB), and the gateway shed it (1013 AUDIO_BACKPRESSURE)
 * 6–7 times in a row. The replay now goes out in windows of at most `REPLAY_WINDOW_BYTES` (128 KiB);
 * the next window waits for an `audio_ack` covering the previous window's last seq. Live audio
 * produced meanwhile queues behind the replay, in seq order. A replay under one window is one burst.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REPLAY_WINDOW_BYTES, STT_ACK_STALL_CLOSE_CODE } from '@arcaai/types';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };
/** 30 frames of this size are 960 000 B: 30 s of audio, half the default 60 s replay ring (OD-W7-39). */
const BIG = 32_000;

const pcm = (id: number, bytes = 640) => {
  const a = new Uint8Array(bytes);
  a[0] = id;
  return a;
};
const binary = (ws: FakeWebSocket) => ws.sent.filter((d): d is Uint8Array => typeof d !== 'string');
const audioIds = (ws: FakeWebSocket) => binary(ws).map((d) => d[0]);
const binaryBytes = (ws: FakeWebSocket) => binary(ws).reduce((n, d) => n + d.byteLength, 0);
const controls = (ws: FakeWebSocket) =>
  ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const ack = (ws: FakeWebSocket, seq: number) => ws.emitMessage(JSON.stringify({ type: 'audio_ack', seq }));
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('RealtimeSttSocket — TASK-1184 W8 E2 ack-paced resume replay', () => {
  let refreshTicket: (sessionId: string) => Promise<{ ticket: string; ticketExpiresAt: number }>;

  const make = () =>
    new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>(() => {}) : Promise.resolve()),
      refreshTicket,
      // TASK-1184 W8 E7 — pinned to the pre-E7 linear 500 ms: the policy default's first backoff
      // (1 000 ms) equals RESUME_READY_GRACE_MS, which the sleep double treats as the grace wait.
      resumeDelayMs: 500,
    });

  /** Connect, send `frames` (all left unacked), drop, and resume onto a second socket. */
  const resumeWith = async (frames: Uint8Array[]) => {
    const socket = make();
    const connecting = socket.connect();
    const first = await FakeWebSocket.opened();
    first.emitOpen();
    await connecting;
    first.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    for (const frame of frames) socket.sendPcm16(frame);
    first.emitClose(1006);
    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    expect(second).not.toBe(first);
    second.emitOpen();
    await flush();
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    await flush();
    return { socket, second };
  };

  beforeEach(() => {
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    refreshTicket = vi.fn(async () => ({ ticket: `tkt-${FakeWebSocket.instances.length + 1}`, ticketExpiresAt: 9_000_000_000_000 }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('the window is 128 KiB', () => {
    expect(REPLAY_WINDOW_BYTES).toBe(131_072);
  });

  it('(c) 960 000 B unacked: one window at a time, each released by an ack covering the last, drained in order with no duplicate seq', async () => {
    const { second } = await resumeWith(range(1, 30).map((id) => pcm(id, BIG)));
    expect(controls(second).find((m) => m.type === 'resume')).toEqual({ type: 'resume', sessionId: 'sess-1', lastSeq: 0, audioFromSeq: 1 });

    // First window only: 4 x 32 000 = 128 000 B ≤ 131 072.
    expect(audioIds(second)).toEqual([1, 2, 3, 4]);
    expect(binaryBytes(second)).toBeLessThanOrEqual(REPLAY_WINDOW_BYTES);

    // An ack that does not cover the window's last seq releases nothing.
    ack(second, 3);
    expect(audioIds(second)).toEqual([1, 2, 3, 4]);

    ack(second, 4);
    expect(audioIds(second)).toEqual(range(1, 8));
    for (let last = 8; last < 30; last = Math.min(last + 4, 30)) {
      const before = binaryBytes(second);
      ack(second, last);
      expect(binaryBytes(second) - before).toBeLessThanOrEqual(REPLAY_WINDOW_BYTES);
    }
    expect(audioIds(second)).toEqual(range(1, 30));
    expect(new Set(audioIds(second)).size).toBe(30);
  });

  it('(d) live frames sent during the replay go out after it, in seq order', async () => {
    const { socket, second } = await resumeWith(range(1, 30).map((id) => pcm(id, BIG)));
    socket.sendPcm16(pcm(31));
    socket.sendPcm16(pcm(32));
    expect(audioIds(second)).toEqual([1, 2, 3, 4]);
    for (const last of [4, 8, 12, 16, 20, 24, 28]) ack(second, last);
    expect(audioIds(second)).toEqual(range(1, 32));
    // Drained: normal sending resumes, frame by frame.
    socket.sendPcm16(pcm(33));
    expect(audioIds(second)).toEqual(range(1, 33));
  });

  it('(e) a replay smaller than one window goes out in one burst, exactly as before', async () => {
    const { socket, second } = await resumeWith([pcm(1), pcm(2), pcm(3)]);
    expect(audioIds(second)).toEqual([1, 2, 3]);
    socket.sendPcm16(pcm(4));
    expect(audioIds(second)).toEqual([1, 2, 3, 4]);
  });

  it('(f) the ack-stall timeout still fires during a paced replay with no inbound frame', async () => {
    const { second } = await resumeWith(range(1, 30).map((id) => pcm(id, BIG)));
    expect(audioIds(second)).toEqual([1, 2, 3, 4]);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(second.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(second.closeCode).toBe(STT_ACK_STALL_CLOSE_CODE);
    // Nothing else of the replay went out on the dead socket.
    expect(audioIds(second)).toEqual([1, 2, 3, 4]);
  });

  it('a pause sent during the replay goes out after the queued audio (both sides keep counting in step)', async () => {
    const { socket, second } = await resumeWith(range(1, 30).map((id) => pcm(id, BIG)));
    socket.sendControl({ type: 'pause' });
    const pauseIndex = second.sent.findIndex((d) => typeof d === 'string' && d.includes('"pause"'));
    const lastAudioIndex = second.sent.reduce<number>((at, d, i) => (typeof d !== 'string' ? i : at), -1);
    expect(audioIds(second)).toEqual(range(1, 30));
    expect(pauseIndex).toBeGreaterThan(lastAudioIndex);
  });
});
