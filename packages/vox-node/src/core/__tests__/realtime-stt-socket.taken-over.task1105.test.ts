/** TASK-1105 — the 4409 takeover close is surfaced and never auto-resumed. Hermetic: `FakeWebSocket`. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RealtimeSttSocket } from '../realtime-stt-socket';
import type { RealtimeSttCloseEvent } from '../realtime-stt-socket';
import { FakeWebSocket } from './support/fake-websocket';

const SESSION = { sessionId: 'sess-1', ticket: 'tkt-1', ticketExpiresAt: 4_000_000_000_000, wsUrl: '/ws/stt/stream' };

async function connected() {
  const refreshTicket = vi.fn(async () => ({ ticket: 'tkt-2', ticketExpiresAt: 4_000_000_000_000 }));
  const socket = new RealtimeSttSocket({
    baseUrl: 'http://localhost:8868',
    session: SESSION,
    sleep: async () => undefined,
    refreshTicket,
  });
  const connecting = socket.connect();
  const wire = await FakeWebSocket.opened();
  wire.emitOpen();
  await connecting;
  const closes: RealtimeSttCloseEvent[] = [];
  socket.on('close', (e) => closes.push(e));
  return { socket, wire, closes, refreshTicket };
}

beforeEach(() => {
  FakeWebSocket.reset();
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterEach(() => vi.unstubAllGlobals());

describe('RealtimeSttSocket takeover close (4409)', () => {
  it('flags takenOver and does not auto-resume', async () => {
    const { wire, closes, refreshTicket } = await connected();
    wire.emitClose(4409, 'CAPTURE_TAKEN_OVER');
    await Promise.resolve();
    expect(closes).toEqual([{ code: 4409, requested: false, resuming: false, takenOver: true }]);
    expect(refreshTicket).not.toHaveBeenCalled();
  });

  it('a 4409 with the ordinary supersede reason is NOT a takeover: resumes as before TASK-1105', async () => {
    const { wire, closes } = await connected();
    wire.emitClose(4409, 'Superseded by a new recording session');
    expect(closes[0]).toMatchObject({ code: 4409, resuming: true, takenOver: false });
  });

  it('a 4409 with no reason is NOT a takeover: resumes as before TASK-1105', async () => {
    const { wire, closes } = await connected();
    wire.emitClose(4409);
    expect(closes[0]).toMatchObject({ code: 4409, resuming: true, takenOver: false });
  });

  it('other close codes behave as before: resuming, not takenOver', async () => {
    const { wire, closes } = await connected();
    wire.emitClose(1006);
    expect(closes[0]).toMatchObject({ code: 1006, resuming: true, takenOver: false });
  });
});
