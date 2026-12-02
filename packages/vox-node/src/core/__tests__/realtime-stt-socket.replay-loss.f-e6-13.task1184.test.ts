/**
 * TASK-1184 F-E6-13 (lab E-6 r8, 2026-11-28) — a resume must never let a cumulative ack cover audio
 * this client already dropped.
 *
 * What r8 showed (`e6r8.tgz`, run a session 01a2208f-2368): its first resume after the stop landed
 * while the store claim timed out, so the gateway built a fresh pod-local session and answered the
 * resume `resume_failed / unknown_session`. The client then cleared its replay ring (frames
 * 1111..1352, never acked) and kept streaming. Its next resume (a same-pod grace rebind) sent
 * `audioFromSeq: 1353`; the gateway re-aligned its counter there ("Resume skips audio this pod never
 * wrote", unwrittenSeqs 1301) and its next ack covered 1111..1352 — 242 acked frames that were never
 * stored. The ring overflowing (a longer outage) leaves the same hole.
 *
 * The rule now: a resume whose replay would start ABOVE `audioAck + 1` because this side dropped the
 * frames in between is refused — no `resume` frame is sent, the socket closes, an `error` event with
 * code `AUDIO_REPLAY_LOST` names the range, and nothing auto-resumes. If the gateway's `ready` shows
 * the dropped frames durable after all (`audioAckSeq` covers them), the resume goes ahead.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_REPLAY_RING_MAX_BYTES, RESUME_READY_GRACE_MS, RealtimeSttSocket, type RealtimeSttCloseEvent, type RealtimeSttSocketOptions } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

const pcm = (id: number, bytes = 640) => {
  const a = new Uint8Array(bytes);
  a[0] = id;
  return a;
};
const controls = (ws: FakeWebSocket) =>
  ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d) as Record<string, unknown>);
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('RealtimeSttSocket — TASK-1184 F-E6-13 no ack over dropped audio', () => {
  let refreshTicket: (sessionId: string) => Promise<{ ticket: string; ticketExpiresAt: number }>;
  let closes: RealtimeSttCloseEvent[];
  let errors: unknown[];

  const make = (overrides: Partial<RealtimeSttSocketOptions> = {}) => {
    const socket = new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>(() => {}) : Promise.resolve()),
      refreshTicket,
      resumeDelayMs: 500,
      ...overrides,
    });
    socket.on('close', (event) => closes.push(event));
    socket.on('error', (error) => errors.push(error));
    return socket;
  };

  const connect = async (socket: RealtimeSttSocket) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    return ws;
  };

  /** Drop the live socket; the auto-resume opens the next one, whose `ready` reports `audioAckSeq`. */
  const dropAndReopen = async (live: FakeWebSocket, audioAckSeq: number) => {
    live.emitClose(1006);
    await flush();
    const next = FakeWebSocket.instances.at(-1)!;
    expect(next).not.toBe(live);
    next.emitOpen();
    await flush();
    next.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq }));
    await flush();
    return next;
  };

  beforeEach(() => {
    closes = [];
    errors = [];
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    refreshTicket = vi.fn(async () => ({ ticket: `tkt-${FakeWebSocket.instances.length + 1}`, ticketExpiresAt: 9_000_000_000_000 }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('r8 sequence: resume_failed drops the ring, so the next resume is refused instead of acking over the drop', async () => {
    const socket = make();
    const first = await connect(socket);
    for (let i = 1; i <= 5; i++) socket.sendPcm16(pcm(i));
    first.emitMessage(JSON.stringify({ type: 'audio_ack', seq: 2 }));

    // First resume: the gateway could not reach its store and refuses it as a gone session.
    const second = await dropAndReopen(first, 0);
    expect(controls(second).find((m) => m.type === 'resume')).toMatchObject({ audioFromSeq: 3 });
    second.emitMessage(JSON.stringify({ type: 'resume_failed', sessionId: 'sess-1', reason: 'unknown_session' }));
    expect(socket.unackedAudioFrames).toBe(0);
    // The caller keeps streaming on that socket (frames 6..7).
    socket.sendPcm16(pcm(6));
    socket.sendPcm16(pcm(7));

    // Second resume: frames 3..5 are gone from this side and the gateway never acked them.
    const third = await dropAndReopen(second, 2);
    expect(controls(third).filter((m) => m.type === 'resume')).toEqual([]);
    expect(third.closed).toBe(true);
    expect(errors).toContainEqual(expect.objectContaining({ type: 'error', code: 'AUDIO_REPLAY_LOST' }));
    const lost = errors.find((e) => (e as { code?: string }).code === 'AUDIO_REPLAY_LOST') as { message: string };
    expect(lost.message).toContain('3');
    expect(lost.message).toContain('5');
    expect(closes.at(-1)).toMatchObject({ requested: false, resuming: false });
    // Terminal: no further attempt opens a socket.
    await flush();
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  it('a replay ring that overflowed before the resume is refused the same way', async () => {
    const socket = make({ replayRingMaxBytes: 3 * 640 });
    const first = await connect(socket);
    for (let i = 1; i <= 5; i++) socket.sendPcm16(pcm(i));
    // The ring holds 3..5; 1..2 were dropped unacked.
    expect(socket.unackedAudioFrames).toBe(3);

    const second = await dropAndReopen(first, 0);
    expect(controls(second).filter((m) => m.type === 'resume')).toEqual([]);
    expect(second.closed).toBe(true);
    expect(errors).toContainEqual(expect.objectContaining({ type: 'error', code: 'AUDIO_REPLAY_LOST' }));
  });

  it('dropped frames the gateway reports durable on ready (audioAckSeq covers them) do not block the resume', async () => {
    const socket = make({ replayRingMaxBytes: 3 * 640 });
    const first = await connect(socket);
    for (let i = 1; i <= 5; i++) socket.sendPcm16(pcm(i));

    // The gateway made 1..3 durable; the acks never arrived. Nothing dropped is missing.
    const second = await dropAndReopen(first, 3);
    expect(controls(second).find((m) => m.type === 'resume')).toMatchObject({ audioFromSeq: 4 });
    expect(second.closed).toBe(false);
    expect(errors).toEqual([]);
  });
});

// TASK-1184 OD-W7-63 (lab E-6 r12, F-E6-18) — a lagging replica slows acks for ~25 s and the failover
// stops them for ~30 s more, so 60 s of replay left 0–2 sessions per run with AUDIO_REPLAY_LOST.
describe('RealtimeSttSocket — TASK-1184 OD-W7-63 replay ring default', () => {
  it('holds 120 s of 16 kHz mono PCM16 by default', () => {
    expect(DEFAULT_REPLAY_RING_MAX_BYTES).toBe(16_000 * 2 * 120);
  });
});
