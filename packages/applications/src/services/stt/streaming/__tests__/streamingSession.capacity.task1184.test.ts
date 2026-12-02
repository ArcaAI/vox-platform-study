/**
 * TASK-1184 W4 (AC-5, OD-5/OD-19) — a session create past STT capacity is a typed 429.
 *
 * `apps/stt` decides admission fleet-wide (Redis) and answers 429 + `Retry-After` with
 * `detail.code = STT_CAPACITY_EXCEEDED`. The gateway turns that into its own typed 429
 * (never the old "at capacity" `null` → 503), gives the vendor stream slot back, writes no
 * job row, and forwards the tenant's resolved share as `tenant_max_streams`.
 */
import { HttpStatus } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_CAPACITY_EXCEEDED_CODE, SttCapacityExceededException } from '../stt-capacity';
import { StreamingSessionService } from '../streamingSession.service';

/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles stand in for the Nest HttpService and its axios error shape */
const configWithSttUrl = (url: string): any => ({ config: { STT_URL: url } });

const request = (extra: Record<string, unknown> = {}): any => ({
  sessionId: 'sess-1',
  tenantId: 'tenant-1',
  sampleRate: 16000,
  userId: 'user-1',
  ...extra,
});

const sttReplies429 = (detail: unknown) => throwError(() => ({ response: { status: 429, data: { detail }, headers: { 'retry-after': '10' } } }));

describe('TASK-1184 W4 — session create over STT capacity', () => {
  let httpService: any;
  let providerCapacity: { acquireStreamSlot: ReturnType<typeof vi.fn>; releaseStreamSlot: ReturnType<typeof vi.fn> };
  let jobs: { createForStreamSession: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    httpService = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
    providerCapacity = { acquireStreamSlot: vi.fn().mockResolvedValue(undefined), releaseStreamSlot: vi.fn().mockResolvedValue(undefined) };
    jobs = { createForStreamSession: vi.fn() };
  });

  // Positional: http, config, ledger, secrets, voiceProfile, entitlements, appSettings, providerCapacity, jobs.
  const build = () =>
    new StreamingSessionService(
      httpService,
      configWithSttUrl('http://stt.internal:9000'),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      providerCapacity as any,
      jobs as any,
    );

  it('maps the typed STT 429 to a typed gateway 429 carrying scope and the retry hint', async () => {
    httpService.post.mockReturnValue(
      sttReplies429({ code: STT_CAPACITY_EXCEEDED_CODE, scope: 'tenant', used: 2, limit: 2, retryAfterSeconds: 10, message: 'x' }),
    );

    const error = await build()
      .createSession(request())
      .then(
        () => undefined,
        (e) => e,
      );

    expect(error).toBeInstanceOf(SttCapacityExceededException);
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(error.getResponse()).toMatchObject({ code: STT_CAPACITY_EXCEEDED_CODE, scope: 'tenant', used: 2, limit: 2, retryAfterSeconds: 10 });
  });

  it('gives the vendor stream slot back and writes no job row', async () => {
    httpService.post.mockReturnValue(sttReplies429({ code: STT_CAPACITY_EXCEEDED_CODE, scope: 'fleet', used: 5, limit: 5, retryAfterSeconds: 10 }));

    await expect(build().createSession(request())).rejects.toBeInstanceOf(SttCapacityExceededException);

    expect(providerCapacity.releaseStreamSlot).toHaveBeenCalledWith('sess-1');
    expect(jobs.createForStreamSession).not.toHaveBeenCalled();
  });

  it('forwards the resolved per-tenant cap to STT as tenant_max_streams', async () => {
    httpService.post.mockReturnValue(of({ data: { session_id: 'sess-1', status: 'active' } }));

    await build().createSession(request({ tenantMaxStreams: 3 }));

    expect(httpService.post.mock.calls[0][1]).toMatchObject({ tenant_max_streams: 3 });
  });

  it('sends no tenant_max_streams when the tenant has no cap', async () => {
    httpService.post.mockReturnValue(of({ data: { session_id: 'sess-1', status: 'active' } }));

    await build().createSession(request());

    expect(httpService.post.mock.calls[0][1]).not.toHaveProperty('tenant_max_streams');
  });
});
