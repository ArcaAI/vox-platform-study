/**
 * TASK-1184 W0 (lane L-SYN) — `hope_gateway_sessions_active`, the autoscaling signal (OD-11, §5.7).
 *
 * Until now the gateway's open-socket count only reached a Redis key, so an HPA/KEDA rule had
 * nothing to scrape. The gauge reports THIS pod's sessions in two states:
 *   state="live"  — sessions with a connected socket (what the pod is serving now);
 *   state="grace" — sessions whose socket dropped and are held for the resume window (they still
 *                   hold an upstream STT session and a slot, but are not being served).
 * Autoscaling scales on `state="live"`; the grace series is exposed so an operator can see how
 * much of a pod's load is parked and so a rollout's drain can be judged.
 */
import { Logger } from '@nestjs/common';
import { Subject } from 'rxjs';
import { register } from 'prom-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOPE_GATEWAY_SESSIONS_ACTIVE,
  hopeGatewaySessionsActive,
  setGatewaySessionsActive,
  STT_GATEWAY_DEFAULTS,
} from '@arcaai/applications';
import { SttWsGateway, WS_RESUME_GRACE_MS } from '../stt-ws.gateway';

/* eslint-disable @typescript-eslint/no-explicit-any */

interface MockSocket {
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  ping: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  readyState: number;
  OPEN: number;
  bufferedAmount: number;
  emit: (event: string, ...args: unknown[]) => void;
}

const createMockSocket = (): MockSocket => {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    send: vi.fn(),
    close: vi.fn(),
    on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    }),
    ping: vi.fn(),
    terminate: vi.fn(),
    readyState: 1,
    OPEN: 1,
    bufferedAmount: 0,
    emit: (event, ...args) => (handlers.get(event) ?? []).forEach((fn) => fn(...args)),
  };
};

const settings = () => ({
  hasSetting: vi.fn((key: string) => key in STT_GATEWAY_DEFAULTS),
  getValueWithDefault: vi.fn(<T,>(key: string, fallback: T) =>
    key in STT_GATEWAY_DEFAULTS ? ((STT_GATEWAY_DEFAULTS as Record<string, unknown>)[key] as T) : fallback,
  ),
});

/** The gauge's current value for one `state`, read off the real prom-client register. */
const sessions = async (state: 'live' | 'grace'): Promise<number> => {
  const data: any = await hopeGatewaySessionsActive.get();
  const row = data.values.find((v: any) => v.labels?.state === state);
  return row ? row.value : 0;
};

describe('hope_gateway_sessions_active — definition', () => {
  it('is named hope_gateway_sessions_active and registered once on the default register', () => {
    expect(HOPE_GATEWAY_SESSIONS_ACTIVE).toBe('hope_gateway_sessions_active');
    expect(register.getSingleMetric(HOPE_GATEWAY_SESSIONS_ACTIVE)).toBe(hopeGatewaySessionsActive);
  });

  it('is a gauge labelled by state only — no tenant, user or session id (PHI / cardinality)', async () => {
    const data: any = await hopeGatewaySessionsActive.get();
    expect(data.type).toBe('gauge');
    expect((hopeGatewaySessionsActive as any).labelNames).toEqual(['state']);
  });

  it('setGatewaySessionsActive writes both states and clamps nonsense to zero', async () => {
    setGatewaySessionsActive(7, 3);
    expect(await sessions('live')).toBe(7);
    expect(await sessions('grace')).toBe(3);
    setGatewaySessionsActive(-1, Number.NaN);
    expect(await sessions('live')).toBe(0);
    expect(await sessions('grace')).toBe(0);
  });
});

describe('SttWsGateway — the sessions gauge follows connect, drop, resume and finalize', () => {
  let gateway: SttWsGateway;

  const build = () => {
    const results = new Subject<Record<string, unknown>>();
    const sessionService = { getSessionStatus: vi.fn(), removeSession: vi.fn().mockResolvedValue(undefined) };
    const bridgeService = {
      writeAudioFrame: vi.fn().mockResolvedValue(undefined),
      writeControlCommand: vi.fn().mockResolvedValue(undefined),
      subscribeToResults: vi.fn(() => results.asObservable()),
      unsubscribeFromResults: vi.fn(),
    };
    const socketRegistry = {
      publishLocalCount: vi.fn().mockResolvedValue(undefined),
      publishLocalTenantCounts: vi.fn().mockResolvedValue(undefined),
    };
    const streamTicketService = {
      issueTicket: vi.fn(),
      consumeTicket: vi.fn(async (ticket: string) => ({
        userId: 'user-1',
        tenantId: 'tenant-1',
        scope: `stt_session:${ticket.replace(/^t-/, '')}`,
        exp: Date.now() + 30_000,
        impersonatedBy: null,
      })),
    };
    const sessionBinding = {
      bind: vi.fn().mockResolvedValue(undefined),
      bindSessionMeta: vi.fn().mockResolvedValue(undefined),
      bindMetadataMarks: vi.fn().mockResolvedValue(undefined),
      lookupBinding: vi.fn().mockResolvedValue({ tenantId: 'tenant-1', userId: 'user-1' }),
      lookupSessionMeta: vi.fn().mockResolvedValue(null),
      lookupMetadataMarks: vi.fn().mockResolvedValue({ spans: [], audioSec: 0 }),
      clear: vi.fn().mockResolvedValue(undefined),
    };
    gateway = new SttWsGateway(
      sessionService as never,
      bridgeService as never,
      streamTicketService as never,
      sessionBinding as never,
      { enqueue: vi.fn() } as never,
      socketRegistry as never,
      undefined,
      settings() as never,
    );
  };

  const connect = async (sessionId: string): Promise<MockSocket> => {
    const socket = createMockSocket();
    await gateway.handleConnection(
      socket as never,
      { url: `/ws/stt/stream?sessionId=${sessionId}&ticket=t-${sessionId}` } as never,
    );
    return socket;
  };

  beforeEach(() => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
    vi.useFakeTimers();
    build();
    setGatewaySessionsActive(0, 0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('counts a connected session as live', async () => {
    await connect('sess-1');
    await connect('sess-2');
    expect(await sessions('live')).toBe(2);
    expect(await sessions('grace')).toBe(0);
  });

  it('moves a dropped session from live to grace and does not lose it', async () => {
    const a = await connect('sess-a');
    await connect('sess-b');

    gateway.handleDisconnect(a as never);

    expect(await sessions('live')).toBe(1);
    expect(await sessions('grace')).toBe(1);
  });

  it('removes a grace session once its window expires and the session is finalized', async () => {
    const socket = await connect('sess-expire');
    gateway.handleDisconnect(socket as never);
    expect(await sessions('grace')).toBe(1);

    await vi.advanceTimersByTimeAsync(WS_RESUME_GRACE_MS + 10);

    expect(await sessions('live')).toBe(0);
    expect(await sessions('grace')).toBe(0);
  });

  it('moves a session back from grace to live when it resumes on a new socket', async () => {
    const first = await connect('sess-resume');
    gateway.handleDisconnect(first as never);
    expect(await sessions('grace')).toBe(1);

    await connect('sess-resume');

    expect(await sessions('live')).toBe(1);
    expect(await sessions('grace')).toBe(0);
  });

  it('an explicit client close finalizes the session out of both states', async () => {
    const socket = await connect('sess-close');
    await gateway.handleMessage(socket as never, JSON.stringify({ type: 'close' }));

    expect(await sessions('live')).toBe(0);
    expect(await sessions('grace')).toBe(0);
  });

  it('re-asserts the truth on every heartbeat tick, so a missed update cannot persist', async () => {
    await connect('sess-heartbeat');
    setGatewaySessionsActive(99, 99); // simulate drift
    gateway.onModuleInit();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(await sessions('live')).toBe(1);
    expect(await sessions('grace')).toBe(0);
    await gateway.onModuleDestroy();
  });
});
