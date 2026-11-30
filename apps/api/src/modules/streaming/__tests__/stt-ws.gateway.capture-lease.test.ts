/**
 * TASK-1105 lane L2 (T6) — the WS gateway renews the exclusive capture lease and handles takeover.
 *
 * - With `consultation.capture.exclusive` on and the session bound to a consultation, the gateway
 *   renews the lease every `leaseSeconds / 3`, while the socket is open or in resume grace.
 * - `lost` (another holder) finalizes the session and closes it 4409 `CAPTURE_TAKEN_OVER`.
 *   `absent` / `unavailable` never close (the derived check covers Redis down).
 * - No renew when exclusive is off, or when the session is bound to no consultation.
 * - Finalize stops the renew timer and releases this session's membership (AC-8).
 * - A supersede event with reason `takeover` closes 4409 `CAPTURE_TAKEN_OVER`; any other supersede
 *   keeps the existing recording-superseded reason.
 * - A TASK-1100 grouped session renews with its `captureGroupId`, so siblings renew one holder.
 *
 * The lock service is lane L1's; it is a mock of `IConsultationCaptureLockService` here.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_GATEWAY_DEFAULTS } from '@arcaai/applications';
import { SttWsGateway, WS_RECORDING_SUPERSEDED_REASON, WS_RESUME_GRACE_MS } from '../stt-ws.gateway';

/** `CAPTURE_TAKEN_OVER_CLOSE_CODE` / `CAPTURE_TAKEN_OVER_CLOSE_REASON` in `@arcaai/types`. */
const TAKEN_OVER_CODE = 4409;
const TAKEN_OVER_REASON = 'CAPTURE_TAKEN_OVER';
const TENANT = 'tenant-1';
const CONSULTATION = 'consult-1';
const LEASE_SECONDS = 45;
const RENEW_MS = (LEASE_SECONDS * 1000) / 3;

interface MockSocket {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  ping: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  readyState: number;
  OPEN: number;
  bufferedAmount: number;
}

const createMockSocket = (): MockSocket => ({
  send: vi.fn(),
  close: vi.fn(),
  on: vi.fn(),
  ping: vi.fn(),
  terminate: vi.fn(),
  readyState: 1,
  OPEN: 1,
  bufferedAmount: 0,
});

const settings = () => ({
  hasSetting: vi.fn((key: string) => key in STT_GATEWAY_DEFAULTS),
  getValueWithDefault: vi.fn(<T>(key: string, fallback: T) =>
    key in STT_GATEWAY_DEFAULTS ? (STT_GATEWAY_DEFAULTS[key as keyof typeof STT_GATEWAY_DEFAULTS] as unknown as T) : fallback,
  ),
});

describe('SttWsGateway — exclusive capture lease (TASK-1105 L2)', () => {
  let gateway: SttWsGateway;
  let sessionService: { getSessionStatus: ReturnType<typeof vi.fn>; removeSession: ReturnType<typeof vi.fn> };
  let bindings: Map<string, Record<string, unknown>>;
  let metas: Map<string, Record<string, unknown>>;
  let captureLock: {
    renew: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
    resolvePolicy: ReturnType<typeof vi.fn>;
    claim: ReturnType<typeof vi.fn>;
    peek: ReturnType<typeof vi.fn>;
  };
  let jobs: { findAll: ReturnType<typeof vi.fn> };

  const buildReq = (sessionId: string) => ({ url: `/ws/stt/stream?sessionId=${sessionId}&ticket=t-${sessionId}` });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});

    sessionService = { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) };
    const bridgeService = {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => new Subject<Record<string, unknown>>().asObservable()),
      unsubscribeFromResults: vi.fn(),
    };
    bindings = new Map();
    metas = new Map();
    const sessionBinding = {
      bind: vi.fn().mockResolvedValue(undefined),
      bindSessionMeta: vi.fn().mockResolvedValue(undefined),
      bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
      lookupBinding: vi.fn(async (id: string) => bindings.get(id) ?? null),
      lookupSessionMeta: vi.fn(async (id: string) => metas.get(id) ?? null),
      lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
      clear: vi.fn(async (id: string) => {
        bindings.delete(id);
      }),
    };
    const streamTicketService = {
      issueTicket: vi.fn(),
      consumeTicket: vi.fn(async (ticket: string) => ({
        userId: 'user-1',
        tenantId: TENANT,
        scope: `stt_session:${ticket.replace(/^t-/, '')}`,
        exp: Date.now() + 30_000,
        impersonatedBy: null,
      })),
    };
    captureLock = {
      renew: vi.fn().mockResolvedValue({ outcome: 'renewed', leaseExpiresAt: new Date().toISOString() }),
      release: vi.fn().mockResolvedValue({ outcome: 'released' }),
      resolvePolicy: vi.fn().mockResolvedValue({ exclusive: true, leaseSeconds: LEASE_SECONDS }),
      claim: vi.fn(),
      peek: vi.fn(),
    };
    jobs = {
      findAll: vi.fn(async ({ filters }: { filters: { streamSessionId: string; tenantId: string } }) => [
        { tenantId: filters.tenantId, streamSessionId: filters.streamSessionId, consultationId: CONSULTATION },
      ]),
    };
    gateway = new SttWsGateway(
      sessionService as never,
      bridgeService as never,
      streamTicketService as never,
      sessionBinding as never,
      { enqueue: vi.fn() } as never,
      { publishLocalCount: vi.fn().mockResolvedValue(undefined), publishLocalTenantCounts: vi.fn().mockResolvedValue(undefined) } as never,
      undefined,
      settings() as never,
      undefined,
      undefined,
      undefined,
      undefined,
      captureLock as never,
      jobs as never,
    );
  });

  afterEach(async () => {
    await gateway.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const connect = async (sessionId: string, extra: Record<string, unknown> = {}): Promise<MockSocket> => {
    bindings.set(sessionId, { tenantId: TENANT, userId: 'user-1', ...extra });
    const socket = createMockSocket();
    await gateway.handleConnection(socket as never, buildReq(sessionId) as never);
    // Let the lease arming (policy + binding reads) settle.
    await vi.advanceTimersByTimeAsync(0);
    return socket;
  };

  it('renews every leaseSeconds/3 for a consultation-bound session in exclusive mode', async () => {
    await connect('sess-a');
    expect(captureLock.resolvePolicy).toHaveBeenCalledWith(TENANT);
    // Nothing at connect: the session may not have claimed yet (start comes after the socket).
    expect(captureLock.renew).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(captureLock.renew).toHaveBeenCalledTimes(1);
    expect(captureLock.renew).toHaveBeenCalledWith({ tenantId: TENANT, consultationId: CONSULTATION }, { sessionId: 'sess-a' });

    await vi.advanceTimersByTimeAsync(RENEW_MS * 2);
    expect(captureLock.renew).toHaveBeenCalledTimes(3);
  });

  it('does not renew when the tenant policy is not exclusive', async () => {
    captureLock.resolvePolicy.mockResolvedValue({ exclusive: false, leaseSeconds: LEASE_SECONDS });
    await connect('sess-off');
    await vi.advanceTimersByTimeAsync(RENEW_MS * 4);
    expect(captureLock.renew).not.toHaveBeenCalled();
    expect(jobs.findAll).not.toHaveBeenCalled();
  });

  it('does not renew a session bound to no consultation', async () => {
    jobs.findAll.mockResolvedValue([{ tenantId: TENANT, streamSessionId: 'sess-free', consultationId: null }]);
    await connect('sess-free');
    await vi.advanceTimersByTimeAsync(RENEW_MS * 4);
    expect(captureLock.renew).not.toHaveBeenCalled();
  });

  it('review #6 — an ungrouped session bound to its consultation only at start is picked up on a later tick and renewed', async () => {
    // At the handshake the STREAMING row has no consultation yet (the start binds it afterwards).
    let boundTo: string | null = null;
    jobs.findAll.mockImplementation(async ({ filters }: { filters: { streamSessionId: string; tenantId: string } }) => [
      { tenantId: filters.tenantId, streamSessionId: filters.streamSessionId, consultationId: boundTo },
    ]);
    await connect('sess-late');
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(captureLock.renew).not.toHaveBeenCalled();

    boundTo = CONSULTATION;
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(captureLock.renew).toHaveBeenCalledTimes(1);
    expect(captureLock.renew).toHaveBeenCalledWith({ tenantId: TENANT, consultationId: CONSULTATION }, { sessionId: 'sess-late' });

    // Once bound, no further lookups: the next tick only renews.
    const lookups = jobs.findAll.mock.calls.length;
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(captureLock.renew).toHaveBeenCalledTimes(2);
    expect(jobs.findAll.mock.calls.length).toBe(lookups);
  });

  it('review #6 — a never-bound session releases nothing when it finalizes', async () => {
    jobs.findAll.mockResolvedValue([{ tenantId: TENANT, streamSessionId: 'sess-unbound', consultationId: null }]);
    const socket = await connect('sess-unbound');
    await gateway.handleMessage(socket as never, JSON.stringify({ type: 'close' }));
    await vi.advanceTimersByTimeAsync(RENEW_MS * 2);
    expect(captureLock.release).not.toHaveBeenCalled();
    expect(captureLock.renew).not.toHaveBeenCalled();
  });

  it('renews a TASK-1100 grouped session with its captureGroupId (siblings renew one holder)', async () => {
    metas.set('sess-g1', { sampleRate: 16000, captureGroupId: 'grp-1', micId: 'mic-a' });
    await connect('sess-g1', { captureGroupId: 'grp-1', micId: 'mic-a', consultationId: CONSULTATION });
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(captureLock.renew).toHaveBeenCalledWith(
      { tenantId: TENANT, consultationId: CONSULTATION },
      { sessionId: 'sess-g1', captureGroupId: 'grp-1' },
    );
    // The grouped binding already names the consultation: no job read.
    expect(jobs.findAll).not.toHaveBeenCalled();
  });

  it('on `lost` finalizes the session and closes 4409 CAPTURE_TAKEN_OVER, then stops renewing', async () => {
    const socket = await connect('sess-lost');
    captureLock.renew.mockResolvedValue({ outcome: 'lost' });
    await vi.advanceTimersByTimeAsync(RENEW_MS);

    expect(socket.close).toHaveBeenCalledWith(TAKEN_OVER_CODE, TAKEN_OVER_REASON);
    // Finalized (flush + upload on STT), never cancelled silently.
    expect(sessionService.removeSession).toHaveBeenCalledWith('sess-lost', true, TENANT);

    await vi.advanceTimersByTimeAsync(RENEW_MS * 3);
    expect(captureLock.renew).toHaveBeenCalledTimes(1);
  });

  it.each(['absent', 'unavailable'] as const)('on `%s` keeps streaming and keeps renewing', async (outcome) => {
    const socket = await connect(`sess-${outcome}`);
    captureLock.renew.mockResolvedValue(outcome === 'absent' ? { outcome } : { outcome, reason: 'redis down' });
    await vi.advanceTimersByTimeAsync(RENEW_MS * 2);

    expect(socket.close).not.toHaveBeenCalled();
    expect(sessionService.removeSession).not.toHaveBeenCalled();
    expect(captureLock.renew).toHaveBeenCalledTimes(2);
  });

  it('a renew that throws is treated as unavailable (no close)', async () => {
    const socket = await connect('sess-throw');
    captureLock.renew.mockRejectedValue(new Error('boom'));
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(socket.close).not.toHaveBeenCalled();
  });

  it('stops renewing and releases when the resume grace expires', async () => {
    // 90 s cadence (lease / 3), longer than the default grace: the session is finalized before the first tick.
    captureLock.resolvePolicy.mockResolvedValue({ exclusive: true, leaseSeconds: 270 });
    expect(270_000 / 3).toBeGreaterThan(WS_RESUME_GRACE_MS);
    const socket = await connect('sess-grace');
    gateway.handleDisconnect(socket as never);
    socket.readyState = 3;

    await vi.advanceTimersByTimeAsync(WS_RESUME_GRACE_MS + 10);
    expect(captureLock.release).toHaveBeenCalledWith({ tenantId: TENANT, consultationId: CONSULTATION }, { sessionIds: ['sess-grace'] });
    await vi.advanceTimersByTimeAsync(270_000);
    expect(captureLock.renew).not.toHaveBeenCalled();
  });

  it('a session still in grace at a tick is renewed', async () => {
    captureLock.resolvePolicy.mockResolvedValue({ exclusive: true, leaseSeconds: 30 });
    const socket = await connect('sess-grace-tick');
    // Disconnect just before the 10 s tick; the 15 s grace is still open at the tick.
    await vi.advanceTimersByTimeAsync(9_000);
    gateway.handleDisconnect(socket as never);
    socket.readyState = 3;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(captureLock.renew).toHaveBeenCalledTimes(1);
  });

  it('finalize on a client close stops renewing and releases this session only', async () => {
    const socket = await connect('sess-close');
    await gateway.handleMessage(socket as never, JSON.stringify({ type: 'close' }));
    await vi.advanceTimersByTimeAsync(0);

    expect(captureLock.release).toHaveBeenCalledWith({ tenantId: TENANT, consultationId: CONSULTATION }, { sessionIds: ['sess-close'] });
    await vi.advanceTimersByTimeAsync(RENEW_MS * 3);
    expect(captureLock.renew).not.toHaveBeenCalled();
  });

  it('a session finalized before the lease armed never starts renewing', async () => {
    let releasePolicy!: (v: unknown) => void;
    captureLock.resolvePolicy.mockReturnValue(new Promise((resolve) => (releasePolicy = resolve)));
    bindings.set('sess-race', { tenantId: TENANT, userId: 'user-1' });
    const socket = createMockSocket();
    await gateway.handleConnection(socket as never, buildReq('sess-race') as never);
    await gateway.handleMessage(socket as never, JSON.stringify({ type: 'close' }));
    releasePolicy({ exclusive: true, leaseSeconds: LEASE_SECONDS });
    await vi.advanceTimersByTimeAsync(RENEW_MS * 3);
    expect(captureLock.renew).not.toHaveBeenCalled();
  });

  describe('supersede event', () => {
    const payload = (overrides: Record<string, unknown> = {}) => ({
      tenantId: TENANT,
      consultationId: CONSULTATION,
      supersededSessionId: 'sess-old',
      supersedingSessionId: 'sess-new',
      ...overrides,
    });

    it('reason `takeover` closes 4409 CAPTURE_TAKEN_OVER and stops renewing', async () => {
      const socket = await connect('sess-old');
      await gateway.onSttSessionSuperseded(payload({ reason: 'takeover' }) as never);

      expect(socket.close).toHaveBeenCalledWith(TAKEN_OVER_CODE, TAKEN_OVER_REASON);
      expect(sessionService.removeSession).toHaveBeenCalledWith('sess-old', true, TENANT);
      await vi.advanceTimersByTimeAsync(RENEW_MS * 3);
      expect(captureLock.renew).not.toHaveBeenCalled();
    });

    it('a plain supersede keeps the recording-superseded reason', async () => {
      const socket = await connect('sess-old');
      await gateway.onSttSessionSuperseded(payload() as never);
      expect(socket.close).toHaveBeenCalledWith(4409, WS_RECORDING_SUPERSEDED_REASON);
    });
  });
});
