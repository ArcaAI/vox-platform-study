/** TASK-1171 AC-4 — `POST agents/:slug/transcriptions` forwards the resolver's PLATFORM_DEFAULTS_OFF to the dispatch. */
import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { AgentController } from '../agent.controller';

const TENANT = '50000000-0000-0000-0000-000000000000';
const spec = { schemaVersion: 1, runtimeKey: 'agent-v-1', agent: { slug: 'platform-transcription', versionId: 'agent-v-1' }, fallback: { kind: 'none', spec: null } };

function make(resolved: Record<string, unknown>) {
  const realtimeService = { dispatchDramatiqJob: vi.fn(async (_job: Record<string, unknown>) => undefined) };
  const controller = new AgentController(
    {} as never, {} as never, {} as never,
    { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'u1' } : undefined)) } as never,
    {} as never,
    { getConfigValue: () => 'http://tts' } as never,
    undefined, undefined, undefined, undefined,
    { createBatchJob: vi.fn(async () => ({ id: 'job-1', status: 'QUEUED' })), failJob: vi.fn() } as never,
    realtimeService as never,
    { fetchById: vi.fn(async () => ({ id: 'media-1', uri: 's3://bucket/a.wav' })) } as never,
    { resolve: vi.fn(async () => ({ spec, ...resolved })) } as never,
  );
  return { controller, realtimeService };
}

describe('AgentController.transcribe — PLATFORM_DEFAULTS_OFF (TASK-1171)', () => {
  it('forwards platformDefaultsOff: true', async () => {
    const { controller, realtimeService } = make({ platformDefaultsOff: true });
    await controller.transcribe('platform-transcription', { mediaId: 'media-1' });
    expect(realtimeService.dispatchDramatiqJob.mock.calls[0]![0]).toMatchObject({ platformDefaultsOff: true });
  });
  it('omits it when the resolver does', async () => {
    const { controller, realtimeService } = make({});
    await controller.transcribe('platform-transcription', { mediaId: 'media-1' });
    expect(realtimeService.dispatchDramatiqJob.mock.calls[0]![0]).not.toHaveProperty('platformDefaultsOff');
  });
});
