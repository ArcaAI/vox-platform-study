/**
 * TASK-1126 — "STT streaming module not started" is not "at capacity".
 *
 * `hope-stt` answers a session create with 503 for three different causes: at capacity,
 * draining, and (new) streaming module not started. The gateway used to turn every 503
 * into `null`, which the controller reported as "STT streaming service at capacity" — the
 * wrong words for a module that is simply not up, and no way for an operator to tell the
 * two apart in the gateway's own logs.
 */
import { ServiceUnavailableException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STT_STREAMING_DRAINING_CODE, STT_STREAMING_UNAVAILABLE_CODE, STT_STREAMING_UNAVAILABLE_TYPE } from '../stt-streaming-unavailable';
import { StreamingSessionService } from '../streamingSession.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const configWithSttUrl = (url: string): any => ({ config: { STT_URL: url } });

const request = (): any => ({ sessionId: 'sess-1', tenantId: 'tenant-1', sampleRate: 16000, userId: 'user-1' });

const sttReplies503 = (detail: unknown) => throwError(() => ({ response: { status: 503, data: { detail }, headers: { 'retry-after': '5' } } }));

describe('TASK-1126 — session create when the STT streaming module is not started', () => {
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

  it('throws a typed 503 whose message does not say capacity', async () => {
    httpService.post.mockReturnValue(
      sttReplies503({ type: STT_STREAMING_UNAVAILABLE_TYPE, message: 'Streaming module is not started; it keeps retrying', retryAfterSeconds: 5 }),
    );

    const error = await build()
      .createSession(request())
      .then(
        () => undefined,
        (e) => e,
      );

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error.getStatus()).toBe(503);
    const body = error.getResponse();
    expect(body.code).toBe(STT_STREAMING_UNAVAILABLE_CODE);
    expect(body.message).toMatch(/unavailable/i);
    expect(body.message).not.toMatch(/capacity/i);
  });

  it('gives the tenant stream slot back and writes no job row', async () => {
    httpService.post.mockReturnValue(sttReplies503({ type: STT_STREAMING_UNAVAILABLE_TYPE, message: 'x' }));

    await expect(build().createSession(request())).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(providerCapacity.releaseStreamSlot).toHaveBeenCalledWith('sess-1');
    expect(jobs.createForStreamSession).not.toHaveBeenCalled();
  });

  it('keeps "at capacity" as null — the capacity answer is unchanged', async () => {
    httpService.post.mockReturnValue(sttReplies503('At capacity'));

    await expect(build().createSession(request())).resolves.toBeNull();
  });

  it('a draining 503 is a typed 503 that says so, not the capacity null (a planned scale-down is not "full")', async () => {
    httpService.post.mockReturnValue(sttReplies503('Draining'));

    const error = await build()
      .createSession(request())
      .then(
        () => undefined,
        (e) => e,
      );

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    const body = error.getResponse();
    expect(body.code).toBe(STT_STREAMING_DRAINING_CODE);
    expect(body.message).toMatch(/restarting|draining|shortly/i);
    expect(body.message).not.toMatch(/capacity/i);
    expect(providerCapacity.releaseStreamSlot).toHaveBeenCalledWith('sess-1');
    expect(jobs.createForStreamSession).not.toHaveBeenCalled();
  });

  it('keeps an untyped 503 as null (an older STT)', async () => {
    httpService.post.mockReturnValue(sttReplies503({ type: 'some-future-type', message: 'x' }));
    await expect(build().createSession(request())).resolves.toBeNull();

    httpService.post.mockReturnValue(sttReplies503(undefined));
    await expect(build().createSession(request())).resolves.toBeNull();
  });

  it('reads the type, not the English text', async () => {
    // Same words as the capacity answer, different type: the type wins.
    httpService.post.mockReturnValue(sttReplies503({ type: STT_STREAMING_UNAVAILABLE_TYPE, message: 'At capacity' }));

    await expect(build().createSession(request())).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('still opens a session normally', async () => {
    httpService.post.mockReturnValue(of({ status: 201, data: { session_id: 'sess-1', status: 'active' } }));

    await expect(build().createSession(request())).resolves.toMatchObject({ sessionId: 'sess-1', status: 'active' });
  });
});
