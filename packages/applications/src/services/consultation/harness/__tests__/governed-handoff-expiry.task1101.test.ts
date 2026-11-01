/**
 * TASK-1101 T8 (AC-8) — the governed-run settle site for a MANUAL-mode handoff that expired.
 *
 * Pinned site: `HarnessInternalService.failGovernedRun` (called by the gateway's completion watcher
 * when the governing run ends FAILED / TIMED_OUT). In manual mode the open-time run waits at its live
 * handoff until a summary request releases it; at the 2 h ceiling (`LIVE_HANDOFF_MAX_WAIT_SECONDS`) the
 * walk continues with nothing bound and the run ends without a note. That is not a failed note: the
 * consultation stays IDLE + TRANSCRIPT_READY (never FAILED), the marker still records the run's end (so
 * a later request takes the supersede branch), and nothing is announced as a failure. A run that WAS
 * released — it was writing the requested note — still fails as before.
 */
import { describe, it, expect, vi } from 'vitest';
import { ConsultationEntity, ConsultationProcessing, ConsultationStatus, ContextItemType, ResourceStatusType } from '@arcaai/domains';
import { HarnessInternalService } from '../harness-internal.service';
import { summaryTriggerStub } from '../../summary-trigger/__tests__/summary-trigger.test-stub';
import { TRANSCRIPT_READY_REASON } from '../../summary-trigger/summary-trigger';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CONSULTATION = '01a08a8d-651c-0000-0000-000000000001';
const RUN_ID = '01a08a8d-65fb-742b-824e-1c94af99e898';

function consultationFixture(overrides: Record<string, unknown>): ConsultationEntity {
  return new ConsultationEntity({
    id: CONSULTATION,
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-09-10'),
    metadata: null,
    degradedReasons: [],
    resourceStatus: ResourceStatusType.ENABLED,
    createdAt: new Date('2026-09-10'),
    updatedAt: new Date('2026-09-10'),
    createdBy: 'user-1',
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    version: 4,
    ...overrides,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

function build(
  consultation: ConsultationEntity | null,
  opts: { ownDrafts?: Array<Record<string, unknown>>; summaryTrigger?: ReturnType<typeof summaryTriggerStub>; transcriptVersion?: number } = {},
) {
  // `failGovernedRun` asks whether the harness already wrote this consultation's note.
  const contextItemRepository = {
    findByType: vi.fn(async (_cid: string, type: ContextItemType) => (type === ContextItemType.RAW_SUMMARY ? (opts.ownDrafts ?? []) : [])),
  };
  // The processing axis moves through the lifecycle gate (no status write, no `_version` bump).
  const lifecycleGate = { setProcessing: vi.fn().mockResolvedValue(true) };
  const consultationRepository = {
    findById: vi.fn().mockResolvedValue(consultation),
    updateWithVersion: vi.fn().mockImplementation(async (_id: string, entity: unknown) => entity),
  };
  const store = new Map<string, unknown>();
  const cls = {
    run: vi.fn((...args: unknown[]) => (args.length === 1 ? (args[0] as () => unknown) : (args[1] as () => unknown))()),
    set: vi.fn((key: string, value: unknown) => store.set(key, value)),
    get: vi.fn((key?: string) => (key === undefined ? Object.fromEntries(store) : store.get(key))),
  };
  const progressService = { reportProgress: vi.fn().mockResolvedValue({ ok: true }) };
  const eventEmitter = { emit: vi.fn() };

  const service = new HarnessInternalService(
    {
      ...contextItemRepository,
      findFullTranscript: vi.fn(async () => ({ id: 'ft-1', consultationId: CONSULTATION, currentVersionNumber: opts.transcriptVersion ?? 1 })),
    } as never,
    consultationRepository as never,
    undefined as never, // namedEntityRepository
    undefined as never, // summaryMetaRepository
    undefined as never, // promptAssemblyService
    undefined as never, // promptTemplateRepository
    undefined as never, // harnessAuditService
    cls as never,
    undefined, // jobService
    undefined, // highlightRepository
    undefined, // assuranceService
    undefined, // configResolver
    undefined, // contextItemVersionRepository
    undefined, // secretsService
    undefined, // redisCache
    undefined, // transcriptSegmentRepository
    undefined, // harnessPolicyService
    undefined, // mcpServerRepository
    undefined, // usageLedgerService
    undefined, // notificationService
    undefined, // providerConnectionService
    undefined, // visitTypes
    undefined, // aiModelRepository
    progressService as never,
    eventEmitter as never,
    undefined, // routingPolicies
    undefined, // effectiveSettings
    undefined, // dnaReportRepository
    lifecycleGate as never,
    undefined, // noteComposer
    undefined, // guardrailNotices
    undefined, // transcriptionJobs
    undefined, // expectedNoteTemplates
    undefined, // userRepository
    undefined, // writingStyles
    opts.summaryTrigger,
  );

  return { service, consultationRepository, progressService, eventEmitter, cls, lifecycleGate };
}

const failedRun = { tenantId: TENANT, runId: RUN_ID, status: 'FAILED' as const, reason: 'n_output schema failure' };
const GOVERNED = { governingEngine: { engine: 'tenant-workflow', workflowRunId: RUN_ID, workflowDefinitionSlug: 'arcaai-consultation' } };

describe('TASK-1101 T8 — a manual-mode handoff that expired settles TRANSCRIPT_READY, never FAILED', () => {
  const stopped = () =>
    consultationFixture({
      status: ConsultationStatus.STOPPED,
      processing: ConsultationProcessing.IDLE,
      processingReason: TRANSCRIPT_READY_REASON,
      metadata: GOVERNED,
    });

  it('unreleased run ended: processing stays IDLE + TRANSCRIPT_READY, the marker records the end, no failure announced', async () => {
    const { service, lifecycleGate, progressService, consultationRepository } = build(stopped(), { summaryTrigger: summaryTriggerStub('manual') });

    const result = await service.failGovernedRun(CONSULTATION, failedRun);

    expect(result).toEqual({ transitioned: false, status: ConsultationStatus.STOPPED });
    expect(lifecycleGate.setProcessing).not.toHaveBeenCalledWith(CONSULTATION, ConsultationProcessing.FAILED, expect.anything());
    expect(progressService.reportProgress).not.toHaveBeenCalled();
    const stamped = consultationRepository.updateWithVersion.mock.calls[0]?.[1] as ConsultationEntity | undefined;
    expect((stamped?.metadata as { governingEngine?: { runStatus?: string } })?.governingEngine?.runStatus).toBe('FAILED');
  });

  it('a stale FINALIZING / plain IDLE row is settled to IDLE + TRANSCRIPT_READY', async () => {
    const row = consultationFixture({
      status: ConsultationStatus.STOPPED,
      processing: ConsultationProcessing.IDLE,
      processingReason: null,
      metadata: GOVERNED,
    });
    const { service, lifecycleGate } = build(row, { summaryTrigger: summaryTriggerStub('manual') });
    await service.failGovernedRun(CONSULTATION, failedRun);
    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CONSULTATION, ConsultationProcessing.IDLE, TRANSCRIPT_READY_REASON);
  });

  it('a RELEASED run that fails (it was writing the requested note) is FAILED as before', async () => {
    const trigger = summaryTriggerStub('manual');
    await trigger.release(CONSULTATION, { stateKey: 'ft-1:v1', runId: RUN_ID });
    const row = consultationFixture({ status: ConsultationStatus.STOPPED, processing: ConsultationProcessing.SUMMARIZING, metadata: GOVERNED });
    const { service, lifecycleGate } = build(row, { summaryTrigger: trigger });

    const result = await service.failGovernedRun(CONSULTATION, failedRun);

    expect(result).toMatchObject({ transitioned: true, processing: ConsultationProcessing.FAILED });
    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CONSULTATION, ConsultationProcessing.FAILED, 'n_output schema failure');
  });

  // W1 review (MAJOR) — a release that went stale (it named v1, the late final moved the transcript to
  // v2) left the run held and the consultation SUMMARIZING; at the ceiling the row must come back to
  // TRANSCRIPT_READY so the clinician can request the note again, never stay SUMMARIZING.
  it('a STALE release (named an older transcript state) left SUMMARIZING: settled to IDLE + TRANSCRIPT_READY, not FAILED', async () => {
    const trigger = summaryTriggerStub('manual');
    await trigger.release(CONSULTATION, { stateKey: 'ft-1:v1', runId: RUN_ID });
    const row = consultationFixture({ status: ConsultationStatus.STOPPED, processing: ConsultationProcessing.SUMMARIZING, metadata: GOVERNED });
    const { service, lifecycleGate, progressService } = build(row, { summaryTrigger: trigger, transcriptVersion: 2 });

    const result = await service.failGovernedRun(CONSULTATION, failedRun);

    expect(result).toEqual({ transitioned: false, status: ConsultationStatus.STOPPED });
    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CONSULTATION, ConsultationProcessing.IDLE, TRANSCRIPT_READY_REASON);
    expect(lifecycleGate.setProcessing).not.toHaveBeenCalledWith(CONSULTATION, ConsultationProcessing.FAILED, expect.anything());
    expect(progressService.reportProgress).not.toHaveBeenCalled();
  });

  it('auto_on_stop: unchanged — FAILED with the run reason', async () => {
    const row = consultationFixture({ status: ConsultationStatus.STOPPED, processing: ConsultationProcessing.IDLE, metadata: GOVERNED });
    const { service, lifecycleGate } = build(row, { summaryTrigger: summaryTriggerStub('auto_on_stop') });
    await service.failGovernedRun(CONSULTATION, failedRun);
    expect(lifecycleGate.setProcessing).toHaveBeenCalledWith(CONSULTATION, ConsultationProcessing.FAILED, 'n_output schema failure');
  });
});
