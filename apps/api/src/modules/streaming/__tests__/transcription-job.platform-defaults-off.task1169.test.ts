/**
 * TASK-1169 AC-16 — the gateway forwards `ResolvedAsrSession.platformDefaultsOff`.
 *
 * The ASR resolver marks a session whose chain left the platform default out (the tenant's
 * "Follow platform defaults" switch is off for stt.transcribe). The stream-session create must
 * hand that flag to `StreamingSessionService.createSession` so apps/stt can name the run-out;
 * an unflagged session carries no key at all.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionJobController } from '../transcription-job.controller';

const SPEC = {
  runtimeKey: 'agent-v-1',
  agent: { slug: 'clinic-transcription', versionId: 'agent-v-1', source: 'tenant' },
  models: { asr: { slug: 'whisper' } },
  audioFrontEnd: {},
  fallback: { kind: 'none', autoSwitch: true, switchAfterConsecutiveFailures: 2, spec: null },
};

function build(resolved: Record<string, unknown>) {
  const sessionService = {
    createSession: vi.fn().mockResolvedValue({ sessionId: 'sess-1', status: 'active', maxConcurrent: 10, currentActive: 1 }),
    removeSession: vi.fn(),
  };
  const controller = new TranscriptionJobController(
    { getStatusCountsForOwner: vi.fn().mockResolvedValue({ queued: 0, processing: 0 }) } as never,
    { dispatchDramatiqJob: vi.fn() } as never,
    sessionService as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : { id: 'user-1', tenantId: 'tenant-1' })) } as never,
    { resolveDescriptor: vi.fn().mockResolvedValue(null), putObject: vi.fn() } as never,
    { getBucketBySlug: vi.fn(), getBucketByName: vi.fn(), getBucketByPurpose: vi.fn() } as never,
    { issueTicket: vi.fn().mockResolvedValue({ ticket: 'ticket-1', expiresAt: Date.now() + 30_000 }) } as never,
    { bind: vi.fn(), bindSessionMeta: vi.fn(), clear: vi.fn() } as never,
    { assertConcurrencyQuota: vi.fn().mockResolvedValue(undefined) } as never,
    undefined,
    { resolve: vi.fn().mockResolvedValue(resolved) } as never,
  );
  return { controller, sessionService };
}

const payloadOf = (s: ReturnType<typeof build>['sessionService']) => s.createSession.mock.calls[0][0] as Record<string, unknown>;

describe('TASK-1169 — createStreamSession forwards platformDefaultsOff', () => {
  beforeEach(() => vi.clearAllMocks());

  it('a flagged resolution sends platformDefaultsOff: true', async () => {
    const { controller, sessionService } = build({ spec: SPEC, platformDefaultsOff: true });
    await controller.createStreamSession({} as never);
    expect(payloadOf(sessionService).platformDefaultsOff).toBe(true);
  });

  it('an unflagged resolution leaves the key out', async () => {
    const { controller, sessionService } = build({ spec: SPEC });
    await controller.createStreamSession({} as never);
    expect('platformDefaultsOff' in payloadOf(sessionService)).toBe(false);
  });
});
