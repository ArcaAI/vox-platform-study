/**
 * TASK-1101 T6 (AC-4, AC-6) — re-finalisation in MANUAL mode.
 *
 *  - A stop (the session final, or `EncounterStopped`) starts nothing: `not-refinalize /
 *    manual-trigger`, before the governed SUMMARIZING mark and before the claim.
 *  - An explicit request on encounter 1 whose open-time governing run is still RUNNING (held at the
 *    handoff) RELEASES that run for the current transcript state and reports SUMMARIZING; the caller's
 *    job is watched (jobId-less governed job). A repeat while it writes coalesces.
 *  - An explicit request after the run ended (the 2 h handoff ceiling) supersedes it, and the new run
 *    is released. Encounter 2+ re-finalises once over the whole visit, released likewise.
 */
import { describe, expect, it, vi } from 'vitest';

import { EncounterRefinalizeService } from '../encounter-refinalize.service';
import { noteRefinalizeClaimKey, refinalizeStateKey } from '../encounter-refinalize';
import { summaryTriggerStub } from '../../summary-trigger/__tests__/summary-trigger.test-stub';
import { TRANSCRIPT_READY_REASON } from '../../summary-trigger/summary-trigger';

const TENANT = 'tenant-1101';
const CID = 'c-manual';
const FT = 'ft-1';
const RUNNING = { governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-open', workflowDefinitionSlug: 'arcaai-consultation' } };
const ENDED = { governingEngine: { ...RUNNING.governingEngine, runStatus: 'COMPLETED', degraded: true } };

type Row = Record<string, unknown> & { metadata: Record<string, unknown> | null; processing: string };

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: CID,
    tenantId: TENANT,
    status: 'STOPPED',
    processing: 'IDLE',
    processingReason: TRANSCRIPT_READY_REASON,
    currentEncounterSeq: 1,
    segmentSeqHead: 10,
    doctorId: 'doctor-1',
    departmentId: 'dept-1',
    patientId: 'patient-1',
    metadata: RUNNING,
    ...overrides,
  } as Row;
}

function transcript(version: number) {
  return {
    id: FT,
    consultationId: CID,
    tenantId: TENANT,
    type: 'FULL_TRANSCRIPT',
    currentVersionNumber: version,
    content: '…',
    metaData: { segmentCount: 10 },
  };
}

function build(opts: { consultation: Row; version?: number; mode?: 'manual' | 'auto_on_stop' }) {
  const consultation = opts.consultation;
  const item = transcript(opts.version ?? 1);
  const store = new Map<string, string>();
  const redis = {
    eval: vi.fn(async (script: string, _n: number, key: string, value: string) => {
      if (script.includes("'NX'") && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    del: vi.fn(async (key: string) => void store.delete(key)),
  };
  const contextItems = {
    findByIdOrNull: vi.fn(async (id: string) => (id === FT ? item : null)),
    findFullTranscript: vi.fn(async () => item),
    findByType: vi.fn(async () => []),
  };
  const harnessGateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  const dispatch = { supersedeGoverningRun: vi.fn().mockResolvedValue({ superseded: true, runId: 'run-new', supersededRunId: 'run-open' }) };
  const gate = {
    setProcessing: vi.fn(async (_id: string, processing: string, reason?: string) => {
      consultation.processing = processing;
      consultation.processingReason = reason ?? null;
    }),
  };
  const composer = { composeNotePlan: vi.fn().mockResolvedValue({ notePlanRef: { consultationId: CID, mode: 'final', planId: 'plan-1' } }) };
  const summaryTrigger = summaryTriggerStub(opts.mode ?? 'manual');
  const service = new EncounterRefinalizeService(
    { findByIdOrNull: vi.fn(async () => ({ ...consultation })) } as never,
    contextItems as never,
    harnessGateway as never,
    { run: vi.fn(async (fn: () => unknown) => fn()), set: vi.fn(), get: vi.fn() } as never,
    composer as never,
    dispatch as never,
    redis as never,
    gate as never,
    undefined, // configResolver
    undefined, // dnaReportRepository
    undefined, // secretsService
    undefined, // writingStyles
    undefined, // houseStyleRepository
    undefined, // effectiveSettings
    undefined, // jobs
    summaryTrigger,
  );
  return { service, harnessGateway, dispatch, gate, redis, store, summaryTrigger, item, consultation };
}

const stopEvent = { consultationId: CID, tenantId: TENANT, contextItemId: FT, transcriptionSource: 'streaming' as const, timestamp: 't' };
const explicit = (jobId = 'job-1') => ({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', jobId });

describe('TASK-1101 T6 — a manual stop starts nothing', () => {
  it('governed encounter 1: not-refinalize / manual-trigger, no SUMMARIZING, no claim, no supersede', async () => {
    const h = build({ consultation: row({ processing: 'FINALIZING_TRANSCRIPT', processingReason: null }) });
    const outcome = await h.service.onTranscriptionCreated(stopEvent as never);
    expect(outcome).toEqual({ kind: 'not-refinalize', reason: 'manual-trigger' });
    expect(h.gate.setProcessing).not.toHaveBeenCalled();
    expect(h.store.size).toBe(0);
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
  });

  it('encounter 2 (governed or harness-doc): the later stop does not re-finalise', async () => {
    const governed = build({ consultation: row({ currentEncounterSeq: 2 }), version: 2 });
    expect(await governed.service.onTranscriptionCreated(stopEvent as never)).toEqual({ kind: 'not-refinalize', reason: 'manual-trigger' });
    expect(governed.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();

    const harnessDoc = build({ consultation: row({ currentEncounterSeq: 2, metadata: null }), version: 2 });
    expect(await harnessDoc.service.onTranscriptionCreated(stopEvent as never)).toEqual({ kind: 'not-refinalize', reason: 'manual-trigger' });
    expect(harnessDoc.harnessGateway.start).not.toHaveBeenCalled();
  });

  it('EncounterStopped: the governed encounter-1 SUMMARIZING mark is not written', async () => {
    const h = build({ consultation: row({ processing: 'FINALIZING_TRANSCRIPT', processingReason: null }) });
    await h.service.onEncounterStopped({ consultationId: CID, tenantId: TENANT, timestamp: 't', encounterSeq: 1 } as never);
    expect(h.gate.setProcessing).not.toHaveBeenCalled();
  });

  it('auto_on_stop: the governed encounter-1 stop still marks SUMMARIZING (unchanged)', async () => {
    const h = build({ consultation: row({ processing: 'FINALIZING_TRANSCRIPT', processingReason: null }), mode: 'auto_on_stop' });
    await h.service.onTranscriptionCreated(stopEvent as never);
    expect(h.gate.setProcessing).toHaveBeenCalledWith(CID, 'SUMMARIZING');
  });
});

describe('TASK-1101 T6 — an explicit request in manual mode', () => {
  it('governed, open-time run RUNNING and held: releases it for the current transcript state, SUMMARIZING, joined (jobId-less)', async () => {
    const h = build({ consultation: row() });
    const outcome = await h.service.onExplicitRequest(explicit());

    expect(outcome).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(h.summaryTrigger.release).toHaveBeenCalledWith(CID, { stateKey: refinalizeStateKey(h.item), runId: 'run-open' });
    expect(h.gate.setProcessing).toHaveBeenCalledWith(CID, 'SUMMARIZING');
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
    expect(h.store.has(noteRefinalizeClaimKey(CID, refinalizeStateKey(h.item)))).toBe(true);
  });

  it('a repeat while that note is being written coalesces: no second release, no supersede', async () => {
    const h = build({ consultation: row() });
    await h.service.onExplicitRequest(explicit('job-1'));
    const second = await h.service.onExplicitRequest(explicit('job-2'));

    expect(second).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(h.summaryTrigger.release).toHaveBeenCalledTimes(1);
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
  });

  it('governed, the run ended at its handoff ceiling: supersedes it, and the NEW run is released', async () => {
    const h = build({ consultation: row({ metadata: ENDED }) });
    const outcome = await h.service.onExplicitRequest(explicit());

    expect(outcome).toMatchObject({ kind: 'started', lane: 'governed', jobId: 'run-new' });
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.summaryTrigger.release).toHaveBeenCalledWith(CID, { stateKey: refinalizeStateKey(h.item), runId: 'run-new' });
  });

  it('governed encounter 2: one re-finalisation over the whole visit, released', async () => {
    const h = build({ consultation: row({ currentEncounterSeq: 2 }), version: 2 });
    const outcome = await h.service.onExplicitRequest(explicit());

    expect(outcome).toMatchObject({ kind: 'started', lane: 'governed', jobId: 'run-new' });
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.summaryTrigger.release).toHaveBeenCalledWith(CID, { stateKey: refinalizeStateKey(h.item), runId: 'run-new' });
    // a repeat for the same state coalesces on the claim
    const again = await h.service.onExplicitRequest(explicit('job-2'));
    expect(again.kind).toBe('coalesced');
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });

  it('harness-doc encounter 2: one superseding start; nothing to release', async () => {
    const h = build({ consultation: row({ currentEncounterSeq: 2, metadata: null }), version: 2 });
    const outcome = await h.service.onExplicitRequest(explicit());
    expect(outcome).toMatchObject({ kind: 'started', lane: 'harness-doc' });
    expect(h.harnessGateway.start).toHaveBeenCalledTimes(1);
    expect(h.summaryTrigger.release).not.toHaveBeenCalled();
  });

  it('harness-doc encounter 1 with no note: the caller’s usual start applies', async () => {
    const h = build({ consultation: row({ metadata: null }) });
    expect(await h.service.onExplicitRequest(explicit())).toEqual({ kind: 'not-refinalize', reason: 'first' });
  });

  it('auto_on_stop: an explicit request joins the RUNNING run without a release (unchanged)', async () => {
    const h = build({ consultation: row({ processingReason: null }), mode: 'auto_on_stop' });
    expect(await h.service.onExplicitRequest(explicit())).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(h.summaryTrigger.release).not.toHaveBeenCalled();
    expect(h.gate.setProcessing).not.toHaveBeenCalled();
  });
});
