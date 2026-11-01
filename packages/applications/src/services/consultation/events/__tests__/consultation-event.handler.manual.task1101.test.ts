/**
 * TASK-1101 T5 (AC-4) — in MANUAL mode the session final starts no note: the auto pipeline skips
 * (first stop), and so do both resumed-recording re-finalisations (the harness-doc supersede and the
 * governed resume) and a BATCH (pre-recorded file) transcript — deliberately: in manual mode no
 * transcript, streamed or uploaded, spends tokens on a note until `POST :id/summary/async`. Auto mode
 * keeps today's path.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsultationEventHandler } from '../consultation-event.handler';
import { DEFAULT_PIPELINE_CONFIG, type TranscriptionCreatedPayload } from '../consultation.events';
import { summaryTriggerStub } from '../../summary-trigger/__tests__/summary-trigger.test-stub';

const CID = 'consultation-manual';
const at = (minute: number) => new Date(`2026-11-01T08:${String(minute).padStart(2, '0')}:00.000Z`);
const aggregate = (id: string, content: string, minute: number) => ({
  id,
  content,
  createdAt: at(minute),
  metaData: { subType: 'STT_AGGREGATE', sttSessionId: `stt-${id}` },
});
const draft = { id: 'draft-1', createdAt: at(4), metaData: { subType: 'HARNESS_DRAFT' } };
const GOVERNED = { governingEngine: { engine: 'tenant-workflow', workflowRunId: 'run-old', workflowDefinitionSlug: 'arcaai-consultation-v1' } };

const payload = (contextItemId: string): TranscriptionCreatedPayload => ({
  consultationId: CID,
  tenantId: 'tenant-1',
  userId: 'doctor-1',
  contextItemId,
  correlationId: 'corr-1',
  timestamp: new Date().toISOString(),
  transcriptionSource: 'streaming',
});

describe('TASK-1101 T5 — the session final starts no note in manual mode', () => {
  let consultation: {
    id: string;
    tenantId: string;
    patientId: string;
    doctorId: string;
    departmentId: string | null;
    metadata: unknown;
    status: string;
  };
  let transcripts: unknown[];
  let rawSummaries: unknown[];
  let generate: ReturnType<typeof vi.fn>;
  let supersedeGoverningRun: ReturnType<typeof vi.fn>;

  function build(mode: 'manual' | 'auto_on_stop') {
    const consultationRepository = { findById: vi.fn(async () => consultation) };
    const noteGenerationService = {
      generate,
      resolveConfig: vi.fn(async () => ({
        ...DEFAULT_PIPELINE_CONFIG,
        autoSummaryEnabled: !(consultation.metadata as { governingEngine?: unknown } | null)?.governingEngine,
      })),
    };
    const contextItemRepository = {
      findById: vi.fn(async (id: string) => (transcripts as Array<{ id: string }>).find((t) => t.id === id) ?? null),
      findTranscripts: vi.fn(async () => transcripts),
      findByType: vi.fn(async (_cid: string, type: string) => (type === 'STRUCTURED' ? [] : rawSummaries)),
    };
    const versions = { getVersionsByChangeReason: vi.fn(async () => []) };
    const cls = { run: vi.fn((cb: () => unknown) => cb()), set: vi.fn(), get: vi.fn() };
    const summaryTrigger = summaryTriggerStub(mode);
    const handler = new ConsultationEventHandler(
      consultationRepository as never,
      { emit: vi.fn() } as never,
      cls as never,
      noteGenerationService as never,
      contextItemRepository as never,
      undefined, // configResolver
      undefined, // dnaReportRepository
      undefined, // secretsService
      versions as never,
      { supersedeGoverningRun } as never,
      undefined, // lifecycleGate
      undefined, // writingStyles
      undefined, // houseStyleRepository
      summaryTrigger,
    );
    return { handler, summaryTrigger };
  }

  beforeEach(() => {
    consultation = {
      id: CID,
      tenantId: 'tenant-1',
      patientId: 'p-1',
      doctorId: 'doctor-1',
      departmentId: 'dept-1',
      metadata: null,
      status: 'STOPPED',
    };
    transcripts = [aggregate('agg-1', 'first recording', 2)];
    rawSummaries = [];
    generate = vi.fn().mockResolvedValue({ generator: 'harness', harnessJobId: 'harness-doc-x' });
    supersedeGoverningRun = vi.fn().mockResolvedValue({ superseded: true, runId: 'run-new', supersededRunId: 'run-old' });
  });

  it('first stop: the auto pipeline does not start a note', async () => {
    const { handler, summaryTrigger } = build('manual');
    await handler.handleTranscriptionCreated(payload('agg-1'));
    expect(generate).not.toHaveBeenCalled();
    expect(summaryTrigger.isManual).toHaveBeenCalledWith(expect.objectContaining({ id: CID, tenantId: 'tenant-1' }));
  });

  it('resumed recording on an unsigned harness draft: no supersede either', async () => {
    transcripts = [aggregate('agg-2', 'after the resume', 20), aggregate('agg-1', 'first recording', 2)];
    rawSummaries = [draft];
    const { handler } = build('manual');
    await handler.handleTranscriptionCreated(payload('agg-2'));
    expect(generate).not.toHaveBeenCalled();
  });

  it('governed resumed recording: the governing run is not superseded', async () => {
    consultation.metadata = GOVERNED;
    transcripts = [aggregate('agg-1', 'first recording', 2), aggregate('agg-2', 'after the resume', 20)];
    rawSummaries = [draft];
    const { handler } = build('manual');
    await handler.handleTranscriptionCreated(payload('agg-2'));
    expect(supersedeGoverningRun).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it('a batch (pre-recorded file) transcript in manual mode starts no note either — the note waits for a request', async () => {
    transcripts = [aggregate('agg-batch', 'uploaded recording', 2)];
    const { handler } = build('manual');
    await handler.handleTranscriptionCreated({ ...payload('agg-batch'), transcriptionSource: 'batch' });
    expect(generate).not.toHaveBeenCalled();
    expect(supersedeGoverningRun).not.toHaveBeenCalled();
  });

  it('auto_on_stop: a batch transcript still starts the note (unchanged)', async () => {
    transcripts = [aggregate('agg-batch', 'uploaded recording', 2)];
    const { handler } = build('auto_on_stop');
    await handler.handleTranscriptionCreated({ ...payload('agg-batch'), transcriptionSource: 'batch' });
    expect(generate).toHaveBeenCalledOnce();
  });

  it('auto_on_stop: the first stop still starts the note (unchanged)', async () => {
    const { handler } = build('auto_on_stop');
    await handler.handleTranscriptionCreated(payload('agg-1'));
    expect(generate).toHaveBeenCalledOnce();
  });
});
