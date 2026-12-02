/**
 * TASK-1184 (lab E-4 final, F-E4-F4) — a transcript the gateway sends again is delivered once.
 *
 * The gateway re-sends a result with its ORIGINAL `seq` (a redelivery after a resume, or the
 * at-least-once result reader re-reading a pending entry) and relies on the client to drop it by
 * `seq` (`stt-ws.gateway.ts` `tagAndBuffer`, TASK-985 M-48). The socket only tracked the highest seq,
 * so the lab saw 7 duplicate finals across 6 sessions under Redis kills. Only `transcript` messages
 * carry a seq; untagged `segment` / `gloss` messages pass through untouched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RESUME_READY_GRACE_MS, RealtimeSttSocket } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

describe('RealtimeSttSocket — TASK-1184: a re-sent transcript seq is delivered once', () => {
  const make = () =>
    new RealtimeSttSocket({
      baseUrl: 'http://localhost:8868',
      session: SESSION,
      now: () => 1_000,
      sleep: (ms: number) => (ms === RESUME_READY_GRACE_MS ? new Promise<void>(() => {}) : Promise.resolve()),
      refreshTicket: vi.fn(async () => ({ ticket: 'tkt-2', ticketExpiresAt: 9_000_000_000_000 })),
    });

  const connect = async (socket: RealtimeSttSocket) => {
    const connecting = socket.connect();
    const ws = await FakeWebSocket.opened();
    ws.emitOpen();
    await connecting;
    ws.emitMessage(JSON.stringify({ type: 'ready', sessionId: 'sess-1', fromSeq: 1 }));
    return ws;
  };

  const transcript = (seq: number, text: string) => JSON.stringify({ type: 'transcript', seq, text, isFinal: true });

  beforeEach(() => {
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('drops a transcript whose seq it has already delivered', async () => {
    const socket = make();
    const got: Array<{ seq?: number; text?: string }> = [];
    socket.on('transcript', (t) => got.push(t as { seq?: number; text?: string }));
    const ws = await connect(socket);

    ws.emitMessage(transcript(1, 'one'));
    ws.emitMessage(transcript(2, 'two'));
    ws.emitMessage(transcript(2, 'two'));
    ws.emitMessage(transcript(1, 'one'));
    ws.emitMessage(transcript(3, 'three'));

    expect(got.map((t) => t.seq)).toEqual([1, 2, 3]);
    expect(socket.lastSeq).toBe(3);
  });

  it('passes untagged segment and gloss messages through', async () => {
    const socket = make();
    const types: string[] = [];
    socket.on('transcript', (t) => types.push((t as { type: string }).type));
    const ws = await connect(socket);

    ws.emitMessage(transcript(1, 'one'));
    ws.emitMessage(JSON.stringify({ type: 'segment', text: 'seg' }));
    ws.emitMessage(JSON.stringify({ type: 'gloss', text: 'gloss' }));
    ws.emitMessage(JSON.stringify({ type: 'gloss', text: 'gloss' }));

    expect(types).toEqual(['transcript', 'segment', 'gloss', 'gloss']);
  });
});
