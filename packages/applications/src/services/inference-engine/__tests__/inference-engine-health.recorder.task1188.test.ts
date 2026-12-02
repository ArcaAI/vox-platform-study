/**
 * TASK-1188 P2-OD-3 — engine status from the EXISTING connection health sweep, with hysteresis:
 * 3 consecutive probe failures (the `inference.health.engineDegradedAfterFailures` setting) →
 * DEGRADED, counted in `statusDetail.consecutiveFailures`; 1 success → HEALTHY; RETIRED is never
 * touched; `statusChangedAt` moves on a transition only; a transition broadcasts a sys-event.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { AiModelFormat, InferenceEngineFactory, ResourceType, SYSTEM_TENANT_ID, SysEventType } from '@arcaai/domains';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InferenceEngineHealthRecorder, nextEngineStatus } from '../inference-engine-health.recorder';

const NOW = new Date('2026-11-23T10:00:00.000Z');
const ok = { status: 'HEALTHY' as const, detail: { errorClass: null, httpStatus: null } };
const down = { status: 'UNREACHABLE' as const, detail: { errorClass: 'HttpServerError', httpStatus: 503 } };
const untested = { status: 'NOT_TESTED' as const, detail: { errorClass: 'NoCredential', httpStatus: null } };

function engine(status: string, consecutiveFailures?: number) {
  return InferenceEngineFactory.CreateInferenceEngine({
    tenantId: SYSTEM_TENANT_ID,
    slug: 'lm-studio',
    engineType: 'lmstudio',
    mode: 'placed',
    servedTasks: ['llm'],
    acceptedFormats: [AiModelFormat.GGUF],
    connectionId: 'conn-lm',
    status,
    statusDetail: consecutiveFailures === undefined ? null : { errorClass: 'HttpServerError', httpStatus: 503, consecutiveFailures },
  } as any);
}

describe('nextEngineStatus (pure hysteresis)', () => {
  it.each([
    ['REGISTERED, 1st failure', 'REGISTERED', 0, down, 'REGISTERED', 1, false],
    ['HEALTHY, 2nd failure', 'HEALTHY', 1, down, 'HEALTHY', 2, false],
    ['HEALTHY, 3rd failure', 'HEALTHY', 2, down, 'DEGRADED', 3, true],
    ['DEGRADED, 4th failure', 'DEGRADED', 3, down, 'DEGRADED', 4, false],
    ['DEGRADED, one success', 'DEGRADED', 7, ok, 'HEALTHY', 0, true],
    ['REGISTERED, first success', 'REGISTERED', 0, ok, 'HEALTHY', 0, true],
    ['HEALTHY, success again', 'HEALTHY', 0, ok, 'HEALTHY', 0, false],
  ])('%s', (_l, current, failures, verdict, status, consecutiveFailures, transition) => {
    expect(nextEngineStatus(current as string, failures as number, verdict as any, 3)).toEqual({ status, consecutiveFailures, transition });
  });

  it('an untested probe and a RETIRED engine say nothing', () => {
    expect(nextEngineStatus('HEALTHY', 2, untested as any, 3)).toBeNull();
    expect(nextEngineStatus('RETIRED', 0, down as any, 3)).toBeNull();
    expect(nextEngineStatus('RETIRED', 0, ok as any, 3)).toBeNull();
  });
});

describe('InferenceEngineHealthRecorder', () => {
  let writeStatus: ReturnType<typeof vi.fn>;
  let findByConnectionIds: ReturnType<typeof vi.fn>;
  let emit: ReturnType<typeof vi.fn>;
  let recorder: InferenceEngineHealthRecorder;
  const baseClient = { base: true };

  beforeEach(() => {
    writeStatus = vi.fn(async () => 1);
    findByConnectionIds = vi.fn(async () => []);
    emit = vi.fn();
    recorder = new InferenceEngineHealthRecorder({ writeStatus, findByConnectionIds } as any, { baseClient } as any, { emit } as any);
  });

  it('reads the engines behind a sweep in ONE query, keyed by connection id', async () => {
    const e = engine('HEALTHY');
    findByConnectionIds.mockResolvedValueOnce([e]);
    const map = await recorder.enginesFor(['conn-lm', 'conn-other']);
    expect(findByConnectionIds).toHaveBeenCalledTimes(1);
    expect(findByConnectionIds).toHaveBeenCalledWith(['conn-lm', 'conn-other'], baseClient);
    expect(map.get('conn-lm')).toBe(e);
  });

  it('the third consecutive failure writes DEGRADED with the count, stamps statusChangedAt and broadcasts', async () => {
    const e = engine('HEALTHY', 2);
    await recorder.record(e, down, NOW, 3);
    expect(writeStatus).toHaveBeenCalledWith(
      e.id,
      { status: 'DEGRADED', statusChangedAt: NOW, statusDetail: { errorClass: 'HttpServerError', httpStatus: 503, consecutiveFailures: 3 } },
      baseClient,
    );
    expect(emit).toHaveBeenCalledWith(
      SysEventType.ResourceUpdated,
      expect.objectContaining({
        resourceType: ResourceType.InferenceEngine,
        resourceId: e.id,
        tenantId: SYSTEM_TENANT_ID,
        data: expect.objectContaining({ previousStatus: 'HEALTHY', status: 'DEGRADED', action: 'engine-status-changed' }),
      }),
    );
  });

  it('a failure below the threshold records the count only: no transition, no statusChangedAt, no event', async () => {
    const e = engine('HEALTHY', 0);
    await recorder.record(e, down, NOW, 3);
    expect(writeStatus).toHaveBeenCalledWith(e.id, expect.objectContaining({ status: 'HEALTHY', statusChangedAt: null }), baseClient);
    expect(writeStatus.mock.calls[0][1].statusDetail.consecutiveFailures).toBe(1);
    expect(emit).not.toHaveBeenCalled();
  });

  it('one success after DEGRADED is HEALTHY again', async () => {
    const e = engine('DEGRADED', 5);
    await recorder.record(e, ok, NOW, 3);
    expect(writeStatus).toHaveBeenCalledWith(
      e.id,
      { status: 'HEALTHY', statusChangedAt: NOW, statusDetail: { errorClass: null, httpStatus: null, consecutiveFailures: 0 } },
      baseClient,
    );
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('never touches a RETIRED engine', async () => {
    await recorder.record(engine('RETIRED'), down, NOW, 3);
    await recorder.record(engine('RETIRED'), ok, NOW, 3);
    expect(writeStatus).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('a failed status write is swallowed and reported false (the connection health write already happened)', async () => {
    writeStatus.mockRejectedValueOnce(new Error('db down'));
    await expect(recorder.record(engine('HEALTHY', 2), down, NOW, 3)).resolves.toBe(false);
    expect(emit).not.toHaveBeenCalled();
  });
});
