/**
 * BUG-066 — the reconnect path is made more persistent on the client (a transient ticket-refresh
 * failure is retried inside the resume window). This pins the other side: persistence must never
 * loosen who may RE-ENTER a session. A socket reconnecting onto a session that is still inside its
 * grace window is refused with the generic 4401 — and the session is neither rebound nor finalized
 * early — when the ticket belongs to another tenant, another user, or is expired / already consumed.
 * The owner's own fresh ticket still rebinds onto the same session.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_GATEWAY_DEFAULTS, STT_RESUME_GRACE_MS_KEY, TenantSettingsService } from '@arcaai/applications';
import { SttWsGateway, WS_CLOSE_CODES, WS_GENERIC_AUTH_REASON, WS_RESUME_GRACE_MS } from '../stt-ws.gateway';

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

const framesOn = (socket: MockSocket): Array<Record<string, unknown>> =>
  socket.send.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as Record<string, unknown>);

const settings = {
  hasSetting: vi.fn((key: string) => key in STT_GATEWAY_DEFAULTS),
  getValueWithDefault: vi.fn(<T>(key: string, fallback: T) =>
    key in STT_GATEWAY_DEFAULTS ? (STT_GATEWAY_DEFAULTS[key as keyof typeof STT_GATEWAY_DEFAULTS] as unknown as T) : fallback,
  ),
};

const SESSION = 'sess-066';

/** Tickets by value; anything absent behaves as expired / unknown / already consumed (`consumeTicket` → null). */
const TICKETS: Record<string, { userId: string; tenantId: string } | undefined> = {
  'owner-first': { userId: 'user-1', tenantId: 'tenant-1' },
  'owner-fresh': { userId: 'user-1', tenantId: 'tenant-1' },
  'other-tenant': { userId: 'user-9', tenantId: 'tenant-2' },
  'same-tenant-other-user': { userId: 'user-2', tenantId: 'tenant-1' },
};

describe('SttWsGateway — BUG-066 reconnect into a live grace window stays owner-and-tenant bound', () => {
  let gateway: SttWsGateway;
  let sessionService: { getSessionStatus: ReturnType<typeof vi.fn>; removeSession: ReturnType<typeof vi.fn> };
  let sessionBinding: { clear: ReturnType<typeof vi.fn>; lookupBinding: ReturnType<typeof vi.fn> };
  let bridgeService: { subscribeToResults: ReturnType<typeof vi.fn> };
  let streamTicketService: { issueTicket: ReturnType<typeof vi.fn>; consumeTicket: ReturnType<typeof vi.fn> };

  const connect = async (ticket: string): Promise<MockSocket> => {
    const socket = createMockSocket();
    await gateway.handleConnection(socket as never, { url: `/ws/stt/stream?sessionId=${SESSION}&ticket=${ticket}` } as never);
    return socket;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(Logger.prototype, level).mockImplementation(() => {});
    sessionService = { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) };
    bridgeService = {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => new Subject<Record<string, unknown>>().asObservable()),
      unsubscribeFromResults: vi.fn(),
    } as never;
    const consumed = new Set<string>();
    streamTicketService = {
      issueTicket: vi.fn(),
      // Single-use, like the real service: a replayed ticket is null.
      consumeTicket: vi.fn(async (ticket: string) => {
        const owner = TICKETS[ticket];
        if (!owner || consumed.has(ticket)) return null;
        consumed.add(ticket);
        return { ...owner, scope: `stt_session:${SESSION}`, exp: Date.now() + 30_000, impersonatedBy: null };
      }),
    };
    sessionBinding = {
      bind: vi.fn(),
      bindSessionMeta: vi.fn(),
      bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
      lookupBinding: vi.fn().mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-1' }),
      lookupSessionMeta: vi.fn().mockResolvedValue(null),
      lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
      clear: vi.fn().mockResolvedValue(undefined),
    } as never;
    gateway = new SttWsGateway(
      sessionService as never,
      bridgeService as never,
      streamTicketService as never,
      sessionBinding as never,
      { enqueue: vi.fn() } as never,
      { publishLocalCount: vi.fn().mockResolvedValue(undefined), publishLocalTenantCounts: vi.fn().mockResolvedValue(undefined) } as never,
      undefined,
      settings as never,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Owner connects, then drops transiently: the session sits in its grace window. */
  const sessionInGraceWindow = async () => {
    const first = await connect('owner-first');
    expect(first.close).not.toHaveBeenCalled();
    gateway.handleDisconnect(first as never);
    expect(sessionService.removeSession).not.toHaveBeenCalled();
  };

  const expectRefusedWithoutRebind = async (socket: MockSocket) => {
    expect(socket.close).toHaveBeenCalledWith(WS_CLOSE_CODES.AUTH_FAILED, WS_GENERIC_AUTH_REASON);
    // No `ready` — the refused socket was never adopted onto the session.
    expect(framesOn(socket).some((frame) => frame.type === 'ready')).toBe(false);
    // The refusal neither finalized the session nor cancelled its grace timer: the OWNER can
    // still resume it, and it still finalizes on its own schedule when nobody does.
    expect(sessionService.removeSession).not.toHaveBeenCalled();
    const owner = await connect('owner-fresh');
    expect(owner.close).not.toHaveBeenCalled();
    expect(framesOn(owner).some((frame) => frame.type === 'ready')).toBe(true);
  };

  it("refuses another tenant's ticket (tenant isolation, generic 4401)", async () => {
    await sessionInGraceWindow();
    await expectRefusedWithoutRebind(await connect('other-tenant'));
  });

  it("refuses a same-tenant colleague's ticket (owner binding)", async () => {
    await sessionInGraceWindow();
    await expectRefusedWithoutRebind(await connect('same-tenant-other-user'));
  });

  it('refuses an expired / unknown ticket', async () => {
    await sessionInGraceWindow();
    await expectRefusedWithoutRebind(await connect('expired-ticket'));
  });

  it('refuses a replayed (already consumed) ticket', async () => {
    await sessionInGraceWindow();
    await expectRefusedWithoutRebind(await connect('owner-first'));
  });

  it('a refused reconnect does not keep the session alive past its grace window', async () => {
    await sessionInGraceWindow();
    await connect('other-tenant');
    await vi.advanceTimersByTimeAsync(WS_RESUME_GRACE_MS + 10);
    expect(sessionService.removeSession).toHaveBeenCalledWith(SESSION, true, 'tenant-1');
    expect(sessionBinding.clear).toHaveBeenCalledWith(SESSION);
  });

  // BUG-066 OD-2 — the grace window cascades tenant → SYSTEM, resolved for the SESSION's tenant
  // at the drop, through the same resolver that serves it to the client on create.
  // Wave-2 review (2026-10-31) — the resume grace window is PLATFORM-only: it holds GPU slots shared
  // across tenants. Driven through a REAL `TenantSettingsService`, so the scope gate under test is the
  // production one, not a double's.
  describe('the resume grace window is platform-only', () => {
    const rebuildWithRows = (rows: { system?: Record<string, unknown>; tenants?: Record<string, Record<string, unknown>> }) => {
      const appSettings = {
        getValueFromCache: vi.fn((key: string) => rows.system?.[key] ?? null),
        getTenantValueFromCache: vi.fn((tenantId: string, key: string) => rows.tenants?.[tenantId]?.[key] ?? null),
      };
      gateway = new SttWsGateway(
        sessionService as never,
        bridgeService as never,
        streamTicketService as never,
        sessionBinding as never,
        { enqueue: vi.fn() } as never,
        { publishLocalCount: vi.fn().mockResolvedValue(undefined), publishLocalTenantCounts: vi.fn().mockResolvedValue(undefined) } as never,
        undefined,
        settings as never,
        undefined,
        undefined,
        undefined,
        new TenantSettingsService(appSettings as never),
      );
    };

    it("a tenant's own row for the window is IGNORED — the session finalizes on the platform window", async () => {
      rebuildWithRows({ tenants: { 'tenant-1': { [STT_RESUME_GRACE_MS_KEY]: 600_000 } } });
      await sessionInGraceWindow();
      await vi.advanceTimersByTimeAsync(WS_RESUME_GRACE_MS + 10);
      expect(sessionService.removeSession).toHaveBeenCalledWith(SESSION, true, 'tenant-1');
    });

    it('the platform (SYSTEM) row governs every tenant', async () => {
      // A SYSTEM grace LONGER than the code default, so the default expiring proves nothing on its own.
      const systemGraceMs = 2 * WS_RESUME_GRACE_MS;
      rebuildWithRows({ system: { [STT_RESUME_GRACE_MS_KEY]: systemGraceMs } });
      await sessionInGraceWindow();
      await vi.advanceTimersByTimeAsync(WS_RESUME_GRACE_MS + 10);
      expect(sessionService.removeSession).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(systemGraceMs - WS_RESUME_GRACE_MS);
      expect(sessionService.removeSession).toHaveBeenCalledWith(SESSION, true, 'tenant-1');
    });
  });
});
