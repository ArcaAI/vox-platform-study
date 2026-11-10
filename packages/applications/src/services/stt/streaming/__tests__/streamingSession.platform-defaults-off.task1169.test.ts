/**
 * TASK-1169 AC-16 / AC-18 — the STT session create names PLATFORM_DEFAULTS_OFF.
 *
 * - The body to apps/stt carries `platform_defaults_off: true` only for a flagged session,
 *   at the top level beside `provider_overrides` (never inside `resolved_spec`).
 * - apps/stt answers a flagged run-out with 503 `detail: {code: PLATFORM_DEFAULTS_OFF, message}`.
 *   That is neither "at capacity" (null) nor draining nor not-started: the stream slot is given
 *   back and `PlatformDefaultsOffException('stt.transcribe', <agent slug>)` is thrown.
 */
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import { PlatformDefaultsOffException } from '../../../agent/platform-defaults-off.exception';
import { StreamingSessionService } from '../streamingSession.service';

/* eslint-disable @typescript-eslint/no-explicit-any */
const configWithSttUrl = (url: string): any => ({ config: { STT_URL: url } });

const spec = {
  runtimeKey: 'agent-v-1',
  agent: { slug: 'clinic-transcription', versionId: 'agent-v-1' },
  models: { asr: { slug: 'whisper' } },
  fallback: { kind: 'none' },
};
const request = (extra: Record<string, unknown> = {}): any => ({
  sessionId: 'sess-1',
  tenantId: 'tenant-1',
  sampleRate: 16000,
  userId: 'user-1',
  resolvedSpec: spec,
  ...extra,
});

const created = () => of({ data: { session_id: 'sess-1', status: 'active', max_concurrent: 10, current_active: 1 } });
const sttReplies503 = (detail: unknown) => throwError(() => ({ response: { status: 503, data: { detail } } }));

describe('TASK-1169 — STT session create and PLATFORM_DEFAULTS_OFF', () => {
  let httpService: any;
  let providerCapacity: { acquireStreamSlot: ReturnType<typeof vi.fn>; releaseStreamSlot: ReturnType<typeof vi.fn> };
  let jobs: { createForStreamSession: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    httpService = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
    providerCapacity = { acquireStreamSlot: vi.fn().mockResolvedValue(undefined), releaseStreamSlot: vi.fn().mockResolvedValue(undefined) };
    jobs = { createForStreamSession: vi.fn().mockResolvedValue(undefined) };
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

  const bodySent = () => httpService.post.mock.calls[0][1] as Record<string, unknown>;

  it('AC-16: a flagged session sends platform_defaults_off: true beside the spec', async () => {
    httpService.post.mockReturnValue(created());

    await build().createSession(request({ platformDefaultsOff: true }));

    expect(bodySent().platform_defaults_off).toBe(true);
    expect(bodySent().resolved_spec).toEqual(spec);
  });

  it('AC-16: an unflagged session leaves the field out', async () => {
    httpService.post.mockReturnValue(created());

    await build().createSession(request());

    expect('platform_defaults_off' in bodySent()).toBe(false);
  });

  it('AC-18: the PDO 503 releases the slot and throws PlatformDefaultsOffException, not the capacity null', async () => {
    httpService.post.mockReturnValue(sttReplies503({ code: PLATFORM_DEFAULTS_OFF, message: 'No model could serve this request…' }));

    const error = await build()
      .createSession(request({ platformDefaultsOff: true }))
      .then(
        () => undefined,
        (e) => e,
      );

    expect(error).toBeInstanceOf(PlatformDefaultsOffException);
    expect(error.getStatus()).toBe(503);
    expect(error.taskKey).toBe('stt.transcribe');
    const body = error.getResponse();
    expect(body.code).toBe(PLATFORM_DEFAULTS_OFF);
    expect(body.message).toContain("'clinic-transcription'");
    expect(providerCapacity.releaseStreamSlot).toHaveBeenCalledWith('sess-1');
    expect(jobs.createForStreamSession).not.toHaveBeenCalled();
  });

  it('AC-18: a plain capacity 503 is still null', async () => {
    httpService.post.mockReturnValue(sttReplies503('At capacity'));

    await expect(build().createSession(request({ platformDefaultsOff: true }))).resolves.toBeNull();
  });
});
