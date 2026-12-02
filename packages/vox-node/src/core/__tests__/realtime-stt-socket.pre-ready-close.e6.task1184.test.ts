/**
 * TASK-1184 W10a (lab E-6, F-E6-4) — audio captured before a FIRST `ready` survives a socket that
 * closes before `ready`.
 *
 * E-6: in 49–55 sessions per case the audio stream started at seq 2 or later and the cumulative ack
 * covered the missing head. The probe's first socket was refused 1013 within ms of `open` (the
 * gateway's ticket store was down), BEFORE `ready`. Frames captured meanwhile were held for the
 * handshake but — `ready` not having said yet that the gateway acks audio — never joined the replay
 * ring. The auto-resume's `ready` then switched acks on, the handshake announced
 * `audioFromSeq = audioSeq + 1` (nothing in the ring) and the held frames were DROPPED, so the
 * gateway was told "nothing below 2 exists" and acked seq 1 without ever writing it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

const pcm = (id: number) => {
  const a = new Uint8Array(640);
  a[0] = id;
  return a;
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const wire = (ws: FakeWebSocket) =>
  ws.sent
    .map((d) => (typeof d === 'string' ? (JSON.parse(d) as { type: string }).type : (d as Uint8Array)[0]))
    .filter((x) => x === 'resume' || typeof x === 'number');
const resumeOf = (ws: FakeWebSocket) =>
  ws.sent.map((d) => (typeof d === 'string' ? (JSON.parse(d) as Record<string, unknown>) : null)).find((m) => m?.type === 'resume');

describe('RealtimeSttSocket — TASK-1184 W10a F-E6-4: a pre-`ready` close keeps the held head for the resume', () => {
  let releaseGrace: Array<() => void>;
  const make = () =>
    new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      // The ready-grace wait is released by the test; every other sleep returns at once.
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>((resolve) => releaseGrace.push(resolve)) : Promise.resolve()),
      refreshTicket: vi.fn(async () => ({ ticket: `tkt-${FakeWebSocket.instances.length + 1}`, ticketExpiresAt: 9_000_000_000_000 })),
      resumeDelayMs: 500,
    });

  beforeEach(() => {
    releaseGrace = [];
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('lab sequence: frame 1 on `open`, close 1013 before `ready`, resume → audioFromSeq 1 and frame 1 replayed', async () => {
    const socket = make();
    const connecting = socket.connect();
    const first = await FakeWebSocket.opened();
    first.emitOpen();
    await connecting;
    socket.sendPcm16(pcm(1)); // the probe's first frame, the moment connect() resolves

    first.emitClose(1013, JSON.stringify({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 0 }));
    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    second.emitOpen();
    await flush();
    second.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    await flush();
    socket.sendPcm16(pcm(2));

    expect(resumeOf(second)).toMatchObject({ audioFromSeq: 1 });
    expect(wire(second)).toEqual(['resume', 1, 2]);
    expect(socket.unackedAudioFrames).toBe(2);
  });

  it('several refused sockets in a row: every frame held across them reaches the gateway once, in order', async () => {
    const socket = make();
    const connecting = socket.connect();
    const first = await FakeWebSocket.opened();
    first.emitOpen();
    await connecting;
    socket.sendPcm16(pcm(1));
    socket.sendPcm16(pcm(2));
    first.emitClose(1013, JSON.stringify({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 0 }));
    await flush();
    const second = FakeWebSocket.instances.at(-1)!;
    second.emitOpen();
    await flush();
    socket.sendPcm16(pcm(3));
    second.emitClose(1013, JSON.stringify({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 0 }));
    await flush();
    // That attempt never saw `ready`: its grace runs out and the resume loop tries again.
    for (const release of releaseGrace.splice(0)) release();
    await flush();
    const third = FakeWebSocket.instances.at(-1)!;
    third.emitOpen();
    await flush();
    third.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1, audioAckSeq: 0 }));
    await flush();

    expect(resumeOf(third)).toMatchObject({ audioFromSeq: 1 });
    expect(wire(third)).toEqual(['resume', 1, 2, 3]);
  });
});
