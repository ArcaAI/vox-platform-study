/**
 * TASK-1184 W8 F8 (OD-W7-46) — the workflow-run socket lane retries a ticket-store outage.
 *
 * The gateway closes the `/ws/workflows` handshake 1013 `{"code":"TICKET_STORE_UNAVAILABLE",
 * "retryAfterSeconds":n}` when the ticket store is down, and the ticket mint answers 503 +
 * `Retry-After`. Both are retryable: wait at least the hint, mint a FRESH ticket, reopen from the last
 * cursor — bounded like the browser STT client (5 retries). A 4401 close is unchanged (terminal).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HopeClient } from '../../client';
import { FakeWebSocket } from '../../core/__tests__/support/fake-websocket';
import type { WorkflowRunEvent } from '../../types/workflow';

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

const ticket = (n: number) => () =>
  json(
    { ticket: `tkt-${n}`, expiresAt: Date.now() + 30_000, scope: 'workflow_run:run-1', url: `/ws/workflows?slug=triage&runId=run-1&ticket=tkt-${n}` },
    201,
  );

function stubFetch(responses: Array<() => Response>) {
  const calls: string[] = [];
  let index = 0;
  const impl = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    calls.push(String(input));
    const next = responses[Math.min(index, responses.length - 1)]!;
    index += 1;
    return next();
  });
  return { fetch: impl as unknown as typeof fetch, calls };
}

const client = (fetchImpl: typeof fetch) => new HopeClient({ baseUrl: 'http://localhost:8868', apiKey: 'k', fetch: fetchImpl, maxRetries: 0 });

const COMPLETED = {
  schemaVersion: 1,
  id: '01924f00-0000-7000-8000-000000000001',
  tenantId: 't',
  type: 'workflow.run.completed',
  occurredAt: '2026-09-08T00:00:00.000Z',
  correlationId: 'run-1',
  causationId: null,
  idempotencyKey: 'k',
  payload: { runId: 'run-1', slug: 'triage', workflowVersionNumber: 3, status: 'COMPLETED', stages: [], startedAt: 'a', endedAt: 'b' },
};
const PROGRESS = { ...COMPLETED, type: 'workflow.run.progress', payload: { status: 'RUNNING' } };

const tryAgain = (retryAfterSeconds: number) => JSON.stringify({ code: 'TICKET_STORE_UNAVAILABLE', retryAfterSeconds });

async function socketNumber(n: number): Promise<FakeWebSocket> {
  await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThanOrEqual(n));
  return FakeWebSocket.instances[n - 1]!;
}

function pumpEvents(hope: HopeClient, options: Record<string, unknown> = {}) {
  const events: WorkflowRunEvent[] = [];
  const done = (async () => {
    for await (const event of hope.workflows.streamRun('triage', 'run-1', { transport: 'socket', ...options })) events.push(event);
  })();
  return { events, done };
}

describe('TASK-1184 W8 F8 — workflow socket lane retries "try again later"', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    FakeWebSocket.reset();
  });

  it('a 1013 handshake close mints a FRESH ticket and reopens; the events arrive on the new socket', async () => {
    const { fetch, calls } = stubFetch([ticket(1), ticket(2)]);
    const { events, done } = pumpEvents(client(fetch));

    (await socketNumber(1)).emitClose(1013, tryAgain(0));
    const second = await socketNumber(2);
    second.emitMessage(JSON.stringify({ event: 'workflow.run.completed', id: 'c2', data: COMPLETED }));
    second.emitClose();
    await done;

    expect(calls).toHaveLength(2);
    expect(second.url).toContain('ticket=tkt-2');
    expect(events.map((e) => e.type)).toEqual(['workflow.run.completed']);
  });

  it('a 1013 after a frame reopens from that frame’s cursor', async () => {
    const { fetch } = stubFetch([ticket(1), ticket(2)]);
    const { done } = pumpEvents(client(fetch));

    const first = await socketNumber(1);
    first.emitMessage(JSON.stringify({ event: 'workflow.run.progress', id: 'c1', data: PROGRESS }));
    first.emitClose(1013, tryAgain(0));
    const second = await socketNumber(2);
    second.emitClose();
    await done;

    expect(new URL(second.url).searchParams.get('lastEventId')).toBe('c1');
  });

  it('waits at least the server hint before reopening', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { fetch, calls } = stubFetch([ticket(1), ticket(2)]);
    const { done } = pumpEvents(client(fetch));

    (await socketNumber(1)).emitClose(1013, tryAgain(2));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    (await socketNumber(2)).emitClose();
    await done;
    expect(calls).toHaveLength(2);
  });

  it('a 4401 close is unchanged: no re-mint', async () => {
    const { fetch, calls } = stubFetch([ticket(1), ticket(2)]);
    const { events, done } = pumpEvents(client(fetch));

    (await socketNumber(1)).emitClose(4401, 'Authentication failed');
    await done;

    expect(calls).toHaveLength(1);
    expect(events).toHaveLength(0);
  });

  it('a 503 mint is retried after Retry-After; a 401 mint is thrown at once', async () => {
    const { fetch, calls } = stubFetch([() => json({ statusCode: 503, message: 'store down' }, 503, { 'retry-after': '0' }), ticket(2)]);
    const { done } = pumpEvents(client(fetch));
    (await socketNumber(1)).emitClose();
    await done;
    expect(calls).toHaveLength(2);

    const terminal = stubFetch([() => json({ statusCode: 401, message: 'no' }, 401), ticket(2)]);
    await expect(pumpEvents(client(terminal.fetch)).done).rejects.toMatchObject({ status: 401 });
    expect(terminal.calls).toHaveLength(1);
  });

  it('gives up after 5 retries with an error', async () => {
    const { fetch, calls } = stubFetch([ticket(1)]);
    const { done } = pumpEvents(client(fetch));
    const settled = done.then(
      () => null,
      (e: unknown) => e,
    );

    for (let n = 1; n <= 6; n++) (await socketNumber(n)).emitClose(1013, tryAgain(0));

    expect(await settled).toBeInstanceOf(Error);
    expect(calls).toHaveLength(6); // the first mint + 5 retries
  });
});
