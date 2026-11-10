/** TASK-1171 AC-4 — the harness batch node forwards the resolver's PLATFORM_DEFAULTS_OFF to the dispatch. */
import { describe, expect, it, vi } from 'vitest';
import { TranscriptionJobStatus } from '@arcaai/domains';
import { HarnessInternalController } from '../harness-internal.controller';

function make(resolved: Record<string, unknown>) {
  const store = new Map<string, unknown>();
  const cls = { run: async (fn: () => unknown) => fn(), set: (k: string, v: unknown) => store.set(k, v), get: (k: string) => store.get(k) };
  const realtimeService = { dispatchDramatiqJob: vi.fn().mockResolvedValue(undefined) };
  const jobService = {
    createBatchJob: vi.fn().mockResolvedValue({ id: 'job-1', mediaId: 'media-1', status: TranscriptionJobStatus.QUEUED }),
    getByConsultation: vi.fn().mockResolvedValue([]),
  };
  const none = undefined as any;
  const controller = new HarnessInternalController(
    none, none, cls as any, none, none, none, none, none, none, none, none, none,
    jobService as any,
    realtimeService as any,
    none,
    { resolve: vi.fn().mockResolvedValue({ spec: { runtimeKey: 'agent-v-1', agent: { slug: 'a-1', versionId: 'agent-v-1' } }, ...resolved }) } as any,
  );
  return { controller, realtimeService };
}

const body = { tenantId: 't-1', agentSlug: 'a-1', audioUri: 's3://b/k.wav' } as any;

describe('HarnessInternalController — stt/batch-jobs PLATFORM_DEFAULTS_OFF (TASK-1171)', () => {
  it('forwards platformDefaultsOff: true', async () => {
    const { controller, realtimeService } = make({ platformDefaultsOff: true });
    await controller.createSttBatchJob(body);
    expect(realtimeService.dispatchDramatiqJob.mock.calls[0]![0]).toMatchObject({ platformDefaultsOff: true });
  });
  it('omits it when the resolver does', async () => {
    const { controller, realtimeService } = make({});
    await controller.createSttBatchJob(body);
    expect(realtimeService.dispatchDramatiqJob.mock.calls[0]![0]).not.toHaveProperty('platformDefaultsOff');
  });
});
