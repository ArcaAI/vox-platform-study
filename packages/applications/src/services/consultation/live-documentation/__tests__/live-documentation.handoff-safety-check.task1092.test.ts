/**
 * TASK-1092 D1 (round 19) — the guardrail judge was down after Stop; every live-handoff read's
 * note-plan composition answered 503 `GUARDRAIL_UNAVAILABLE`, which the durable lane reads as "not
 * ended yet", so the governing run polled for up to 2 h (`LIVE_HANDOFF_MAX_WAIT_SECONDS`) as
 * RUNNING / SUMMARIZING with no visible failure.
 *
 * Owner decision (2026-10-22): fail-closed but BOUNDED. Once the composer refuses with
 * `SAFETY_CHECK_UNAVAILABLE` (the judge unavailable for longer than the governed bound), the
 * handoff fails closed exactly like `NOTE_INPUT_EXCEEDS_CONTEXT`: processing FAILED with that reason
 * (a lifecycle event), and the note node is handed `note_plan_error`, so the run's finalizer writes
 * nothing and the run ends FAILED instead of waiting on. Within the bound the read still answers
 * "not ready yet". A retry (a superseding run) composes again.
 */
import { describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConsultationProcessing } from '@arcaai/domains';

import { LiveDocumentationService } from '../live-documentation.service';

const TENANT = 'tenant-1092';
const CID = 'consultation-1092-d1';
const REF = { consultationId: CID, mode: 'final' as const, planId: '0199a000-0000-7000-8000-0000000010d1' };
const RECORD = { endedAt: '2026-10-22T05:33:00.000Z', tenantId: TENANT, outputs: {}, noteNodeIds: ['n_summary'] };

function buildService(opts: { record?: unknown; composer: { composeNotePlan: ReturnType<typeof vi.fn> }; status?: string }) {
  const stored = new Map<string, string>();
  if (opts.record !== undefined) stored.set(`live-doc:handoff:${CID}`, JSON.stringify(opts.record));
  const cache = {
    get: vi.fn(async (key: string) => stored.get(key) ?? null),
    exists: vi.fn(async (key: string) => stored.has(key)),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      stored.set(key, value);
    }),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
  };
  const lifecycleGate = { setProcessing: vi.fn().mockResolvedValue(undefined) };
  const args: unknown[] = new Array(34).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = cache;
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[15] = {
    findById: vi.fn(async () => ({
      id: CID,
      tenantId: TENANT,
      doctorId: 'doctor-1',
      departmentId: null,
      status: opts.status ?? 'STOPPED',
      metadata: null,
    })),
  };
  args[32] = opts.composer;
  args[33] = lifecycleGate;
  const service = new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
  return { service, lifecycleGate, stored };
}

const refusal = (code: string) => new ServiceUnavailableException({ code, message: 'refused', retryable: true });

describe('readLiveHandoff — a bounded guardrail-judge outage fails the note path closed (TASK-1092 D1)', () => {
  it('SAFETY_CHECK_UNAVAILABLE: processing FAILED with that reason, and the note node is handed the error (the run ends, it does not wait)', async () => {
    const composer = { composeNotePlan: vi.fn().mockRejectedValue(refusal('SAFETY_CHECK_UNAVAILABLE')) };
    const { service, lifecycleGate } = buildService({ record: RECORD, composer });

    const answer = await service.readLiveHandoff(CID, ['n_summary'], 'run-1');

    expect(answer.ended).toBe(true);
    expect(answer.outputs).toEqual({ n_summary: { text: '', note_plan_error: 'SAFETY_CHECK_UNAVAILABLE' } });
    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CID, ConsultationProcessing.FAILED, 'SAFETY_CHECK_UNAVAILABLE');
  });

  it('the failure is remembered for the run: a later read of the same run answers the same, without composing again', async () => {
    const composer = { composeNotePlan: vi.fn().mockRejectedValue(refusal('SAFETY_CHECK_UNAVAILABLE')) };
    const { service } = buildService({ record: RECORD, composer });

    await service.readLiveHandoff(CID, ['n_summary'], 'run-1');
    const again = await service.readLiveHandoff(CID, ['n_summary'], 'run-1');

    expect(again.outputs).toEqual({ n_summary: { text: '', note_plan_error: 'SAFETY_CHECK_UNAVAILABLE' } });
    expect(composer.composeNotePlan).toHaveBeenCalledTimes(1);
  });

  it('within the bound (GUARDRAIL_UNAVAILABLE): the read is still "not ready yet" (the error propagates) and nothing is failed', async () => {
    const composer = { composeNotePlan: vi.fn().mockRejectedValue(refusal('GUARDRAIL_UNAVAILABLE')) };
    const { service, lifecycleGate } = buildService({ record: RECORD, composer });

    await expect(service.readLiveHandoff(CID, ['n_summary'], 'run-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(lifecycleGate.setProcessing).not.toHaveBeenCalled();
  });

  it('the judge recovers within the bound: the next read composes and hands the plan', async () => {
    const composer = {
      composeNotePlan: vi
        .fn()
        .mockRejectedValueOnce(refusal('GUARDRAIL_UNAVAILABLE'))
        .mockResolvedValueOnce({ notePlanRef: REF, strategy: 'single_pass', callCount: 1 }),
    };
    const { service, lifecycleGate } = buildService({ record: RECORD, composer });

    await expect(service.readLiveHandoff(CID, ['n_summary'], 'run-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    const answer = await service.readLiveHandoff(CID, ['n_summary'], 'run-1');

    expect(answer.outputs).toEqual({ n_summary: { text: '', note_plan_ref: REF } });
    expect(lifecycleGate.setProcessing).not.toHaveBeenCalled();
  });

  it('retry after FAILED: the superseding run composes again and, with the judge back, gets the plan', async () => {
    const composer = {
      composeNotePlan: vi
        .fn()
        .mockRejectedValueOnce(refusal('SAFETY_CHECK_UNAVAILABLE'))
        .mockResolvedValueOnce({ notePlanRef: REF, strategy: 'single_pass', callCount: 1 }),
    };
    const { service } = buildService({ record: RECORD, composer });

    await service.readLiveHandoff(CID, ['n_summary'], 'run-1');
    const retried = await service.readLiveHandoff(CID, ['n_summary'], 'run-2');

    expect(composer.composeNotePlan).toHaveBeenCalledTimes(2);
    expect(retried.outputs).toEqual({ n_summary: { text: '', note_plan_ref: REF } });
  });
});
