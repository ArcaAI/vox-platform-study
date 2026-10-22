/**
 * TASK-1092 D1 — "Safety check unavailable — retry". After the note path failed closed with
 * `SAFETY_CHECK_UNAVAILABLE` (processing FAILED), the existing note request (`POST
 * consultations/:id/summary/async` → `onExplicitRequest`) must start a NEW note run — never join
 * the failed one, never answer "already written" — and the harness-doc lane fails closed on the
 * same refusal instead of starting a run without a plan.
 */
import { describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConsultationProcessing } from '@arcaai/domains';

import { EncounterRefinalizeService } from '../encounter-refinalize.service';

const TENANT = 'tenant-1092';
const CID = 'c-1092-d1';
const FT = 'ft-1092';
const GOVERNED = {
  governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-1', workflowDefinitionSlug: 'arcaai-consultation', status: 'RUNNING' },
};

type Row = Record<string, unknown>;

function row(overrides: Row = {}): Row {
  return {
    id: CID,
    tenantId: TENANT,
    status: 'STOPPED',
    processing: 'FAILED',
    processingReason: 'SAFETY_CHECK_UNAVAILABLE',
    currentEncounterSeq: 1,
    segmentSeqHead: 12,
    doctorId: 'doctor-1',
    departmentId: null,
    patientId: 'patient-1',
    metadata: GOVERNED,
    ...overrides,
  };
}

function build(initial: Row, version = 1) {
  let current = initial;
  const item = {
    id: FT,
    consultationId: CID,
    tenantId: TENANT,
    type: 'FULL_TRANSCRIPT',
    currentVersionNumber: version,
    content: '…',
    metaData: { segmentCount: 12 },
  };
  const store = new Map<string, string>();
  const redis = {
    store,
    eval: vi.fn(async (script: string, _n: number, key: string, value: string) => {
      if (script.includes("'NX'") && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    del: vi.fn(async (key: string) => void store.delete(key)),
  };
  const gate = {
    setProcessing: vi.fn(async (_id: string, processing: string, reason?: string) => {
      current = { ...current, processing, processingReason: reason ?? null };
    }),
  };
  const dispatch = { supersedeGoverningRun: vi.fn().mockResolvedValue({ superseded: true, runId: 'run-retry', supersededRunId: 'run-1' }) };
  const harnessGateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  const composer = { composeNotePlan: vi.fn().mockResolvedValue({ notePlanRef: { consultationId: CID, mode: 'final', planId: 'plan-1' } }) };
  const service = new EncounterRefinalizeService(
    { findByIdOrNull: vi.fn(async () => ({ ...current })) } as never,
    { findByIdOrNull: vi.fn(async () => item), findFullTranscript: vi.fn(async () => item), findByType: vi.fn(async () => []) } as never,
    harnessGateway as never,
    { run: vi.fn(async (fn: () => unknown) => fn()), set: vi.fn(), get: vi.fn() } as never,
    composer as never,
    dispatch as never,
    redis as never,
    gate as never,
  );
  return { service, gate, dispatch, harnessGateway, composer, setRow: (next: Row) => (current = { ...current, ...next }) };
}

const request = (jobId = 'harness-doc-retry-1') => ({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', jobId });

describe('retry after SAFETY_CHECK_UNAVAILABLE (TASK-1092 D1)', () => {
  it('governed, encounter 1 (governing run still marked RUNNING): the retry supersedes it with a new run and reports SUMMARIZING', async () => {
    const { service, dispatch, gate } = build(row());

    const outcome = await service.onExplicitRequest(request());

    expect(outcome).toEqual({ kind: 'started', lane: 'governed', jobId: 'run-retry' });
    expect(dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(gate.setProcessing).toHaveBeenCalledWith(CID, ConsultationProcessing.SUMMARIZING);
  });

  it('governed, a later encounter whose re-finalisation failed: the retry supersedes again under its own trigger id', async () => {
    const h = build(row({ processing: 'IDLE', processingReason: 'NOTE_READY', currentEncounterSeq: 2 }), 2);
    expect(await h.service.onExplicitRequest(request('job-first'))).toMatchObject({ kind: 'started', lane: 'governed' });

    h.setRow({ processing: 'FAILED', processingReason: 'SAFETY_CHECK_UNAVAILABLE' });
    const retried = await h.service.onExplicitRequest(request('job-retry'));

    expect(retried).toMatchObject({ kind: 'started', lane: 'governed' });
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(2);
    expect(h.dispatch.supersedeGoverningRun.mock.calls[1]![0]).toMatchObject({ triggerId: `refinalize:${FT}:v2:job-retry` });
  });

  it('harness-doc lane: a plan refused with SAFETY_CHECK_UNAVAILABLE fails closed by name and starts nothing', async () => {
    const h = build(row({ metadata: null, processing: 'IDLE', processingReason: 'NOTE_READY', currentEncounterSeq: 2 }), 2);
    h.composer.composeNotePlan.mockRejectedValueOnce(new ServiceUnavailableException({ code: 'SAFETY_CHECK_UNAVAILABLE', message: 'refused' }));

    expect(await h.service.onExplicitRequest(request())).toMatchObject({ kind: 'failed', lane: 'harness-doc', reason: 'SAFETY_CHECK_UNAVAILABLE' });
    expect(h.harnessGateway.start).not.toHaveBeenCalled();
    expect(h.gate.setProcessing).toHaveBeenLastCalledWith(CID, ConsultationProcessing.FAILED, 'SAFETY_CHECK_UNAVAILABLE');
  });

  it('harness-doc lane, the judge back: the retry starts a run with the plan', async () => {
    const h = build(row({ metadata: null, currentEncounterSeq: 2 }), 2);

    expect(await h.service.onExplicitRequest(request())).toMatchObject({ kind: 'started', lane: 'harness-doc' });
    expect(h.harnessGateway.start).toHaveBeenCalledTimes(1);
  });
});
