/**
 * TASK-1184 W8 F8 (OD-W7-46) — a ticket-store outage at the workflow-run socket handshake is a
 * retryable 1013, not the generic 4401. Same two checks as the STT socket: before the consume (the
 * ticket survives) and after a `null` consume; store up + unknown ticket stays 4401.
 */
import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WORKFLOW_WS_CLOSE_AUTH_FAILED,
  WORKFLOW_WS_CLOSE_TRY_AGAIN_LATER,
  WORKFLOW_WS_GENERIC_AUTH_REASON,
  WorkflowWsGateway,
} from '../workflow-ws.gateway';

const newSocket = () => ({ send: vi.fn(), close: vi.fn(), on: vi.fn(), ping: vi.fn(), readyState: 1, OPEN: 1, bufferedAmount: 0 });
const req = { url: '/ws/workflows?slug=wf&runId=run-1&ticket=t', headers: {} } as never;

function buildGateway(ticketService: Record<string, unknown>) {
  const getRunStatus = vi.fn();
  const gateway = new WorkflowWsGateway(ticketService as never, { getRunStatus } as never, { run: vi.fn(), set: vi.fn() } as never);
  return { gateway, getRunStatus };
}

describe('TASK-1184 W8 F8 — ticket store unavailable at the workflow socket handshake → close 1013', () => {
  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('store down: closes 1013 TICKET_STORE_UNAVAILABLE with the retry hint and does NOT consume the ticket', async () => {
    const consumeTicket = vi.fn(async () => null);
    const { gateway, getRunStatus } = buildGateway({ consumeTicket, isStoreAvailable: () => false, storeRetryAfterSeconds: () => 3 });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(consumeTicket).not.toHaveBeenCalled();
    expect(getRunStatus).not.toHaveBeenCalled();
    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledWith(WORKFLOW_WS_CLOSE_TRY_AGAIN_LATER, expect.any(String));
    const reason = String(socket.close.mock.calls[0]![1]);
    expect(JSON.parse(reason)).toEqual({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 3 });
    expect(reason.length).toBeLessThanOrEqual(123);
    expect(WORKFLOW_WS_CLOSE_TRY_AGAIN_LATER).toBe(1013);
  });

  it('the store dies DURING the consume (null, then disconnected): 1013, never 4401', async () => {
    const isStoreAvailable = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const { gateway } = buildGateway({ consumeTicket: vi.fn(async () => null), isStoreAvailable });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledTimes(1);
    expect(socket.close).toHaveBeenCalledWith(WORKFLOW_WS_CLOSE_TRY_AGAIN_LATER, expect.any(String));
    expect(JSON.parse(String(socket.close.mock.calls[0]![1]))).toEqual({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds: 1 });
  });

  it('store UP and an unknown ticket: still the generic 4401 (no enumeration oracle)', async () => {
    const { gateway } = buildGateway({ consumeTicket: vi.fn(async () => null), isStoreAvailable: () => true });
    const socket = newSocket();

    await gateway.handleConnection(socket as never, req);

    expect(socket.close).toHaveBeenCalledWith(WORKFLOW_WS_CLOSE_AUTH_FAILED, WORKFLOW_WS_GENERIC_AUTH_REASON);
  });
});
