/**
 * TASK-1184 — zero-loss audio and resumable closes in `RealtimeSttSocket` (the Node twin of the
 * browser `SttWebSocketClient`).
 *
 * W2 (OD-10/OD-13): every PCM frame is numbered and held until `{type:'audio_ack', seq}` (or
 * `ready.audioAckSeq`); a resume waits for `ready`, sends `audioFromSeq` and replays the held
 * frames before new audio. A frame larger than the gateway's frame bound is split.
 * W3 (OD-15/OD-16): 1012 and 1013 auto-resume; a 1013 `retryAfterMs` is a floor on the delay.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_AUDIO_FRAME_BYTES, RESUME_READY_GRACE_MS, RealtimeSttSocket } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

const pcm = (id: number, bytes = 640) => {
  const a = new Uint8Array(bytes);
  a[0] = id;
  return a;
};
const audioIds = (ws: FakeWebSocket) => ws.sent.filter((d) => typeof d !== 'string').map((d) => (d as Uint8Array)[0]);
const controls = (ws: FakeWebSocket) =>
  ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('RealtimeSttSocket — TASK-1184 zero-loss audio', () => {
  let sleeps: number[];
  let refreshTicket: (sessionId: string) => Promise<{ ticket: string; ticketExpiresAt: number }>;

  const make = () =>
    new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      // Backoff sleeps return at once; the ready-grace wait behaves like a real clock (the test's
      // `ready` frame always arrives first).
      sleep: (ms: number) => {
        if (ms === RESUME_READY_GRACE_MS) return new Promise<void>(() => {});
        sleeps.push(ms);
        return Promise.resolve();
      },
      refreshTicket,
      // TASK-1184 W8 E7 — pinned to the pre-E7 linear 500 ms: the policy default's first backoff
      // (1 000 ms) equals RESUME_READY_GRACE_MS, which the sleep double treats as the grace wait.
      resumeDelayMs: 500,
    });

  const connect = async (socket: RealtimeSttSocket) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    return ws;
  };

  /** Drop the socket; the auto-resume opens a second one, which reports `audioAckSeq` on ready. */
  const dropAndResume = async (first: FakeWebSocket, code: number, audioAckSeq: number, reason?: string) => {
    first.emitClose(code, reason);
    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    expect(second).not.toBe(first);
    second.emitOpen();
    await flush();
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq }));
    await flush();
    return second;
  };

  beforeEach(() => {
    sleeps = [];
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    refreshTicket = vi.fn(async () => ({ ticket: `tkt-${FakeWebSocket.instances.length + 1}`, ticketExpiresAt: 9_000_000_000_000 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('holds sent frames until acked', async () => {
    const socket = make();
    const ws = await connect(socket);
    for (let i = 1; i <= 3; i++) socket.sendPcm16(pcm(i));
    expect(socket.unackedAudioFrames).toBe(3);
    ws.emitMessage(JSON.stringify({ type: 'audio_ack', seq: 2 }));
    expect(socket.unackedAudioFrames).toBe(1);
    expect(socket.lastAudioAckSeq).toBe(2);
  });

  // OD-W7-63 (2026-11-29, lab E-6 r12) raised the default from 60 s (OD-W7-39) to 120 s.
  it('W8 E4 (OD-W7-63) — the default ring holds 120 s of 16 kHz PCM16 and evicts the oldest past it', async () => {
    const socket = make();
    await connect(socket);
    // 121 one-second frames (32 000 bytes each).
    for (let i = 1; i <= 121; i++) socket.sendPcm16(pcm(i, 32_000));
    expect(socket.unackedAudioFrames).toBe(120);
  });

  it('a resume waits for ready, sends audioFromSeq and replays the unacked frames before new audio', async () => {
    const socket = make();
    const first = await connect(socket);
    for (let i = 1; i <= 4; i++) socket.sendPcm16(pcm(i));
    first.emitMessage(JSON.stringify({ type: 'audio_ack', seq: 1 }));

    const second = await dropAndResume(first, 1006, 2);
    const resume = controls(second).find((m) => m.type === 'resume');
    expect(resume).toEqual({ type: 'resume', sessionId: 'sess-1', lastSeq: 0, audioFromSeq: 3 });
    expect(audioIds(second)).toEqual([3, 4]);
    socket.sendPcm16(pcm(5));
    expect(audioIds(second)).toEqual([3, 4, 5]);
    expect(second.sent.findIndex((d) => typeof d === 'string')).toBe(0);
  });

  it('splits a frame above the gateway frame bound, numbering each piece', async () => {
    const socket = make();
    const ws = await connect(socket);
    socket.sendPcm16(new Uint8Array(MAX_AUDIO_FRAME_BYTES * 2 + 2));
    const sizes = ws.sent.filter((d) => typeof d !== 'string').map((d) => (d as Uint8Array).byteLength);
    expect(sizes).toEqual([MAX_AUDIO_FRAME_BYTES, MAX_AUDIO_FRAME_BYTES, 2]);
    expect(socket.unackedAudioFrames).toBe(3);
  });

  it('does not number or send audio while capture is paused', async () => {
    const socket = make();
    const ws = await connect(socket);
    socket.sendPcm16(pcm(1));
    socket.sendControl({ type: 'pause' });
    socket.sendPcm16(pcm(2));
    socket.sendControl({ type: 'resume-capture' });
    socket.sendPcm16(pcm(3));
    expect(audioIds(ws)).toEqual([1, 3]);
    ws.emitMessage(JSON.stringify({ type: 'audio_ack', seq: 2 }));
    expect(socket.unackedAudioFrames).toBe(0);
  });

  it('a 1012 drain close auto-resumes', async () => {
    const socket = make();
    const first = await connect(socket);
    socket.sendPcm16(pcm(1));
    const second = await dropAndResume(first, 1012, 0);
    expect(audioIds(second)).toEqual([1]);
  });

  it('a 1013 close waits at least its retryAfterSeconds before resuming', async () => {
    const socket = make();
    const first = await connect(socket);
    await dropAndResume(first, 1013, 0, JSON.stringify({ code: 'AUDIO_BACKPRESSURE', retryAfterSeconds: 2.5 }));
    expect(sleeps[0]).toBeGreaterThanOrEqual(2_500);
  });

  it('a 1013 close with an older retryAfterMs is honoured too', async () => {
    const socket = make();
    const first = await connect(socket);
    await dropAndResume(first, 1013, 0, JSON.stringify({ reason: 'STT_CAPACITY_EXCEEDED', retryAfterMs: 4_000 }));
    expect(sleeps[0]).toBeGreaterThanOrEqual(4_000);
  });

  // Orchestrator follow-up (OD-16): the hint is a FLOOR, with jitter ABOVE it, for 1012 and 1013.
  // Client backoff here: resumeDelayMs 500 (pinned in `make`; the default before TASK-1184 W8 E7).
  it('1013 STT_CAPACITY_EXCEEDED (fleet) — the resume waits at least retryAfterSeconds', async () => {
    const socket = make();
    const first = await connect(socket);
    await dropAndResume(first, 1013, 0, JSON.stringify({ code: 'STT_CAPACITY_EXCEEDED', scope: 'fleet', retryAfterSeconds: 7 }));
    expect(sleeps[0]).toBeGreaterThanOrEqual(7_000);
  });

  it('the jitter goes ON TOP of the server hint', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const socket = make();
    const first = await connect(socket);
    await dropAndResume(first, 1013, 0, JSON.stringify({ code: 'STT_CAPACITY_EXCEEDED', scope: 'fleet', retryAfterSeconds: 7 }));
    // 7 s + 0.5 x max(50 % of the hint, 500 ms) = 8.75 s.
    expect(sleeps[0]).toBe(8_750);
  });

  it('1012 DRAINING — its retryAfterSeconds is honoured too', async () => {
    const socket = make();
    const first = await connect(socket);
    await dropAndResume(first, 1012, 0, JSON.stringify({ code: 'DRAINING', retryAfterSeconds: 2 }));
    expect(sleeps[0]).toBeGreaterThanOrEqual(2_000);
  });

  it('holds nothing against a gateway that does not acknowledge audio', async () => {
    const socket = make();
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1 }));
    socket.sendPcm16(pcm(1));
    expect(socket.unackedAudioFrames).toBe(0);
  });
});
