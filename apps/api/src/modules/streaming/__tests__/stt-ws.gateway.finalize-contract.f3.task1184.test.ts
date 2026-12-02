/**
 * TASK-1184 W8 F3 (lab E-19 F-19.5) — the finalize contract on the socket.
 *
 * `{status:'closed'}` is the terminal marker: the protocol promises it only "once the last final has
 * been delivered". Two halves are pinned here:
 *
 * 1. The gateway honours that ordering even under egress back-pressure: a final queued behind a slow
 *    socket goes out BEFORE `closed`, and is never discarded by the teardown that follows it.
 * 2. `ready` serves `finalizeTimeoutMs`, the bound a client waits for `closed` after `stop`. It is
 *    derived from STT's own governed finalize drain bound (`stt.streaming.inferenceDrainTimeoutS`),
 *    so a client never gives up on a finalize the platform is still allowed to be running.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_GATEWAY_DEFAULTS } from '@arcaai/applications';
import { STT_FINALIZE_DRAIN_TIMEOUT_S_KEY, STT_FINALIZE_TAIL_MARGIN_MS, SttWsGateway } from '../stt-ws.gateway';

type Sock = {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  readyState: number;
  OPEN: number;
  bufferedAmount: number;
};

function build(settings: Record<string, unknown> = {}) {
  const results = new Subject<Record<string, unknown>>();
  const values: Record<string, unknown> = { ...STT_GATEWAY_DEFAULTS, ...settings };
  const gateway = new SttWsGateway(
    { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) } as never,
    {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      writeEndOfStream: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => results.asObservable()),
      unsubscribeFromResults: vi.fn(),
    } as never,
    {
      consumeTicket: vi.fn(async () => ({ userId: 'u', tenantId: 't', scope: 'stt_session:s', exp: Date.now() + 1e4, impersonatedBy: null })),
    } as never,
    {
      lookupBinding: vi.fn(async () => ({ tenantId: 't', userId: 'u' })),
      lookupSessionMeta: vi.fn().mockResolvedValue(null),
      lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
      clear: vi.fn().mockResolvedValue(undefined),
    } as never,
    { enqueue: vi.fn() } as never,
    undefined,
    undefined,
    {
      hasSetting: (k: string) => k in values,
      getValueWithDefault: (k: string, f: unknown) => values[k] ?? f,
    } as never,
  );
  return { gateway, results };
}

const sent = (socket: Sock) => socket.send.mock.calls.map(([raw]) => JSON.parse(String(raw)) as Record<string, unknown>);

describe('TASK-1184 W8 F3 — the finalize contract', () => {
  let socket: Sock;

  beforeEach(() => {
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
    socket = { send: vi.fn(), close: vi.fn(), on: vi.fn(), readyState: 1, OPEN: 1, bufferedAmount: 0 };
  });

  afterEach(() => vi.restoreAllMocks());

  it('a final queued under egress back-pressure is sent BEFORE the terminal closed, and is not discarded', async () => {
    const { gateway, results } = build();
    await gateway.handleConnection(socket as never, { url: '/ws/stt/stream?sessionId=s&ticket=t' } as never);
    await gateway.handleMessage(socket as never, JSON.stringify({ type: 'stop' }));

    // The socket is congested: the tail final is queued, not sent.
    socket.bufferedAmount = 10 * 1024 * 1024;
    results.next({ type: 'transcript', text: 'the tail', isFinal: true, utteranceIndex: 7, startTime: 1, endTime: 2 });
    expect(sent(socket).some((m) => m.type === 'transcript')).toBe(false);

    // STT is done: the terminal status completes the result stream.
    results.complete();

    const frames = sent(socket);
    const finalAt = frames.findIndex((m) => m.type === 'transcript' && m.isFinal === true && m.text === 'the tail');
    const closedAt = frames.findIndex((m) => m.type === 'status' && m.status === 'closed');
    expect(finalAt).toBeGreaterThanOrEqual(0);
    expect(closedAt).toBeGreaterThan(finalAt);
  });

  it('ready serves finalizeTimeoutMs derived from the governed STT drain bound (code default)', async () => {
    const { gateway } = build();
    await gateway.handleConnection(socket as never, { url: '/ws/stt/stream?sessionId=s&ticket=t' } as never);
    const ready = sent(socket).find((m) => m.type === 'ready');
    // No row: the descriptor default (60 s) plus the tail margin.
    expect(ready?.finalizeTimeoutMs).toBe(60_000 + STT_FINALIZE_TAIL_MARGIN_MS);
  });

  it('ready serves finalizeTimeoutMs from a written drain bound', async () => {
    const { gateway } = build({ [STT_FINALIZE_DRAIN_TIMEOUT_S_KEY]: 120 });
    await gateway.handleConnection(socket as never, { url: '/ws/stt/stream?sessionId=s&ticket=t' } as never);
    const ready = sent(socket).find((m) => m.type === 'ready');
    expect(ready?.finalizeTimeoutMs).toBe(120_000 + STT_FINALIZE_TAIL_MARGIN_MS);
  });
});
