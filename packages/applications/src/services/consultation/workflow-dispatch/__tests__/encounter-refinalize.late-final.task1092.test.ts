/**
 * TASK-1092 (round 17) — encounter re-finalisation:
 *
 * N3 — the governing run finalised encounter 1's note while the stop was still `pending` (the ASR was
 *      starved), so the note was written BEFORE the session final. When the final landed, FULL_TRANSCRIPT
 *      v1 on encounter 1 read as `first` ("owned by its usual writer") — but that writer had already
 *      written — and nothing re-finalised the note. The note writer marks the encounter
 *      (`noteBeforeFinalKey`); the late final re-finalises it through the governing graph.
 *
 * N4 — a SECTION regenerate (`summary/async` with `sectionKeys`) that arrived while the stop's final
 *      was pending joined the stop and was lost: the stop's re-finalisation rewrote the whole note
 *      (v3 lost the stress-test referral) and the section target was never run. It is now queued and
 *      runs, as a section regenerate, once the joined note is written.
 */
import { describe, expect, it, vi } from 'vitest';

import { ConsultationPipelineEvent } from '../../events/consultation.events';
import { EncounterRefinalizeService } from '../encounter-refinalize.service';
import { noteBeforeFinalKey } from '../encounter-refinalize';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CID = '92a611a5-0000-7000-8000-0000000000c1';
const FT = '01a15f65-962f-7451-acd9-75922c346f20';
const GOVERNED_META = {
  governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-open', workflowDefinitionSlug: 'arcaai-bren-consultation' },
};

type Row = Record<string, unknown> & { metadata: Record<string, unknown> | null };

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: CID,
    tenantId: TENANT,
    status: 'STOPPED',
    processing: 'IDLE',
    processingReason: 'NOTE_READY',
    currentEncounterSeq: 1,
    segmentSeqHead: 3,
    doctorId: 'doctor-1',
    departmentId: null,
    patientId: 'patient-1',
    metadata: GOVERNED_META,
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

function build(opts: { consultation: Row; item: ReturnType<typeof transcript> | null }) {
  let item = opts.item;
  const consultation = opts.consultation;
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
    findByIdOrNull: vi.fn(async (id: string) => (item && id === item.id ? item : null)),
    findFullTranscript: vi.fn(async () => item),
    findByType: vi.fn(async () => []),
  };
  const harnessGateway = { start: vi.fn().mockResolvedValue({ status: 'started' }) };
  let runs = 0;
  const dispatch = {
    supersedeGoverningRun: vi.fn(async () => ({ superseded: true, runId: `run-${++runs}`, supersededRunId: 'run-open' })),
  };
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
  /** The note writer finished: processing settles (what `persistDraft` announces). */
  const noteWritten = (processing = 'IDLE', processingReason: string | null = 'NOTE_READY') => {
    Object.assign(consultation, { processing, processingReason });
    return service.onLifecycleChanged({
      consultationId: CID,
      tenantId: TENANT,
      timestamp: 't',
      event: {
        type: 'processing_changed',
        consultationId: CID,
        status: consultation.status,
        processing,
        processingReason,
        encounterSeq: 2,
        version: 9,
        at: 't',
        seq: 1,
      },
    } as never);
  };
  return {
    service,
    consultation,
    harnessGateway,
    dispatch,
    composer,
    store,
    noteWritten,
    setItem: (next: ReturnType<typeof transcript>) => (item = next),
  };
}

const stopEvent = { consultationId: CID, tenantId: TENANT, contextItemId: FT, transcriptionSource: 'streaming' as const, timestamp: 't' };

describe('TASK-1092 N3 — a late final re-finalises a note written before it', () => {
  it('governed encounter 1: the note was written while the final was pending → the late final supersedes the run', async () => {
    const h = build({ consultation: row(), item: transcript(1, 3) });
    h.store.set(noteBeforeFinalKey(CID, 1), '1');

    const outcome = await h.service.onTranscriptionCreated(stopEvent);

    expect(outcome).toMatchObject({ kind: 'started', lane: 'governed' });
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.dispatch.supersedeGoverningRun.mock.calls[0]![0]).toMatchObject({ consultationId: CID });
    expect(String(h.dispatch.supersedeGoverningRun.mock.calls[0]![0].triggerId)).toMatch(new RegExp(`^refinalize:${FT}:v1`));
  });

  it('governed encounter 1 with no such mark: the first note stays its usual writer’s (unchanged)', async () => {
    const h = build({ consultation: row({ processing: 'FINALIZING_TRANSCRIPT', processingReason: null }), item: transcript(1, 3) });

    const outcome = await h.service.onTranscriptionCreated(stopEvent);

    expect(outcome).toEqual({ kind: 'not-refinalize', reason: 'first' });
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();
  });

  it('the same final delivered twice re-finalises once', async () => {
    const h = build({ consultation: row(), item: transcript(1, 3) });
    h.store.set(noteBeforeFinalKey(CID, 1), '1');

    await h.service.onTranscriptionCreated(stopEvent);
    const again = await h.service.onTranscriptionCreated(stopEvent);

    expect(again.kind).toBe('coalesced');
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-1092 N4 — a section regenerate that joins a pending stop keeps its section target', () => {
  const sectionRequest = { consultationId: CID, tenantId: TENANT, userId: 'doctor-1', jobId: 'job-section', sectionKeys: ['plan'] };

  it('governed: the stop re-finalises the whole note, THEN the queued section regenerate runs for its section only', async () => {
    // Encounter 2 stopped; its session final has not folded 10 of 21 segments yet.
    const h = build({
      consultation: row({ currentEncounterSeq: 2, segmentSeqHead: 21, processing: 'FINALIZING_TRANSCRIPT', processingReason: null }),
      item: transcript(1, 11),
    });

    expect(await h.service.onExplicitRequest(sectionRequest)).toEqual({ kind: 'coalesced', lane: 'governed', jobId: null });
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();

    h.setItem(transcript(2, 21));
    await h.service.onTranscriptionCreated(stopEvent);
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
    expect(h.dispatch.supersedeGoverningRun.mock.calls[0]![0].sectionKeys).toBeUndefined();

    await h.noteWritten();

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(2);
    expect(h.dispatch.supersedeGoverningRun.mock.calls[1]![0].sectionKeys).toEqual(['plan']);

    // Ran once: the next note-ready (the section regenerate's own) starts nothing more.
    await h.noteWritten();
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(2);
  });

  it('a note-ready that lands while the final is STILL pending leaves the section request queued', async () => {
    const h = build({
      consultation: row({ currentEncounterSeq: 2, segmentSeqHead: 21, processing: 'FINALIZING_TRANSCRIPT', processingReason: null }),
      item: transcript(1, 11),
    });
    await h.service.onExplicitRequest(sectionRequest);

    await h.noteWritten(); // an earlier generation settles; the final has not folded yet
    expect(h.dispatch.supersedeGoverningRun).not.toHaveBeenCalled();

    h.setItem(transcript(2, 21));
    await h.service.onTranscriptionCreated(stopEvent);
    await h.noteWritten();

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(2);
    expect(h.dispatch.supersedeGoverningRun.mock.calls[1]![0].sectionKeys).toEqual(['plan']);
  });

  it('harness-doc lane: the queued request composes a section_regen plan', async () => {
    const h = build({
      consultation: row({ metadata: null, currentEncounterSeq: 2, segmentSeqHead: 21, processing: 'FINALIZING_TRANSCRIPT', processingReason: null }),
      item: transcript(1, 11),
    });
    await h.service.onExplicitRequest(sectionRequest);
    h.setItem(transcript(2, 21));
    await h.service.onTranscriptionCreated(stopEvent);

    await h.noteWritten();

    expect(h.harnessGateway.start).toHaveBeenCalledTimes(2);
    expect(h.composer.composeNotePlan).toHaveBeenLastCalledWith(CID, expect.objectContaining({ mode: 'section_regen', sectionKeys: ['plan'] }));
  });

  it('two section requests while pending are merged into one section regenerate', async () => {
    const h = build({
      consultation: row({ currentEncounterSeq: 2, segmentSeqHead: 21, processing: 'FINALIZING_TRANSCRIPT', processingReason: null }),
      item: transcript(1, 11),
    });
    await h.service.onExplicitRequest(sectionRequest);
    await h.service.onExplicitRequest({ ...sectionRequest, jobId: 'job-section-2', sectionKeys: ['assessment', 'plan'] });
    h.setItem(transcript(2, 21));
    await h.service.onTranscriptionCreated(stopEvent);

    await h.noteWritten();

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(2);
    expect([...h.dispatch.supersedeGoverningRun.mock.calls[1]![0].sectionKeys].sort()).toEqual(['assessment', 'plan']);
  });

  it('a whole-note request that joins the stop queues nothing (unchanged)', async () => {
    const h = build({
      consultation: row({ currentEncounterSeq: 2, segmentSeqHead: 21, processing: 'FINALIZING_TRANSCRIPT', processingReason: null }),
      item: transcript(1, 11),
    });
    await h.service.onExplicitRequest({ ...sectionRequest, sectionKeys: undefined });
    h.setItem(transcript(2, 21));
    await h.service.onTranscriptionCreated(stopEvent);
    await h.noteWritten();

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });

  it('listens on the lifecycle event', () => {
    expect(ConsultationPipelineEvent.LifecycleChanged).toBe('consultation.lifecycle.changed');
  });
});

describe('TASK-1092 D3 — a section regenerate that arrives while a re-finalise is IN FLIGHT keeps its section target', () => {
  const sectionRequest = { consultationId: CID, tenantId: TENANT, userId: 'doctor-1', jobId: 'job-section', sectionKeys: ['plan'] };

  async function inFlight(metadata: Row['metadata'] = GOVERNED_META) {
    // The stop's final has folded and its re-finalise is running (claimed, SUMMARIZING).
    const h = build({
      consultation: row({ metadata, currentEncounterSeq: 2, segmentSeqHead: 21, processing: 'FINALIZING_TRANSCRIPT', processingReason: null }),
      item: transcript(2, 21),
    });
    await h.service.onTranscriptionCreated(stopEvent);
    Object.assign(h.consultation, { processing: 'SUMMARIZING', processingReason: null });
    return h;
  }

  it('governed: the request is queued, then runs as a section regenerate once the in-flight note is written', async () => {
    const h = await inFlight();
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);

    const outcome = await h.service.onExplicitRequest(sectionRequest);
    expect(outcome).toMatchObject({ kind: 'coalesced', lane: 'governed' });
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);

    await h.noteWritten();

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(2);
    expect(h.dispatch.supersedeGoverningRun.mock.calls[1]![0].sectionKeys).toEqual(['plan']);
    await h.noteWritten();
    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(2);
  });

  it('harness-doc: the queued request composes a section_regen plan after the in-flight note', async () => {
    const h = await inFlight(null);
    await h.service.onExplicitRequest(sectionRequest);
    await h.noteWritten();

    expect(h.harnessGateway.start).toHaveBeenCalledTimes(2);
    expect(h.composer.composeNotePlan).toHaveBeenLastCalledWith(CID, expect.objectContaining({ mode: 'section_regen', sectionKeys: ['plan'] }));
  });

  it('a whole-note request that joins the in-flight run queues nothing (unchanged)', async () => {
    const h = await inFlight();
    await h.service.onExplicitRequest({ ...sectionRequest, sectionKeys: undefined });
    await h.noteWritten();

    expect(h.dispatch.supersedeGoverningRun).toHaveBeenCalledTimes(1);
  });
});
