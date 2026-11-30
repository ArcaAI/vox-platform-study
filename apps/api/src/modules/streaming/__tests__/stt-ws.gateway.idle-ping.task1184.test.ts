/**
 * TASK-1184 OD-W7-60 (F-E6-11) — the client idle ping.
 *
 * An idle client (connected, every frame acked, sending nothing) learned that its gateway pod died
 * only at the ingress idle timeout (~180 s), after its stored session state (160 s) had expired. The
 * clients now send `{"type":"ping"}` after `idlePingIntervalMs` of silence and arm their ack-stall
 * timer; the gateway answers `{"type":"pong"}` at once. The answer is pure liveness: no Redis call,
 * no session-state change, no log line per ping.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SttWsGateway } from '../stt-ws.gateway';

/* eslint-disable @typescript-eslint/no-explicit-any */

const createMockSocket = () => ({ send: vi.fn(), close: vi.fn(), on: vi.fn(), readyState: 1, OPEN: 1 });
const buildReq = (sessionId: string) => ({ url: `/ws/stt/stream?sessionId=${sessionId}&ticket=valid-ticket` });
const framesOn = (client: ReturnType<typeof createMockSocket>) => client.send.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])));

/** Every function-valued property of a double, so "touched nothing" covers methods added later too. */
const methodsOf = (double: Record<string, unknown>) => Object.values(double).filter((v): v is ReturnType<typeof vi.fn> => vi.isMockFunction(v));

describe('TASK-1184 OD-W7-60 — SttWsGateway answers a client ping with a pong', () => {
  let gateway: SttWsGateway;
  let sttService: any;
  let bridgeService: any;
  let sessionBinding: any;
  let streamTicketService: any;
  let tenantSettings: any;
  let logSpies: Array<ReturnType<typeof vi.spyOn>>;

  beforeEach(() => {
    sttService = { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) };
    bridgeService = {
      connect: vi.fn(),
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => new Subject<unknown>().asObservable()),
      unsubscribeFromResults: vi.fn(),
    };
    sessionBinding = {
      bind: vi.fn().mockResolvedValue(undefined),
      bindSessionMeta: vi.fn().mockResolvedValue(undefined),
      bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
      markAudioForwarded: vi.fn().mockResolvedValue(undefined),
      lookup: vi.fn().mockResolvedValue('tenant-abc'),
      lookupBinding: vi.fn().mockResolvedValue({ tenantId: 'tenant-abc', userId: 'user-123' }),
      lookupSessionMeta: vi.fn().mockResolvedValue({ sampleRate: 16000 }),
      lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
      clear: vi.fn().mockResolvedValue(undefined),
    };
    streamTicketService = { issueTicket: vi.fn(), consumeTicket: vi.fn() };
    tenantSettings = { resolve: vi.fn((key: string) => ({ key, value: undefined, source: 'code-default' })) };

    gateway = new SttWsGateway(
      sttService,
      bridgeService,
      streamTicketService,
      sessionBinding,
      { enqueue: vi.fn() } as any,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      tenantSettings,
    );

    logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) => vi.spyOn(Logger.prototype, level).mockImplementation(() => {}));
  });

  afterEach(() => vi.restoreAllMocks());

  const connect = async (sessionId: string) => {
    streamTicketService.consumeTicket.mockResolvedValueOnce({
      userId: 'user-123',
      tenantId: 'tenant-abc',
      scope: `stt_session:${sessionId}`,
      exp: Date.now() + 30_000,
      impersonatedBy: null,
    });
    const client = createMockSocket();
    await gateway.handleConnection(client as any, buildReq(sessionId) as any);
    return client;
  };

  it('a ping gets exactly one pong and touches no store, bridge or settings method', async () => {
    const client = await connect('sess-ping');
    // Everything the connection did is history; from here only the ping counts.
    const doubles = [sttService, bridgeService, sessionBinding, streamTicketService, tenantSettings];
    for (const fn of doubles.flatMap(methodsOf)) fn.mockClear();
    for (const spy of logSpies) spy.mockClear();
    client.send.mockClear();
    client.close.mockClear();

    await gateway.handleMessage(client as any, Buffer.from(JSON.stringify({ type: 'ping' })), false);

    expect(framesOn(client)).toEqual([{ type: 'pong' }]);
    expect(client.close).not.toHaveBeenCalled();
    for (const fn of doubles.flatMap(methodsOf)) expect(fn).not.toHaveBeenCalled();
    for (const spy of logSpies) expect(spy).not.toHaveBeenCalled();
  });

  it('a ping on a socket whose session is already finalized still gets a pong, not NO_SESSION', async () => {
    // The gateway can finish a session while its socket is still open (terminal `closed` upstream);
    // an idle client that pings then must not see an error event, and the socket stays open.
    const client = createMockSocket();

    await gateway.handleMessage(client as any, JSON.stringify({ type: 'ping' }), false);

    expect(framesOn(client)).toEqual([{ type: 'pong' }]);
    expect(client.close).not.toHaveBeenCalled();
  });

  // F-E6-12 (lab E-6 r8): during the Valkey outage the live pods answered every idle ping within
  // 112 ms; the unanswered ones were on the pod lost with its node. Inbound frames are dispatched
  // without awaiting each other, so a frame stuck on a store call never delays this socket's pong.
  it('F-E6-12: a ping is answered while another frame on the same socket still awaits a store call', async () => {
    const client = await connect('sess-ping-3');
    bridgeService.writeControlCommand.mockImplementation(() => new Promise<void>(() => {}));
    const onMessage = client.on.mock.calls.filter((call: unknown[]) => call[0] === 'message').at(-1)![1] as (data: Buffer, isBinary: boolean) => void;
    client.send.mockClear();

    onMessage(Buffer.from(JSON.stringify({ type: 'stop' })), false);
    onMessage(Buffer.from(JSON.stringify({ type: 'ping' })), false);
    await Promise.resolve();

    expect(bridgeService.writeControlCommand).toHaveBeenCalled();
    expect(framesOn(client)).toContainEqual({ type: 'pong' });
  });

  it('every ping is answered — a pong per ping, the session left streaming', async () => {
    const client = await connect('sess-ping-2');
    client.send.mockClear();

    await gateway.handleMessage(client as any, JSON.stringify({ type: 'ping' }), false);
    await gateway.handleMessage(client as any, JSON.stringify({ type: 'ping' }), false);

    expect(framesOn(client)).toEqual([{ type: 'pong' }, { type: 'pong' }]);
    // Audio still flows afterwards: the ping changed no session state.
    await gateway.handleMessage(client as any, Buffer.alloc(320), true);
    expect(bridgeService.writeAudioFrame).toHaveBeenCalledTimes(1);
  });
});
