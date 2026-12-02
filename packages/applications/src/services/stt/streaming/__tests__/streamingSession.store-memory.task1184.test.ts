/**
 * TASK-1184 W8 F9 (OD-W7-47) — `createSession` asks the store-memory guard before anything else.
 *
 * A session create is the ONE place a new live-transcription session is admitted: the controller
 * mints a fresh session id for every `POST stream/session`, and a resume or reconnect is a WS
 * handshake on an id that already exists — it never reaches `createSession`. So the guard sits at
 * the top of `createSession` and nowhere else: per-session calls of an admitted session (status,
 * switch, teardown) are never refused by it.
 */
import { HttpStatus } from '@nestjs/common';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SttCapacityExceededException } from '../stt-capacity';
import { StreamingSessionService } from '../streamingSession.service';
import { SttStoreMemoryAdmission, type StoreMemoryNode } from '../stt-store-memory-admission';

/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles stand in for the Nest HttpService and the optional collaborators */
const MB = 1024 * 1024;
const infoNode = (used: number, max: number): StoreMemoryNode => ({
  info: vi.fn().mockResolvedValue(`# Memory\r\nused_memory:${used}\r\nmaxmemory:${max}\r\n`),
});

const request = (): any => ({ sessionId: 'sess-1', tenantId: 'tenant-1', sampleRate: 16000, userId: 'user-1' });

describe('TASK-1184 W8 F9 — StreamingSessionService and the store-memory guard', () => {
  let httpService: any;
  let entitlements: { assertMeterQuota: ReturnType<typeof vi.fn> };
  let providerCapacity: any;

  beforeEach(() => {
    vi.clearAllMocks();
    httpService = {
      get: vi.fn().mockReturnValue(of({ data: { session_id: 'sess-1', status: 'active' } })),
      post: vi.fn().mockReturnValue(of({ data: { session_id: 'sess-1', status: 'active' } })),
      delete: vi.fn().mockReturnValue(of({ data: {} })),
    };
    entitlements = { assertMeterQuota: vi.fn().mockResolvedValue(undefined) };
    providerCapacity = {
      acquireStreamSlot: vi.fn().mockResolvedValue(undefined),
      releaseStreamSlot: vi.fn().mockResolvedValue(undefined),
      heartbeatStreamSlot: vi.fn().mockResolvedValue(undefined),
    };
  });

  async function guardAt(used: number, max: number): Promise<SttStoreMemoryAdmission> {
    const guard = SttStoreMemoryAdmission.withClient(infoNode(used, max));
    await guard.sample();
    return guard;
  }

  // Positional: http, config, ledger, secrets, voiceProfile, entitlements, appSettings, providerCapacity, jobs, ownerRouter, storeMemory.
  const build = (storeMemory?: SttStoreMemoryAdmission) =>
    new StreamingSessionService(
      httpService,
      { config: { STT_URL: 'http://stt.internal:9000' } } as any,
      undefined,
      undefined,
      undefined,
      entitlements as any,
      undefined,
      providerCapacity,
      undefined,
      undefined,
      storeMemory,
    );

  it('refuses a NEW session at/above the threshold with the typed 429, before any quota, slot or STT call', async () => {
    const service = build(await guardAt(90 * MB, 100 * MB));

    const error = await service.createSession(request()).then(
      () => undefined,
      (e) => e,
    );

    expect(error).toBeInstanceOf(SttCapacityExceededException);
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(error.getResponse()).toMatchObject({ code: 'STT_CAPACITY_EXCEEDED', scope: 'store_memory', used: 90, limit: 80 });
    expect(entitlements.assertMeterQuota).not.toHaveBeenCalled();
    expect(providerCapacity.acquireStreamSlot).not.toHaveBeenCalled();
    expect(httpService.post).not.toHaveBeenCalled();
  });

  it('admits a new session below the threshold', async () => {
    const service = build(await guardAt(50 * MB, 100 * MB));
    await expect(service.createSession(request())).resolves.toMatchObject({ sessionId: 'sess-1' });
    expect(httpService.post).toHaveBeenCalledTimes(1);
  });

  it('admits as before when no guard is wired', async () => {
    await expect(build().createSession(request())).resolves.toMatchObject({ sessionId: 'sess-1' });
  });

  it('never refuses an already-admitted session: status, switch and teardown run at/above the threshold', async () => {
    const service = build(await guardAt(99 * MB, 100 * MB));

    await expect(service.getSessionStatus('sess-1', 'tenant-1')).resolves.not.toBeNull();
    await expect(service.switchProvider('sess-1', 'fallback', 'tenant-1')).resolves.toBeUndefined();
    await expect(service.removeSession('sess-1', false, 'tenant-1')).resolves.toBeUndefined();
    expect(httpService.get).toHaveBeenCalled();
    expect(httpService.post).toHaveBeenCalled();
    expect(httpService.delete).toHaveBeenCalled();
  });
});
