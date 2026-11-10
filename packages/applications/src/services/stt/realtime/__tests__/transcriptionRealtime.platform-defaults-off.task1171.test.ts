/**
 * TASK-1171 AC-1..3 — PLATFORM_DEFAULTS_OFF rides a batch job as the Dramatiq message OPTION
 * `platform_defaults_off` (never a kwarg), is snapshotted in the dispatch envelope, and survives a
 * retry without being re-resolved.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionRealtimeService } from '../transcriptionRealtime.service';

vi.mock('uuidv7', () => ({ uuidv7: vi.fn(() => 'test-uuid-1234') }));

const RESOLVED_SPEC = { runtimeKey: 'agent-v-1', models: { embedding: null }, audioFrontEnd: { diarization: { enabled: false } } };
const BASE = { jobId: 'job-001', tenantId: 'tenant-1', resolvedSpec: RESOLVED_SPEC as never, audioUri: 's3://recordings/visit.wav' };

function build(envelope: Record<string, unknown> = { audioUri: BASE.audioUri, hadStorageDescriptor: false }) {
  const cache = { hset: vi.fn().mockResolvedValue(undefined), rpush: vi.fn().mockResolvedValue(1), publish: vi.fn().mockResolvedValue(undefined) };
  const jobService = {
    recordDispatchEnvelope: vi.fn().mockResolvedValue(undefined),
    getDispatchContextForOwner: vi.fn().mockResolvedValue({ envelope, resolvedSpec: RESOLVED_SPEC, tenantId: 'tenant-1' }),
    retryJobForOwner: vi.fn().mockResolvedValue({ id: 'job-001', status: 'QUEUED' }),
    failJob: vi.fn().mockResolvedValue(undefined),
  };
  const service = new TranscriptionRealtimeService(
    { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() } as never,
    jobService as never,
    cache as never,
    undefined,
    undefined as never,
  );
  return { service, cache, jobService };
}

const message = (cache: { hset: ReturnType<typeof vi.fn> }) => JSON.parse(cache.hset.mock.calls[0][2]);

describe('dispatchDramatiqJob — platformDefaultsOff (TASK-1171)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('AC-1 flagged: option beside redis_message_id; args and kwargs identical to an unflagged dispatch', async () => {
    const flagged = build();
    await flagged.service.dispatchDramatiqJob({ ...BASE, platformDefaultsOff: true });
    const plain = build();
    await plain.service.dispatchDramatiqJob({ ...BASE });

    const f = message(flagged.cache);
    const p = message(plain.cache);
    expect(f.options).toMatchObject({ redis_message_id: 'test-uuid-1234', platform_defaults_off: true });
    expect(p.options).not.toHaveProperty('platform_defaults_off');
    expect(f.args).toEqual(p.args);
    expect(f.kwargs).toEqual(p.kwargs);
    expect(f.kwargs).not.toHaveProperty('platform_defaults_off');
  });

  it('AC-2 the envelope holds the flag only when true', async () => {
    const flagged = build();
    await flagged.service.dispatchDramatiqJob({ ...BASE, platformDefaultsOff: true });
    expect(flagged.jobService.recordDispatchEnvelope.mock.calls[0][1]).toMatchObject({ platformDefaultsOff: true });

    const plain = build();
    await plain.service.dispatchDramatiqJob({ ...BASE });
    expect(plain.jobService.recordDispatchEnvelope.mock.calls[0][1]).not.toHaveProperty('platformDefaultsOff');
  });

  it('AC-3 a retry from a flagged envelope re-publishes the option and re-records the flag', async () => {
    const { service, cache, jobService } = build({ audioUri: BASE.audioUri, hadStorageDescriptor: false, platformDefaultsOff: true });
    await service.retryAndDispatch('job-001', { ownerId: 'u1' });
    expect(message(cache).options).toMatchObject({ platform_defaults_off: true });
    expect(jobService.recordDispatchEnvelope.mock.calls[0][1]).toMatchObject({ platformDefaultsOff: true });
  });

  it('AC-3 a retry from an unflagged envelope re-publishes without it', async () => {
    const { service, cache, jobService } = build();
    await service.retryAndDispatch('job-001', { ownerId: 'u1' });
    expect(message(cache).options).not.toHaveProperty('platform_defaults_off');
    expect(jobService.recordDispatchEnvelope.mock.calls[0][1]).not.toHaveProperty('platformDefaultsOff');
  });
});
