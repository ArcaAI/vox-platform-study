/** TASK-1171 AC-4 — the batch upload route forwards the resolver's PLATFORM_DEFAULTS_OFF to the dispatch. */
import { describe, expect, it, vi } from 'vitest';
import { TranscriptionJobController } from '../transcription-job.controller';
import { wavFixture } from './wav-fixture';

const spec = {
  schemaVersion: 1,
  runtimeKey: 'agent-v-1',
  agent: { slug: 'platform-transcription', versionId: 'agent-v-1', versionNumber: 1, tenantId: '0'.repeat(36), source: 'tenant' },
  models: { asr: { role: 'asr', slug: 'whisper', format: 'WHISPER_CPP', provider: null } },
  audioFrontEnd: { diarization: { enabled: false } },
  decoding: { languageMode: 'en' },
  fallback: { kind: 'none', spec: null },
};

function build(resolved: Record<string, unknown>) {
  const realtimeService = { dispatchDramatiqJob: vi.fn().mockResolvedValue(undefined) };
  const controller = new TranscriptionJobController(
    {
      createBatchJob: vi.fn().mockResolvedValue({ id: 'job-1', status: 'QUEUED' }),
      failJob: vi.fn(),
      getStatusCountsForOwner: vi.fn().mockResolvedValue({ queued: 0, processing: 0 }),
    } as never,
    realtimeService as never,
    { createSession: vi.fn() } as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? 'tenant-1' : { id: 'user-1', tenantId: 'tenant-1' })) } as never,
    { resolveDescriptor: vi.fn().mockResolvedValue(null), putObject: vi.fn().mockResolvedValue(undefined) } as never,
    { getBucketBySlug: vi.fn(), getBucketByName: vi.fn(), getBucketByPurpose: vi.fn() } as never,
    { issueTicket: vi.fn() } as never,
    { bind: vi.fn(), bindSessionMeta: vi.fn(), clear: vi.fn() } as never,
    { assertConcurrencyQuota: vi.fn() } as never,
    undefined,
    { resolve: vi.fn().mockResolvedValue({ spec, ...resolved }) } as never,
  );
  return { controller, realtimeService };
}

describe('TranscriptionJobController.transcribeFile — PLATFORM_DEFAULTS_OFF (TASK-1171)', () => {
  it('forwards platformDefaultsOff: true', async () => {
    const { controller, realtimeService } = build({ platformDefaultsOff: true });
    await controller.transcribeFile(wavFixture(30), {} as never);
    expect(realtimeService.dispatchDramatiqJob.mock.calls[0]![0]).toMatchObject({ platformDefaultsOff: true });
  });
  it('omits it when the resolver does', async () => {
    const { controller, realtimeService } = build({});
    await controller.transcribeFile(wavFixture(30), {} as never);
    expect(realtimeService.dispatchDramatiqJob.mock.calls[0]![0]).not.toHaveProperty('platformDefaultsOff');
  });
});
