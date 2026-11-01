/**
 * TASK-1105 L3 (L2 follow-up, AC-8) — when the WS gateway's finalize releases a capture lease it
 * held and the key is DELETED (no member left), the gateway publishes one state-only
 * `capture_released` lifecycle frame (`captureHeld: false`), so a waiting tab learns the capture is
 * free. Never when siblings keep the lease (`retained`), when the session was no longer a member
 * (`not_holder` — e.g. `stop` released first and its `stopped` frame said so), when the consultation
 * is already STOPPED / APPROVED / CLOSED_*, or when the publisher is unwired.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_GATEWAY_DEFAULTS } from '@arcaai/applications';
import { SttWsGateway, WS_RESUME_GRACE_MS } from '../stt-ws.gateway';

const TENANT = 'tenant-1';
const CONSULTATION = 'consult-1';
const LEASE_SECONDS = 45;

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

describe('SttWsGateway — capture_released on a gateway release (TASK-1105 L3, AC-8)', () => {
  let consultations: { findByIdOrNull: ReturnType<typeof vi.fn> };
  let lifecycleEvents: { publish: ReturnType<typeof vi.fn> } | undefined;
  let consultationRow: Record<string, unknown>;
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
    consultationRow = { id: CONSULTATION, tenantId: TENANT, status: 'RECORDING', processing: 'IDLE', currentEncounterSeq: 1, version: 7 };
    consultations = { findByIdOrNull: vi.fn(async (id: string) => (id === CONSULTATION ? consultationRow : null)) };
    lifecycleEvents = { publish: vi.fn().mockResolvedValue(undefined) };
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
      consultations as never,
      lifecycleEvents as never,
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

  const closeByClient = async (socket: MockSocket): Promise<void> => {
    await gateway.handleMessage(socket as never, JSON.stringify({ type: 'close' }));
    await vi.advanceTimersByTimeAsync(0);
  };

  it('a client close that deletes the lease publishes capture_released (captureHeld: false) once', async () => {
    await closeByClient(await connect('sess-a'));

    expect(lifecycleEvents?.publish).toHaveBeenCalledTimes(1);
    expect(lifecycleEvents?.publish).toHaveBeenCalledWith(
      expect.objectContaining({ id: CONSULTATION, tenantId: TENANT, status: 'RECORDING', version: 7 }),
      'capture_released',
      { captureHeld: false },
    );
  });

  it('a resume-grace expiry that deletes the lease publishes capture_released', async () => {
    const socket = await connect('sess-grace');
    gateway.handleDisconnect(socket as never);
    socket.readyState = 3;
    await vi.advanceTimersByTimeAsync(WS_RESUME_GRACE_MS + 10);

    expect(lifecycleEvents?.publish).toHaveBeenCalledWith(expect.objectContaining({ id: CONSULTATION }), 'capture_released', { captureHeld: false });
  });

  it.each([
    ['retained', { outcome: 'retained', lease: {} }],
    ['not_holder', { outcome: 'not_holder' }],
    ['absent', { outcome: 'absent' }],
    ['unavailable', { outcome: 'unavailable', reason: 'redis down' }],
  ])('a release that is %s publishes nothing', async (_name, result) => {
    captureLock.release.mockResolvedValue(result);
    await closeByClient(await connect('sess-b'));

    expect(captureLock.release).toHaveBeenCalled();
    expect(lifecycleEvents?.publish).not.toHaveBeenCalled();
  });

  it.each(['STOPPED', 'APPROVED', 'CLOSED_COMPLETE', 'CLOSED_INCOMPLETE'])(
    'a consultation already %s publishes nothing (its frame said so)',
    async (status) => {
      consultationRow.status = status;
      await closeByClient(await connect('sess-c'));

      expect(lifecycleEvents?.publish).not.toHaveBeenCalled();
    },
  );

  it("another tenant's consultation row is never published", async () => {
    consultationRow.tenantId = 'tenant-2';
    await closeByClient(await connect('sess-d'));

    expect(lifecycleEvents?.publish).not.toHaveBeenCalled();
  });

  it('a publisher that throws never breaks finalize', async () => {
    lifecycleEvents?.publish.mockRejectedValue(new Error('redis down'));
    consultations.findByIdOrNull.mockRejectedValueOnce(new Error('db down'));
    const socket = await connect('sess-e');
    await closeByClient(socket);

    expect(captureLock.release).toHaveBeenCalled();
    expect(lifecycleEvents?.publish).not.toHaveBeenCalled();
  });
});
