/**
 * TASK-1074 (round-3 e2e) — `POST consultations/:id/summary/async` on a consultation whose note
 * waits for review (STOPPED / AWAITING_REVIEW, governing run RUNNING at its review gate) answered
 * 202 with a job that stayed PENDING, progress 0, forever (`harness-doc-ccaab51e-…`,
 * `harness-doc-0175e99e-…`). Encounter 1 of a governed consultation read "the open-time run is
 * still RUNNING" as "it is still writing the first note" and joined it — but a run parked at its
 * review gate writes nothing more, so the joined job never settled. The non-governed lane had the
 * same shape: a plain start answers `already_running` on the run parked at its approval wait.
 *
 * Owner decision (2026-10-18): a regenerate while the note waits for review SUPERSEDES the run —
 * the resumed-recording path — with a regenerate trigger (`refinalize:<item>:v<n>:<jobId>`, reason
 * `regenerated`), and the note returns to review. A section regenerate likewise.
 */
import { describe, expect, it, vi } from 'vitest';

import { EncounterRefinalizeService } from '../encounter-refinalize.service';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CID = '01a14d9e-458a-71ae-9404-d70823dbb96c';
const FT = '01a14d9e-ft00-7000-8000-000000000001';
const GOVERNED = { engine: 'tenant-workflow', workflowRunId: 'run-open', workflowDefinitionSlug: 'arcaai-bren-consultation' };

type Row = Record<string, unknown> & { metadata: Record<string, unknown> | null };

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: CID,
    tenantId: TENANT,
    status: 'STOPPED',
    processing: 'AWAITING_REVIEW',
    processingReason: 'NOTE_COVERAGE_GAPS:3',
    currentEncounterSeq: 1,
    segmentSeqHead: 11,
    doctorId: 'doctor-1',
    departmentId: null,
    patientId: 'alaas:919001',
    metadata: { governingEngine: GOVERNED },
    ...overrides,
  };
}

function transcript(version: number, segmentCount: number) {
  return {
    id: FT,
    consultationId: CID,
    tenantId: TENANT,
    type: 'FULL_TRANSCRIPT',
    currentVersionNumber: version,
    content: '…',
    metaData: { segmentCount },
  };
}

function build(consultation: Row, item = transcript(1, 11)) {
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
  const contextItems = {
    findByIdOrNull: vi.fn(async (id: string) => (id === item.id ? item : null)),
    findFullTranscript: vi.fn(async () => item),
    findByType: vi.fn(async () => []),
  };
  const harnessGateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  const dispatch = { supersedeGoverningRun: vi.fn().mockResolvedValue({ superseded: true, runId: 'run-regen', supersededRunId: 'run-open' }) };
  const gate = {
    setProcessing: vi.fn(async (_id: string, processing: string) => {
      consultation.processing = processing;
    }),
  };
  const composer = { composeNotePlan: vi.fn().mockResolvedValue({ notePlanRef: { consultationId: CID, mode: 'final', planId: 'plan-1' } }) };
  const service = new EncounterRefinalizeService(
    { findByIdOrNull: vi.fn(async () => ({ ...consultation })) } as never,
    contextItems as never,
    harnessGateway as never,
    { run: vi.fn(async (fn: () => unknown) => fn()), set: vi.fn(), get: vi.fn() } as never,
    composer as never,
    dispatch as never,
    redis as never,
    gate as never,
  );
  return { service, harnessGateway, dispatch, gate, composer, redis };
}

const request = (extra: Record<string, unknown> = {}) => ({
  consultationId: CID,
  tenantId: TENANT,
  userId: 'doctor-1',
  jobId: 'harness-doc-regen-1',
  ...extra,
});

describe('governed — a regenerate while the note waits for review supersedes the parked run', () => {
  it('encounter 1, run RUNNING at its review gate (AWAITING_REVIEW): supersedes with a regenerate trigger and reports SUMMARIZING', async () => {
    const { service, dispatch, gate, harnessGateway } = build(row());

    const outcome = await service.onExplicitRequest(request());

    expect(outcome).toEqual({ kind: 'started', lane: 'governed', jobId: 'run-regen' });
    expect(dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(dispatch.supersedeGoverningRun.mock.calls[0]![0]).toMatchObject({
      consultationId: CID,
      triggerId: `refinalize:${FT}:v1:harness-doc-regen-1`,
    });
    expect(gate.setProcessing).toHaveBeenCalledWith(CID, 'SUMMARIZING');
    expect(harnessGateway.start).not.toHaveBeenCalled();
  });

  it('encounter 1, the note marked ready (IDLE + NOTE_READY) while the run is still RUNNING: a regenerate too', async () => {
    const { service, dispatch } = build(row({ processing: 'IDLE', processingReason: 'NOTE_READY' }));
    expect(await service.onExplicitRequest(request())).toMatchObject({ kind: 'started', lane: 'governed' });
    expect(dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });

  it('encounter 1, the marker names the review wait itself: a regenerate', async () => {
    const { service, dispatch } = build(row({ metadata: { governingEngine: { ...GOVERNED, waitingOn: 'HUMAN_REVIEW' } } }));
    expect(await service.onExplicitRequest(request())).toMatchObject({ kind: 'started', lane: 'governed' });
    expect(dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });

  it('a regenerate while the first is still writing joins it; once that note is back in review, the next supersedes under its own trigger id', async () => {
    const consultation = row();
    const { service, dispatch } = build(consultation);
    await service.onExplicitRequest(request());
    expect(await service.onExplicitRequest(request({ jobId: 'harness-doc-regen-2' }))).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);

    consultation.processing = 'AWAITING_REVIEW'; // the regenerated note landed and waits for review again
    await service.onExplicitRequest(request({ jobId: 'harness-doc-regen-2' }));
    expect(dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(2);
    expect(dispatch.supersedeGoverningRun.mock.calls[1]![0]).toMatchObject({ triggerId: `refinalize:${FT}:v1:harness-doc-regen-2` });
  });

  it('a later state already re-finalised by its stop (claim expired): the regenerate is not read as that stop’s duplicate', async () => {
    const consultation = row({
      currentEncounterSeq: 2,
      segmentSeqHead: 21,
      metadata: { governingEngine: { ...GOVERNED, supersedeTriggerId: `refinalize:${FT}:v2`, supersededRunId: 'run-open-0' } },
    });
    const { service, dispatch } = build(consultation, transcript(2, 21));

    expect(await service.onExplicitRequest(request())).toMatchObject({ kind: 'started', lane: 'governed' });
    expect(dispatch.supersedeGoverningRun.mock.calls[0]![0]).toMatchObject({ triggerId: `refinalize:${FT}:v2:harness-doc-regen-1` });
  });

  it('a section regenerate (sectionKeys) supersedes the parked run the same way', async () => {
    const { service, dispatch } = build(row());
    expect(await service.onExplicitRequest(request({ sectionKeys: ['assessment'] }))).toMatchObject({ kind: 'started', lane: 'governed' });
    expect(dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });

  it('still joins the open-time run while it is writing the first note (SUMMARIZING / not yet written)', async () => {
    for (const overrides of [
      { processing: 'SUMMARIZING', processingReason: null },
      { processing: 'IDLE', processingReason: null },
    ]) {
      const { service, dispatch } = build(row(overrides));
      expect(await service.onExplicitRequest(request())).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
      expect(dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
    }
  });

  it('a guardrail hold is not a review: the request joins the held generation and nothing is superseded', async () => {
    const { service, dispatch } = build(row({ processingReason: 'GUARDRAIL_HOLD' }));
    expect(await service.onExplicitRequest(request())).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
  });
});

describe('not governed — a regenerate while the harness-doc run waits for approval supersedes it', () => {
  it('encounter 1, AWAITING_REVIEW: one supersede start carrying the caller’s job id', async () => {
    const { service, harnessGateway, gate, composer } = build(row({ metadata: null }));

    const outcome = await service.onExplicitRequest(request());

    expect(outcome).toEqual({ kind: 'started', lane: 'harness-doc', jobId: 'harness-doc-regen-1' });
    expect(harnessGateway.start).toHaveBeenCalledTimes(1);
    expect(harnessGateway.start.mock.calls[0]![1]).toMatchObject({ jobId: 'harness-doc-regen-1', supersede: true });
    expect(composer.composeNotePlan.mock.calls[0]![1]).toMatchObject({ mode: 'final' });
    expect(gate.setProcessing).toHaveBeenCalledWith(CID, 'SUMMARIZING');
  });

  it('a section regenerate composes a section_regen plan for exactly those sections', async () => {
    const { service, harnessGateway, composer } = build(row({ metadata: null }));
    await service.onExplicitRequest(request({ sectionKeys: ['assessment', 'plan'] }));
    expect(composer.composeNotePlan.mock.calls[0]![1]).toMatchObject({ mode: 'section_regen', sectionKeys: ['assessment', 'plan'] });
    expect(harnessGateway.start.mock.calls[0]![1]).toMatchObject({ supersede: true });
  });

  it('encounter 1, the first note still being written (SUMMARIZING): joins it instead of a start that answers already_running', async () => {
    const { service, harnessGateway } = build(row({ metadata: null, processing: 'SUMMARIZING', processingReason: null }));
    expect(await service.onExplicitRequest(request())).toEqual({ kind: 'coalesced', lane: 'harness-doc', jobId: null });
    expect(harnessGateway.start).not.toHaveBeenCalled();
  });

  it('encounter 1 with no note yet (IDLE): not ours — the seam’s usual start applies', async () => {
    const { service } = build(row({ metadata: null, processing: 'IDLE', processingReason: null }));
    expect(await service.onExplicitRequest(request())).toEqual({ kind: 'not-refinalize', reason: 'first' });
  });
});
